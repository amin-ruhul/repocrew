import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect, test, vi } from "vitest";
import { decodeState } from "../packages/core/src/index.js";
import { makeMock, redact } from "../packages/engines/src/index.js";
import { runAction } from "../packages/action/src/run.js";
import type { Octokit } from "../packages/action/src/github.js";
import { init } from "../packages/cli/src/setup.js";
import { currentActionRef, diskReader } from "../packages/cli/src/files.js";
import { loadProject } from "../packages/core/src/index.js";

const fenced = (summary: string) =>
  "```json\n" + JSON.stringify({ summary }) + "\n```";
function git(cwd: string, ...args: string[]) {
  return execFileSync(
    "git",
    ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args],
    { cwd, encoding: "utf8" },
  ).trim();
}

function issueComments() {
  const comments = new Map<number, string>();
  const user = { type: "Bot", login: "github-actions[bot]" };
  const create = vi.fn(async ({ body }: { body: string }) => {
    const id = 12 + comments.size;
    comments.set(id, body);
    return { data: { id } };
  });
  const update = vi.fn(
    async ({ comment_id, body }: { comment_id: number; body: string }) => {
      comments.set(comment_id, body);
    },
  );
  return {
    create,
    update,
    comments,
    rest: {
      createComment: create,
      updateComment: update,
      getComment: async ({ comment_id }: { comment_id: number }) => ({
        data: { id: comment_id, body: comments.get(comment_id), user },
      }),
      listComments: async () => ({
        data: [...comments].map(([id, body]) => ({ id, body, user })),
      }),
    },
  };
}

test("a triage comment runs from the default-branch config and edits one sticky comment", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "repocrew-action-"));
  try {
    git(cwd, "init", "-b", "main");
    const dir = join(cwd, ".github/repocrew");
    await mkdir(join(dir, "agents"), { recursive: true });
    await mkdir(join(dir, "pipelines"));
    await writeFile(
      join(dir, "config.yml"),
      "version: 1\ndefault_engine: mock\nengines: {}\n",
    );
    await writeFile(
      join(dir, "agents/triage.md"),
      "---\nname: triage\ndescription: Triage the issue.\n---\n{{task}}",
    );
    await writeFile(
      join(dir, "pipelines/triage.yml"),
      `name: triage
description: Triage.
trigger: {contexts: [issue]}
workspace: readonly
steps:
  - {id: triage, agent: triage}
  - {id: reply, type: comment, template: "{{steps.triage.summary}}"}
`,
    );
    git(cwd, "add", ".github");
    git(cwd, "commit", "-m", "Setup");
    git(cwd, "update-ref", "refs/remotes/origin/main", "HEAD");
    await writeFile(join(dir, "config.yml"), "not the default-branch config");
    const { create, update, rest } = issueComments();
    const api = {
      rest: {
        repos: {
          get: async () => ({ data: { default_branch: "main" } }),
          getCollaboratorPermissionLevel: async () => ({
            data: { permission: "write" },
          }),
        },
        issues: {
          get: async () => ({
            data: { title: "A fixture issue", body: "Details", comments: 0 },
          }),
          ...rest,
        },
      },
    } as unknown as Octokit;
    const result = await runAction({
      api,
      repository: { owner: "example", repo: "test" },
      cwd,
      defaultBranch: "main",
      eventName: "issue_comment",
      payload: {
        action: "created",
        issue: { number: 3 },
        comment: {
          id: 4,
          body: "/crew triage",
          user: { login: "maintainer", type: "User" },
          author_association: "OWNER",
        },
      },
      dispatch: { actor: "", number: "", pipeline: "", instructions: "" },
      statusThrottleMs: 0,
      logUrl: "https://github.com/example/test/actions/runs/1",
      secretValues: {},
      temp: cwd,
      sanitize: redact(["fixture-secret"]),
      log: () => {},
      group: (_, run) => run(),
      mock: makeMock(
        JSON.stringify({
          triage: [
            { finalText: fenced("Classified as a bug. fixture-secret") },
          ],
        }),
      ),
    });
    expect(result.status).toBe("done");
    expect(create).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenLastCalledWith(
      expect.objectContaining({ body: "Classified as a bug. ***" }),
    );
    expect(update).toHaveBeenCalled();
    expect(decodeState(update.mock.lastCall?.[0].body ?? "")?.status).toBe(
      "done",
    );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test("init --yes --no-commit --no-secrets generates a valid setup", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "repocrew-cli-"));
  const originalPath = process.env.PATH;
  try {
    git(cwd, "init", "-b", "main");
    git(cwd, "remote", "add", "origin", "https://github.com/example/test.git");
    const bin = join(cwd, "bin");
    await mkdir(bin);
    await writeFile(
      join(bin, "gh"),
      `#!/bin/sh
    case "$1" in
      auth) exit 0 ;;
      repo) printf '%s\\n' '{"nameWithOwner":"example/test","defaultBranchRef":{"name":"main"}}' ;;
      *) exit 1 ;;
    esac
    `,
      { mode: 0o700 },
    );
    process.env.PATH = `${bin}:${originalPath}`;
    await init(cwd, {
      yes: true,
      commit: false,
      secrets: false,
      actionRef: "example/repocrew/packages/action@smoke",
    });
    expect(await currentActionRef(cwd)).toBe(
      "example/repocrew/packages/action@smoke",
    );
    const project = await loadProject(diskReader(cwd));
    expect(project.pipelines.has("triage")).toBe(true);
    expect(git(cwd, "status", "--short")).toContain("?? .github/");
  } finally {
    process.env.PATH = originalPath;
    await rm(cwd, { recursive: true, force: true });
  }
});

