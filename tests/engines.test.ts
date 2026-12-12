import { expect, test } from "vitest";
import {
  claudeArgs,
  requiredSecrets,
  redact,
} from "../packages/engines/src/index.js";

test("Claude's CLI exposes only tools permitted by each preset", () => {
  const common = {
    maxTurns: 10,
    model: "sonnet",
    allowedCommands: ["npm test"],
  };
  for (const tools of ["read_only", "edit", "edit_and_run"] as const) {
    const args = claudeArgs({ ...common, tools });
    expect(args.slice(0, 6)).toEqual([
      "claude",
      "--print",
      "--output-format",
      "json",
      "--max-turns",
      "10",
    ]);
    expect(args[args.indexOf("--tools") + 1]?.includes("Write")).toBe(
      tools !== "read_only",
    );
    expect(
      args[args.indexOf("--allowedTools") + 1]?.includes("Bash(npm test *)"),
    ).toBe(tools === "edit_and_run");
  }
  expect(requiredSecrets("claude", "subscription")).toEqual([
    "CLAUDE_CODE_OAUTH_TOKEN",
  ]);
  expect(requiredSecrets("claude", "api_key")).toEqual(["ANTHROPIC_API_KEY"]);
  expect(redact(["abc", "abcd", ""])("abcd abc")).toBe("*** ***");
});

test("Cursor permissions and Codex sandbox selection follow the preset", async () => {
  const {
    cursorArgs,
    cursorPermissions,
    codexArgs,
    codexOutput,
    allowsCommand,
  } = await import("../packages/engines/src/index.js");
  expect(cursorArgs({ tools: "read_only" })).toContain("ask");
  expect(
    cursorPermissions({ tools: "read_only", allowedCommands: [] }).permissions
      .deny,
  ).toContain("Write(**)");
  expect(
    cursorPermissions({ tools: "edit", allowedCommands: [] }).permissions.deny,
  ).toContain("Shell(*)");
  expect(
    cursorPermissions({ tools: "edit_and_run", allowedCommands: ["npm test"] })
      .permissions.allow,
  ).toContain("Shell(npm:test*)");
  // The container enforces the preset; Codex's own sandbox cannot start inside it.
  const sandbox = (args: string[]) => args[args.indexOf("--sandbox") + 1];
  expect(sandbox(codexArgs({}))).toBe("danger-full-access");
  expect(sandbox(codexArgs({ model: "gpt-5" }))).toBe("danger-full-access");
  expect(
    codexOutput(
      [
        "warning",
        '{"type":"item.completed","item":{"type":"agent_message","text":"ready"}}',
        '{"type":"turn.completed","usage":{"input_tokens":40,"output_tokens":20}}',
      ].join("\n"),
    ),
  ).toEqual({
    finalText: "ready",
    usage: { inputTokens: 40, outputTokens: 20 },
  });
  const allowed = (command: string) =>
    allowsCommand(command, "edit_and_run", ["npm test"]);
  expect(allowed("npm test -- --watch=false")).toBe(true);
  for (const command of [
    "npm testing",
    "npm test && env",
    "cat /proc/1/environ",
    "cat .env.production",
    "gh pr list",
    "rg --pre=sh foo",
    "git push",
  ]) {
    expect(allowed(command)).toBe(false);
  }
  expect(allowsCommand("rg --files", "read_only", [])).toBe(true);
  expect(allowsCommand("npm test", "edit", ["npm test"])).toBe(false);
});

test("coder and tester templates can install locked dependencies before checks", async () => {
  const { readFile } = await import("node:fs/promises");
  const { parseAgent } = await import("../packages/core/src/index.js");
  const { allowsCommand } = await import("../packages/engines/src/index.js");
  for (const name of ["coder", "tester"]) {
    const agent = parseAgent(
      await readFile(`templates/agents/${name}.md`, "utf8"),
    );
    for (const command of [
      "npm ci",
      "pnpm install --frozen-lockfile",
      "yarn install --frozen-lockfile",
      "yarn install --immutable",
      "npm test",
    ])
      expect(allowsCommand(command, agent.tools, agent.allowed_commands)).toBe(
        true,
      );
    // Installing a new, unreviewed package stays blocked.
    expect(
      allowsCommand(
        "npm install left-pad",
        agent.tools,
        agent.allowed_commands,
      ),
    ).toBe(false);
  }
});
