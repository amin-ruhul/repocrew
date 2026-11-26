import matter from "gray-matter";
import { LineCounter, parseDocument, parse as parseYaml } from "yaml";
import type { z } from "zod";
import { CONFIG_DIRECTORY } from "../constants.js";
import { validateTemplate } from "../prompt/index.js";
import { agentSchema } from "../schema/agent.js";
import type { Agent } from "../schema/agent.js";
import { configSchema, nameSchema } from "../schema/config.js";
import type { Config } from "../schema/config.js";
import { pipelineSchema } from "../schema/pipeline.js";
import type { Pipeline } from "../schema/pipeline.js";

export interface FileReader {
  read(path: string): Promise<string>;
  list(path: string): Promise<string[]>;
}

export interface Project {
  config: Config;
  agents: Map<string, Agent>;
  pipelines: Map<string, Pipeline>;
}

function checked<T>(
  schema: z.ZodType<T>,
  value: unknown,
  lineFor: (path: PropertyKey[]) => number,
): T {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new Error(
    result.error.issues
      .map(
        ({ message, path }) =>
          `line ${lineFor(path)}: ${path.join(".") || "file"}: ${message}`,
      )
      .join("\n"),
  );
}

function yamlFile<T>(schema: z.ZodType<T>, source: string): T {
  const lines = new LineCounter();
  const document = parseDocument(source, {
    lineCounter: lines,
    prettyErrors: false,
  });
  const problem = document.errors[0];
  if (problem)
    throw new Error(
      `line ${lines.linePos(problem.pos[0]).line}: ${problem.message}`,
    );
  return checked(schema, document.toJS({ maxAliasCount: 20 }), (path) => {
    const node = document.getIn(path, true);
    const offset =
      node && typeof node === "object" && "range" in node
        ? Array.isArray(node.range)
          ? Number(node.range[0])
          : 0
        : 0;
    return lines.linePos(offset ?? 0).line;
  });
}

export function parseConfig(source: string): Config {
  return yamlFile(configSchema, source);
}

export function parseAgent(source: string): Agent {
  // Explicitly select YAML so a frontmatter language marker cannot select an evaluator.
  if (!/^---\r?\n/.test(source))
    throw new Error("line 1: Start the agent file with YAML frontmatter.");
  const item = matter(source, {
    language: "yaml",
    engines: { yaml: (text) => parseYaml(text, { maxAliasCount: 20 }) },
  });
  const metadata = checked(agentSchema, item.data, ([key]) => {
    const index = source
      .split(/\r?\n/)
      .findIndex((line) => line.startsWith(`${String(key)}:`));
    return Math.max(1, index + 1);
  });
  if (!item.content.trim())
    throw new Error("Add a prompt below the agent frontmatter.");
  validateTemplate(item.content);
  return { ...metadata, body: item.content.trim() };
}

export function parsePipeline(source: string): Pipeline {
  return yamlFile(pipelineSchema, source);
}

export function pipelineAgents(pipeline: Pipeline): string[] {
  return [
    ...new Set(
      pipeline.steps.flatMap((step) =>
        step.type === "agent"
          ? [step.agent]
          : step.type === "parallel"
            ? step.agents
            : [],
      ),
    ),
  ];
}

