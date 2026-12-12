# RepoCrew

RepoCrew runs AI agent pipelines in your GitHub Actions. Leave a comment such as `/crew fix` and get a draft pull request with the proposed change. The runner uses your repository’s GitHub secrets and the official Claude Code, Cursor, or Codex CLI.

## Quick start

Use Node.js 22 or newer, Git, and GitHub CLI. You need write access to the target repository. A repository admin can grant permission for Actions to create pull requests.

1. Clone the target repo and sign in with `gh auth login`.
2. Run `npx repocrew init`. Pick the pipelines and engine credentials you want to use.
3. Merge the **Add RepoCrew** pull request.
4. Open a small test issue and comment `/crew fix`.
5. Follow the sticky status comment. Review and test the draft PR when it appears.

The GitHub Action is `amin-ruhul/repocrew/packages/action@v1`. `npx repocrew init` uses that action after the `repocrew` package is on npm. To use this checkout directly, build it and pass the action reference explicitly.

```sh
pnpm install
pnpm build
cd /path/to/target-repo
node /path/to/repocrew/packages/cli/dist/index.js init --action-ref amin-ruhul/repocrew/packages/action@v1
```

## Built-in pipelines

| Command             | Where       | Result                                                       |
| ------------------- | ----------- | ------------------------------------------------------------ |
| `/crew fix`         | Issue       | Implements, tests, and reviews a fix, then opens a draft PR. |
| `/crew triage`      | Issue       | Classifies the issue, adds labels, and posts next steps.     |
| `/crew docs`        | Issue or PR | Updates documentation and opens a draft PR.                  |
| `/crew feature`     | Issue       | Posts a plan and waits for approval before making changes.   |
| `/crew review`      | PR          | Posts one focused review.                                    |
| `/crew peer-review` | PR          | Combines two independent reviews.                            |
| `/crew security`    | Issue or PR | Reports potential security regressions and defensive fixes.  |

Use `/crew help` to list installed commands. Use `/crew status` to find the latest run, `/crew approve` or `/crew reject` at a gate, and `/crew stop` to stop an active run.

## Develop locally

Use Node.js 24 for the pnpm workspace. The bundled CLI supports Node.js 22 and newer.

```sh
pnpm install
pnpm lint
pnpm typecheck
pnpm test
pnpm build
```

The unit and integration tests use mock engines, temporary Git repositories, and fake GitHub API responses. They run without provider accounts. A target checkout can also run a pipeline directly with `repocrew run fix --number 42 --local --mock /path/to/examples/fix-mock.json`.

| Directory          | Purpose                                                             |
| ------------------ | ------------------------------------------------------------------- |
| `packages/core`    | Schemas, commands, prompts, status, and pipeline execution.         |
| `packages/engines` | Official CLI adapters, process isolation, and the mock engine.      |
| `packages/action`  | GitHub events, permissions, Git operations, and the bundled action. |
| `packages/cli`     | Installer, configuration tools, and local runner.                   |
| `templates`        | The workflow and editable agent and pipeline files.                 |

## Documentation

- [Concepts](docs/concepts.md)
- [Writing agents](docs/writing-agents.md)
- [Writing pipelines](docs/writing-pipelines.md)
- [Engines and authentication](docs/engines-and-auth.md)
- [Security](docs/security.md)
- [CI on generated PRs](docs/ci-on-prs.md)
- [FAQ](docs/faq.md)
- [Troubleshooting](docs/troubleshooting.md)
