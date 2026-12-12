import { existsSync } from "node:fs";
import { lstat, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Config, FileReader, Pipeline } from "@repocrew/core";
import {
  ACTION_REF,
  ACTION_REF_PLACEHOLDER,
  VERSION,
  WORKFLOW_PATH,
} from "@repocrew/core";
import { requiredSecrets, SECRET_INPUTS } from "@repocrew/engines";
import { parse, stringify } from "yaml";
import { z } from "zod";

const bundledTemplates = fileURLToPath(
  new URL("./templates/", import.meta.url),
);
export const templateDirectory =
  process.env.REPOCREW_TEMPLATES ??
  (existsSync(bundledTemplates)
    ? bundledTemplates
    : fileURLToPath(new URL("../../../templates/", import.meta.url)));

export function diskReader(cwd: string): FileReader {
  return {
    async read(path) {
      const target = join(cwd, path);
      const stat = await lstat(target);
      if (!stat.isFile()) throw new Error("Use a regular file.");
      return readFile(target, "utf8");
    },
    list: (path) => readdir(join(cwd, path)),
  };
}

export const actionRefSchema = z
  .string()
  .regex(/^[\w.-]+\/[\w.-]+(?:\/[\w.-]+)+@[\w./-]+$/);

// A workflow that points at an unpublished action fails on every run, so stop here instead.
export function publishedActionRef(ref: string) {
  if (ref.startsWith(ACTION_REF_PLACEHOLDER))
    throw new Error(
      "The RepoCrew GitHub Action is not published yet. Pass --action-ref YOUR-NAME/repocrew/packages/action@v1 to init or upgrade, or set ACTION_REF in packages/core/src/constants.ts.",
    );
  return ref;
}

export async function currentActionRef(cwd: string) {
  try {
    const yaml = parse(await readFile(join(cwd, WORKFLOW_PATH), "utf8"), {
      maxAliasCount: 20,
    });
    const workflow = z
      .object({
        jobs: z.object({
          run: z.object({
            steps: z.array(
              z.object({
                uses: z.string().optional(),
                with: z
                  .object({ github_token: z.string().optional() })
                  .optional(),
              }),
            ),
          }),
        }),
      })
      .parse(yaml);
    return actionRefSchema.safeParse(
      workflow.jobs.run.steps.find((step) => step.with?.github_token)?.uses,
    ).data;
  } catch {
    return undefined;
  }
}

export const template = (path: string) =>
  readFile(join(templateDirectory, path), "utf8");

export async function write(
  cwd: string,
  path: string,
  source: string,
  replace = false,
) {
  // Walk each parent so setup cannot write through repository symlinks.
  let parent = cwd;
  for (const segment of dirname(path).split("/")) {
    parent = join(parent, segment);
    await mkdir(parent).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    });
    if (!(await lstat(parent)).isDirectory())
      throw new Error(`Replace ${parent} with a regular directory.`);
  }
  const target = join(cwd, path);
  if ((await lstat(target).catch(() => undefined))?.isSymbolicLink()) {
    throw new Error(`Replace ${path} with a regular file.`);
  }
  await writeFile(target, source, { flag: replace ? "w" : "wx" });
}

export async function renderWorkflow(
  config: Config,
  pipelines: Iterable<Pipeline>,
  actionRef = ACTION_REF,
) {
  const events = new Set(
    [...pipelines].flatMap((pipeline) => pipeline.trigger.events),
  );
  const eventConfig = Object.fromEntries(
    ["issues", "pull_request"].flatMap((name) => {
      const types = [...events]
        .filter((event) => event.startsWith(`${name}.`))
        .map((event) => event.split(".")[1]);
      return types.length ? [[name, { types }]] : [];
    }),
  );
  const secrets = Object.keys(SECRET_INPUTS).filter((name) => {
    const entries = Object.entries(config.engines) as [
      keyof Config["engines"],
      { auth: "api_key" | "subscription" },
    ][];
    return entries.some(([id, engine]) =>
      requiredSecrets(id, engine.auth).includes(name),
    );
  });
  const variables: Record<string, string> = {
    version: VERSION,
    auto_events: events.size
      ? stringify(eventConfig).replace(/^./gm, "  $&")
      : "",
    trigger_prefix: config.trigger_prefix,
    job_timeout_minutes: String(config.limits.job_timeout_minutes),
    action_ref: publishedActionRef(actionRef),
    secret_inputs: secrets
      .map(
        (name) =>
          `          ${SECRET_INPUTS[name as keyof typeof SECRET_INPUTS]}: \${{ secrets.${name} }}`,
      )
      .join("\n"),
  };
  return (await template("workflow/repocrew.yml.hbs")).replace(
    /\{\{([a-z_]+)\}\}/g,
    (_, key: string) => variables[key] ?? "",
  );
}

export { WORKFLOW_PATH };
