# CI on RepoCrew pull requests

A PR created with the repository’s default `GITHUB_TOKEN` may need a maintainer’s approval before its workflows run. A user-owned GitHub App installation token can trigger the normal PR checks. [GitHub Actions token behavior](https://docs.github.com/en/actions/how-tos/security-for-github-actions/security-guides/automatic-token-authentication).

1. Create a GitHub App under your organization or personal account and disable webhooks if you only use it for RepoCrew.
2. Give the app repository permissions for Contents, Issues, and Pull requests at **Read and write**.
3. Install it on the target repository.
4. Set the repository Actions variable `REPOCREW_APP_ID` to the app ID.
5. Generate a private key and save it as the Actions secret `REPOCREW_APP_PRIVATE_KEY`.

The generated workflow requests only the current repository and uses the installation token just for GitHub operations. Keep the app identity consistent while a pipeline is paused, since RepoCrew resumes from status comments written by that bot.
