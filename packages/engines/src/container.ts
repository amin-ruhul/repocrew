import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { finished } from "node:stream/promises";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { execa } from "execa";
import type { EngineId } from "@repocrew/core";
import { redact } from "./secrets.js";
import type { EngineContext, RunOptions } from "./types.js";

const imageTag = (id: EngineId) => `repocrew-${id}:v1`;
const hostEnv = {
  PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
  HOME: process.env.HOME ?? "/tmp",
  LANG: "C.UTF-8",
};

export async function installContainer(
  id: EngineId,
  instructions: string,
  context: EngineContext,
) {
  const settings = {
    env: hostEnv,
    extendEnv: false,
    timeout: 5 * 60000,
    reject: false,
  } as const;
  const image = await execa(
    "docker",
    ["image", "inspect", imageTag(id)],
    settings,
  );
  if (image.exitCode === 0) return;
  const result = await execa("docker", ["build", "--tag", imageTag(id), "-"], {
    ...settings,
    input: [
      "FROM node:24-bookworm-slim",
      "RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates git curl ripgrep && rm -rf /var/lib/apt/lists/*",
      "RUN if command -v corepack >/dev/null; then corepack enable; fi",
      instructions,
    ].join("\n"),
  });
  if (result.exitCode !== 0) {
    context.log(result.stderr);
    throw new Error(
      `Install Docker and check the Docker build logs for ${id}.`,
    );
  }
}

export async function runContainer(
  id: EngineId,
  args: string[],
  options: RunOptions,
  context: EngineContext,
  containerEnv: Record<string, string> = {},
  policy?: string,
  mounts: string[] = [],
) {
  const name = `repocrew-${randomUUID()}`;
  const sanitize = redact(Object.values(options.env));
  const secretNames = Object.keys(options.env);
  if (
    secretNames.some((key) => !/^[A-Z][A-Z_0-9]*$/.test(key)) ||
    Object.values(options.env).some((secret) => /[\r\n]/.test(secret))
  )
    throw new Error("Use a single-line engine credential.");
  await mkdir(context.temp, { recursive: true });
  const rawLogPath = join(context.temp, `${name}.log`);
  const logFile = createWriteStream(rawLogPath, { mode: 0o600 });
  const logDone = finished(logFile);
  void logDone.catch(() => {});
  const argsForDocker = [
    "run",
    "--rm",
    "--log-driver=none",
    "--init",
    "--name",
    name,
    "--interactive",
    "--user",
    `${globalThis.process.getuid?.() ?? 1000}:${globalThis.process.getgid?.() ?? 1000}`,
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--pids-limit=256",
    "--read-only",
    "--tmpfs",
    "/tmp:rw,nosuid,nodev,mode=1777",
    "--tmpfs",
    "/engine:rw,nosuid,nodev,mode=1777",
    "--mount",
    `type=bind,source=${options.cwd},target=/workspace${options.tools === "read_only" ? ",readonly" : ""}`,
    ...(policy
      ? ["--mount", `type=bind,source=${policy},target=/policy,readonly`]
      : []),
    ...mounts.flatMap((mount) => ["--mount", mount]),
    "--workdir",
    "/workspace",
    "--env",
    "CI=true",
    "--env",
    "HOME=/engine",
    "--env",
    "LANG=C.UTF-8",
    "--env",
    "SHELL=/bin/bash",
    // Corepack otherwise waits for a yes/no answer before downloading pnpm or Yarn.
    "--env",
    "COREPACK_ENABLE_DOWNLOAD_PROMPT=0",
    ...Object.entries(containerEnv).flatMap(([key, value]) => [
      "--env",
      `${key}=${value}`,
    ]),
    imageTag(id),
    "/bin/sh",
    "-ec",
    'for key in $1; do IFS= read -r value; export "$key=$value"; done; unset value key; shift; exec "$@"',
    "repocrew",
    secretNames.join(" "),
    ...args,
  ];
  const process = execa("docker", argsForDocker, {
    env: hostEnv,
    extendEnv: false,
    input: [...Object.values(options.env), options.prompt].join("\n"),
    timeout: options.timeoutMs,
    maxBuffer: 4 * 1024 * 1024,
    reject: false,
  });
  for (const stream of [process.stdout, process.stderr]) {
    if (stream) {
      const lines = createInterface({ input: stream });
      lines.on("line", (line) => {
        const masked = sanitize(line);
        logFile.write(masked + "\n");
        context.log(masked);
      });
      // Process errors are reported using a fixed message below.
      lines.on("error", () => {});
    }
  }
  let result;
  try {
    result = await process;
  } finally {
    logFile.end();
    await execa("docker", ["rm", "-f", name], {
      env: hostEnv,
      extendEnv: false,
      timeout: 10000,
      reject: false,
    });
  }
  await logDone;
  const stdout = sanitize(result.stdout);
  if (result.timedOut)
    throw new Error(
      `The agent timed out after ${options.timeoutMs / 60000} min. Increase its timeout_minutes or simplify the task.`,
    );
  return { stdout, exitCode: result.exitCode ?? 1, rawLogPath };
}
