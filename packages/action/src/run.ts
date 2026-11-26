import { loadProject, TRIGGER_PREFIX } from "@repocrew/core";
import type { Pipeline } from "@repocrew/core";
import {
  activeState,
  botLogin,
  control,
  help,
  latestState,
} from "./controls.js";
import type { Sticky } from "./controls.js";
import { resolveEvent } from "./event.js";
import { defaultSha, gitReader } from "./git.js";
import { currentDefaultBranch, githubEffects } from "./github.js";
import { failed, outcome, runPipeline, skipped } from "./pipeline-run.js";
import type { ActionOptions, Outcome } from "./pipeline-run.js";

export async function runAction(options: ActionOptions): Promise<Outcome> {
  const { api, repository, cwd } = options;
  const defaultBranch = await currentDefaultBranch(api, repository);
  options = { ...options, defaultBranch };
  let project;
  let sha;
  try {
    sha = await defaultSha(cwd, defaultBranch);
    project = await loadProject(gitReader(cwd, sha));
  } catch (error) {
    const trigger = resolveEvent(
      options.eventName,
      options.payload,
      TRIGGER_PREFIX,
      options.dispatch,
    );
    if (trigger) {
      const github = githubEffects(api, repository, trigger.number);
      if (await github.permitted(trigger.user))
        await github.comment(
          `RepoCrew could not load its configuration. Run \`npx repocrew validate\` on the default branch and fix these errors:\n\n${options.sanitize((error as Error).message)}`,
        );
    }
    throw error;
  }
  const { config, pipelines } = project;
  const trigger = resolveEvent(
    options.eventName,
    options.payload,
    config.trigger_prefix,
    options.dispatch,
  );
  if (!trigger) return skipped;
  const github = githubEffects(api, repository, trigger.number);
  if (
    (trigger.association &&
      !config.access.allowed_associations.some(
        (value) => value === trigger.association,
      )) ||
    !(await github.permitted(trigger.user))
  ) {
    if (trigger.commentId) {
      await github.dislike(trigger.commentId);
      await github.comment(
        "Only maintainers can run RepoCrew here. Ask a maintainer to run this command.",
      );
    }
    return skipped;
  }
  const command = trigger.command;
  if (command?.type === "help") {
    await github.comment(help(project));
    return skipped;
  }
  const issue = await github.issue();
  const kind =
    trigger.kind === "unknown"
      ? issue.pull_request
        ? "pull_request"
        : "issue"
      : trigger.kind;
  const context = { kind, number: trigger.number };
  const sticky = await latestState(
    github,
    issue.comments,
    botLogin(options.appSlug),
    context,
  );
  let selected: Pipeline[];
  let resume: Sticky | undefined;
  if (command && command.type !== "start") {
    const result = await control(
      command.type === "reject"
        ? { ...command, reason: options.sanitize(command.reason) }
        : command,
      github,
      project,
      sticky,
      options.logUrl,
    );
    if (!result.resume) return result.state ? outcome(result.state) : skipped;
    resume = result.resume;
    const pipeline = pipelines.get(resume.state.pipeline);
    if (!pipeline) {
      await github.comment(
        `This pipeline was removed. Use \`${config.trigger_prefix} reject\` to clear the pause.`,
      );
      return failed;
    }
    selected = [pipeline];
  } else {
    const current = activeState(sticky, config);
    if (current) {
      if (command)
        await github.comment(
          current.state.status === "paused"
            ? `A run is paused. Use \`${config.trigger_prefix} approve\`, \`${config.trigger_prefix} reject\` or \`${config.trigger_prefix} stop\` first.`
            : `A run is active. Use \`${config.trigger_prefix} status\` to check it.`,
        );
      return skipped;
    }
    const prefix = config.trigger_prefix;
    if (trigger.event)
      selected = [...pipelines.values()].filter((p) =>
        p.trigger.events.includes(trigger.event!),
      );
    else {
      const pipeline =
        command?.type === "start" ? pipelines.get(command.pipeline) : undefined;
      if (!pipeline || !pipeline.trigger.command) {
        await github.comment(help(project));
        return skipped;
      }
      if (!pipeline.trigger.contexts.includes(kind)) {
        const target = pipeline.trigger.contexts
          .join(" or ")
          .replaceAll("pull_request", "pull request");
        await github.comment(
          `Use \`${prefix} ${pipeline.name}\` on a supported context (${target}). Try \`${prefix} help\` for other pipelines.`,
        );
        return skipped;
      }
      selected = [pipeline];
    }
  }
  let last = skipped;
  for (const pipeline of selected) {
    last = await runPipeline({
      options,
      project,
      pipeline,
      trigger,
      context,
      github,
      issue,
      sha,
      resume,
    });
    if (last.status !== "done") return last;
  }
  return last;
}
