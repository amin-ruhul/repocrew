import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { confirm, multiselect, select, text } from "@clack/prompts";
import { execa } from "execa";
import { z } from "zod";
import { stringify } from "yaml";
import {
  CONFIG_DIRECTORY,
  loadProject,
  modelSchema,
  nameSchema,
  parseAgent,
  parsePipeline,
  validatePipeline,
  VERSION,
} from "@repocrew/core";
import type {
  AgentOutput,
  AgentTools,
  ContextKind,
  EngineId,
  Step,
} from "@repocrew/core";
import {
  currentActionRef,
  diskReader,
  renderWorkflow,
  template,
  WORKFLOW_PATH,
  write,
} from "./files.js";
import { answer, interactive } from "./prompts.js";
import { gitRoot } from "./repository.js";

async function nameFor(label: string, provided?: string) {
  if (provided) return nameSchema.parse(provided);
  if (!interactive())
    throw new Error(`Use a terminal or provide the ${label} name.`);
  return nameSchema.parse(
    answer(
      await text({
        message: `${label} name`,
        placeholder: "my-agent",
        validate: (value) =>
          nameSchema.safeParse(value).success
            ? undefined
            : "Use a kebab-case name.",
      }),
    ),
  );
}

export async function addAgent(cwd: string, provided?: string) {
  const root = await gitRoot(cwd);
  const project = await loadProject(diskReader(root));
  const name = await nameFor("Agent", provided);
  if (project.agents.has(name))
    throw new Error(`Choose a different name. Agent ${name} already exists.`);
  const available = Object.keys(project.config.engines) as EngineId[];
  const ask = interactive();
  const description = ask
    ? answer(
        await text({
          message: "What does this agent do?",
          validate: (value) =>
            value.trim() ? undefined : "Add a short description.",
        }),
      )
    : `Run the ${name} agent.`;
  const engine = ask
    ? answer<EngineId | "default">(
        await select<EngineId | "default">({
          message: "Which engine should this agent use?",
          options: [
            { value: "default", label: "Repository default" },
            ...available.map((id) => ({ value: id, label: id })),
          ],
        }),
      )
    : "default";
  const model = ask
    ? answer(
        await text({
          message: "Model override (optional)",
          validate: (value) =>
            !value || modelSchema.safeParse(value).success
              ? undefined
              : "Enter a valid model ID.",
        }),
      )
    : "";
  const tools = ask
    ? answer<AgentTools>(
        await select<AgentTools>({
          message: "Which tools can this agent use?",
          options: [
            { value: "read_only", label: "Read only" },
            { value: "edit", label: "Edit files" },
            { value: "edit_and_run", label: "Edit and run allowed commands" },
          ],
        }),
      )
    : "read_only";
  const output = ask
    ? answer<AgentOutput>(
        await select<AgentOutput>({
          message: "What should this agent return?",
          options: [
            { value: "summary", label: "Summary" },
            { value: "verdict", label: "Verdict" },
            { value: "review", label: "Review" },
          ],
        }),
      )
    : "summary";
  const source = `---\n${stringify({
    name,
    description,
    engine: engine !== "default" ? engine : undefined,
    model: model || undefined,
    tools,
    output,
    allowed_commands: tools === "edit_and_run" ? [] : undefined,
  })}---\nDescribe what the agent should inspect or change. Give concrete checks and expected results.\n\n{{task}}\n`;
  parseAgent(source);
  const path = `${CONFIG_DIRECTORY}/agents/${name}.md`;
  await write(root, path, source);
  console.log(
    `Created ${path}. Edit the prompt, then run npx repocrew validate.`,
  );
}

