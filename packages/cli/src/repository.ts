import { execa } from "execa";
import { z } from "zod";

export async function gitRoot(cwd: string) {
  try {
    return (await execa("git", ["rev-parse", "--show-toplevel"], { cwd }))
      .stdout;
  } catch {
    throw new Error(
      "Run this command in a Git repository. Clone one first with gh repo clone.",
    );
  }
}

export async function repository(cwd: string) {
  const root = await gitRoot(cwd);
  const remotes = await execa("git", ["remote", "-v"], { cwd: root });
  if (
    !remotes.stdout
      .split("\n")
      .some((line) =>
        /^[^\s]+\s+(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)[^\s]+/.test(
          line,
        ),
      )
  ) {
    throw new Error(
      "Add a GitHub remote with git remote add origin https://github.com/OWNER/REPO.git.",
    );
  }
  let auth;
  try {
    auth = await execa("gh", ["auth", "status", "--hostname", "github.com"], {
      cwd: root,
      reject: false,
    });
  } catch {
    throw new Error(
      "Install GitHub CLI from https://cli.github.com and run gh auth login -h github.com.",
    );
  }
  if (auth.exitCode !== 0)
    throw new Error(
      "Sign in with gh auth login -h github.com, then try again.",
    );
  const result = await execa(
    "gh",
    ["repo", "view", "--json", "nameWithOwner,defaultBranchRef"],
    { cwd: root },
  );
  const info = z
    .object({
      nameWithOwner: z.string().regex(/^[\w.-]+\/[\w.-]+$/),
      defaultBranchRef: z.object({ name: z.string().min(1) }),
    })
    .parse(JSON.parse(result.stdout));
  return {
    root,
    name: info.nameWithOwner,
    defaultBranch: info.defaultBranchRef.name,
  };
}

export type Repository = Awaited<ReturnType<typeof repository>>;

export async function gh(cwd: string, args: string[]) {
  return (await execa("gh", args, { cwd, timeout: 90000 })).stdout;
}

export async function ghApi<T>(
  repo: Repository,
  path: string,
  schema: z.ZodType<T>,
  extra: string[] = [],
) {
  const output = await gh(repo.root, [
    "api",
    `repos/${repo.name}/${path}`,
    ...extra,
  ]);
  return schema.parse(JSON.parse(output));
}

export const getWorkflowPermissions = (repo: Repository) =>
  ghApi(
    repo,
    "actions/permissions/workflow",
    z.object({
      default_workflow_permissions: z.enum(["read", "write"]),
      can_approve_pull_request_reviews: z.boolean(),
    }),
  );
