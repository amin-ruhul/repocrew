import { mkdtemp, readFile, rm } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execa } from "execa";
import { z } from "zod";
import {
  execute,
  loadProject,
  nameSchema,
  pipelineAgents,
  untrusted,
} from "@repocrew/core";
import type { ContextKind, EngineId, RunState } from "@repocrew/core";
import {
  claude,
  codex,
  cursor,
  makeMock,
  redact,
  requiredSecrets,
  withWorkspace,
} from "@repocrew/engines";
import type { EngineAdapter } from "@repocrew/engines";
import { diskReader } from "./files.js";
import { checkedContext } from "./manage.js";
import { gh, gitRoot, repository } from "./repository.js";

interface RunFlags {
  local?: boolean;
  mock?: string;
  number: string;
  instructions?: string;
  context?: string;
}

export async function run(cwd: string, name: string, flags: RunFlags) {
  const pipelineName = nameSchema.parse(name);
  const number = Number(
    z
      .string()
      .regex(/^[1-9]\d{0,9}$/)
      .parse(flags.number),
  );
  const rawInstructions = (flags.instructions ?? "").slice(0, 4000);
  if (!flags.local && !flags.mock) {
    const repo = await repository(cwd);
    await gh(repo.root, [
      "workflow",
      "run",
      "repocrew.yml",
      "--repo",
      repo.name,
      "--ref",
      repo.defaultBranch,
      "--raw-field",
      `pipeline=${pipelineName}`,
      "--raw-field",
      `number=${number}`,
      "--raw-field",
      `instructions=${rawInstructions}`,
    ]);
    console.log(
      `Dispatched ${pipelineName}. Watch the run with gh run list --workflow repocrew.yml.`,
    );
    return;
  }
  const root = await gitRoot(cwd);
  const project = await loadProject(diskReader(root));
  const pipeline = project.pipelines.get(pipelineName);
  if (!pipeline)
    throw new Error(
      `Pipeline ${pipelineName} is missing. Run npx repocrew list to see installed pipelines.`,
    );
  const kind: ContextKind = flags.context
    ? checkedContext(flags.context)
    : pipeline.trigger.contexts[0]!;
  if (!pipeline.trigger.contexts.includes(kind))
    throw new Error("Choose a context supported by this pipeline.");
  const mock = flags.mock
    ? makeMock(await readFile(flags.mock, "utf8"))
    : undefined;
  const agents = new Map(project.agents);
  if (mock) {
    for (const name of pipelineAgents(pipeline)) {
      agents.set(name, { ...agents.get(name)!, engine: "mock" });
    }
  }
  const adapters = new Map<EngineId, EngineAdapter>(
    [claude, cursor, codex, ...(mock ? [mock] : [])].map((engine) => [
      engine.id,
      engine,
    ]),
  );
  const envs = new Map<EngineId, Record<string, string>>();
  for (const name of pipelineAgents(pipeline)) {
    const engine = agents.get(name)?.engine ?? project.config.default_engine;
    const adapter = adapters.get(engine);
    if (!adapter)
      throw new Error(
        `Set --mock <script.json> to use the mock engine for agent ${name}.`,
      );
    const names = requiredSecrets(
      engine,
      project.config.engines[engine]?.auth ?? "api_key",
    );
    const missing = names.find((key) => !process.env[key]);
    if (missing)
      throw new Error(
        `Set ${missing} in this shell, or use --mock <script.json>.`,
      );
    envs.set(
      engine,
      Object.fromEntries(names.map((key) => [key, process.env[key]!])),
    );
  }
  const known = [...envs.values()].flatMap((env) => Object.values(env));
  const sanitize = redact(known);
  const now = () => new Date().toISOString();
  const baseSha = (await execa("git", ["rev-parse", "HEAD"], { cwd: root }))
    .stdout;
  const ref =
    (await execa("git", ["branch", "--show-current"], { cwd: root })).stdout ||
    "HEAD";
  const instructions = rawInstructions
    ? untrusted("local instructions", sanitize(rawInstructions))
    : "";
  const state: RunState = {
    pipeline: pipelineName,
    runId: randomBytes(3).toString("hex"),
    context: { kind, number },
    baseSha,
    stepIndex: 0,
    steps: {},
    rounds: {},
    status: "running",
    updatedAt: now(),
  };
  const temp = await mkdtemp(join(tmpdir(), "repocrew-local-"));
  try {
    const prepared = new Set<EngineId>();
    const engineContext = {
      temp,
      log: (line: string) => console.log(sanitize(line)),
    };
    const status = () =>
      execa("git", ["status", "--porcelain", "--untracked-files=normal"], {
        cwd: root,
      }).then((result) => result.stdout);
    const starting = await status();
    let previous = "";
    const result = await execute(
      pipeline,
      agents,
      project.config,
      state,
      {
        task:
          instructions ||
          `Handle local ${kind} number ${number} in the checked-out repository.`,
        instructions,
        repo: {
          full_name: root.split("/").at(-1) ?? "local",
          default_branch: ref,
        },
        branch: ref,
        context: state.context,
        steps: {},
      },
      {
        now,
        sanitize,
        runAgent: async (engine, opts) => {
          const adapter = adapters.get(engine)!;
          if (!prepared.has(engine)) {
            await adapter.install(engineContext);
            prepared.add(engine);
          }
          return withWorkspace(
            root,
            temp,
            opts.tools !== "read_only",
            known,
            (snapshot) =>
              adapter.run(
                { ...opts, cwd: snapshot, env: envs.get(engine) ?? {} },
                engineContext,
              ),
            (response) => response.exitCode === 0,
          );
        },
        comment: async (body) => {
          console.log(sanitize(body));
        },
        update: async (value) => {
          const phase = `${value.status} · step ${value.stepIndex + 1}`;
          if (phase !== previous) console.log(phase);
          previous = phase;
        },
        changes: async () =>
          (
            await execa(
              "git",
              [
                "diff",
                "--no-ext-diff",
                "--no-textconv",
                "HEAD",
                "--",
                ".",
                ":(exclude,glob)**/.env*",
                ":(exclude,glob).github/**",
              ],
              { cwd: root },
            )
          ).stdout.slice(0, 200000),
        openPr: async ({ title }) => {
          if ((await status()) === starting) return undefined;
          console.log(
            `Would open a pull request: ${sanitize(title ?? pipeline.description)}`,
          );
          return "https://example.invalid/local-pull-request";
        },
        label: async (labels) => {
          if (labels.length)
            console.log(`Would apply labels: ${labels.join(", ")}`);
        },
        postReview: async (review) => {
          console.log(`Would post review: ${review.summary}`);
        },
      },
    );
    if (result.note) console.log(result.note);
    if (result.status === "paused")
      console.log(
        "The run reached an approval gate. Use GitHub Actions to approve and resume this pipeline.",
      );
    if (result.status === "failed") process.exitCode = 1;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
