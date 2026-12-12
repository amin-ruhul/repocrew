import { z } from "zod";
import { installContainer, runContainer } from "./container.js";
import { withPolicy } from "./policy.js";
import { requiredSecrets } from "./secrets.js";
import type { EngineAdapter, RunOptions } from "./types.js";

// https://developers.openai.com/codex/cli/reference
export function codexArgs(options: Pick<RunOptions, "model">) {
  return [
    "exec",
    "--json",
    "--ephemeral",
    "--skip-git-repo-check",
    "--ignore-user-config",
    // Codex's own Linux sandbox needs user namespaces, which the locked-down
    // container (--cap-drop=ALL, no-new-privileges) does not allow, so every
    // command would fail. The container is the boundary instead: read_only
    // agents get a read-only workspace mount, and the PreToolUse guard still
    // checks every command and patch against the preset.
    "--sandbox",
    "danger-full-access",
    "-c",
    'approval_policy="never"',
    "-c",
    'shell_environment_policy.inherit="none"',
    "-c",
    'web_search="disabled"',
    ...(options.model ? ["--model", options.model] : []),
    "-",
  ];
}

const requirements = `allow_managed_hooks_only = true
allow_login_shell = false

[features]
hooks = true

[hooks]
managed_dir = "/policy"

[[hooks.PreToolUse]]
matcher = "^(Bash|apply_patch)$"

[[hooks.PreToolUse.hooks]]
type = "command"
command = "/usr/local/bin/node /policy/guard.cjs codex"
timeout = 10
`;

const startup = [
  'mkdir -p "$CODEX_HOME"',
  'printf "%s" "$OPENAI_API_KEY" | codex login --with-api-key >/dev/null',
  "unset OPENAI_API_KEY",
  'exec codex "$@"',
].join("\n");

const message = z.object({
  type: z.literal("item.completed"),
  item: z.object({ type: z.literal("agent_message"), text: z.string() }),
});
const completed = z.object({
  type: z.literal("turn.completed"),
  usage: z.object({
    input_tokens: z.number().int().nonnegative(),
    output_tokens: z.number().int().nonnegative(),
  }),
});

export function codexOutput(stdout: string) {
  let finalText = "";
  let usage;
  for (const line of stdout.split("\n")) {
    let row: unknown;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    const final = message.safeParse(row);
    if (final.success) finalText = final.data.item.text;
    const run = completed.safeParse(row);
    if (run.success)
      usage = {
        inputTokens: run.data.usage.input_tokens,
        outputTokens: run.data.usage.output_tokens,
      };
  }
  return { finalText, usage };
}

export const codex: EngineAdapter = {
  id: "codex",
  requiredSecrets: (auth) => requiredSecrets("codex", auth),
  install: (context) =>
    installContainer(
      "codex",
      "RUN npm install --global @openai/codex && mkdir -p /etc/codex",
      context,
    ),
  async run(options, context) {
    const raw = await withPolicy(
      options,
      context.temp,
      { "requirements.toml": requirements },
      (policy) =>
        runContainer(
          "codex",
          ["/bin/sh", "-ec", startup, "repocrew", ...codexArgs(options)],
          options,
          context,
          { CODEX_HOME: "/engine/.codex", CODEX_DISABLE_TELEMETRY: "1" },
          policy,
          [
            `type=bind,source=${policy}/requirements.toml,target=/etc/codex/requirements.toml,readonly`,
          ],
        ),
    );
    return { ...raw, ...codexOutput(raw.stdout) };
  },
};