test("init refuses the unpublished placeholder action and writes nothing", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "repocrew-placeholder-"));
  const originalPath = process.env.PATH;
  try {
    git(cwd, "init", "-b", "main");
    git(cwd, "remote", "add", "origin", "https://github.com/example/test.git");
    const bin = join(cwd, "bin");
    await mkdir(bin);
    await writeFile(
      join(bin, "gh"),
      `#!/bin/sh
    case "$1" in
      auth) exit 0 ;;
      repo) printf '%s\\n' '{"nameWithOwner":"example/test","defaultBranchRef":{"name":"main"}}' ;;
      *) exit 1 ;;
    esac
    `,
      { mode: 0o700 },
    );
    process.env.PATH = `${bin}:${originalPath}`;
    await expect(
      init(cwd, {
        yes: true,
        commit: false,
        secrets: false,
        actionRef: "OWNER/repocrew/packages/action@v1",
      }),
    ).rejects.toThrow("--action-ref");
    expect(git(cwd, "status", "--short")).not.toContain(".github/");
    const { renderWorkflow } = await import("../packages/cli/src/files.js");
    const { parseConfig } = await import("../packages/core/src/index.js");
    await expect(
      renderWorkflow(
        parseConfig("version: 1\ndefault_engine: mock\nengines: {}\n"),
        [],
        "OWNER/repocrew/packages/action@v1",
      ),
    ).rejects.toThrow("not published yet");
  } finally {
    process.env.PATH = originalPath;
    await rm(cwd, { recursive: true, force: true });
  }
});

