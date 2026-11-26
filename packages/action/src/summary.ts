import { inlineMarkdown } from "@repocrew/core";
import type { RunState } from "@repocrew/core";

export function renderJobSummary(state: RunState) {
  return [
    `## RepoCrew · ${state.pipeline} · ${state.status}`,
    "",
    "| Step | Status | Engine | Model | Duration | Usage |",
    "|---|---|---|---|---|---|",
    ...Object.entries(state.steps).map(([id, step]) => {
      const elapsed = step.finishedAt
        ? (Date.parse(step.finishedAt) - Date.parse(step.startedAt)) / 1000
        : undefined;
      const usage =
        step.usage &&
        [
          step.usage.inputTokens === undefined
            ? ""
            : `${step.usage.inputTokens} input`,
          step.usage.outputTokens === undefined
            ? ""
            : `${step.usage.outputTokens} output`,
          step.usage.costUsd === undefined ? "" : `$${step.usage.costUsd}`,
        ]
          .filter(Boolean)
          .join(", ");
      return `| ${id} | ${step.status} | ${step.engine ?? "—"} | ${inlineMarkdown(step.model ?? "—")} | ${elapsed === undefined ? "—" : `${elapsed.toFixed(1)} s`} | ${usage || "—"} |`;
    }),
    ...Object.entries(state.steps).flatMap(([id, step]) =>
      step.summary
        ? [
            "",
            `### ${id}`,
            "",
            step.summary.replace(
              /[<>&@]/g,
              (char) => `&#${char.charCodeAt(0)};`,
            ),
          ]
        : [],
    ),
  ].join("\n");
}
