import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { confirm, multiselect, select, text } from "@clack/prompts";
import { z } from "zod";
import { stringify } from "yaml";
import {
  ACTION_REF,
  CONFIG_DIRECTORY,
  configSchema,
  loadProject,
  modelSchema,
  parseConfig,
  parsePipeline,
  pipelineAgents,
} from "@repocrew/core";
import type { Config, EngineId, Pipeline } from "@repocrew/core";
import { requiredSecrets } from "@repocrew/engines";
import type { Auth } from "@repocrew/engines";
import {
  checkPrSetting,
  chooseClaudeAuth,
  configureSecret,
  defaultModels,
  engineNames,
  secretCommand,
} from "./auth.js";
import type { LoginEngine } from "./auth.js";
import {
  actionRefSchema,
  diskReader,
  publishedActionRef,
  renderWorkflow,
  template,
  WORKFLOW_PATH,
  write,
} from "./files.js";
import { answer, interactive } from "./prompts.js";
import { repository } from "./repository.js";
import { prepareSetup } from "./setup-pr.js";

const builtIns = [
  "fix",
  "triage",
  "review",
  "docs",
  "feature",
  "peer-review",
  "security",
] as const;
const initial = ["fix", "triage", "review"] as const;
const choice = z.enum([
  "claude",
  "claude-subscription",
  "claude-api",
  "cursor",
  "codex",
  "mock",
]);
type EngineChoice = z.infer<typeof choice>;
type AuthSelection = { id: EngineId; auth: Auth; model?: string };
interface InitOptions {
  yes?: boolean;
  pipelines?: string;
  engines?: string;
  defaultEngine?: string;
  actionRef?: string;
  commit: boolean;
  secrets: boolean;
}

function fromChoice(value: EngineChoice): AuthSelection {
  if (value === "mock") return { id: value, auth: "api_key" };
  const id = value.startsWith("claude") ? "claude" : (value as LoginEngine);
  return {
    id,
    auth:
      id === "claude" && value !== "claude-api" ? "subscription" : "api_key",
    model: defaultModels[id],
  };
}

async function chooseEngines(flags: InitOptions, ask: boolean) {
  const requested = flags.engines
    ? flags.engines.split(",").map((name) => choice.parse(name.trim()))
    : ask
      ? answer<EngineChoice[]>(
          await multiselect<EngineChoice>({
            message: "Which AI subscriptions or keys do you have?",
            options: [
              {
                value: "claude-subscription",
                label: "Claude personal subscription",
              },
              { value: "claude-api", label: "Claude API key" },
              { value: "cursor", label: "Cursor API key" },
              { value: "codex", label: "Codex (OpenAI API key)" },
            ],
            initialValues: ["claude-subscription"],
            required: true,
          }),
        )
      : ["claude-subscription" as const];
  const auth = new Map<EngineId, AuthSelection>();
  for (const value of requested) {
    const engine = fromChoice(value);
    if (auth.has(engine.id) && auth.get(engine.id)?.auth !== engine.auth) {
      if (!ask) throw new Error("Choose one Claude auth method in --engines.");
      engine.auth = await chooseClaudeAuth();
    }
    auth.set(engine.id, engine);
  }
  const options = [...auth.keys()].map((id) => ({
    value: id,
    label: id === "mock" ? "Mock" : engineNames[id],
  }));
  const selected =
    flags.defaultEngine ??
    (ask && options.length > 1
      ? answer<EngineId>(
          await select<EngineId>({
            message: "Default engine for agents",
            options,
          }),
        )
      : options[0]?.value);
  const defaultEngine = options.find(
    (option) => option.value === selected,
  )?.value;
  if (!defaultEngine)
    throw new Error("Choose a --default-engine included in --engines.");
  return { auth, defaultEngine, options };
}

async function peerEngines(
  engine: Awaited<ReturnType<typeof chooseEngines>>,
  ask: boolean,
): Promise<{ engine: EngineId; model?: string }[]> {
  const first = engine.defaultEngine;
  const other = engine.options.find((option) => option.value !== first)?.value;
  const a =
    ask && other
      ? answer<EngineId>(
          await select<EngineId>({
            message: "Engine for reviewer A",
            options: engine.options,
            initialValue: first,
          }),
        )
      : first;
  const b =
    ask && other
      ? answer<EngineId>(
          await select<EngineId>({
            message: "Engine for reviewer B",
            options: engine.options,
            initialValue: other,
          }),
        )
      : (other ?? a);
  if (a !== b || a === "mock") return [{ engine: a }, { engine: b }];
  const firstModel = defaultModels[a];
  const secondModel = { claude: "haiku", cursor: "gpt-5", codex: "gpt-5-mini" }[
    a
  ];
  const model = async (reviewer: string, initialValue: string) =>
    ask
      ? modelSchema.parse(
          answer(
            await text({
              message: `Model for reviewer ${reviewer}`,
              initialValue,
              validate: (value) =>
                modelSchema.safeParse(value).success
                  ? undefined
                  : "Enter a valid model ID.",
            }),
          ),
        )
      : initialValue;
  const modelA = await model("A", firstModel);
  const modelB = await model("B", secondModel);
  if (modelA === modelB)
    throw new Error(
      "Choose different models when both reviewers use the same engine.",
    );
  return [
    { engine: a, model: modelA },
    { engine: b, model: modelB },
  ];
}

