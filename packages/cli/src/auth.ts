import { confirm, password, select } from "@clack/prompts";
import { execa } from "execa";
import { CONFIG_DIRECTORY, loadProject, parseConfig } from "@repocrew/core";
import type { Auth } from "@repocrew/engines";
import { requiredSecrets } from "@repocrew/engines";
import { stringify } from "yaml";
import {
  currentActionRef,
  diskReader,
  renderWorkflow,
  WORKFLOW_PATH,
  write,
} from "./files.js";
import { answer, interactive } from "./prompts.js";
import { getWorkflowPermissions, gh, repository } from "./repository.js";
import type { Repository } from "./repository.js";

export type LoginEngine = "claude" | "cursor" | "codex";
export const defaultModels: Record<LoginEngine, string> = {
  claude: "sonnet",
  cursor: "auto",
  codex: "gpt-5",
};
export const engineNames: Record<LoginEngine, string> = {
  claude: "Claude Code",
  cursor: "Cursor",
  codex: "Codex",
};

export async function chooseClaudeAuth() {
  return answer<Auth>(
    await select<Auth>({
      message: "Which Claude credential do you use?",
      options: [
        { label: "Personal subscription", value: "subscription" },
        { label: "Anthropic API key", value: "api_key" },
      ],
    }),
  );
}

export function secretCommand(repo: Repository, name: string) {
  return `gh secret set ${name} --repo ${repo.name}`;
}

export async function configureSecret(
  repo: Repository,
  engine: LoginEngine,
  auth: Auth,
) {
  const [name] = requiredSecrets(engine, auth);
  if (!name) return;
  const manual = secretCommand(repo, name);
  if (!interactive()) {
    console.log(`Run ${manual} to enter the credential securely.`);
    return;
  }
  if (name === "CLAUDE_CODE_OAUTH_TOKEN") {
    try {
      // Claude displays the personal token in its own terminal session.
      const result = await execa("claude", ["setup-token"], {
        cwd: repo.root,
        stdio: "inherit",
        reject: false,
      });
      if (result.exitCode !== 0)
        throw new Error("Claude setup-token exited unsuccessfully.");
    } catch {
      throw new Error(
        `Install Claude Code, run claude setup-token, then run ${manual}.`,
      );
    }
  }
  const value = answer(
    await password({
      message: `Paste your ${name}`,
      validate: (text) => (text.trim() ? undefined : "Enter a credential."),
    }),
  );
  try {
    const result = await execa(
      "gh",
      ["secret", "set", name, "--repo", repo.name],
      {
        cwd: repo.root,
        input: value.trim(),
        stdout: "ignore",
        stderr: "ignore",
        timeout: 90000,
        reject: false,
      },
    );
    if (result.exitCode !== 0) throw new Error("GitHub rejected the secret.");
  } catch {
    throw new Error(
      `GitHub could not set the secret. Check your repository access, then run ${manual}.`,
    );
  }
  console.log(`Set ${name} in ${repo.name}.`);
}

export async function checkPrSetting(repo: Repository, offer: boolean) {
  let setting;
  try {
    setting = await getWorkflowPermissions(repo);
  } catch {
    console.log(
      "Check Settings → Actions → General → Allow GitHub Actions to create and approve pull requests. Repository admin access is needed.",
    );
    return false;
  }
  if (setting.can_approve_pull_request_reviews) return true;
  const fix =
    "Enable Allow GitHub Actions to create and approve pull requests under Settings → Actions → General.";
  console.log(fix);
  if (
    !offer ||
    !interactive() ||
    !answer(
      await confirm({
        message: "Enable this GitHub Actions setting for this repository?",
        initialValue: false,
      }),
    )
  )
    return false;
  try {
    await gh(repo.root, [
      "api",
      "-X",
      "PUT",
      `repos/${repo.name}/actions/permissions/workflow`,
      "-f",
      `default_workflow_permissions=${setting.default_workflow_permissions}`,
      "-F",
      "can_approve_pull_request_reviews=true",
    ]);
  } catch {
    console.log(
      "GitHub could not change the setting. Check your repository access and organization policy.",
    );
    return false;
  }
  return true;
}

export async function login(
  cwd: string,
  engine: LoginEngine,
  authChoice?: Auth,
) {
  if (engine !== "claude" && authChoice === "subscription")
    throw new Error("Use an API key for this engine.");
  const repo = await repository(cwd);
  const project = await loadProject(diskReader(repo.root));
  const auth =
    engine === "claude"
      ? (authChoice ??
        (interactive()
          ? await chooseClaudeAuth()
          : (project.config.engines.claude?.auth ?? "subscription")))
      : "api_key";
  await configureSecret(repo, engine, auth);
  const path = `${CONFIG_DIRECTORY}/config.yml`;
  const source = stringify({
    ...project.config,
    engines: {
      ...project.config.engines,
      [engine]: {
        auth,
        model: project.config.engines[engine]?.model ?? defaultModels[engine],
      },
    },
  });
  const config = parseConfig(source);
  const workflow = await renderWorkflow(
    config,
    project.pipelines.values(),
    await currentActionRef(repo.root),
  );
  await write(repo.root, path, source, true);
  await write(repo.root, WORKFLOW_PATH, workflow, true);
  console.log(
    "Commit the config and workflow in a pull request. Merge it before running RepoCrew again.",
  );
}
