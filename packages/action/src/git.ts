import { execa } from "execa";
import type { FileReader } from "@repocrew/core";

export function git(
  cwd: string,
  args: string[],
  env: Record<string, string> = {},
) {
  return execa(
    "git",
    ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", ...args],
    {
      cwd,
      env: { ...env, GIT_TERMINAL_PROMPT: "0" },
      timeout: 90000,
    },
  );
}

export function gitReader(cwd: string, sha: string): FileReader {
  return {
    async read(path) {
      const entry = await git(cwd, ["ls-tree", sha, "--", path]);
      if (!/^100(?:644|755) blob /.test(entry.stdout))
        throw new Error("Add a regular file on the default branch.");
      return (await git(cwd, ["show", `${sha}:${path}`])).stdout;
    },
    async list(path) {
      const result = await git(cwd, [
        "ls-tree",
        "-z",
        "--name-only",
        `${sha}:${path}`,
      ]);
      return result.stdout.split("\0").filter(Boolean);
    },
  };
}

export async function defaultSha(cwd: string, branch: string) {
  if (!branch || branch.startsWith("-"))
    throw new Error("Set a valid repository default branch.");
  return (
    await git(cwd, [
      "rev-parse",
      "--verify",
      `refs/remotes/origin/${branch}^{commit}`,
    ])
  ).stdout;
}
