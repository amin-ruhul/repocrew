import { agentPrompt, renderTemplate, untrusted } from "../prompt/index.js";
import type { PromptContext } from "../prompt/index.js";
import { extractResult } from "../result/index.js";
import type { Agent, AgentTools } from "../schema/agent.js";
import type { Config, EngineId } from "../schema/config.js";
import type { Pipeline } from "../schema/pipeline.js";
import type { AgentResult, Usage } from "../schema/result.js";
import type { RunState } from "../schema/state.js";

export interface AgentRunOptions {
  name: string;
  prompt: string;
  model?: string;
  maxTurns: number;
  tools: AgentTools;
  allowedCommands: string[];
  timeoutMs: number;
}
export interface AgentRunResult {
  finalText: string;
  exitCode: number;
  usage?: Usage;
  rawLogPath?: string;
}
export interface Effects {
  now(): string;
  runAgent(engine: EngineId, options: AgentRunOptions): Promise<AgentRunResult>;
  update(state: RunState): Promise<void>;
  comment(body: string): Promise<void>;
  sanitize(text: string): string;
  commit?(id: string, summary: string): Promise<void>;
  openPr?(input: {
    title?: string;
    body?: string;
    state: RunState;
  }): Promise<string | undefined>;
  changes?(): Promise<string>;
  checkpoint?(): Promise<string | undefined>;
  stopped?(): Promise<boolean>;
  label?(labels: string[]): Promise<void>;
  postReview?(result: AgentResult): Promise<void>;
}

async function runAgent(
  agent: Agent,
  data: PromptContext,
  config: Config,
  effects: Effects,
  input?: string,
) {
  const engine = agent.engine ?? config.default_engine;
  const model = agent.model ?? config.engines[engine]?.model;
  const changes =
    agent.output !== "summary" ? await effects.changes?.() : undefined;
  const task = changes
    ? data.task + "\n\n" + untrusted("work branch diff", changes)
    : data.task;
  const options = {
    name: agent.name,
    prompt: agentPrompt(agent, { ...data, task }, input),
    model,
    maxTurns: agent.max_turns ?? config.limits.default_max_turns,
    tools: agent.tools,
    allowedCommands: agent.allowed_commands,
    timeoutMs:
      (agent.timeout_minutes ?? config.limits.step_timeout_minutes) * 60000,
  };
  let response = await effects.runAgent(engine, options);
  if (response.exitCode !== 0)
    throw new Error(`Check the ${engine} step logs for the CLI error.`);
  let result;
  try {
    result = extractResult(effects.sanitize(response.finalText), agent.output);
  } catch {
    response = await effects.runAgent(engine, {
      ...options,
      prompt: `${options.prompt}\n\nReturn only the JSON block. Correct this previous response:\n${untrusted("previous response", effects.sanitize(response.finalText).slice(-16000))}`,
    });
    if (response.exitCode !== 0)
      throw new Error(`Check the ${engine} retry logs for the CLI error.`);
    result = extractResult(effects.sanitize(response.finalText), agent.output);
  }
  return { result, engine, model, usage: response.usage };
}

