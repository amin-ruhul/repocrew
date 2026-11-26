# Implementation decisions

- Engine processes run in dedicated Docker containers on GitHub's Linux runner so they cannot inherit the action process environment or access its files.
- The action reference uses the placeholder `repocrew/repocrew` until a publisher is assigned. Change it before releasing or pass an explicit action ref to the installer.
- A step can declare `when: issue` or `when: pull_request` so a single security pipeline can post the right result in either context.
- The generated workflow routes stop requests to a separate concurrency group so they can interrupt a running pipeline.
- Changes to a paused pipeline’s settings or checkpoint invalidate its approval so the maintainer can review and start a fresh run.
- Local runs execute against the current checkout, leave proposed file edits for inspection, and print GitHub effects.
- The npm package bundles the CLI and templates so installed users need no pnpm workspace.
- Long approval states are compressed inside the versioned comment marker when needed. The run fails with a configuration fix if its saved state cannot fit.
- The open-source implementation uses the MIT license.
