import { createHash, randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { execute, pipelineAgents, renderStatus } from "@repocrew/core";
import type {
  Config,
  EngineId,
  Pipeline,
  Project,
  RunState,
} from "@repocrew/core";
import {
  claude,
  codex,
  cursor,
  requiredSecrets,
  withWorkspace,
} from "@repocrew/engines";
import type { EngineAdapter, EngineContext } from "@repocrew/engines";
import type { Dispatch, Trigger } from "./event.js";
import { git } from "./git.js";
import { issuePrompt } from "./github.js";
import type { githubEffects, Octokit, Repository } from "./github.js";
import { branchOperations, withGitWorkspace } from "./branch.js";
import type { Remote } from "./branch.js";
import { botLogin, stopRequested } from "./controls.js";
import type { Sticky } from "./controls.js";
import { pullPrompt, pullRequest } from "./pull.js";

export interface ActionOptions {
  api: Octokit;
  cwd: string;
  repository: Repository;
  defaultBranch: string;
  eventName: string;
  payload: unknown;
  dispatch: Dispatch;
  logUrl: string;
  secretValues: Record<string, string>;
  temp: string;
  sanitize(text: string): string;
  log(line: string): void;
  group<T>(title: string, run: () => Promise<T>): Promise<T>;
  mock?: EngineAdapter;
  remote?: Remote;
  appSlug?: string;
  engines?: EngineAdapter[];
  statusThrottleMs?: number;
}

type Github = ReturnType<typeof githubEffects>;
export type Outcome = {
  status: RunState["status"] | "skipped";
  state?: RunState;
};
const now = () => new Date().toISOString();
export const skipped: Outcome = { status: "skipped" };
export const failed: Outcome = { status: "failed" };
export const outcome = (state: RunState): Outcome => ({
  status: state.status,
  state,
});

function setupEngines(
  options: ActionOptions,
  project: Project,
  pipeline: Pipeline,
) {
  const adapters = new Map<EngineId, EngineAdapter>(
    [claude, cursor, codex, ...(options.engines ?? [])].map((adapter) => [
      adapter.id,
      adapter,
    ]),
  );
  if (options.mock) adapters.set("mock", options.mock);
  const used = new Map<
    EngineId,
    { adapter: EngineAdapter; env: Record<string, string> }
  >();
  for (const name of pipelineAgents(pipeline)) {
    const agent = project.agents.get(name)!;
    const id = agent.engine ?? project.config.default_engine;
    const adapter = adapters.get(id);
    const required = requiredSecrets(
      id,
      project.config.engines[id]?.auth ?? "api_key",
    );
    if (!adapter || required.some((key) => !options.secretValues[key])) {
      const fix =
        id === "mock"
          ? "Set MOCK_SCRIPT for a test run."
          : `Run \`npx repocrew login ${id}\`.`;
      throw new Error(`Agent \`${name}\` needs the ${id} engine. ${fix}`);
    }
    used.set(id, {
      adapter,
      env: Object.fromEntries(
        required.map((key) => [key, options.secretValues[key]!]),
      ),
    });
  }
  return used;
}

function configurationId(project: Project, pipeline: Pipeline) {
  const agents = pipelineAgents(pipeline).map((id) => project.agents.get(id));
  return createHash("sha256")
    .update(JSON.stringify([project.config, pipeline, agents]))
    .digest("hex");
}

async function resumeHead(
  cwd: string,
  state: RunState,
  config: Config,
  fallback: string,
) {
  if (!state.branch) return state.baseSha || fallback;
  if (
    !state.branch.startsWith(config.git.branch_prefix) ||
    !state.checkpointSha
  )
    throw new Error("Start a new run because the saved branch is invalid.");
  const { stdout } = await git(cwd, [
    "rev-parse",
    "--verify",
    `refs/remotes/origin/${state.branch}^{commit}`,
  ]).catch(() => {
    throw new Error("The saved work branch is unavailable. Start a new run.");
  });
  if (stdout !== state.checkpointSha)
    throw new Error(
      "The work branch changed after approval was requested. Start a new run.",
    );
  return stdout;
}

export async function runPipeline(args: {
  options: ActionOptions;
  project: Project;
  pipeline: Pipeline;
  trigger: Trigger;
  context: RunState["context"];
  github: Github;
  issue: Awaited<ReturnType<Github["issue"]>>;
  sha: string;
  resume?: Sticky;
}): Promise<Outcome> {
  const {
    options,
    project,
    pipeline,
    trigger,
    context,
    github,
    issue,
    sha,
    resume,
  } = args;
  const { cwd, repository, defaultBranch, api } = options;
  const { config } = project;
  const fingerprint = configurationId(project, pipeline);
  if (resume && resume.state.configurationId !== fingerprint) {
    await github.comment(
      `RepoCrew configuration changed while this run was paused. Use \`${config.trigger_prefix} reject\` and start a new run.`,
    );
    return failed;
  }
  const pr =
    context.kind === "pull_request"
      ? pullRequest(api, repository, context.number)
      : undefined;
  let engines;
  let head;
  let meta:
    Awaited<ReturnType<ReturnType<typeof pullRequest>["metadata"]>> | undefined;
  let fork = false;
  try {
    if (pr) {
      meta = await pr.metadata();
      fork =
        !meta.head.repo ||
        meta.head.repo.full_name.toLowerCase() !==
          `${repository.owner}/${repository.repo}`.toLowerCase();
      if (resume && !fork && resume.state.baseSha !== meta.head.sha) {
        throw new Error(
          "The pull request changed while RepoCrew was paused. Reject the run and start again.",
        );
      }
      if (
        fork &&
        (trigger.event ||
          !config.access.allow_fork_prs ||
          pipeline.workspace !== "readonly")
      ) {
        if (trigger.command)
          await github.comment(
            "This pipeline cannot run on a fork pull request. Use a branch in this repository or ask a maintainer about read-only fork reviews.",
          );
        return skipped;
      }
    }
    engines = setupEngines(options, project, pipeline);
    if (meta && !fork && !resume) {
      try {
        await git(cwd, ["cat-file", "-e", `${meta.head.sha}^{commit}`]);
      } catch {
        await options.remote?.fetchPull?.(cwd, context.number);
        await git(cwd, ["cat-file", "-e", `${meta.head.sha}^{commit}`]);
      }
    }
    head = resume
      ? await resumeHead(cwd, resume.state, config, sha)
      : meta && !fork
        ? meta.head.sha
        : sha;
  } catch (error) {
    await github.comment(options.sanitize((error as Error).message));
    return failed;
  }
  const state: RunState = resume?.state ?? {
    runId: randomBytes(3).toString("hex"),
    pipeline: pipeline.name,
    context,
    baseSha: head,
    stepIndex: 0,
    configurationId: fingerprint,
    instructions:
      trigger.command?.type === "start"
        ? options.sanitize(trigger.command.instructions).slice(0, 4000)
        : "",
    rounds: {},
    steps: {},
    status: "running",
    updatedAt: now(),
  };
  if (!resume && pipeline.workspace === "branch")
    state.branch = `${config.git.branch_prefix}${pipeline.name}-${trigger.number}-${state.runId}`;
  if (resume) {
    const gate = pipeline.steps[state.stepIndex - 1];
    if (!gate || gate.type !== "approval") {
      await github.comment(
        "The saved approval step is invalid. Reject the run and start it again.",
      );
      return failed;
    }
    const step = state.steps[gate.id];
    if (step) step.status = "done";
  }
  const started = now();
  state.status = "running";
  state.updatedAt = started;
  const repo = {
    full_name: `${repository.owner}/${repository.repo}`,
    default_branch: defaultBranch,
  };
  let details;
  let prompt;
  try {
    details = pr ? await pr.details() : undefined;
    prompt =
      meta && details
        ? pullPrompt(
            meta,
            details,
            context,
            repo,
            state.instructions ?? "",
            options.sanitize,
          )
        : await issuePrompt(
            github,
            issue,
            context,
            repo,
            state.instructions ?? "",
            trigger.commentId,
            options.sanitize,
          );
  } catch (error) {
    options.log(options.sanitize((error as Error).message));
    await github.comment(
      `RepoCrew could not read the task from GitHub. Check the workflow logs and retry \`${config.trigger_prefix} ${resume ? "approve" : pipeline.name}\`.`,
    );
    return failed;
  }
  const format = (current: RunState) =>
    renderStatus(current, pipeline, config, options.logUrl);
  const commentId = resume?.id ?? (await github.comment(format(state), true));
  if (resume) await github.update(commentId, format(state));

  let latestWrite = Date.now();
  const throttle = options.statusThrottleMs ?? 5000;
  const prepared = new Set<EngineId>();
  const login = botLogin(options.appSlug);
  const engineContext: EngineContext = { temp: options.temp, log: options.log };
  try {
    const result = await withGitWorkspace(
      cwd,
      options.temp,
      head,
      async (workspace) => {
        const operations = branchOperations({
          api,
          repository,
          cwd: workspace,
          remote: options.remote,
          base: meta?.head.ref ?? defaultBranch,
          state,
          config,
          defaultBranch,
          linkedIssue: context.kind === "issue",
          hasApp: Boolean(options.appSlug),
          issueTitle: options.sanitize(issue.title),
        });
        return execute(pipeline, project.agents, config, state, prompt, {
          now,
          comment: async (body) => {
            await github.comment(body);
          },
          ...operations,
          label: github.label,
          postReview: async (result) => {
            if (pr && meta && details)
              await pr.postReview(result, meta.head.sha, details.lines);
          },
          checkpoint: async () => {
            if (!state.branch) return undefined;
            await operations.push();
            return (await git(workspace, ["rev-parse", "HEAD"])).stdout;
          },
          stopped: () =>
            stopRequested(github, commentId, state, login, started),
          sanitize: options.sanitize,
          update: async (current) => {
            const remaining = throttle - (Date.now() - latestWrite);
            if (remaining > 0) {
              if (current.status === "running") return;
              await delay(remaining);
            }
            if (
              current.status !== "stopped" &&
              (await stopRequested(github, commentId, state, login, started))
            ) {
              current.status = "stopped";
              current.note =
                "Stopped by a maintainer. Start a new run when you are ready.";
            }
            await github.update(commentId, format(current));
            latestWrite = Date.now();
          },
          runAgent: async (id, run) => {
            const { adapter, env } = engines.get(id)!;
            return options.group(`${run.name} · ${id}`, async () => {
              if (!prepared.has(id)) {
                await adapter.install(engineContext);
                prepared.add(id);
              }
              const tools = fork ? "read_only" : run.tools;
              return withWorkspace(
                workspace,
                options.temp,
                tools !== "read_only",
                Object.values(options.secretValues),
                (snapshot) =>
                  adapter.run(
                    { ...run, tools, cwd: snapshot, env },
                    engineContext,
                  ),
                (response) => response.exitCode === 0,
              );
            });
          },
        });
      },
    );
    return outcome(result);
  } catch (error) {
    options.log(options.sanitize((error as Error).message));
    state.status = "failed";
    state.note =
      "RepoCrew could not finish this run. Open the workflow logs for details, then try again.";
    state.updatedAt = now();
    await github.update(commentId, format(state));
    return outcome(state);
  }
}
