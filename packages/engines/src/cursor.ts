import { z } from "zod";
import { installContainer, runContainer } from "./container.js";
import { withPolicy } from "./policy.js";
import { requiredSecrets } from "./secrets.js";
import type { EngineAdapter, RunOptions } from "./types.js";

// https://cursor.com/docs/cli/reference/parameters
export function cursorArgs(options: Pick<RunOptions, "model" | "tools">) {
  return [
    "--print",
    "--output-format",
    "json",
    "--trust",
    "--workspace",
    "/workspace",
    ...(options.tools === "read_only" ? ["--mode", "ask"] : ["--force"]),
    ...(options.model ? ["--model", options.model] : []),
  ];
}

// https://cursor.com/docs/cli/reference/permissions
export function cursorPermissions(
  options: Pick<RunOptions, "tools" | "allowedCommands">,
) {
  return {
    permissions: {
      allow: [
        "Read(/workspace/**)",
        "Read(/tmp/repocrew-task.md)",
        ...(options.tools === "read_only" ? [] : ["Write(/workspace/**)"]),
        ...(options.tools === "edit_and_run"
          ? options.allowedCommands.map((prefix) => {
              const [command, ...args] = prefix.split(" ");
              return `Shell(${command}${args.length ? `:${args.join(" ")}*` : ""})`;
            })
          : []),
      ],
      deny: [
        "Read(**/.env*)",
        "Read(/engine/**)",
        "Read(/proc/**)",
        "Write(**/.env*)",
        "Write(**/.github/workflows/**)",
        "Write(**/.github/repocrew/**)",
        "Write(/engine/**)",
        "Shell(git)",
        "Shell(gh)",
        "Shell(curl)",
        "Shell(wget)",
        "Shell(env)",
        "Shell(printenv)",
        "Mcp(*)",
        ...(options.tools === "edit_and_run" ? [] : ["Shell(*)"]),
        ...(options.tools === "read_only" ? ["Write(**)"] : []),
      ],
    },
  };
}

const cursorOutput = z.object({
  result: z.string(),
  is_error: z.boolean().optional(),
});
const startup = [
  "mkdir -p /engine/.cursor",
  "cp /policy/cli-config.json /policy/hooks.json /engine/.cursor/",
  "engine=$(command -v agent || command -v cursor-agent)",
  "cat > /tmp/repocrew-task.md",
  'if [ "$(wc -c < /tmp/repocrew-task.md)" -lt 100000 ]; then exec "$engine" "$@" -- "$(cat /tmp/repocrew-task.md)"; fi',
  'exec "$engine" "$@" -- "Read /tmp/repocrew-task.md. Follow the RepoCrew instructions and result contract it contains."',
].join("\n");

export const cursor: EngineAdapter = {
  id: "cursor",
  requiredSecrets: (auth) => requiredSecrets("cursor", auth),
  install: (context) =>
    installContainer(
      "cursor",
      [
        "RUN mkdir -p /opt/cursor && curl -fsSL https://cursor.com/install -o /tmp/cursor-install",
        "RUN HOME=/opt/cursor bash /tmp/cursor-install && rm /tmp/cursor-install",
        'ENV PATH="/opt/cursor/.local/bin:/opt/cursor/.cursor/bin:${PATH}"',
        "RUN command -v agent || command -v cursor-agent",
      ].join("\n"),
      context,
    ),
  async run(options, context) {
    const settings = JSON.stringify(cursorPermissions(options));
    const hooks = JSON.stringify({
      version: 1,
      hooks: {
        beforeShellExecution: [
          {
            command: "/usr/local/bin/node /policy/guard.cjs cursor",
            failClosed: true,
          },
        ],
      },
    });
    const raw = await withPolicy(
      options,
      context.temp,
      { "cli-config.json": settings, "hooks.json": hooks },
      (policy) =>
        runContainer(
          "cursor",
          ["/bin/sh", "-ec", startup, "repocrew", ...cursorArgs(options)],
          options,
          context,
          {},
          policy,
        ),
    );
    if (raw.exitCode) return { ...raw, finalText: "" };
    try {
      const parsed = cursorOutput.parse(JSON.parse(raw.stdout));
      return {
        ...raw,
        exitCode: parsed.is_error ? 1 : 0,
        finalText: parsed.result,
      };
    } catch {
      return { ...raw, finalText: raw.stdout };
    }
  },
};
