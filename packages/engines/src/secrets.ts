import type { EngineId } from "@repocrew/core";
import type { Auth } from "./types.js";

export const SECRET_INPUTS = {
  CLAUDE_CODE_OAUTH_TOKEN: "claude_code_oauth_token",
  ANTHROPIC_API_KEY: "anthropic_api_key",
  CURSOR_API_KEY: "cursor_api_key",
  OPENAI_API_KEY: "openai_api_key",
} as const;

export function requiredSecrets(engine: EngineId, auth: Auth): string[] {
  switch (engine) {
    case "claude":
      return [
        auth === "subscription"
          ? "CLAUDE_CODE_OAUTH_TOKEN"
          : "ANTHROPIC_API_KEY",
      ];
    case "cursor":
      return ["CURSOR_API_KEY"];
    case "codex":
      return ["OPENAI_API_KEY"];
    case "mock":
      return [];
  }
}

export function redact(values: Iterable<string>): (text: string) => string {
  const variants = [...values]
    .filter(Boolean)
    .flatMap((secret) => [
      secret,
      JSON.stringify(secret).slice(1, -1),
      Buffer.from(secret).toString("base64"),
      Buffer.from(secret).toString("base64url"),
    ]);
  const secrets = [...new Set(variants)].sort((a, b) => b.length - a.length);
  return (value) =>
    secrets.reduce((text, secret) => text.replaceAll(secret, "***"), value);
}
