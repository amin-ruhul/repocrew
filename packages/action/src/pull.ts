import { z } from "zod";
import { inlineMarkdown, untrusted } from "@repocrew/core";
import type { AgentResult, PromptContext } from "@repocrew/core";
import { privatePath } from "@repocrew/engines";
import { clipDiff } from "./branch.js";
import { errorStatus } from "./github.js";
import type { Octokit, Repository } from "./github.js";

const commit = z.string().regex(/^[0-9a-f]{40}$/);
const pullSchema = z.object({
  title: z.string(),
  body: z.string().nullable(),
  head: z.object({
    ref: z.string().min(1).max(240),
    sha: commit,
    repo: z.object({ full_name: z.string(), fork: z.boolean() }).nullable(),
  }),
});
const fileSchema = z.object({
  filename: z.string().min(1),
  previous_filename: z.string().optional(),
  patch: z.string().optional(),
});

export function changedLines(patch: string) {
  const right = new Set<number>();
  let line = 0;
  for (const text of patch.split("\n")) {
    const header = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (header) line = Number(header[1]);
    else if (line && (text.startsWith("+") || text.startsWith(" ")))
      right.add(line++);
  }
  return right;
}

export function pullRequest(api: Octokit, repo: Repository, number: number) {
  const target = { ...repo, pull_number: number };
  return {
    async metadata() {
      return pullSchema.parse((await api.rest.pulls.get(target)).data);
    },
    async details() {
      const files: z.infer<typeof fileSchema>[] = [];
      for (let page = 1; page <= 30; page++) {
        const items = z
          .array(fileSchema)
          .parse(
            (await api.rest.pulls.listFiles({ ...target, per_page: 100, page }))
              .data,
          );
        files.push(...items);
        if (items.length < 100) break;
      }
      const filtered = files.filter(
        (file) =>
          !privatePath(file.filename) &&
          (!file.previous_filename || !privatePath(file.previous_filename)),
      );
      let diff: string;
      if (filtered.length !== files.length) {
        diff = filtered
          .filter((file) => file.patch)
          .map(
            (file) =>
              `diff --git a/${file.filename} b/${file.filename}\n${file.patch}`,
          )
          .join("\n");
      } else {
        try {
          const response = await api.rest.pulls.get({
            ...target,
            mediaType: { format: "diff" },
          });
          diff = z.string().parse(response.data);
        } catch (error) {
          if (
            errorStatus(error) !== 406 &&
            errorStatus(error) !== 403 &&
            !(error instanceof z.ZodError)
          )
            throw error;
          diff = filtered
            .filter((file) => file.patch)
            .map(
              (file) =>
                `diff --git a/${file.filename} b/${file.filename}\n${file.patch}`,
            )
            .join("\n");
        }
      }
      return {
        files: filtered,
        diff: clipDiff(diff),
        lines: new Map(
          filtered.map((file) => [
            file.filename,
            changedLines(file.patch ?? ""),
          ]),
        ),
      };
    },
    async postReview(
      result: AgentResult,
      sha: string,
      lines: Map<string, Set<number>>,
    ) {
      const inline: {
        path: string;
        body: string;
        line: number;
        side: "RIGHT";
      }[] = [];
      const outside: string[] = [];
      const safe = (value: string) =>
        value.replace(/[<>&@]/g, (char) => `&#${char.charCodeAt(0)};`);
      for (const { path, body, line } of result.comments ?? []) {
        if (lines.get(path)?.has(line))
          inline.push({ path, body: safe(body), line, side: "RIGHT" });
        else
          outside.push(`- **${inlineMarkdown(path)}:${line}** — ${safe(body)}`);
      }
      const body = [safe(result.summary), ...outside]
        .join("\n\n")
        .slice(0, 60000);
      const event =
        result.verdict === "changes_requested" ? "REQUEST_CHANGES" : "COMMENT";
      try {
        await api.rest.pulls.createReview({
          ...target,
          body,
          event,
          commit_id: sha,
          comments: inline,
        });
      } catch (error) {
        if (errorStatus(error) !== 422 || !inline.length) throw error;
        const fallback = inline
          .map(
            (entry) =>
              `- **${inlineMarkdown(entry.path)}:${entry.line}** — ${entry.body}`,
          )
          .join("\n");
        await api.rest.pulls.createReview({
          ...target,
          body: `${body}\n\n${fallback}`.slice(0, 65000),
          event,
          commit_id: sha,
        });
      }
    },
  };
}

export function pullPrompt(
  metadata: z.infer<typeof pullSchema>,
  details: Awaited<ReturnType<ReturnType<typeof pullRequest>["details"]>>,
  context: PromptContext["context"],
  repo: PromptContext["repo"],
  rawInstructions: string,
  sanitize: (value: string) => string,
): PromptContext {
  const source = `pull request #${context.number}`;
  const title = untrusted(`${source} title`, sanitize(metadata.title));
  const body = untrusted(
    `${source} body`,
    sanitize((metadata.body ?? "").slice(0, 65000)),
  );
  const files = untrusted(
    `${source} files`,
    sanitize(details.files.map((file) => file.filename).join("\n")),
  );
  const diff = untrusted(`${source} diff`, sanitize(details.diff));
  const instructions = rawInstructions
    ? untrusted("command instructions", rawInstructions)
    : "";
  return {
    task: [title, body, files, diff, instructions].filter(Boolean).join("\n\n"),
    instructions,
    repo,
    context,
    pr: { title, body, files, diff },
    steps: {},
  };
}
