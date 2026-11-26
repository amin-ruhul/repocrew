import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execa } from "execa";
import { z } from "zod";
import { gh, ghApi } from "./repository.js";
import type { Repository } from "./repository.js";

const setupBranch = "repocrew/setup";

async function git(cwd: string, args: string[]) {
  return (
    await execa(
      "git",
      [
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "credential.helper=",
        "-c",
        "credential.helper=!gh auth git-credential",
        ...args,
      ],
      { cwd, timeout: 90000, env: { GIT_TERMINAL_PROMPT: "0" } },
    )
  ).stdout;
}

export async function prepareSetup(repo: Repository) {
  if (repo.defaultBranch === setupBranch)
    throw new Error(
      "Use --no-commit because the setup branch is already the default branch.",
    );
  const remote = `https://github.com/${repo.name}.git`;
  const ref = `refs/heads/${setupBranch}`;
  if (await git(repo.root, ["ls-remote", "--heads", remote, ref])) {
    throw new Error(
      "The repocrew/setup branch already exists. Review its setup PR, or use --no-commit.",
    );
  }
  const rules = await ghApi(
    repo,
    "rules/branches/repocrew%2Fsetup",
    z.array(z.unknown()),
  );
  if (rules.length)
    throw new Error(
      "The setup branch is protected. Use --no-commit and open a setup PR from an allowed branch.",
    );
  await git(repo.root, [
    "fetch",
    "--no-tags",
    "--",
    remote,
    `refs/heads/${repo.defaultBranch}`,
  ]);
  const base = await git(repo.root, ["rev-parse", "FETCH_HEAD"]);
  const scratch = await mkdtemp(join(tmpdir(), "repocrew-setup-"));
  const cwd = join(scratch, "tree");
  try {
    await git(repo.root, ["worktree", "add", "--detach", cwd, base]);
  } catch (error) {
    await rm(scratch, { recursive: true, force: true });
    throw error;
  }
  return {
    cwd,
    async cleanup() {
      try {
        await git(repo.root, ["worktree", "remove", "--force", cwd]);
      } finally {
        await rm(scratch, { recursive: true, force: true });
      }
    },
    async publish(prefix: string) {
      await git(cwd, [
        "add",
        "--",
        ".github/repocrew",
        ".github/workflows/repocrew.yml",
      ]);
      await git(cwd, ["commit", "-m", "Add RepoCrew"]);
      await git(cwd, [
        "push",
        `--force-with-lease=${ref}:`,
        "--",
        remote,
        `HEAD:${ref}`,
      ]);
      const pr = await gh(repo.root, [
        "pr",
        "create",
        "--repo",
        repo.name,
        "--base",
        repo.defaultBranch,
        "--head",
        setupBranch,
        "--title",
        "Add RepoCrew",
        "--body",
        `This adds RepoCrew workflows, agents, and pipelines. Merge this PR, then comment \`${prefix} help\` on an issue.`,
      ]);
      console.log(pr);
    },
  };
}
