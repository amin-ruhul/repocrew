# Security

RepoCrew runs inside a repository’s GitHub Actions. GitHub stores the repository secrets. RepoCrew has no backend or telemetry. The action registers secret masks and filters known secret values before writing logs, publishing agent results, or accepting agent edits.

A commenter needs a configured author association and GitHub write, maintain, or admin permission. RepoCrew reads its configuration from the default branch’s Git ref. Keep the workflow and RepoCrew configuration under normal review rules.

Agents run in separate containers on an isolated snapshot of the source files. They do not receive the GitHub credential. The snapshot excludes Git metadata, local engine settings, workflow files, RepoCrew settings, and environment files. Treat the commands in each agent’s allowlist as code you trust to run, including the scripts those commands invoke.

Fork runs are disabled by default. To inspect a fork PR, enable `access.allow_fork_prs` on the default branch and ask a maintainer to run a read-only pipeline with a PR comment. The runner reads the diff through GitHub and gives the agent a snapshot of the default branch. GitHub may withhold secrets or write access from automatic fork PR workflows. [GitHub Actions workflow events](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows).

RepoCrew checks a branch’s prefix and protection rules before it pushes. It uses a generated work branch and opens a draft pull request by default. Review and test the proposed change through your usual process.
