# Implementation decisions

- Engine processes run in dedicated Docker containers on GitHub's Linux runner so they cannot inherit the action process environment or access its files.
- The action reference uses the placeholder `OWNER/repocrew` until a publisher is assigned. `init`, `upgrade` and `login` refuse to write a workflow with the placeholder; set `ACTION_REF` in `packages/core/src/constants.ts` before releasing, or pass `--action-ref`.
- Codex runs with `--sandbox danger-full-access` inside the engine container. Codex's Linux sandbox needs user namespaces, which the locked-down container does not allow. The container enforces the preset instead: a read-only workspace mount for `read_only` agents, and the command guard for every shell command and patch.
- Each agent step starts from a clean copy without `node_modules`. The built-in coder and tester agents may run lockfile installs (`npm ci`, `pnpm install --frozen-lockfile`, `yarn install --frozen-lockfile`, `yarn install --immutable`) before checks. Installs stay inside the step's copy and are never committed.
- A step can declare `when: issue` or `when: pull_request` so a single security pipeline can post the right result in either context.
- The generated workflow routes stop requests to a separate concurrency group so they can interrupt a running pipeline.
- Changes to a paused pipeline’s settings or checkpoint invalidate its approval so the maintainer can review and start a fresh run.
- Local runs execute against the current checkout, leave proposed file edits for inspection, and print GitHub effects.
- The npm package bundles the CLI and templates so installed users need no pnpm workspace.
- Long approval states are compressed inside the versioned comment marker when needed. The run fails with a configuration fix if its saved state cannot fit.
- The open-source implementation uses the MIT license.
