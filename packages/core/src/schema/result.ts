import { z } from "zod";
import type { AgentOutput } from "./agent.js";

const base = {
  summary: z.string().trim().min(1).max(16000),
  labels: z.array(z.string().trim().min(1).max(50)).max(25).optional(),
  priority: z.string().trim().min(1).max(32).optional(),
};
export const verdictSchema = z.enum(["approve", "changes_requested"]);
const reviewComment = z.strictObject({
  path: z
    .string()
    .min(1)
    .max(1000)
    .regex(/^(?!\/)[^\r\n\0]+$/),
  line: z.number().int().positive(),
  body: z.string().trim().min(1).max(5000),
});
const resultFields = {
  verdict: verdictSchema,
  comments: z.array(reviewComment).max(50),
};
export const resultSchema = z.strictObject({
  ...base,
  verdict: verdictSchema.optional(),
  comments: resultFields.comments.optional(),
});
export const outputSchemas = {
  summary: z.strictObject(base),
  verdict: z.strictObject({ ...base, verdict: verdictSchema }),
  review: z.strictObject({ ...base, ...resultFields }),
} satisfies Record<AgentOutput, z.ZodType>;
export const usageSchema = z.strictObject({
  inputTokens: z.number().int().nonnegative().optional(),
  outputTokens: z.number().int().nonnegative().optional(),
  costUsd: z.number().nonnegative().optional(),
});
export type AgentResult = z.infer<typeof resultSchema>;
export type Usage = z.infer<typeof usageSchema>;
