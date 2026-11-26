import { join } from "node:path";
import { readFile } from "node:fs/promises";
import * as core from "@actions/core";
import * as github from "@actions/github";
import { z } from "zod";
import { makeMock, redact, SECRET_INPUTS } from "@repocrew/engines";
import { renderJobSummary } from "./summary.js";
import { runAction } from "./run.js";
import { basicAuth, githubRemote } from "./branch.js";

const payloadSchema = z.object({
  repository: z.object({
    default_branch: z.string().min(1).max(240),
  }),
});

async function main() {
  const token = core.getInput("github_token", { required: true });
  const secretValues = Object.fromEntries(
    Object.entries(SECRET_INPUTS).map(([name, input]) => [
      name,
      core.getInput(input),
    ]),
  );
  const secrets = [
    token,
    basicAuth(token),
    ...Object.values(secretValues),
  ].filter(Boolean);
  for (const secret of secrets) core.setSecret(secret);
  const sanitize = redact(secrets);
  try {
    const payload = payloadSchema.parse(github.context.payload);
    const repository = github.context.repo;
    const runUrl = `${github.context.serverUrl}/${repository.owner}/${repository.repo}/actions/runs/${github.context.runId}`;
    const script = process.env.MOCK_SCRIPT;
    const result = await runAction({
      api: github.getOctokit(token),
      cwd: process.env.GITHUB_WORKSPACE ?? process.cwd(),
      repository,
      defaultBranch: payload.repository.default_branch,
      eventName: github.context.eventName,
      payload: github.context.payload,
      dispatch: {
        actor: github.context.actor,
        number: core.getInput("number"),
        pipeline: core.getInput("pipeline"),
        instructions: core.getInput("instructions"),
      },
      logUrl: runUrl,
      secretValues,
      appSlug: core.getInput("app_slug"),
      remote: githubRemote(github.context.serverUrl, repository, token),
      temp: join(process.env.RUNNER_TEMP ?? "/tmp", "repocrew"),
      sanitize,
      log: (line) => core.info(sanitize(line).replaceAll("::", "：：")),
      group: (title, run) => core.group(title, run),
      mock: script ? makeMock(await readFile(script, "utf8")) : undefined,
    });
    core.setOutput("status", result.status);
    core.setOutput("run_id", result.state?.runId ?? "");
    core.setOutput("pr_url", result.state?.prUrl ?? "");
    if (result.state) {
      await core.summary.addRaw(renderJobSummary(result.state)).write();
    }
    if (result.status === "failed")
      core.setFailed(
        "RepoCrew failed. Check the issue comment and the step logs.",
      );
  } catch (error) {
    core.setOutput("status", "failed");
    core.setFailed(
      sanitize(error instanceof Error ? error.message : String(error)),
    );
  }
}

void main();
