import { z } from "zod";
import type { Command, ContextKind } from "@repocrew/core";
import { parseCommand } from "@repocrew/core";

const identity = z.object({
  login: z.string().regex(/^[a-zA-Z0-9_-]+(?:\[bot\])?$/),
  type: z.string(),
});
const attributed = z.object({ user: identity, author_association: z.string() });
const subject = z.object({
  number: z.number().int().positive(),
  pull_request: z.object({}).optional(),
});
const commentEvent = z.object({
  action: z.literal("created"),
  issue: subject,
  comment: attributed.extend({
    id: z.number().int().positive(),
    body: z.string().max(100000),
  }),
});
const issueEvent = z.object({
  action: z.literal("opened"),
  issue: subject.and(attributed),
});
const prEvent = z.object({
  action: z.enum(["opened", "ready_for_review"]),
  pull_request: subject.and(attributed),
});

export interface Trigger {
  kind: ContextKind | "unknown";
  number: number;
  user: string;
  association?: string;
  command?: Command;
  event?:
    "issues.opened" | "pull_request.opened" | "pull_request.ready_for_review";
  commentId?: number;
}

export type Dispatch = {
  pipeline: string;
  number: string;
  instructions: string;
  actor: string;
};

export function resolveEvent(
  name: string,
  payload: unknown,
  prefix: string,
  dispatch: Dispatch,
): Trigger | undefined {
  if (name === "issue_comment") {
    const event = commentEvent.safeParse(payload);
    if (!event.success || event.data.comment.user.type === "Bot")
      return undefined;
    const { issue, comment } = event.data;
    const command = parseCommand(comment.body, prefix);
    if (!command) return undefined;
    return {
      kind: issue.pull_request ? "pull_request" : "issue",
      number: issue.number,
      user: comment.user.login,
      association: comment.author_association,
      command,
      commentId: comment.id,
    };
  }
  if (name === "issues") {
    const event = issueEvent.safeParse(payload);
    if (!event.success || event.data.issue.user.type === "Bot")
      return undefined;
    const issue = event.data.issue;
    return {
      kind: "issue",
      number: issue.number,
      user: issue.user.login,
      association: issue.author_association,
      event: "issues.opened",
    };
  }
  if (name === "pull_request") {
    const event = prEvent.safeParse(payload);
    if (!event.success || event.data.pull_request.user.type === "Bot")
      return undefined;
    const pull = event.data.pull_request;
    return {
      kind: "pull_request",
      number: pull.number,
      user: pull.user.login,
      association: pull.author_association,
      event: `pull_request.${event.data.action}`,
    };
  }
  if (name === "workflow_dispatch") {
    const number = z
      .string()
      .regex(/^[1-9]\d{0,9}$/)
      .parse(dispatch.number);
    const actor = identity.shape.login.parse(dispatch.actor);
    return {
      kind: "unknown",
      number: Number(number),
      user: actor,
      command: {
        type: "start",
        pipeline: dispatch.pipeline.toLowerCase(),
        instructions: dispatch.instructions.slice(0, 4000),
      },
    };
  }
}