test("the fix pipeline pushes only a work branch and opens a draft PR linked to the issue", async () => {
  const root = await mkdtemp(join(tmpdir(), "repocrew-fix-"));
  try {
    const cwd = join(root, "repo");
    const origin = join(root, "remote");
    await mkdir(cwd);
    await mkdir(origin);
    git(cwd, "init", "-b", "main");
    git(origin, "init", "--bare", "-b", "main");
    const dir = join(cwd, ".github/repocrew");
    await mkdir(join(dir, "agents"), { recursive: true });
    await mkdir(join(dir, "pipelines"));
    await writeFile(
      join(dir, "config.yml"),
      "version: 1\ndefault_engine: mock\nengines: {}\n",
    );
    await writeFile(
      join(dir, "agents/coder.md"),
      "---\nname: coder\ndescription: Fix the issue.\ntools: edit\n---\n{{task}}",
    );
    await writeFile(
      join(dir, "pipelines/fix.yml"),
      `name: fix
description: Fix.
trigger: {contexts: [issue]}
workspace: branch
steps:
  - {id: code, agent: coder}
  - {id: publish, type: open_pr}
`,
    );
    await writeFile(join(cwd, "hello.txt"), "original");
    git(cwd, "add", ".");
    git(cwd, "commit", "-m", "Setup");
    const baseSha = git(cwd, "rev-parse", "HEAD");
    git(cwd, "remote", "add", "origin", origin);
    git(cwd, "push", "origin", "main");
    const { rest } = issueComments();
    const createPr = vi.fn(async () => ({
      data: { html_url: "https://github.com/example/test/pull/11", number: 11 },
    }));
    const api = {
      rest: {
        repos: {
          get: async () => ({ data: { default_branch: "main" } }),
          getCollaboratorPermissionLevel: async () => ({
            data: { permission: "write" },
          }),
          getBranch: async () => ({ data: { protected: false } }),
          getRulesForBranch: async () => ({ data: [] }),
        },
        issues: {
          get: async () => ({
            data: { title: "Fix hello", body: "", comments: 0 },
          }),
          ...rest,
          addLabels: vi.fn(),
        },
        pulls: { list: async () => ({ data: [] }), create: createPr },
      },
    } as unknown as Octokit;
    const result = await runAction({
      api,
      repository: { owner: "example", repo: "test" },
      cwd,
      defaultBranch: "main",
      eventName: "issue_comment",
      payload: {
        action: "created",
        issue: { number: 3 },
        comment: {
          id: 4,
          body: "/crew fix",
          user: { login: "maintainer", type: "User" },
          author_association: "OWNER",
        },
      },
      dispatch: { actor: "", number: "", pipeline: "", instructions: "" },
      statusThrottleMs: 0,
      logUrl: "https://github.com/example/test/actions/runs/1",
      secretValues: {},
      temp: join(root, "scratch"),
      sanitize: (text) => text,
      log: () => {},
      group: (_, run) => run(),
      remote: {
        async push(workspace, branch) {
          git(workspace, "push", "origin", `HEAD:refs/heads/${branch}`);
        },
      },
      mock: makeMock(
        JSON.stringify({
          coder: [
            {
              finalText: fenced("Changed the greeting"),
              edits: { "hello.txt": "changed" },
            },
          ],
        }),
      ),
    });
    expect(result.status).toBe("done");
    expect(git(origin, "rev-parse", "refs/heads/main")).toBe(baseSha);
    expect(
      git(origin, "show", `refs/heads/${result.state?.branch}:hello.txt`),
    ).toBe("changed");
    expect(createPr).toHaveBeenCalledWith(
      expect.objectContaining({
        draft: true,
        base: "main",
        body: expect.stringContaining("Closes #3"),
      }),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("separate comment events pause, resume, reject, and expire feature runs", async () => {
  const parent = await mkdtemp(join(tmpdir(), "repocrew-approval-"));
  const cwd = join(parent, "repo");
  const remote = join(parent, "remote");
  try {
    await mkdir(cwd);
    await mkdir(remote);
    git(cwd, "init", "-b", "main");
    git(remote, "init", "--bare", "-b", "main");
    const settings = join(cwd, ".github/repocrew");
    await mkdir(join(settings, "agents"), { recursive: true });
    await mkdir(join(settings, "pipelines"));
    await writeFile(
      join(settings, "config.yml"),
      "version: 1\ndefault_engine: mock\nengines: {}\n",
    );
    await writeFile(
      join(settings, "agents/feature.md"),
      "---\nname: feature\ndescription: Describe the feature.\n---\n{{task}}",
    );
    await writeFile(
      join(settings, "pipelines/feature.yml"),
      `name: feature
description: Plan and publish.
trigger: {contexts: [issue]}
workspace: branch
steps:
  - {id: plan, agent: feature}
  - {id: wait, type: approval, message: "Approve the plan."}
  - {id: publish, type: comment, template: "{{steps.plan.summary}} {{instructions}}"}
`,
    );
    git(cwd, "add", ".");
    git(cwd, "commit", "-m", "Setup");
    git(cwd, "remote", "add", "origin", remote);
    git(cwd, "push", "origin", "main");
    const { rest, comments } = issueComments();
    const allowed = vi.fn(async () => ({ data: { permission: "write" } }));
    const api = {
      rest: {
        repos: {
          get: async () => ({ data: { default_branch: "main" } }),
          getCollaboratorPermissionLevel: allowed,
          getBranch: async () => ({ data: { protected: false } }),
          getRulesForBranch: async () => ({ data: [] }),
        },
        issues: {
          ...rest,
          get: async () => ({
            data: { title: "Feature", comments: comments.size },
          }),
        },
      },
    } as unknown as Octokit;
    const dispatch = { actor: "", number: "", pipeline: "", instructions: "" };
    const event = (body: string) =>
      runAction({
        api,
        cwd,
        repository: { owner: "example", repo: "test" },
        defaultBranch: "main",
        eventName: "issue_comment",
        payload: {
          action: "created",
          issue: { number: 3 },
          comment: {
            id: 4,
            body,
            user: { login: "maintainer", type: "User" },
            author_association: "OWNER",
          },
        },
        dispatch,
        statusThrottleMs: 0,
        logUrl: "https://github.com/example/test/actions/runs/1",
        secretValues: {},
        temp: join(parent, "scratch"),
        sanitize: (text) => text,
        log: () => {},
        group: (_, run) => run(),
        remote: {
          async push(workspace, branch) {
            git(workspace, "push", "origin", `HEAD:refs/heads/${branch}`);
          },
        },
        mock: makeMock(
          JSON.stringify({ feature: [{ finalText: fenced("The plan") }] }),
        ),
      });
    const pause = await event("/crew feature keep the instructions");
    expect(pause.status).toBe("paused");
    expect(git(remote, "rev-parse", `refs/heads/${pause.state?.branch}`)).toBe(
      pause.state?.checkpointSha,
    );
    expect((await event("/crew feature")).status).toBe("skipped");
    const finished = await event("/crew approve");
    expect(finished.state).toMatchObject({
      status: "done",
      runId: pause.state?.runId,
    });
    expect([...comments.values()].join("\n")).toContain(
      "keep the instructions",
    );
    await event("/crew feature");
    expect((await event("/crew reject needs more detail")).status).toBe(
      "rejected",
    );
    await event("/crew feature");
    expect((await event("/crew stop")).status).toBe("stopped");
    const next = await event("/crew feature");
    const sticky = [...comments].find(
      ([, body]) => decodeState(body)?.runId === next.state?.runId,
    )!;
    const before = Buffer.from(JSON.stringify(next.state)).toString(
      "base64url",
    );
    const old = Buffer.from(
      JSON.stringify({ ...next.state, updatedAt: "2000-01-01T00:00:00.000Z" }),
    ).toString("base64url");
    comments.set(sticky[0], sticky[1].replace(before, old));
    expect((await event("/crew approve")).status).toBe("skipped");
    await event("/crew status");
    expect([...comments.values()].at(-1)).toContain("expired");
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}, 30000);

test("peer review keeps engine credentials separate and posts one merged review", async () => {
  const parent = await mkdtemp(join(tmpdir(), "repocrew-peer-"));
  const cwd = join(parent, "repo");
  try {
    const { cp, readFile } = await import("node:fs/promises");
    await mkdir(cwd);
    git(cwd, "init", "-b", "main");
    const settings = join(cwd, ".github/repocrew");
    await mkdir(join(settings, "agents"), { recursive: true });
    await mkdir(join(settings, "pipelines"));
    await writeFile(
      join(settings, "config.yml"),
      "version: 1\ndefault_engine: claude\nengines: {claude: {auth: subscription}, codex: {auth: api_key}}",
    );
    await cp(
      "templates/pipelines/peer-review.yml",
      join(settings, "pipelines/peer-review.yml"),
    );
    for (const name of ["reviewer-a", "reviewer-b", "judge"]) {
      const source = await readFile(`templates/agents/${name}.md`, "utf8");
      await writeFile(
        join(settings, `agents/${name}.md`),
        name === "reviewer-b"
          ? source.replace("tools:", "engine: codex\ntools:")
          : source,
      );
    }
    await writeFile(join(cwd, "code.js"), "console.log('base');\n");
    git(cwd, "add", ".");
    git(cwd, "commit", "-m", "Setup");
    git(cwd, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(cwd, "switch", "-c", "feature");
    await writeFile(join(cwd, "code.js"), "console.log('head');\n");
    git(cwd, "add", ".");
    git(cwd, "commit", "-m", "Change");
    const head = git(cwd, "rev-parse", "HEAD");
    const { rest, comments } = issueComments();
    const createReview = vi.fn();
    const patch = "@@ -1 +1 @@\n-old\n+new";
    let fork = false;
    const api = {
      rest: {
        repos: {
          get: async () => ({ data: { default_branch: "main" } }),
          getCollaboratorPermissionLevel: async () => ({
            data: { permission: "write" },
          }),
        },
        issues: {
          ...rest,
          get: async () => ({
            data: {
              title: "Change",
              comments: comments.size,
              pull_request: {},
            },
          }),
        },
        pulls: {
          get: async ({ mediaType }: { mediaType?: { format: string } }) => ({
            data: mediaType
              ? patch
              : {
                  title: "Change",
                  body: "Please review",
                  head: {
                    ref: "feature",
                    sha: head,
                    repo: {
                      full_name: fork ? "other/test" : "example/test",
                      fork,
                    },
                  },
                },
          }),
          listFiles: async () => ({ data: [{ filename: "code.js", patch }] }),
          createReview,
        },
      },
    } as unknown as Octokit;
    const review = (summary: string) => ({
      finalText:
        "```json\n" +
        JSON.stringify({
          summary,
          verdict: "changes_requested",
          comments: [
            { path: "code.js", line: 1, body: "Inline finding" },
            { path: "missing.js", line: 3, body: "Outside finding" },
          ],
        }) +
        "\n```",
      exitCode: 0,
    });
    const { claude, codex } = await import("../packages/engines/src/index.js");
    const engineA = vi.fn(async (run: Parameters<typeof claude.run>[0]) => {
      expect(Object.keys(run.env)).toEqual(["CLAUDE_CODE_OAUTH_TOKEN"]);
      if (run.name === "judge") {
        expect(run.prompt).toContain("Claude assessment");
        expect(run.prompt).toContain("Codex assessment");
      }
      expect(await readFile(join(run.cwd, "code.js"), "utf8")).toContain(
        "head",
      );
      return review(
        run.name === "judge" ? "Merged assessment" : "Claude assessment",
      );
    });
    const engineB = vi.fn(async (run: Parameters<typeof codex.run>[0]) => {
      expect(Object.keys(run.env)).toEqual(["OPENAI_API_KEY"]);
      expect(run.prompt).not.toContain("Claude assessment");
      return review("Codex assessment");
    });
    const run = (secretValues: Record<string, string>) =>
      runAction({
        api,
        cwd,
        repository: { owner: "example", repo: "test" },
        defaultBranch: "main",
        eventName: "issue_comment",
        payload: {
          action: "created",
          issue: { number: 3, pull_request: {} },
          comment: {
            id: 4,
            body: "/crew peer-review",
            user: { login: "maintainer", type: "User" },
            author_association: "OWNER",
          },
        },
        dispatch: { actor: "", number: "", pipeline: "", instructions: "" },
        statusThrottleMs: 0,
        logUrl: "https://github.com/example/test/actions/runs/1",
        secretValues,
        temp: join(parent, "scratch"),
        sanitize: redact(Object.values(secretValues)),
        log: () => {},
        group: (_, work) => work(),
        engines: [
          { ...claude, install: async () => {}, run: engineA },
          { ...codex, install: async () => {}, run: engineB },
        ],
      });
    expect(
      (await run({ CLAUDE_CODE_OAUTH_TOKEN: "fixture-claude" })).status,
    ).toBe("failed");
    expect([...comments.values()].at(-1)).toContain("npx repocrew login codex");
    expect(engineA).not.toHaveBeenCalled();
    expect(
      (
        await run({
          CLAUDE_CODE_OAUTH_TOKEN: "fixture-claude",
          OPENAI_API_KEY: "fixture-codex",
        })
      ).status,
    ).toBe("done");
    expect(createReview).toHaveBeenCalledTimes(1);
    expect(createReview).toHaveBeenCalledWith(
      expect.objectContaining({
        event: "REQUEST_CHANGES",
        body: expect.stringContaining("Outside finding"),
        comments: [
          { path: "code.js", line: 1, body: "Inline finding", side: "RIGHT" },
        ],
      }),
    );
    fork = true;
    expect(
      (
        await run({
          CLAUDE_CODE_OAUTH_TOKEN: "fixture-claude",
          OPENAI_API_KEY: "fixture-codex",
        })
      ).status,
    ).toBe("skipped");
    expect(createReview).toHaveBeenCalledTimes(1);
  } finally {
    await rm(parent, { recursive: true, force: true });
  }
}, 30000);
