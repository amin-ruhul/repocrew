import { describe, expect, test } from "vitest";
import {
  agentPrompt,
  decodeState,
  encodeState,
  execute,
  extractResult,
  loadProject,
  parseAgent,
  parseCommand,
  parseConfig,
  parsePipeline,
  renderStatus,
  renderTemplate,
  STATUS_MARKER,
  untrusted,
  validatePipeline,
  validateTemplate,
} from "../packages/core/src/index.js";
import type {
  Effects,
  PromptContext,
  RunState,
} from "../packages/core/src/index.js";

const root = ".github/repocrew";
const configSource = "version: 1\ndefault_engine: mock\nengines: {}\n";
const agentSource =
  "---\nname: triage\ndescription: Assess the issue.\n---\n{{task}}";
const pipelineSource = `
name: triage
description: Triage the issue.
trigger: {contexts: [issue]}
workspace: readonly
steps:
  - id: assess
    agent: triage
  - id: reply
    type: comment
    template: '{{steps.assess.summary}}'
`;
const now = "2026-11-25T00:00:00.000Z";
const state = (): RunState => ({
  runId: "cafe12",
  pipeline: "triage",
  context: { kind: "issue", number: 1 },
  baseSha: "1".repeat(40),
  stepIndex: 0,
  rounds: {},
  steps: {},
  status: "running",
  updatedAt: now,
});
const context: PromptContext = {
  task: "A small bug",
  instructions: "",
  context: state().context,
  repo: { full_name: "test/repo", default_branch: "main" },
  steps: {},
};
export const block = (value: object) =>
  "```json\n" + JSON.stringify(value) + "\n```";

describe("commands", () => {
  test("reads the first line and ignores the bot marker", () => {
    expect(parseCommand("/CrEw TRIAGE check docs\nmore")).toEqual({
      type: "start",
      pipeline: "triage",
      instructions: "check docs",
    });
    expect(parseCommand("/crew1 triage")).toBeUndefined();
    expect(parseCommand("text\n/crew triage")).toBeUndefined();
    expect(parseCommand(`/crew triage\n${STATUS_MARKER}`)).toBeUndefined();
    expect(parseCommand("/agents")).toBeUndefined();
    expect(parseCommand("/agents", "/agents")).toEqual({ type: "help" });
    expect(parseCommand("/crew reject needs work")).toEqual({
      type: "reject",
      reason: "needs work",
    });
    for (const type of ["help", "approve", "stop", "status"])
      expect(parseCommand(`/crew ${type}`)).toEqual({ type });
  });
});

describe("configuration", () => {
  const files = new Map([
    [`${root}/config.yml`, configSource],
    [`${root}/agents/triage.md`, agentSource],
    [`${root}/pipelines/triage.yml`, pipelineSource],
  ]);
  const reader = (entries = files) => ({
    async read(path: string) {
      if (!entries.has(path)) throw new Error("Missing file.");
      return entries.get(path)!;
    },
    async list(path: string) {
      return [...entries.keys()]
        .filter((name) => name.startsWith(path + "/"))
        .map((name) => name.slice(path.length + 1));
    },
  });
  test("uses the same loader and schemas for local and CI", async () => {
    const data = await loadProject(reader());
    expect(data.config.limits.max_review_rounds).toBe(3);
    expect(data.agents.get("triage")?.tools).toBe("read_only");
    expect(data.pipelines.get("triage")?.steps[0]?.type).toBe("agent");
  });
  test("locates malformed settings", () => {
    expect(() => parseConfig(configSource.replace("mock", "claude"))).toThrow(
      /line 2.*Configure/,
    );
    expect(() => parseConfig("version: [")).toThrow(/line 1/);
    expect(() =>
      parseAgent(agentSource.replace("description:", "descripton:")),
    ).toThrow(/description/);
    expect(() => parseAgent("---js\n{}\n---\nhello")).toThrow(/YAML/);
    expect(() => parseAgent(agentSource.replace("{{task}}", ""))).toThrow(
      /prompt/,
    );
    expect(() =>
      parseAgent(
        agentSource.replace(
          "description:",
          "allowed_commands: [npm test]\ndescription:",
        ),
      ),
    ).toThrow(/edit_and_run/);
  });
  test("reports cross-file errors", async () => {
    const issues = new Map(files);
    issues.delete(`${root}/agents/triage.md`);
    issues.set(`${root}/agents/triage2.md`, agentSource);
    issues.set(`${root}/agents/Bad.md`, agentSource);
    await expect(loadProject(reader(issues))).rejects.toThrow(
      /missing agent triage/,
    );
    const data = await loadProject(reader());
    const validate = (source: string) =>
      validatePipeline(parsePipeline(source), data.agents, data.config);
    expect(() =>
      validate(pipelineSource.replace("id: reply", "id: assess")),
    ).toThrow(/more than once/);
    expect(() =>
      validate(pipelineSource.replace("{{steps.assess", "{{steps.missing")),
    ).toThrow(/Unknown template/);
    expect(() =>
      validate(
        pipelineSource.replace(
          "contexts: [issue]",
          "contexts: [issue], events: [pull_request.opened]",
        ),
      ),
    ).toThrow(/pull_request context/);
  });
});

