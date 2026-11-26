# Concepts

A **pipeline** is a YAML recipe. Its steps can run agents, apply issue labels, publish comments or reviews, wait for approval, and open a draft pull request. An **agent** is a Markdown prompt with settings for one role. An **engine** runs that prompt using the official Claude Code, Cursor, or Codex CLI.

The installer writes the generated workflow to `.github/workflows/repocrew.yml` and stores agents, pipelines, and settings under `.github/repocrew/`. Review these files through ordinary pull requests. GitHub Actions reads the settings from the default branch for each run.

Comment `/crew fix focus on the parser tests` to pass a short instruction to every agent. RepoCrew reads the first line. The command prefix is configurable. Run `repocrew upgrade` after changing the prefix, engine credentials, automatic triggers, or job timeout.

For an issue, agents receive the title, body, and up to 20 recent human comments. For a PR, they receive its title, description, changed filenames, and a diff capped at 200 KB. RepoCrew marks this content as untrusted task data.

The sticky comment tracks progress and retains the information needed to resume a paused run. An approval expires after 14 days. Use `/crew status` to see the latest run. GitHub’s workflow summary includes durations and any usage figures provided by the engine.
