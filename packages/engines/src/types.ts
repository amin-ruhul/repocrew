import type { AgentRunOptions, AgentRunResult, EngineId } from "@repocrew/core";

export type Auth = "subscription" | "api_key";
export interface EngineContext {
  temp: string;
  log(line: string): void;
}
export interface RunOptions extends AgentRunOptions {
  cwd: string;
  env: Record<string, string>;
}
export interface EngineAdapter {
  id: EngineId;
  requiredSecrets(auth: Auth): string[];
  install(context: EngineContext): Promise<void>;
  run(options: RunOptions, context: EngineContext): Promise<AgentRunResult>;
}