test("renders nested conditions without interpreting user text as a template", () => {
  expect(
    renderTemplate(
      "{{#if task}}{{task}} {{#if issue.body}}unexpected{{/if}}{{/if}}#{{context.number}}",
      context,
    ),
  ).toBe("A small bug #1");
  for (const source of [
    "{{#if task}}",
    "{{/if}}",
    "{{task",
    "{{repo.__proto__}}",
  ]) {
    expect(() => validateTemplate(source)).toThrow();
  }
  expect(untrusted("issue #1 title", "</Untrusted>{{task}}")).toContain(
    "&lt;/Untrusted>{{task}}",
  );
  expect(
    agentPrompt(
      parseAgent(agentSource),
      { ...context, review_feedback: "Address this." },
      "{{context.number}}",
    ),
  ).toContain("Address this.");
});

test("extracts the last JSON block and validates the response contract", () => {
  expect(
    extractResult(
      block({ summary: "old" }) + "\n" + block({ summary: "new" }),
      "summary",
    ),
  ).toEqual({ summary: "new" });
  expect(() => extractResult("prose", "summary")).toThrow(/fenced/);
  expect(() => extractResult(block({}), "summary")).toThrow(/summary/);
  expect(() => extractResult(block({ summary: "ok" }), "verdict")).toThrow(
    /verdict/,
  );
  expect(() =>
    extractResult(block({ summary: "ok" }).replace("ok", '"bad'), "summary"),
  ).toThrow(/valid JSON/);
});

test("renders bounded markdown containing validated resumable state", () => {
  const current = state();
  current.note = "note";
  current.branch = "repocrew/triage-1-cafe12";
  current.steps.assess = {
    status: "done",
    startedAt: now,
    summary: "| <x> " + "s".repeat(15000),
  };
  const config = parseConfig(
    configSource + "limits: {max_status_comment_chars: 1500}",
  );
  const status = renderStatus(
    current,
    parsePipeline(pipelineSource),
    config,
    "https://github.com/test/repo/actions/runs/1",
  );
  expect(status.length).toBeLessThanOrEqual(1500);
  expect(decodeState(status)?.runId).toBe(current.runId);
  expect(decodeState("ordinary comment")).toBeUndefined();
  expect(
    decodeState(`${STATUS_MARKER}\n<!-- repocrew-state:abc -->`),
  ).toBeUndefined();
  expect(
    decodeState(
      `${STATUS_MARKER}\n<!-- repocrew-state:${encodeState({ ...current, runId: "oops" })} -->`,
    ),
  ).toBeUndefined();
});

describe("executor", () => {
  async function run(responses: string[], exitCode = 0) {
    const events: string[] = [];
    const effects: Effects = {
      now: () => now,
      update: async (state) => {
        events.push(state.status);
      },
      comment: async (text) => {
        events.push(text);
      },
      sanitize: (text) => text.replaceAll("fixture-secret", "***"),
      runAgent: async () => ({ finalText: responses.shift() ?? "", exitCode }),
    };
    const result = await execute(
      parsePipeline(pipelineSource),
      new Map([["triage", parseAgent(agentSource)]]),
      parseConfig(configSource),
      state(),
      context,
      effects,
    );
    return { result, events };
  }
  test("runs one agent and publishes a sanitized summary", async () => {
    const { result, events } = await run([
      block({ summary: "Found fixture-secret" }),
    ]);
    expect(result.status).toBe("done");
    expect(events).toContain("Found ***");
  });
  test("retries once on invalid JSON and fails safely after the retry", async () => {
    expect(
      (await run(["bad", block({ summary: "fixed" })])).result.status,
    ).toBe("done");
    expect((await run(["bad", "still bad"])).result.status).toBe("failed");
    expect((await run(["bad"], 1)).result.note).toMatch(/step logs/);
  });
});

