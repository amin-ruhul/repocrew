# Writing pipelines

Run `npx repocrew add-pipeline` or create a YAML file under `.github/repocrew/pipelines/`. The filename and the `name` value form the command.

```yaml
name: small-fix
description: Implement and review a small fix.
trigger:
  contexts: [issue]
workspace: branch
steps:
  - id: implement
    agent: coder
  - id: review
    agent: reviewer
    on_verdict:
      changes_requested: { goto: implement, max_rounds: 2 }
  - id: publish
    type: open_pr
```

Each step needs a unique ID. A review loop jumps to an earlier step and needs a limit at or below `limits.max_review_rounds`. A run can still open a draft when the review limit is reached. The PR makes the unresolved verdict visible.

| Step          | Fields                                              |
| ------------- | --------------------------------------------------- |
| `agent`       | `agent`, optional `input` and `on_verdict`          |
| `parallel`    | `agents`, a list of read-only agents                |
| `approval`    | `message`, shown to maintainers when the run pauses |
| `comment`     | `template`                                          |
| `label`       | `from`, the earlier agent step with labels          |
| `post_review` | `from`, the earlier agent step with a review result |
| `open_pr`     | Optional `title` and `body_template`                |

Set `when: issue` or `when: pull_request` on a step in a pipeline that serves both contexts. `open_pr` needs a branch workspace and a pipeline that includes the issue context. When such a pipeline runs on a same-repository PR, the generated PR targets its head branch.

Template variables include `task`, `instructions`, `trigger_prefix`, `repo.full_name`, `repo.default_branch`, `context.kind`, `context.number`, `issue.title`, `issue.body`, `pr.title`, `pr.body`, `pr.diff`, `pr.files`, and `branch`. Use `steps.<id>.summary`, `steps.<id>.verdict`, `steps.<id>.results.<agent>.summary`, `previous.summary`, or `review_feedback` for earlier results. Use `{{#if value}}` and `{{/if}}` for optional text.

Automatic events are `issues.opened`, `pull_request.opened`, and `pull_request.ready_for_review`. Run `npx repocrew upgrade` after editing events, then commit the YAML and the workflow in a pull request.