export function validatePipeline(
  pipeline: Pipeline,
  agents: Map<string, Agent>,
  config: Config,
) {
  const seen = new Set<string>();
  for (const step of pipeline.steps) {
    const contexts = step.when ? [step.when] : pipeline.trigger.contexts;
    if (step.when && !pipeline.trigger.contexts.includes(step.when))
      throw new Error(`Step ${step.id} targets an unsupported context.`);
    if (step.type === "parallel") {
      if (new Set(step.agents).size !== step.agents.length)
        throw new Error(`Use each parallel agent once in ${step.id}.`);
      if (
        step.agents.some(
          (name) => agents.has(name) && agents.get(name)!.tools !== "read_only",
        )
      ) {
        throw new Error(`Use read_only agents in parallel step ${step.id}.`);
      }
    }
    if (step.type === "label" || step.type === "post_review") {
      const source = pipeline.steps.find((item) => item.id === step.from);
      if (
        !seen.has(step.from) ||
        source?.type !== "agent" ||
        (source.when && !contexts.every((kind) => kind === source.when))
      ) {
        throw new Error(
          `Use an earlier agent step in the same context for ${step.id}.`,
        );
      }
      if (
        step.type === "post_review" &&
        (contexts.some((kind) => kind !== "pull_request") ||
          agents.get(source.agent)?.output !== "review")
      ) {
        throw new Error(
          `Use a review output step in the pull_request context for ${step.id}.`,
        );
      }
    }
    if (seen.has(step.id))
      throw new Error(`Step ${step.id} appears more than once.`);
    if (step.type === "agent" && step.on_verdict) {
      const loop = step.on_verdict.changes_requested;
      const target = pipeline.steps.find((item) => item.id === loop.goto);
      if (
        !seen.has(loop.goto) ||
        (target?.when && !contexts.every((kind) => kind === target.when))
      ) {
        throw new Error(
          `Step ${step.id} must jump to an earlier step in the same context.`,
        );
      }
      if (loop.max_rounds > config.limits.max_review_rounds) {
        throw new Error(
          `Lower max_rounds for step ${step.id} to the configured limit.`,
        );
      }
      if (agents.get(step.agent)?.output === "summary")
        throw new Error(`Use a verdict or review agent for step ${step.id}.`);
    }
    seen.add(step.id);
    if (step.type === "open_pr") {
      if (
        pipeline.workspace !== "branch" ||
        !pipeline.trigger.contexts.includes("issue")
      ) {
        throw new Error(
          `Use branch workspace and include the issue context for step ${step.id}.`,
        );
      }
      for (const text of [step.title, step.body_template])
        if (text) validateTemplate(text, pipeline);
    }
    if (step.type === "comment") validateTemplate(step.template, pipeline);
    if (step.type === "approval") validateTemplate(step.message, pipeline);
    if (step.type === "agent") {
      if (step.input) validateTemplate(step.input, pipeline);
      // Agent templates can be reused in other pipelines, so each reference must also be valid here.
      const agent = agents.get(step.agent);
      if (agent) validateTemplate(agent.body, pipeline);
    }
    if (step.type === "parallel")
      for (const name of step.agents) {
        const agent = agents.get(name);
        if (agent) validateTemplate(agent.body, pipeline);
      }
  }
  for (const name of pipelineAgents(pipeline)) {
    const agent = agents.get(name);
    if (!agent) throw new Error(`Add the missing agent ${name}.md.`);
    if (pipeline.workspace === "readonly" && agent.tools !== "read_only") {
      throw new Error(
        `Set agent ${name} to read_only or use a branch workspace.`,
      );
    }
    const engine = agent.engine ?? config.default_engine;
    if (engine !== "mock" && !config.engines[engine]) {
      throw new Error(`Configure ${engine} for agent ${name} in config.yml.`);
    }
  }
  for (const event of pipeline.trigger.events) {
    const context = event.startsWith("issues.") ? "issue" : "pull_request";
    if (!pipeline.trigger.contexts.includes(context))
      throw new Error(`Add the ${context} context to use ${event}.`);
  }
}

export async function loadProject(reader: FileReader): Promise<Project> {
  const root = CONFIG_DIRECTORY;
  const errors: string[] = [];
  async function load<T>(
    path: string,
    parse: (source: string) => T,
  ): Promise<T | undefined> {
    try {
      const source = await reader.read(path);
      if (source.length > 100000)
        throw new Error("Keep this file under 100 KB.");
      return parse(source);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(
        ...message.split("\n").map((line) => {
          const location = /^line (\d+): (.*)$/.exec(line);
          return location
            ? `${path}:${location[1]}: ${location[2]}`
            : `${path}:1: ${line}`;
        }),
      );
      return undefined;
    }
  }
  async function directory<T extends { name: string }>(
    dir: string,
    extension: string,
    parse: (source: string) => T,
  ) {
    const found = new Map<string, T>();
    try {
      const entries = (await reader.list(dir))
        .filter((entry) => entry.endsWith(extension))
        .sort();
      if (entries.length > 100)
        throw new Error("Keep at most 100 entries in this directory.");
      for (const entry of entries) {
        const name = entry.slice(0, -extension.length);
        if (!nameSchema.safeParse(name).success) {
          errors.push(`${dir}/${entry}:1: Use a kebab-case file name.`);
          continue;
        }
        const parsed = await load(`${dir}/${entry}`, (source) => {
          const item = parse(source);
          if (item.name !== name)
            throw new Error(`Set the name to ${name} to match the file name.`);
          return item;
        });
        if (parsed) found.set(name, parsed);
      }
    } catch {
      errors.push(`${dir}:1: Create the directory with valid RepoCrew files.`);
    }
    return found;
  }
  const [config, agents, pipelines] = await Promise.all([
    load(`${root}/config.yml`, parseConfig),
    directory(`${root}/agents`, ".md", parseAgent),
    directory(`${root}/pipelines`, ".yml", parsePipeline),
  ]);
  if (config) {
    for (const pipeline of pipelines.values()) {
      try {
        validatePipeline(pipeline, agents, config);
      } catch (error) {
        errors.push(
          `${root}/pipelines/${pipeline.name}.yml:1: ${(error as Error).message}`,
        );
      }
    }
  }
  if (!config || errors.length) throw new Error(errors.sort().join("\n"));
  return { config, agents, pipelines };
}