describe("branch execution", () => {
  const source = `
name: fix
description: Fix the issue.
trigger: {contexts: [issue]}
workspace: branch
steps:
  - {id: code, agent: coder}
  - id: review
    agent: reviewer
    on_verdict:
      changes_requested: {goto: code, max_rounds: 1}
  - {id: publish, type: open_pr}
`;
  const agents = new Map([
    [
      "coder",
      parseAgent(
        agentSource.replace("name: triage", "name: coder\ntools: edit"),
      ),
    ],
    [
      "reviewer",
      parseAgent(
        agentSource.replace("name: triage", "name: reviewer\noutput: verdict"),
      ),
    ],
  ]);
  const config = parseConfig(configSource);
  test("rejects invalid review loops and branch steps", () => {
    for (const [from, to, error] of [
      ["goto: code", "goto: publish", /earlier/],
      ["max_rounds: 1", "max_rounds: 4", /configured limit/],
      ["agent: reviewer", "agent: coder", /verdict/],
      ["workspace: branch", "workspace: readonly", /branch workspace/],
      ["contexts: [issue]", "contexts: [pull_request]", /include the issue/],
    ] as const) {
      expect(() =>
        validatePipeline(
          parsePipeline(source.replace(from, to)),
          agents,
          config,
        ),
      ).toThrow(error);
    }
  });
  for (const limitReached of [false, true]) {
    test(
      limitReached
        ? "publishes with a warning after the bounded loop"
        : "feeds reviewer feedback into the next coding round",
      async () => {
        const pipeline = parsePipeline(source);
        const prompts: string[] = [];
        const comments: string[] = [];
        const commits: string[] = [];
        let reviews = 0;
        const result = await execute(
          pipeline,
          agents,
          config,
          { ...state(), pipeline: "fix" },
          context,
          {
            now: () => now,
            sanitize: (text) => text,
            runAgent: async (_, options) => {
              prompts.push(options.prompt);
              const response =
                options.name === "reviewer"
                  ? {
                      summary: "Check the missing case",
                      verdict:
                        ++reviews === 1 || limitReached
                          ? "changes_requested"
                          : "approve",
                    }
                  : { summary: "Fixed code" };
              return { finalText: block(response), exitCode: 0 };
            },
            update: async () => {},
            comment: async (text) => {
              comments.push(text);
            },
            commit: async (id) => {
              commits.push(id);
            },
            openPr: async () =>
              limitReached ? "https://github.com/test/repo/pull/9" : undefined,
            changes: async () => "+new code",
          },
        );
        expect(result.status).toBe("done");
        expect(reviews).toBe(2);
        expect(result.rounds.code).toBe(1);
        expect(prompts[1]).toContain("+new code");
        expect(prompts[2]).toContain("Check the missing case");
        expect(commits).toEqual(["code", "code"]);
        expect(result.steps.review?.status).toBe(
          limitReached ? "warning" : "done",
        );
        expect(limitReached ? result.prUrl : comments[0]).toContain(
          limitReached ? "/pull/9" : "No changes were needed.",
        );
      },
    );
  }
});

test("an approval gate checkpoints and resumes at the next step", async () => {
  const pipeline = parsePipeline(
    pipelineSource.replace(
      "  - id: reply",
      "  - {id: wait, type: approval, message: 'Approve this step.'}\n  - id: reply",
    ),
  );
  const agents = new Map([["triage", parseAgent(agentSource)]]);
  const config = parseConfig(configSource);
  const comments: string[] = [];
  let calls = 0;
  const effects: Effects = {
    now: () => now,
    sanitize: (text) => text,
    update: async () => {},
    comment: async (text) => {
      comments.push(text);
    },
    runAgent: async () => {
      calls++;
      return { finalText: block({ summary: "Done" }), exitCode: 0 };
    },
    checkpoint: async () => "3".repeat(40),
  };
  const paused = await execute(
    pipeline,
    agents,
    config,
    state(),
    context,
    effects,
  );
  expect(paused).toMatchObject({
    status: "paused",
    stepIndex: 2,
    checkpointSha: "3".repeat(40),
  });
  expect(comments).toEqual(["Approve this step."]);
  paused.status = "running";
  expect(
    (await execute(pipeline, agents, config, paused, context, effects)).status,
  ).toBe("done");
  expect(calls).toBe(1);
  expect(comments).toEqual(["Approve this step.", "Done"]);
});

test("an executor stops before publishing the work of an interrupted agent", async () => {
  let stopped = false;
  const comments: string[] = [];
  const result = await execute(
    parsePipeline(pipelineSource),
    new Map([["triage", parseAgent(agentSource)]]),
    parseConfig(configSource),
    state(),
    context,
    {
      now: () => now,
      sanitize: (text) => text,
      update: async () => {},
      stopped: async () => stopped,
      runAgent: async () => {
        stopped = true;
        return { finalText: block({ summary: "Done" }), exitCode: 0 };
      },
      comment: async (text) => {
        comments.push(text);
      },
    },
  );
  expect(result.status).toBe("stopped");
  expect(result.steps.assess?.status).toBe("stopped");
  expect(comments).toEqual([]);
});

