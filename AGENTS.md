# AGENTS.md — instructions for the coding agent

You are building **RepoCrew**. The full product and technical spec is in [`SPEC.md`](./SPEC.md).
Read it completely before writing code. It is the source of truth.

## How to work
1. Build milestone by milestone (SPEC §16: M1 → M5). Do not start the next milestone until the
   current one's tests pass and its "Done when" line is met (use the mock engine where a real
   account is not available).
2. Decisions are already made in the spec. Do not stop to ask. If something is truly unspecified,
   choose the simplest option that keeps the security rules (SPEC §11, §12), write the choice in
   `docs/decisions.md` (one line each), and continue.
3. Third-party CLI flags (Claude Code, Cursor CLI, Codex CLI, GitHub Actions versions) may have
   changed since the spec was written. Check `--help` / official docs and use the current
   equivalent. Keep each adapter's flag mapping in one small function with a comment linking the docs.
4. Keep `packages/core` free of side effects (no network, no fs writes except via injected interfaces).

## Commands
- Install: `pnpm install`
- Build all: `pnpm build` (the action bundle `packages/action/dist/index.js` must be rebuilt and committed)
- Test: `pnpm test`
- Lint / types: `pnpm lint && pnpm typecheck`

## Conventions
- TypeScript strict, ESM, Node 22+. zod for every external input (YAML, frontmatter, comments, state, agent JSON).
- Small files, clear names, no clever abstractions. Comments explain *why*.
- User-facing messages: plain, simple English (many users are non-native speakers). Always say what to do next.
- Never log or persist secrets. Use `core.setSecret` for every secret value in the action.

## Hard rules (never break)
- No RepoCrew server, database or telemetry.
- Never collect, store or proxy user tokens; never modify engine CLIs.
- Never push to the default branch; never auto-merge.
- Agents never receive the GitHub token or other engines' secrets.
- Read `.github/repocrew/**` only from the default branch.
- Every loop is bounded.
