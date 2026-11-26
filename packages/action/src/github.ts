import type { getOctokit } from "@actions/github";
import { z } from "zod";
import { STATUS_MARKER, untrusted } from "@repocrew/core";
import type { ContextKind, PromptContext } from "@repocrew/core";

export type Octokit = ReturnType<typeof getOctokit>;
export type Repository = { owner: string; repo: string };
const issueData = z.object({
  title: z.string(),
  body: z.string().nullable().optional(),
  pull_request: z.object({}).optional(),
  comments: z.number().int().nonnegative(),
});
const issueComment = z.object({
  id: z.number().int(),
  body: z.string().optional(),
  user: z.object({ type: z.string(), login: z.string() }).nullable(),
});
export async function currentDefaultBranch(
  api: Octokit,
  repository: Repository,
) {
  const { data } = await api.rest.repos.get(repository);
  return z.string().min(1).max(240).parse(data.default_branch);
}
export const errorStatus = (error: unknown) =>
  z.object({ status: z.number() }).safeParse(error).data?.status;

export function githubEffects(
  api: Octokit,
  repository: Repository,
  number: number,
) {
  const ref = { ...repository, issue_number: number };
  return {
    async issue() {
      return issueData.parse((await api.rest.issues.get(ref)).data);
    },
    async permitted(user: string) {
      try {
        const permission = await api.rest.repos.getCollaboratorPermissionLevel({
          ...repository,
          username: user,
        });
        return ["write", "maintain", "admin"].includes(
          permission.data.permission,
        );
      } catch (error) {
        if (errorStatus(error) === 404) return false;
        throw error;
      }
    },
    async label(names: string[]) {
      const labels = [...new Set(names)];
      if (!labels.length) return;
      for (const name of labels) {
        try {
          await api.rest.issues.getLabel({ ...repository, name });
        } catch (error) {
          if (errorStatus(error) !== 404) throw error;
          try {
            await api.rest.issues.createLabel({
              ...repository,
              name,
              color: "ededed",
            });
          } catch (conflict) {
            if (errorStatus(conflict) !== 422) throw conflict;
            await api.rest.issues.getLabel({ ...repository, name });
          }
        }
      }
      await api.rest.issues.addLabels({ ...ref, labels });
    },
    async dislike(commentId: number) {
      await api.rest.reactions.createForIssueComment({
        ...repository,
        comment_id: commentId,
        content: "-1",
      });
    },
    async comment(body: string, status = false) {
      const visible = status
        ? body
        : body
            .replaceAll(STATUS_MARKER, "")
            .replaceAll(/<!--\s*repocrew-(?:state|stop):/gi, "&lt;!-- ")
            .replaceAll("@", "&#64;");
      const response = await api.rest.issues.createComment({
        ...ref,
        body: visible.slice(0, 65000),
      });
      return z.number().int().positive().parse(response.data.id);
    },
    async getComment(commentId: number) {
      return issueComment.parse(
        (
          await api.rest.issues.getComment({
            ...repository,
            comment_id: commentId,
          })
        ).data,
      );
    },
    async controlsSince(since: string) {
      return z
        .array(issueComment)
        .parse(
          (
            await api.rest.issues.listComments({
              ...ref,
              since,
              per_page: 100,
              direction: "desc",
            })
          ).data,
        );
    },
    async update(commentId: number, body: string) {
      await api.rest.issues.updateComment({
        ...repository,
        comment_id: commentId,
        body,
      });
    },
    async recentComments(total: number, enough: number) {
      const found: z.infer<typeof issueComment>[] = [];
      const lastPage = Math.max(1, Math.ceil(total / 100));
      for (
        let page = lastPage;
        page >= Math.max(1, lastPage - 19) && found.length < enough;
        page--
      ) {
        const response = await api.rest.issues.listComments({
          ...ref,
          per_page: 100,
          page,
          direction: "asc",
        });
        found.unshift(...z.array(issueComment).parse(response.data));
      }
      return found;
    },
  };
}

export async function issuePrompt(
  github: ReturnType<typeof githubEffects>,
  issue: Awaited<ReturnType<typeof github.issue>>,
  context: { kind: ContextKind; number: number },
  repo: PromptContext["repo"],
  rawInstructions: string,
  commentId?: number,
  sanitize = (value: string) => value,
): Promise<PromptContext> {
  const instructions = rawInstructions
    ? untrusted("command instructions", rawInstructions)
    : "";
  const label = `issue #${context.number}`;
  const title = untrusted(`${label} title`, sanitize(issue.title));
  const body = untrusted(
    `${label} body`,
    sanitize((issue.body ?? "").slice(0, 65000)),
  );
  const comments = (await github.recentComments(issue.comments, 2000))
    .filter(
      (comment) =>
        comment.id !== commentId &&
        comment.user?.type !== "Bot" &&
        comment.body,
    )
    .slice(-20)
    .map((comment) =>
      untrusted(
        `${label} comment ${comment.id}`,
        sanitize(comment.body!.slice(0, 4000)),
      ),
    );
  return {
    task: [title, body, ...comments, instructions].filter(Boolean).join("\n\n"),
    instructions,
    repo,
    context,
    issue: { title, body },
    steps: {},
  };
}
