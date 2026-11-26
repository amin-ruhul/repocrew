import { decodeState, inlineMarkdown, renderStatus } from "@repocrew/core";
import type {
  Command,
  Config,
  Pipeline,
  Project,
  RunState,
} from "@repocrew/core";
import type { githubEffects } from "./github.js";

const DAY = 24 * 60 * 60 * 1000;
export type Sticky = { id: number; state: RunState };
type Github = ReturnType<typeof githubEffects>;

export function botLogin(appSlug?: string) {
  return appSlug ? `${appSlug}[bot]` : "github-actions[bot]";
}

export async function latestState(
  github: Github,
  comments: number,
  login: string,
  context: RunState["context"],
) {
  const recent = await github.recentComments(comments, 2000);
  for (const comment of recent.reverse()) {
    if (comment.user?.type !== "Bot" || comment.user.login !== login) continue;
    const state = decodeState(comment.body ?? "");
    if (
      state?.context.number === context.number &&
      state.context.kind === context.kind
    )
      return { id: comment.id, state };
  }
}

export function activeState(sticky: Sticky | undefined, config: Config) {
  if (!sticky) return undefined;
  const age = Date.now() - Date.parse(sticky.state.updatedAt);
  if (
    sticky.state.status === "running" &&
    age < (config.limits.job_timeout_minutes + 5) * 60000
  )
    return sticky;
  if (sticky.state.status === "paused" && age < 14 * DAY) return sticky;
}

export function help(project: Project) {
  const prefix = project.config.trigger_prefix;
  return [
    "### RepoCrew commands",
    ...[...project.pipelines.values()]
      .filter((pipeline) => pipeline.trigger.command)
      .map(
        (pipeline) =>
          `- \`${prefix} ${pipeline.name}\` — ${inlineMarkdown(pipeline.description)}`,
      ),
    `- \`${prefix} status\` — Show the latest run.`,
    `- \`${prefix} approve\` — Continue a paused run.`,
    `- \`${prefix} reject [reason]\` — End a paused run.`,
    `- \`${prefix} stop\` — Stop an active run after the current step.`,
  ].join("\n");
}

export async function control(
  command: Command,
  github: Github,
  project: Project,
  sticky: Sticky | undefined,
  logUrl: string,
): Promise<{ resume?: Sticky; state?: RunState }> {
  const prefix = project.config.trigger_prefix;
  const active = activeState(sticky, project.config);
  if (command.type === "status") {
    if (!sticky)
      await github.comment(
        `There is no RepoCrew run here. Try \`${prefix} help\`.`,
      );
    else {
      const status =
        active || !["running", "paused"].includes(sticky.state.status)
          ? sticky.state.status
          : "expired";
      await github.comment(
        `Run \`${sticky.state.runId}\` (\`${sticky.state.pipeline}\`) is **${status}**.${sticky.state.note ? ` ${inlineMarkdown(sticky.state.note)}` : ""} See the RepoCrew status comment for details.`,
      );
    }
    return {};
  }
  if (command.type === "help") {
    await github.comment(help(project));
    return {};
  }
  if (command.type === "start") return {};
  if (
    !active ||
    (command.type !== "stop" && active.state.status !== "paused")
  ) {
    await github.comment(
      `There is no ${command.type === "stop" ? "active" : "paused"} run here. Try \`${prefix} status\`.`,
    );
    return {};
  }
  if (command.type === "approve") return { resume: active };
  const state = active.state;
  const pipeline =
    project.pipelines.get(state.pipeline) ??
    ({
      name: state.pipeline,
      description: "Previous run",
      workspace: "readonly",
      trigger: { contexts: [state.context.kind], command: true, events: [] },
      steps: [],
    } satisfies Pipeline);
  if (command.type === "stop") {
    await github.comment(
      `Stop requested for run \`${state.runId}\`. The current step may take time to exit.\n\n<!-- repocrew-stop:${state.runId} -->`,
      true,
    );
    state.status = "stopped";
    state.note = "Stopped by a maintainer. Start a new run when you are ready.";
  } else {
    state.status = "rejected";
    state.note = command.reason
      ? `Rejected: ${command.reason.slice(0, 900)}`
      : "Rejected by a maintainer.";
    await github.comment(
      `${inlineMarkdown(state.note)} Start a new run when you are ready.`,
    );
  }
  const step =
    pipeline.steps[
      state.stepIndex -
        (state.steps[pipeline.steps[state.stepIndex]?.id ?? ""]?.status ===
        "running"
          ? 0
          : 1)
    ];
  if (step && state.steps[step.id]) state.steps[step.id]!.status = "stopped";
  state.updatedAt = new Date().toISOString();
  await github.update(
    active.id,
    renderStatus(state, pipeline, project.config, logUrl),
  );
  return { state };
}

export async function stopRequested(
  github: Github,
  id: number,
  state: RunState,
  login: string,
  started: string,
) {
  const own = (record: Awaited<ReturnType<Github["getComment"]>>) =>
    record.user?.type === "Bot" && record.user.login === login;
  const comment = await github.getComment(id);
  if (own(comment) && decodeState(comment.body ?? "")?.status === "stopped")
    return true;
  const marker = `<!-- repocrew-stop:${state.runId} -->`;
  return (await github.controlsSince(started)).some(
    (record) => own(record) && record.body?.endsWith(marker),
  );
}
