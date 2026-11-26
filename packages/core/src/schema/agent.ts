import { z } from "zod";
import { engineSchema, modelSchema, nameSchema } from "./config.js";

export const agentOutputSchema = z.enum(["summary", "verdict", "review"]);
export const agentToolsSchema = z.enum(["read_only", "edit", "edit_and_run"]);
export const agentSchema = z
  .strictObject({
    name: nameSchema,
    description: z
      .string()
      .min(1)
      .max(300)
      .regex(/^[^\r\n]+$/),
    engine: engineSchema.optional(),
    model: modelSchema.optional(),
    max_turns: z.number().int().min(1).max(300).optional(),
    timeout_minutes: z.number().int().min(1).max(360).optional(),
    tools: agentToolsSchema.default("read_only"),
    allowed_commands: z
      .array(
        z
          .string()
          .max(160)
          .regex(/^[a-zA-Z0-9_.:/@+-]+(?: [a-zA-Z0-9_.:/@+-]+)*$/),
      )
      .max(40)
      .default([]),
    output: agentOutputSchema.default("summary"),
  })
  .superRefine((agent, context) => {
    if (agent.allowed_commands.length && agent.tools !== "edit_and_run") {
      context.addIssue({
        code: "custom",
        path: ["allowed_commands"],
        message: "Use edit_and_run to allow shell commands.",
      });
    }
  });

export type Agent = z.infer<typeof agentSchema> & { body: string };
export type AgentTools = z.infer<typeof agentToolsSchema>;
export type AgentOutput = z.infer<typeof agentOutputSchema>;
