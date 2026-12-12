import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { Config, RunState } from "@repocrew/core";
import { git } from "./git.js";
import { currentDefaultBranch, errorStatus } from "./github.js";
import type { Octokit, Repository } from "./github.js";

export interface Remote {
  push(cwd: string, branch: string): Promise<void>;
  fetchPull?(cwd: string, number: number): Promise<void>;
}
// @actions/github bundles an Octokit build that does not expose
// repos.getRulesForBranch. Ask for the same REST route directly.
async function branchRules(
  api: Octokit,
  request: Repository & { branch: string },
) {
  const listed = (
    api.rest.repos as {
      getRulesForBranch?: (args: Repository & { branch: string }) => Promise<{
        data: unknown;
      }>;
    }
  ).getRulesForBranch;
  try {
    const data = listed
      ? (await listed(request)).data
      : (
          await api.request(
            "GET /repos/{owner}/{repo}/rules/branches/{branch}",
            request,
          )
        ).data;
    return z.array(z.unknown()).parse(data);
  } catch (error) {
    if (errorStatus(error) !== 404) throw error;
    return [];
  }
}

export function basicAuth(token: string) {
  return Buffer.from(`x-access-token:${token}`).toString("base64");
}

export function githubRemote(
  server: string,
  repository: Repository,
  token: string,
): Remote {
  const base = z.url({ protocol: /^https$/ }).parse(server);
  const url = new URL(`/${repository.owner}/${repository.repo}.git`, base);
  if (url.username || url.password)
    throw new Error("Use a GitHub server URL without credentials.");
  const auth = {
    GIT_CONFIG_COUNT: "2",
    GIT_CONFIG_KEY_0: "credential.helper",
    GIT_CONFIG_VALUE_0: "",
    GIT_CONFIG_KEY_1: `http.${url.origin}/.extraheader`,
    GIT_CONFIG_VALUE_1: `AUTHORIZATION: basic ${basicAuth(token)}`,
  };
  return {
    async push(cwd, branch) {
      await git(
        cwd,
        ["push", "--", url.href, `HEAD:refs/heads/${branch}`],
        auth,
      );
    },
    async fetchPull(cwd, number) {
      await git(
        cwd,
        ["fetch", "--no-tags", "--", url.href, `refs/pull/${number}/head`],
        auth,
      );
    },
  };
}

export async function withGitWorkspace<T>(
  cwd: string,
  temp: string,
  sha: string,
  run: (path: string) => Promise<T>,
) {
  await mkdir(temp, { recursive: true });
  const scratch = await mkdtemp(join(temp, "checkout-"));
  const path = join(scratch, "tree");
  try {
    await git(cwd, ["worktree", "add", "--detach", path, sha]);
    return await run(path);
  } finally {
    try {
      await git(cwd, ["worktree", "remove", "--force", path]);
    } catch {
      // A failed worktree add may leave only the scratch directory.
    }
    await rm(scratch, { recursive: true, force: true });
  }
}