export async function addPipeline(cwd: string, provided?: string) {
  const root = await gitRoot(cwd);
  const project = await loadProject(diskReader(root));
  const name = await nameFor("Pipeline", provided);
  if (!interactive())
    throw new Error(
      "Run add-pipeline in a terminal to choose contexts and agents.",
    );
  if (project.pipelines.has(name))
    throw new Error(
      `Choose a different name. Pipeline ${name} already exists.`,
    );
  const description = answer(
    await text({
      message: "What does this pipeline do?",
      validate: (value) =>
        value.trim() ? undefined : "Add a short description.",
    }),
  );
  const contexts = answer<ContextKind[]>(
    await multiselect<ContextKind>({
      message: "Where can the pipeline run?",
      required: true,
      initialValues: ["issue"],
      options: [
        { value: "issue", label: "Issue" },
        { value: "pull_request", label: "Pull request" },
      ],
    }),
  );
  const workspace = answer<"readonly" | "branch">(
    await select({
      message: "Workspace",
      options: [
        { value: "readonly", label: "Read only" },
        { value: "branch", label: "Work branch" },
      ] as const,
    }),
  );
  const choices = [...project.agents.values()]
    .filter((agent) => workspace === "branch" || agent.tools === "read_only")
    .map((agent) => ({ value: agent.name, label: agent.name }));
  if (!choices.length)
    throw new Error(
      "Create an eligible agent first with npx repocrew add-agent.",
    );
  const steps: Step[] = [];
  for (let number = 1; number <= 30; number++) {
    const options =
      number === 1
        ? choices
        : [{ value: "", label: "Finish selecting agents" }, ...choices];
    const agent = answer<string>(
      await select({ message: `Agent for step ${number}`, options }),
    );
    if (!agent) break;
    steps.push({ id: `step-${number}`, type: "agent", agent });
  }
  for (const [index, step] of steps.entries()) {
    if (
      index === 0 ||
      step.type !== "agent" ||
      project.agents.get(step.agent)?.output === "summary"
    )
      continue;
    const loop = answer(
      await confirm({
        message: `Repeat earlier work if ${step.agent} requests changes?`,
        initialValue: false,
      }),
    );
    if (!loop) continue;
    const target = answer<string>(
      await select({
        message: "Which step should run again?",
        options: steps
          .slice(0, index)
          .map(({ id }) => ({ value: id, label: id })),
      }),
    );
    const ceiling = project.config.limits.max_review_rounds;
    const max_rounds = answer<number>(
      await select({
        message: "Maximum review rounds",
        options: Array.from({ length: ceiling }, (_, index) => ({
          value: index + 1,
          label: String(index + 1),
        })),
      }),
    );
    step.on_verdict = { changes_requested: { goto: target, max_rounds } };
    break;
  }
  if (
    answer(
      await confirm({
        message: "Wait for approval after the agents finish?",
        initialValue: false,
      }),
    )
  ) {
    const prefix = project.config.trigger_prefix;
    steps.push({
      id: "approval",
      type: "approval",
      message: `Review the status, then reply ${prefix} approve or ${prefix} reject.`,
    });
  }
  if (
    workspace === "branch" &&
    contexts.includes("issue") &&
    answer(
      await confirm({ message: "Open a pull request?", initialValue: true }),
    )
  ) {
    steps.push({ id: "publish", type: "open_pr" });
  } else {
    const agent = steps.findLast((step) => step.type === "agent");
    steps.push({
      id: "publish",
      type: "comment",
      template: `{{steps.${agent?.id}.summary}}`,
    });
  }
  const source = stringify({
    name,
    description,
    trigger: { contexts, command: true },
    workspace,
    steps,
  });
  const pipeline = parsePipeline(source);
  validatePipeline(pipeline, project.agents, project.config);
  const path = `${CONFIG_DIRECTORY}/pipelines/${name}.yml`;
  await write(root, path, source);
  console.log(
    `Created ${path}. Commit it in a pull request, then run ${project.config.trigger_prefix} ${name}.`,
  );
}

export async function list(cwd: string) {
  const project = await loadProject(diskReader(await gitRoot(cwd)));
  console.log("Pipelines");
  for (const pipeline of project.pipelines.values()) {
    console.log(`  ${pipeline.name}  ${pipeline.description}`);
  }
  console.log("Agents");
  for (const agent of project.agents.values()) {
    console.log(
      `  ${agent.name}  ${agent.engine ?? project.config.default_engine}  ${agent.tools}`,
    );
  }
}

export async function upgrade(
  cwd: string,
  options: { actionRef?: string; showTemplateDiffs?: boolean },
) {
  const root = await gitRoot(cwd);
  const project = await loadProject(diskReader(root));
  const source = await renderWorkflow(
    project.config,
    project.pipelines.values(),
    options.actionRef ?? (await currentActionRef(root)),
  );
  await write(root, WORKFLOW_PATH, source, true);
  console.log(`Regenerated ${WORKFLOW_PATH} for RepoCrew ${VERSION}.`);
  const show =
    options.showTemplateDiffs ||
    (interactive() &&
      answer(
        await confirm({
          message:
            "Show differences from the bundled agent and pipeline templates?",
          initialValue: false,
        }),
      ));
  if (show) {
    const scratch = await mkdtemp(join(tmpdir(), "repocrew-template-"));
    try {
      const paths = [
        ...[...project.agents.keys()].map((name) => `agents/${name}.md`),
        ...[...project.pipelines.keys()].map((name) => `pipelines/${name}.yml`),
      ];
      for (const [index, path] of paths.entries()) {
        const current = join(root, CONFIG_DIRECTORY, path);
        const bundled = await template(path).catch(() => undefined);
        if (!bundled || (await readFile(current, "utf8")) === bundled) continue;
        const compare = join(scratch, String(index));
        await writeFile(compare, bundled);
        const diff = await execa(
          "git",
          ["diff", "--no-index", "--", current, compare],
          { reject: false },
        );
        if (diff.exitCode === 1) console.log(diff.stdout);
      }
    } finally {
      await rm(scratch, { recursive: true, force: true });
    }
  }
  console.log("Review the generated workflow and commit it in a pull request.");
}

export function checkedContext(value: string) {
  return z.enum(["issue", "pull_request"]).parse(value);
}
