# Writing agents

Run `npx repocrew add-agent` or create `.github/repocrew/agents/<name>.md`. Match the frontmatter name to the filename and describe one clear job.

```markdown
---
name: api-reviewer
description: Review changes to public API behavior.
engine: claude
tools: read_only
output: verdict
---

Review changed API endpoints for regressions and missing tests. Give a
concrete file and consequence for each issue that needs a change.

{{task}}
```

The repository default engine applies when `engine` is omitted. Set `model`, `max_turns`, or `timeout_minutes` for an agent that needs its own settings. Check the model ID against the provider and account you use.

| Preset         | Capabilities                                        |
| -------------- | --------------------------------------------------- |
| `read_only`    | Read and search the isolated snapshot.              |
| `edit`         | Read and make file edits.                           |
| `edit_and_run` | Edit and run commands listed in `allowed_commands`. |

Give a shell allowlist specific prefixes such as `pnpm test`. Commands run in the engine container. Each step starts without installed dependencies, so an agent that runs tests also needs an install command that respects the lockfile, such as `npm ci` or `pnpm install --frozen-lockfile`. Avoid a bare `npm install` prefix: it would also let the agent add new packages. Repository workflow files and environment files are excluded from the agent workspace.

Use `{{task}}`, `{{instructions}}`, `{{repo.full_name}}`, `{{branch}}`, and values such as `{{steps.plan.summary}}` to supply context. See [writing pipelines](writing-pipelines.md) for the other variables. RepoCrew adds the JSON result contract automatically. Choose `summary` for plain output, `verdict` for review loops, or `review` for inline pull request comments.

Run `npx repocrew validate`, then commit the agent file in a pull request.