export function branchOperations(args: {
  api: Octokit;
  repository: Repository;
  cwd: string;
  remote?: Remote;
  base: string;
  state: RunState;
  config: Config;
  defaultBranch: string;
  linkedIssue: boolean;
  hasApp: boolean;
  issueTitle: string;
}) {
  const { api, repository, cwd, remote, base, config, state, defaultBranch } =
    args;
  const branch = state.branch;
  async function push() {
    if (
      !branch ||
      !remote ||
      branch === defaultBranch ||
      branch === base ||
      !branch.startsWith(config.git.branch_prefix)
    ) {
      throw new Error(
        "Use a RepoCrew work branch distinct from the default and target branches.",
      );
    }
    if (branch === (await currentDefaultBranch(api, repository)))
      throw new Error(
        "The work branch became the default branch. Start a new run.",
      );
    await git(cwd, ["check-ref-format", `refs/heads/${branch}`]);
    const request = { ...repository, branch };
    try {
      if ((await api.rest.repos.getBranch(request)).data.protected)
        throw new Error("Choose an unprotected RepoCrew branch prefix.");
    } catch (error) {
      if (errorStatus(error) !== 404) throw error;
    }
    if ((await branchRules(api, request)).length)
      throw new Error(
        "Choose a RepoCrew branch prefix without branch protection rules.",
      );
    await remote.push(cwd, branch);
  }
  return {
    push,
    async commit(id: string, summary: string) {
      await git(cwd, ["add", "-A"]);
      const changes = await git(cwd, ["diff", "--cached", "--name-only"]);
      if (!changes.stdout) return;
      const title = (summary.split(/\r?\n/, 1)[0] || "Update files")
        .replace(/\s/g, " ")
        .slice(0, 100);
      await git(cwd, [
        "-c",
        `user.name=${config.git.commit_author_name}`,
        "-c",
        `user.email=${config.git.commit_author_email}`,
        "-c",
        "commit.gpgSign=false",
        "commit",
        "-m",
        `repocrew(${id}): ${title}`,
      ]);
      await push();
    },
    async changes() {
      if (!branch) return "";
      const diff = await git(cwd, [
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        state.baseSha,
        "HEAD",
        "--",
        ".",
        ":(exclude,glob)**/.env*",
        ":(exclude,glob).github/workflows/**",
        ":(exclude,glob).github/repocrew/**",
      ]);
      return clipDiff(diff.stdout);
    },
    async openPr(input: { title?: string; body?: string }) {
      if (
        !branch ||
        (await git(cwd, ["rev-parse", "HEAD"])).stdout === state.baseSha
      )
        return undefined;
      if (
        !(await git(cwd, ["diff", "--name-only", state.baseSha, "HEAD"])).stdout
      )
        return undefined;
      await push();
      const title = (input.title?.trim() || `RepoCrew: ${args.issueTitle}`)
        .replace(/\s+/g, " ")
        .slice(0, 240);
      const verdict = Object.values(state.steps).some(
        (step) => step.status === "warning",
      );
      const summary = Object.entries(state.steps)
        .filter(([, step]) => step.summary)
        .map(([id, step]) => `- **${id}** — ${step.summary}`)
        .join("\n")
        .slice(0, 36000);
      const body = [
        (input.body ?? `## RepoCrew · ${state.pipeline}\n\n${summary}`).slice(
          0,
          48000,
        ),
        verdict
          ? "The review limit was reached. The reviewer still requested changes. Review the notes before merging."
          : "",
        args.linkedIssue && config.pull_request.link_issue
          ? `Closes #${state.context.number}`
          : "",
        args.hasApp
          ? ""
          : "CI may not run automatically on this PR. Push an empty commit or close and reopen the PR to trigger it.",
      ]
        .filter(Boolean)
        .join("\n\n");
      const existing = (
        await api.rest.pulls.list({
          ...repository,
          head: `${repository.owner}:${branch}`,
          base,
          state: "open",
          per_page: 1,
        })
      ).data[0];
      const result = existing
        ? await api.rest.pulls.update({
            ...repository,
            pull_number: existing.number,
            title,
            body,
          })
        : await api.rest.pulls.create({
            ...repository,
            title,
            body,
            head: branch,
            base,
            draft: config.pull_request.draft,
          });
      state.prUrl = z.url({ protocol: /^https$/ }).parse(result.data.html_url);
      if (config.pull_request.labels.length) {
        await api.rest.issues.addLabels({
          ...repository,
          issue_number: result.data.number,
          labels: config.pull_request.labels,
        });
      }
      return state.prUrl;
    },
  };
}

export function clipDiff(diff: string) {
  const data = Buffer.from(diff);
  return data.length > 200000
    ? data.subarray(0, 200000).toString("utf8") +
        "\n[Diff truncated at 200 KB.]"
    : diff;
}
