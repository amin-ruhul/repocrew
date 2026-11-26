# FAQ

## Who pays for a run?

Your account covers GitHub Actions and any engine usage under the provider’s plan. RepoCrew charges no subscription.

## Can I combine engines?

Yes. Configure your credentials and set `engine` on individual agents. The peer-review installer can pair two engines or choose two models from the same engine.

## What if a run makes no changes?

RepoCrew posts a summary on the issue or PR and skips opening a PR when the work branch has an empty diff.

## Can I preview locally?

Yes. Run `npx repocrew run <pipeline> --number N --local --mock <script.json>`. The CLI prints GitHub effects as a preview. Editing agents can change the local checkout. Use a fixture or separate worktree for a disposable run.

## How do I stop a run?

Comment `/crew stop`. RepoCrew records the request in GitHub and checks it between steps and before committing an agent’s changes. Run `/crew status` to check the state.
