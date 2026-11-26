import { z } from "zod";
import { contextSchema, engineSchema, nameSchema } from "./config.js";
import { resultSchema, usageSchema } from "./result.js";

const context = z.strictObject({
  kind: contextSchema,
  number: z.number().int().positive(),
});
export const stepStateSchema = resultSchema.partial({ summary: true }).extend({
  status: z.enum(["running", "done", "failed", "paused", "warning", "stopped"]),
  startedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().optional(),
  engine: engineSchema.optional(),
  model: z.string().max(120).optional(),
  usage: usageSchema.optional(),
  results: z.record(nameSchema, resultSchema).optional(),
});
export const stateSchema = z.strictObject({
  runId: z.string().regex(/^[0-9a-f]{6}$/),
  pipeline: nameSchema,
  context,
  branch: z.string().max(250).optional(),
  checkpointSha: z
    .string()
    .regex(/^[0-9a-f]{40,64}$/)
    .optional(),
  configurationId: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  instructions: z.string().max(4000).optional(),
  baseSha: z.string().regex(/^[0-9a-f]{40,64}$/),
  stepIndex: z.number().int().min(0).max(40),
  rounds: z.record(nameSchema, z.number().int().min(0).max(10)),
  steps: z.record(nameSchema, stepStateSchema),
  status: z.enum([
    "running",
    "paused",
    "done",
    "failed",
    "rejected",
    "stopped",
  ]),
  updatedAt: z.iso.datetime(),
  prUrl: z.url({ protocol: /^https$/ }).optional(),
  reviewFeedback: z.string().max(16000).optional(),
  note: z.string().max(1000).optional(),
});
export type RunState = z.infer<typeof stateSchema>;
export type StepState = z.infer<typeof stepStateSchema>;
