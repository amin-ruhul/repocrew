# Troubleshooting

| Symptom                                      | What to do                                                                                                           |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| A command is ignored                         | Put the command on the first line, confirm the setup PR was merged, and ask a maintainer to run `/crew help`.        |
| The workflow reports a missing engine        | Run `npx repocrew login <engine>` and merge the resulting config changes.                                            |
| The workflow cannot open a PR                | Run `npx repocrew doctor` and check the repository’s Actions pull request setting.                                   |
| RepoCrew says a branch is protected          | Choose an unprotected prefix in `git.branch_prefix` and merge the config change.                                     |
| A gate refuses to resume                     | Run `/crew status`. If the run expired, the config changed, or the work branch moved, reject it and start a new run. |
| The CLI cannot start an engine locally       | Start Docker, then check the engine’s credential or use `--mock`.                                                    |
| An agent has invalid output                  | Check the step logs and confirm the specified engine and model can follow the required JSON contract.                |
| GitHub checks do not start on a generated PR | Ask a maintainer to approve the workflow run or configure the optional GitHub App.                                   |

Run `npx repocrew validate` to check local agent and pipeline files. Run `npx repocrew upgrade` after changing workflow settings.
