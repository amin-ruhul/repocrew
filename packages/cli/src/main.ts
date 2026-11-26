import { Command, Option } from "commander";
import { loadProject, VERSION } from "@repocrew/core";
import { login } from "./auth.js";
import { doctor } from "./doctor.js";
import { actionRefSchema, diskReader } from "./files.js";
import { addAgent, addPipeline, list, upgrade } from "./manage.js";
import { gitRoot } from "./repository.js";
import { run } from "./run.js";
import { init } from "./setup.js";

const cli = new Command()
  .name("repocrew")
  .version(VERSION)
  .description("Run AI agent pipelines in your own GitHub Actions.");

cli
  .command("init")
  .description("Add RepoCrew to a GitHub repository.")
  .option("--yes", "Use defaults")
  .option("--pipelines <names>", "Comma-separated built-in pipelines")
  .option("--engines <names>", "Comma-separated engine credentials")
  .option("--default-engine <name>", "Default engine for agents")
  .option("--no-commit", "Write files without committing")
  .option("--no-secrets", "Skip secret setup")
  .option("--action-ref <ref>", "Use a published RepoCrew action ref")
  .action((options) => init(process.cwd(), options));

cli
  .command("login <engine>")
  .description("Configure a repository secret for claude, cursor, or codex.")
  .addOption(
    new Option("--auth <method>", "Claude authentication method").choices([
      "subscription",
      "api_key",
    ]),
  )
  .action((engine, options) => {
    if (!["claude", "cursor", "codex"].includes(engine))
      throw new Error("Choose claude, cursor, or codex.");
    return login(process.cwd(), engine, options.auth);
  });
cli
  .command("add-agent [name]")
  .description("Create an agent from a starter prompt.")
  .action((name) => addAgent(process.cwd(), name));
cli
  .command("add-pipeline [name]")
  .description("Create a pipeline using the setup wizard.")
  .action((name) => addPipeline(process.cwd(), name));
cli
  .command("validate")
  .description("Check the local RepoCrew configuration.")
  .action(async () => {
    const project = await loadProject(diskReader(await gitRoot(process.cwd())));
    console.log(
      `Valid RepoCrew configuration (${project.agents.size} agents, ${project.pipelines.size} pipelines).`,
    );
  });
cli
  .command("doctor")
  .description("Check repository settings, workflow, and secret names.")
  .action(() => doctor(process.cwd()));
cli
  .command("run <pipeline>")
  .description("Dispatch a pipeline on GitHub or run it locally.")
  .requiredOption("--number <number>", "Issue or pull request number")
  .option("--instructions <text>", "Extra instructions for the agents")
  .option("--local", "Use the local checkout")
  .option("--mock <script.json>", "Use scripted responses in a local run")
  .option("--context <kind>", "Local context: issue or pull_request")
  .action((pipeline, options) => run(process.cwd(), pipeline, options));
cli
  .command("upgrade")
  .description("Regenerate the workflow for this CLI version.")
  .option(
    "--action-ref <ref>",
    "Use a different published RepoCrew action ref",
    (value) => actionRefSchema.parse(value),
  )
  .option("--show-template-diffs", "Show differences from bundled templates")
  .action((options) => upgrade(process.cwd(), options));
cli
  .command("list")
  .description("Show the installed pipelines and engines.")
  .action(() => list(process.cwd()));

cli.parseAsync().catch((error: unknown) => {
  console.error(
    error instanceof Error
      ? error.message
      : "RepoCrew could not finish. Check the command and try again.",
  );
  process.exitCode = 1;
});
