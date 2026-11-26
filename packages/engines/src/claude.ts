import { z } from "zod";
import { installContainer, runContainer } from "./container.js";
import { withPolicy } from "./policy.js";
import { requiredSecrets } from "./secrets.js";
import type { EngineAdapter, RunOptions } from "./types.js";

const output = z.object({
  result: z.string(),
  is_error: z.boolean().optional(),
  total_cost_usd: z.number().nonnegative().optional(),
  usage: z
    .object({
      input_tokens: z.number().int().nonnegative().optional(),
      output_tokens: z.number().int().nonnegative().optional(),
    })
    .optional(),
});

// Claude's tool list removes unused capabilities before permission checks run.
// https://code.claude.com/docs/en/cli-reference
export function claudeArgs(
  options: Pick<RunOptions, "model" | "maxTurns" | "tools" | "allowedCommands">,
): string[] {
  const tools = ["Read", "Grep", "Glob"];
  if (options.tools !== "read_only") tools.push("Edit", "Write");
  const shell =
    options.tools === "edit_and_run"
      ? options.allowedCommands.map((command) => `Bash(${command} *)`)
      : [];
  const allowed = [...tools, ...shell];
  if (shell.length) tools.push("Bash");
  const denied = [
    "Bash(git push *)",
    "Bash(git remote *)",
    "Bash(gh *)",
    "Bash(curl *)",
    "Bash(wget *)",
    "Bash(env *)",
    "Bash(printenv *)",
    "Read(**/.env*)",
    "Edit(**/.env*)",
    "Edit(**/.github/workflows/**)",
    "Edit(**/.github/repocrew/**)",
    "Edit(**/.git/**)",
  ];
  return [
    "claude",
    "--print",
    "--output-format",
    "json",
    "--max-turns",
    String(options.maxTurns),
    "--no-session-persistence",
    "--setting-sources",
    "user",
    "--strict-mcp-config",
    "--mcp-config",
    '{"mcpServers":{}}',
    "--permission-mode",
    "dontAsk",
    "--tools",
    tools.join(","),
    "--allowedTools",
    allowed.join(","),
    "--disallowedTools",
    denied.join(","),
    ...(options.model ? ["--model", options.model] : []),
  ];
}

export const claude: EngineAdapter = {
  id: "claude",
  requiredSecrets: (auth) => requiredSecrets("claude", auth),
  install: (context) =>
    installContainer(
      "claude",
      "RUN npm install --global @anthropic-ai/claude-code",
      context,
    ),
  async run(options, context) {
    const settings = JSON.stringify({
      hooks: {
        PreToolUse: [
          {
            matcher: "Bash",
            hooks: [
              {
                type: "command",
                command: "/usr/local/bin/node /policy/guard.cjs claude",
              },
            ],
          },
        ],
      },
    });
    const raw = await withPolicy(
      options,
      context.temp,
      { "claude.json": settings },
      (policy) =>
        runContainer(
          "claude",
          [...claudeArgs(options), "--settings", "/policy/claude.json"],
          options,
          context,
          {
            DISABLE_TELEMETRY: "1",
            DISABLE_ERROR_REPORTING: "1",
            DISABLE_NONESSENTIAL_TRAFFIC: "1",
          },
          policy,
        ),
    );

    if (raw.exitCode) return { ...raw, finalText: "" };
    try {
      const result = output.parse(JSON.parse(raw.stdout));
      return {
        rawLogPath: raw.rawLogPath,
        exitCode: result.is_error ? 1 : 0,
        finalText: result.result,
        usage: {
          inputTokens: result.usage?.input_tokens,
          outputTokens: result.usage?.output_tokens,
          costUsd: result.total_cost_usd,
        },
      };
    } catch {
      return { ...raw, finalText: raw.stdout };
    }
  },
};