async function choosePipelines(flags: InitOptions, ask: boolean) {
  if (flags.pipelines)
    return [
      ...new Set(
        flags.pipelines
          .split(",")
          .map((name) => z.enum(builtIns).parse(name.trim())),
      ),
    ];
  if (!ask) return [...initial];
  return answer<(typeof builtIns)[number][]>(
    await multiselect<(typeof builtIns)[number]>({
      message: "Choose pipelines to install",
      required: true,
      initialValues: [...initial],
      options: builtIns.map((name) => ({ value: name, label: name })),
    }),
  );
}

export async function init(cwd: string, flags: InitOptions) {
  const repo = await repository(cwd);
  if (await lstat(join(repo.root, CONFIG_DIRECTORY)).catch(() => undefined)) {
    console.log(
      "RepoCrew is already installed. Run npx repocrew doctor or npx repocrew upgrade.",
    );
    return;
  }
  const ask = !flags.yes && interactive();
  const ref = flags.actionRef
    ? actionRefSchema.parse(flags.actionRef)
    : undefined;
  // Check before any prompt or file write, so a failed init leaves nothing behind.
  publishedActionRef(ref ?? ACTION_REF);
  const selected = await choosePipelines(flags, ask);
  const engine = await chooseEngines(flags, ask);
  const peers = selected.includes("peer-review")
    ? await peerEngines(engine, ask)
    : [];
  const autoIssues =
    ask &&
    selected.includes("triage") &&
    answer(
      await confirm({
        message: "Auto-triage new issues?",
        initialValue: false,
      }),
    );
  const autoPulls =
    ask &&
    selected.includes("review") &&
    answer(
      await confirm({
        message: "Auto-review new pull requests?",
        initialValue: false,
      }),
    );
  const config: Config = configSchema.parse({
    ...parseConfig(await template("config.yml")),
    default_engine: engine.defaultEngine,
    engines: Object.fromEntries(
      [...engine.auth].map(([id, spec]) => [
        id,
        { auth: spec.auth, model: spec.model },
      ]),
    ),
  });
  const pipelines = new Map<string, Pipeline>();
  for (const name of selected) {
    const source = await template(`pipelines/${name}.yml`);
    const pipeline = parsePipeline(source);
    if (name === "triage" && autoIssues)
      pipeline.trigger.events = ["issues.opened"];
    if (name === "review" && autoPulls)
      pipeline.trigger.events = [
        "pull_request.opened",
        "pull_request.ready_for_review",
      ];
    pipelines.set(name, pipeline);
  }
  const names = [...new Set([...pipelines.values()].flatMap(pipelineAgents))];
  const agents = await Promise.all(
    names.map(async (name) => {
      let source = await template(`agents/${name}.md`);
      const peer =
        name === "reviewer-a"
          ? peers[0]
          : name === "reviewer-b"
            ? peers[1]
            : undefined;
      if (peer)
        source = source.replace(
          "tools: ",
          `engine: ${peer.engine}\n${peer.model ? `model: ${peer.model}\n` : ""}tools: `,
        );
      return [`agents/${name}.md`, source] as const;
    }),
  );
  const stage = flags.commit ? await prepareSetup(repo) : undefined;
  const root = stage?.cwd ?? repo.root;
  try {
    const files = [
      ["config.yml", stringify(config)],
      ...[...pipelines.values()].map(({ name, ...pipeline }) => [
        `pipelines/${name}.yml`,
        stringify({ name, ...pipeline }),
      ]),
      ...agents,
    ] as const;
    for (const [name, body] of files) {
      const path = `${CONFIG_DIRECTORY}/${name}`;
      await write(root, path, body);
      console.log(path);
    }
    const installed = await loadProject(diskReader(root));
    await write(
      root,
      WORKFLOW_PATH,
      await renderWorkflow(config, installed.pipelines.values(), ref),
    );
    console.log(WORKFLOW_PATH);
    for (const { id, auth } of engine.auth.values()) {
      if (id === "mock") continue;
      if (flags.secrets) await configureSecret(repo, id, auth);
      else {
        if (id === "claude" && auth === "subscription")
          console.log("Generate a personal token with claude setup-token.");
        for (const secret of requiredSecrets(id, auth))
          console.log(secretCommand(repo, secret));
      }
    }
    await checkPrSetting(repo, !flags.yes);
    if (stage) await stage.publish(config.trigger_prefix);
    else
      console.log(
        "Commit these files on a setup branch and open a pull request.",
      );
    console.log(
      `Merge the setup PR, then comment ${config.trigger_prefix} help on an issue.`,
    );
  } finally {
    await stage?.cleanup();
  }
}
