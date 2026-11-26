import { z } from "zod";
import { contextSchema, eventSchema, nameSchema } from "./config.js";

const id = { id: nameSchema, when: contextSchema.optional() };
const template = z.string().min(1).max(20000);
export const stepSchema = z.discriminatedUnion("type", [
  z.strictObject({
    ...id,
    type: z.literal("agent"),
    agent: nameSchema,
    input: template.optional(),
    on_verdict: z
      .strictObject({
        changes_requested: z.strictObject({
          goto: nameSchema,
          max_rounds: z.number().int().min(1).max(10),
        }),
      })
      .optional(),
  }),
  z.strictObject({ ...id, type: z.literal("approval"), message: template }),
  z.strictObject({
    ...id,
    type: z.literal("open_pr"),
    title: template.optional(),
    body_template: template.optional(),
  }),
  z.strictObject({ ...id, type: z.literal("comment"), template }),
  z.strictObject({
    ...id,
    type: z.literal("parallel"),
    agents: z.array(nameSchema).min(2).max(8),
  }),
  z.strictObject({ ...id, type: z.literal("post_review"), from: nameSchema }),
  z.strictObject({ ...id, type: z.literal("label"), from: nameSchema }),
]);

export const pipelineSchema = z.preprocess(
  (value) => {
    if (
      !value ||
      typeof value !== "object" ||
      !("steps" in value) ||
      !Array.isArray(value.steps)
    )
      return value;
    return {
      ...value,
      steps: value.steps.map((step: unknown) => {
        if (
          step &&
          typeof step === "object" &&
          "agent" in step &&
          !("type" in step)
        ) {
          return { ...step, type: "agent" };
        }
        return step;
      }),
    };
  },
  z.strictObject({
    name: nameSchema.refine(
      (name) => !["approve", "reject", "stop", "status", "help"].includes(name),
      "Choose a name other than a built-in command.",
    ),
    description: z.string().min(1).max(300),
    trigger: z.strictObject({
      command: z.boolean().default(true),
      contexts: z.array(contextSchema).min(1).max(2),
      events: z.array(eventSchema).max(3).default([]),
    }),
    workspace: z.enum(["readonly", "branch"]),
    steps: z.array(stepSchema).min(1).max(40),
  }),
);

export type Pipeline = z.infer<typeof pipelineSchema>;
export type Step = z.infer<typeof stepSchema>;
