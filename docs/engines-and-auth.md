# Engines and authentication

| Engine      | Authentication        | Repository secret         |
| ----------- | --------------------- | ------------------------- |
| Claude Code | Personal subscription | `CLAUDE_CODE_OAUTH_TOKEN` |
| Claude Code | Anthropic API key     | `ANTHROPIC_API_KEY`       |
| Cursor      | Cursor API key        | `CURSOR_API_KEY`          |
| Codex       | OpenAI API key        | `OPENAI_API_KEY`          |

Run `npx repocrew login claude`, `npx repocrew login cursor`, or `npx repocrew login codex` to configure a secret. The CLI passes the hidden input to `gh secret set` over standard input. Commit any resulting workflow or config updates through a pull request.

For Claude subscription auth, install the official Claude Code CLI locally, then use `claude setup-token` to create a token. Subscription tokens are personal. For a shared team or organization workflow, use an Anthropic API key. Claude Code usage in CI may count toward a separate allowance on eligible plans. [Anthropic legal and compliance](https://code.claude.com/docs/en/legal-and-compliance), [Claude Code GitHub Actions](https://code.claude.com/docs/en/github-actions).

Create your Cursor key in your Cursor account settings. [Cursor CLI authentication](https://cursor.com/docs/cli/reference/authentication).

Create an OpenAI API key in your API project for Codex. RepoCrew v1 supports API-key auth for Codex. [Codex authentication](https://developers.openai.com/codex/auth).

GitHub Actions builds a container for each engine used by the pipeline. Each container runs the official CLI and receives only its own provider credential. Codex runs with its own sandbox turned off (`danger-full-access`) because that sandbox cannot start inside the container; the container itself enforces each agent's tools preset. For a real local run, start Docker and export the selected provider credential in your shell. Use a [mock script](../examples/fix-mock.json) to test without calling an engine.
