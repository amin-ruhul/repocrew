import type { AgentOutput } from "../schema/agent.js";
import { outputSchemas } from "../schema/result.js";
import type { AgentResult } from "../schema/result.js";

export function extractResult(
  finalText: string,
  output: AgentOutput,
): AgentResult {
  const block = [
    ...finalText.matchAll(/```json[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```/gi),
  ].at(-1)?.[1];
  if (!block) throw new Error("End your response with a fenced JSON block.");
  let value: unknown;
  try {
    value = JSON.parse(block);
  } catch {
    throw new Error("Return valid JSON in the final block.");
  }
  const parsed = outputSchemas[output].safeParse(value);
  if (!parsed.success)
    throw new Error(
      `Return the expected fields: ${parsed.error.issues.map(({ path }) => path.join(".") || "result").join(", ")}.`,
    );
  return parsed.data;
}
