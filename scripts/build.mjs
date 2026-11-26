import { chmod, cp, mkdir, rm } from "node:fs/promises";
import { build } from "esbuild";

const targets = [
  ["packages/action/src/main.ts", "packages/action/dist/index.js", ""],
  [
    "packages/cli/src/main.ts",
    "packages/cli/dist/index.js",
    "#!/usr/bin/env node\n",
  ],
];

await Promise.all(
  targets.map(([entry, outfile, shebang]) =>
    build({
      entryPoints: [entry],
      outfile,
      bundle: true,
      format: "esm",
      platform: "node",
      target: "node22",
      legalComments: "inline",
      banner: {
        js: `${shebang}import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);`,
      },
    }),
  ),
);

await chmod("packages/cli/dist/index.js", 0o755);
await cp("README.md", "packages/cli/dist/README.md");
await cp("LICENSE", "packages/cli/dist/LICENSE");
await rm("packages/cli/dist/templates", { recursive: true, force: true });
await mkdir("packages/cli/dist/templates", { recursive: true });
await cp("templates", "packages/cli/dist/templates", { recursive: true });