export async function execute(
  pipeline: Pipeline,
  agents: Map<string, Agent>,
  config: Config,
  state: RunState,
  basePrompt: PromptContext,
  effects: Effects,
): Promise<RunState> {
  async function stopIfRequested() {
    if (!(await effects.stopped?.())) return false;
    state.status = "stopped";
    state.updatedAt = effects.now();
    state.note = "Stopped by a maintainer. Start a new run when you are ready.";
    await effects.update(state);
    return true;
  }
  for (let index = state.stepIndex; index < pipeline.steps.length; index++) {
    if (await stopIfRequested()) return state;
    const step = pipeline.steps[index]!;
    if (step.when && step.when !== state.context.kind) {
      state.stepIndex = index + 1;
      continue;
    }
    const progress = { status: "running" as const, startedAt: effects.now() };
    state.stepIndex = index;
    state.steps[step.id] = progress;
    state.updatedAt = effects.now();
    const data = {
      ...basePrompt,
      trigger_prefix: config.trigger_prefix,
      branch: state.branch ?? basePrompt.branch,
      steps: state.steps,
      previous: state.steps[pipeline.steps[index - 1]?.id ?? ""],
      review_feedback: state.reviewFeedback,
    };
    try {
      await effects.update(state);
      if (step.type === "comment") {
        await effects.comment(renderTemplate(step.template, data));
        state.steps[step.id] = {
          ...progress,
          status: "done",
          finishedAt: effects.now(),
        };
      } else if (step.type === "approval") {
        state.checkpointSha = await effects.checkpoint?.();
        if (await stopIfRequested()) return state;
        state.steps[step.id] = {
          ...progress,
          status: "paused",
          finishedAt: effects.now(),
        };
        state.stepIndex = index + 1;
        state.status = "paused";
        state.updatedAt = effects.now();
        await effects.update(state);
        await effects.comment(renderTemplate(step.message, data));
        return state;
      } else if (step.type === "open_pr") {
        const pr = await effects.openPr?.({
          title: step.title ? renderTemplate(step.title, data) : undefined,
          body: step.body_template
            ? renderTemplate(step.body_template, data)
            : undefined,
          state,
        });
        if (pr) state.prUrl = pr;
        else {
          const summary = Object.values(state.steps)
            .filter((item) => item.summary)
            .at(-1)?.summary;
          await effects.comment(
            `No changes were needed.${summary ? `\n\n${summary}` : ""}`,
          );
        }
        state.steps[step.id] = {
          ...progress,
          status: "done",
          finishedAt: effects.now(),
        };
      } else if (step.type === "parallel") {
        const results: Record<string, AgentResult> = {};
        for (const name of step.agents) {
          if (await stopIfRequested()) return state;
          const agent = agents.get(name);
          if (!agent) throw new Error(`Add the missing agent ${name}.md.`);
          results[name] = (await runAgent(agent, data, config, effects)).result;
        }
        const summary = Object.entries(results)
          .map(([name, result]) => `${name}: ${result.summary}`)
          .join("\n")
          .slice(0, 16000);
        state.steps[step.id] = {
          ...progress,
          results,
          summary,
          status: "done",
          finishedAt: effects.now(),
        };
      } else if (step.type === "label" || step.type === "post_review") {
        const result = state.steps[step.from];
        if (!result?.summary)
          throw new Error(`Run source step ${step.from} before ${step.id}.`);
        if (step.type === "label") await effects.label?.(result.labels ?? []);
        else
          await effects.postReview?.({
            summary: result.summary,
            verdict: result.verdict,
            comments: result.comments,
          });
        state.steps[step.id] = {
          ...progress,
          status: "done",
          finishedAt: effects.now(),
        };
      } else {
        const agent = agents.get(step.agent);
        if (!agent) throw new Error(`Add the missing agent ${step.agent}.md.`);
        state.steps[step.id] = {
          ...progress,
          engine: agent.engine ?? config.default_engine,
        };
        const { result, engine, model, usage } = await runAgent(
          agent,
          data,
          config,
          effects,
          step.input,
        );
        if (await stopIfRequested()) {
          state.steps[step.id] = {
            ...progress,
            engine,
            model,
            status: "stopped",
            finishedAt: effects.now(),
          };
          await effects.update(state);
          return state;
        }
        if (pipeline.workspace === "branch" && agent.tools !== "read_only") {
          await effects.commit?.(step.id, result.summary);
        }
        state.steps[step.id] = {
          ...progress,
          ...result,
          engine,
          model,
          usage,
          status: "done",
          finishedAt: effects.now(),
        };
        const loop = step.on_verdict?.changes_requested;
        if (loop && result.verdict === "changes_requested") {
          const rounds = state.rounds[loop.goto] ?? 0;
          if (rounds < loop.max_rounds) {
            state.rounds[loop.goto] = rounds + 1;
            state.reviewFeedback = untrusted("review feedback", result.summary);
            state.stepIndex = pipeline.steps.findIndex(
              (candidate) => candidate.id === loop.goto,
            );
            index = state.stepIndex - 1;
            await effects.update(state);
            continue;
          }
          state.steps[step.id]!.status = "warning";
          state.note =
            "The review limit was reached. The reviewer still requested changes.";
        }
        if (loop) state.reviewFeedback = undefined;
      }
      state.stepIndex = index + 1;
      state.updatedAt = effects.now();
      await effects.update(state);
    } catch (error) {
      const message = effects
        .sanitize(error instanceof Error ? error.message : String(error))
        .slice(0, 1000);
      state.steps[step.id] = {
        ...state.steps[step.id]!,
        status: "failed",
        summary: message,
        finishedAt: effects.now(),
      };
      state.status = "failed";
      state.note = message;
      state.updatedAt = effects.now();
      await effects.update(state);
      return state;
    }
  }
  if (await stopIfRequested()) return state;
  state.status = "done";
  state.updatedAt = effects.now();
  await effects.update(state);
  return state;
}