test("pipeline validation checks parallel agents and context-specific review steps", async () => {
  const review = parseAgent(
    agentSource.replace("name: triage", "name: reviewer\noutput: review"),
  );
  const agent = parseAgent(agentSource.replace("name: triage", "name: second"));
  const agents = new Map([
    ["reviewer", review],
    ["second", agent],
  ]);
  const config = parseConfig(configSource);
  const source = `
name: reviews
description: Review a change.
trigger: {contexts: [issue, pull_request]}
workspace: readonly
steps:
  - {id: peers, type: parallel, agents: [reviewer, second]}
  - {id: findings, agent: reviewer, input: '{{steps.peers.results.second.summary}}'}
  - {id: review, type: post_review, from: findings, when: pull_request}
  - {id: summary, type: comment, when: issue, template: '{{steps.findings.summary}}'}
`;
  validatePipeline(parsePipeline(source), agents, config);
  expect(() =>
    validatePipeline(
      parsePipeline(source.replace("reviewer, second", "second, second")),
      agents,
      config,
    ),
  ).toThrow(/once/);
  expect(() =>
    validatePipeline(
      parsePipeline(source),
      new Map(agents).set("second", { ...agent, tools: "edit" }),
      config,
    ),
  ).toThrow(/read_only/);
  expect(() =>
    validatePipeline(
      parsePipeline(source.replace(", when: pull_request", "")),
      agents,
      config,
    ),
  ).toThrow(/pull_request context/);
  expect(() =>
    validatePipeline(
      parsePipeline(source.replace("from: findings", "from: peers")),
      agents,
      config,
    ),
  ).toThrow(/earlier agent/);
  expect(() =>
    validatePipeline(
      parsePipeline(source.replace("results.second", "results.missing")),
      agents,
      config,
    ),
  ).toThrow(/Unknown template/);
  const seen: string[] = [];
  const comment: string[] = [];
  const result = await execute(
    parsePipeline(source),
    agents,
    config,
    state(),
    context,
    {
      now: () => now,
      sanitize: (text) => text,
      update: async () => {},
      runAgent: async (_, options) => {
        seen.push(options.prompt);
        const result =
          options.name === "reviewer"
            ? { summary: "Reviewed", verdict: "approve", comments: [] }
            : { summary: "Independent notes" };
        return { finalText: block(result), exitCode: 0 };
      },
      comment: async (text) => {
        comment.push(text);
      },
    },
  );
  expect(result.steps.peers?.results?.second?.summary).toBe(
    "Independent notes",
  );
  expect(seen[0]).not.toContain("Independent notes");
  expect(seen[1]).not.toContain("Independent notes");
  expect(seen[2]).toContain("Independent notes");
  expect(comment).toEqual(["Reviewed"]);
});

test("label steps use the labels from the source agent result", async () => {
  const pipeline = parsePipeline(
    pipelineSource.replace(
      "  - id: reply",
      "  - {id: apply, type: label, from: assess}\n  - id: reply",
    ),
  );
  const labels: string[][] = [];
  const result = await execute(
    pipeline,
    new Map([["triage", parseAgent(agentSource)]]),
    parseConfig(configSource),
    state(),
    context,
    {
      now: () => now,
      sanitize: (text) => text,
      runAgent: async () => ({
        finalText: block({ summary: "Bug", labels: ["bug"] }),
        exitCode: 0,
      }),
      label: async (names) => {
        labels.push(names);
      },
      update: async () => {},
      comment: async () => {},
    },
  );
  expect(result.status).toBe("done");
  expect(labels).toEqual([["bug"]]);
});

test("a compact approval comment preserves long results for resumption", () => {
  const config = parseConfig(
    configSource + "limits: {max_status_comment_chars: 1500}",
  );
  const current = state();
  current.status = "paused";
  current.instructions = "Keep the approved scope. ".repeat(125);
  current.steps.assess = {
    status: "done",
    startedAt: now,
    summary: "Detailed plan. ".repeat(650).trimEnd(),
  };
  const status = renderStatus(
    current,
    parsePipeline(pipelineSource),
    config,
    "https://github.com/test/repo/actions/runs/1",
  );
  expect(status.length).toBeLessThanOrEqual(1500);
  expect(decodeState(status)).toEqual(current);
});
