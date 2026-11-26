import { STATUS_MARKER } from "../constants.js";
import type { Config } from "../schema/config.js";
import type { Pipeline } from "../schema/pipeline.js";
import type { RunState } from "../schema/state.js";
import { encodeState } from "../state/index.js";

const icons = {
  pending: "⏳",
  running: "🔄",
  done: "✅",
  failed: "❌",
  paused: "⏸",
  warning: "⚠️",
  stopped: "🛑",
  rejected: "❌",
};

export function inlineMarkdown(value: string): string {
  return value
    .replace(/\s+/g, " ")
    .replace(/[&<>@|`[\]\\]/g, (char) => `&#${char.charCodeAt(0)};`);
}

export function renderStatus(
  state: RunState,
  pipeline: Pipeline,
  config: Config,
  logUrl: string,
): string {
  const limit = config.limits.max_status_comment_chars;
  const compact = structuredClone(state);
  const details = Object.values(compact.steps);
  const header = `### 🤖 RepoCrew · \`${state.pipeline}\` · run ${state.runId}\n\n${icons[state.status]} ${state.status}`;
  const footer = [
    `[View logs](${logUrl})`,
    state.prUrl ? `[Open pull request](${state.prUrl})` : "",
    state.branch ? `Branch \`${inlineMarkdown(state.branch)}\`` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  const table = pipeline.steps.map((step) => {
    const result = state.steps[step.id];
    const agent =
      step.type === "agent"
        ? step.agent
        : step.type === "parallel"
          ? step.agents.join(", ")
          : "—";
    const rounds = state.rounds[step.id];
    const badge =
      step.when && step.when !== state.context.kind
        ? "—"
        : rounds && result?.status === "running"
          ? `🔁 round ${rounds}`
          : icons[result?.status ?? "pending"];
    return `| ${step.id} | ${agent} | ${result?.engine ?? "—"} | ${badge} | ${inlineMarkdown((result?.summary ?? "").slice(0, 300))} |`;
  });
  function marker(compress = false) {
    return `${STATUS_MARKER}\n<!-- repocrew-state:${encodeState(compact, compress)} -->`;
  }
  const budget = limit - header.length - footer.length - 8;
  let tail = marker();
  if (tail.length > budget) tail = marker(true);
  if (tail.length > budget && state.status === "paused") {
    throw new Error(
      "Increase limits.max_status_comment_chars in config.yml so the approval state can be saved.",
    );
  }
  if (tail.length > budget) {
    for (const step of details) {
      if (step.summary) step.summary = step.summary.slice(0, 300);
      delete step.comments;
      if (step.results) {
        for (const result of Object.values(step.results)) {
          result.summary = result.summary.slice(0, 300);
          delete result.comments;
        }
      }
    }
    if (compact.reviewFeedback)
      compact.reviewFeedback = compact.reviewFeedback.slice(0, 300);
    tail = marker(true);
  }
  if (tail.length > budget) {
    compact.steps = {};
    compact.reviewFeedback = undefined;
    compact.instructions = undefined;
    compact.note = undefined;
    tail = marker(true);
  }
  if (header.length + footer.length + tail.length + 6 > limit) {
    const minimal = `${header}\n\n${tail}`;
    if (minimal.length <= limit) return minimal;
    throw new Error("Increase limits.max_status_comment_chars in config.yml.");
  }
  const rows = [
    "| Step | Agent | Engine | Status | Notes |",
    "|---|---|---|---|---|",
    ...table,
  ];
  const content = [header, "", footer, ""];
  let remaining = limit - content.join("\n").length - tail.length - 5;
  if (state.note) rows.unshift(inlineMarkdown(state.note), "");
  for (const row of rows) {
    if (row.length + 1 > remaining) break;
    content.push(row);
    remaining -= row.length + 1;
  }
  return `${content.join("\n")}\n\n${tail}`;
}
