import { z } from "zod";
import { TRIGGER_PREFIX } from "../constants.js";

export const nameSchema = z
  .string()
  .max(48)
  .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/);
export const engineSchema = z.enum(["claude", "cursor", "codex", "mock"]);
export const associationSchema = z.enum(["OWNER", "MEMBER", "COLLABORATOR"]);
export const contextSchema = z.enum(["issue", "pull_request"]);
export const eventSchema = z.enum([
  "issues.opened",
  "pull_request.opened",
  "pull_request.ready_for_review",
]);
const model = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:/-]*$/);
const apiEngine = z.strictObject({
  auth: z.literal("api_key"),
  model: model.optional(),
});

export const configSchema = z
  .strictObject({
    version: z.literal(1),
    trigger_prefix: z
      .string()
      .max(32)
      .regex(/^\/[a-zA-Z][a-zA-Z0-9_-]*$/)
      .default(TRIGGER_PREFIX),
    default_engine: engineSchema,
    engines: z.strictObject({
      claude: z
        .strictObject({
          auth: z.enum(["subscription", "api_key"]),
          model: model.optional(),
        })
        .optional(),
      cursor: apiEngine.optional(),
      codex: apiEngine
        .extend({
          auth: z.literal("api_key", {
            error: (issue) =>
              issue.input === "chatgpt"
                ? "Codex ChatGPT authentication is not supported yet. Use api_key."
                : undefined,
          }),
        })
        .optional(),
      mock: apiEngine.optional(),
    }),
    limits: z
      .strictObject({
        job_timeout_minutes: z.number().int().min(1).max(360).default(60),
        step_timeout_minutes: z.number().int().min(1).max(360).default(20),
        default_max_turns: z.number().int().min(1).max(300).default(30),
        max_review_rounds: z.number().int().min(1).max(10).default(3),
        max_status_comment_chars: z
          .number()
          .int()
          .min(1500)
          .max(65000)
          .default(60000),
      })
      .prefault({}),
    access: z
      .strictObject({
        allowed_associations: z
          .array(associationSchema)
          .min(1)
          .max(3)
          .default(["OWNER", "MEMBER", "COLLABORATOR"]),
        allow_fork_prs: z.boolean().default(false),
      })
      .prefault({}),
    git: z
      .strictObject({
        branch_prefix: z
          .string()
          .max(64)
          .regex(/^(?:[a-zA-Z0-9][a-zA-Z0-9_-]*\/)+$/)
          .default("repocrew/"),
        commit_author_name: z
          .string()
          .min(1)
          .max(100)
          .regex(/^[^\r\n<>]+$/)
          .default("repocrew[bot]"),
        commit_author_email: z
          .string()
          .max(240)
          .regex(/^[^\s<>@]+@[a-zA-Z0-9.-]+$/)
          .default("41898282+github-actions[bot]@users.noreply.github.com"),
      })
      .prefault({}),
    pull_request: z
      .strictObject({
        draft: z.boolean().default(true),
        labels: z
          .array(z.string().min(1).max(50))
          .max(25)
          .default(["repocrew"]),
        link_issue: z.boolean().default(true),
      })
      .prefault({}),
  })
  .superRefine((value, context) => {
    if (
      value.default_engine !== "mock" &&
      !value.engines[value.default_engine]
    ) {
      context.addIssue({
        code: "custom",
        path: ["default_engine"],
        message: "Configure the default engine under engines.",
      });
    }
  });

export { model as modelSchema };
export type Config = z.infer<typeof configSchema>;
export type EngineId = z.infer<typeof engineSchema>;
export type ContextKind = z.infer<typeof contextSchema>;
