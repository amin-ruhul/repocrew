import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RunOptions } from "./types.js";

// This function is also included verbatim in the policy file mounted in the engine container.
export function allowsCommand(
  command: string,
  tools: string,
  allowedCommands: string[],
) {
  const text = command.trim();
  if (!/^[a-zA-Z0-9_./:@+=,-]+(?:[ \t]+[a-zA-Z0-9_./:@+=,-]+)*$/.test(text))
    return false;
  const [binary, ...args] = text.split(/[ \t]+/);
  if (!binary || !/^[a-zA-Z0-9_-]+$/.test(binary)) return false;
  if (
    args.some(
      (arg) =>
        /(?:^|[=/])(?:\.\.|\.env[^/]*|\.git|proc|engine)(?:\/|$)/i.test(arg) ||
        /^(?:[^=]+=)?\/(?!workspace(?:\/|$))/.test(arg),
    )
  )
    return false;
  if (
    [
      "gh",
      "curl",
      "wget",
      "env",
      "printenv",
      "sh",
      "bash",
      "zsh",
      "sudo",
    ].includes(binary)
  )
    return false;
  if (binary === "git") return false;
  if (
    tools === "edit_and_run" &&
    allowedCommands.some(
      (prefix) => text === prefix || text.startsWith(prefix + " "),
    )
  )
    return true;
  switch (binary) {
    case "pwd":
      return args.length === 0;
    case "ls":
      return args.every(
        (value) => !value.startsWith("-") || /^-[laAhF1]+$/.test(value),
      );
    case "cat":
      return args.every((value) => !value.startsWith("-") || value === "-n");
    case "head":
    case "tail":
      return args.every(
        (value) => !value.startsWith("-") || /^-(?:n|[0-9]+)$/.test(value),
      );
    case "rg":
      return args.every(
        (value) =>
          !value.startsWith("-") ||
          /^-[nifFlSuwvHco]+$/.test(value) ||
          ["--files", "--line-number", "--hidden", "--no-heading"].includes(
            value,
          ),
      );
    default:
      return false;
  }
}

const policyCode = (
  options: RunOptions,
) => `const { readFileSync } = require("node:fs");
const tools = ${JSON.stringify(options.tools)};
const allowedCommands = ${JSON.stringify(options.allowedCommands)};
const allowsCommand = ${allowsCommand.toString()};
try {
  const event = JSON.parse(readFileSync(0, "utf8"));
  const provider = process.argv[2];
  const command = provider === "cursor" ? event.command : event.tool_input?.command;
  const cwd = event.cwd ?? event.tool_input?.workdir ?? "/workspace";
  const validCwd = cwd === "/workspace" || (cwd.startsWith("/workspace/") && !cwd.split("/").includes(".."));
  if (provider === "codex" && event.tool_name === "apply_patch") {
    const protectedPath = /(?:^|\\/)(?:\\.git(?:\\/|$)|\\.env|\\.github\\/(?:workflows|repocrew)(?:\\/|$)|\\.cursor|\\.codex|\\.claude)/i;
    const paths = String(command).split("\\n").filter((line) => /^\\*\\*\\* (?:Update File|Add File|Delete File|Move to): /.test(line));
    if (tools === "read_only" || !validCwd || paths.length === 0 || paths.some((line) => {
      const path = line.slice(line.indexOf(": ") + 2);
      return path.startsWith("/") || path.split("/").includes("..") || protectedPath.test(path);
    })) throw new Error("File edits are disabled for this path or preset.");
  } else if (typeof command !== "string" || !validCwd || !allowsCommand(command, tools, allowedCommands)) {
    throw new Error("Use the configured command prefixes or the available file tools.");
  }
  if (provider === "cursor") process.stdout.write('{"permission":"allow"}');
} catch (error) {
  if (process.argv[2] === "cursor") process.stdout.write(JSON.stringify({ permission: "deny", agent_message: error.message }));
  else { process.stderr.write(error.message); process.exitCode = 2; }
}
`;

export async function withPolicy<T>(
  options: RunOptions,
  temp: string,
  files: Record<string, string>,
  run: (dir: string) => Promise<T>,
) {
  await mkdir(temp, { recursive: true });
  const dir = await mkdtemp(join(temp, "policy-"));
  try {
    await Promise.all(
      Object.entries({ ...files, "guard.cjs": policyCode(options) }).map(
        ([name, body]) => writeFile(join(dir, name), body),
      ),
    );
    return await run(dir);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
}
