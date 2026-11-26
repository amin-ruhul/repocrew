import { lstat, mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { nameSchema, usageSchema } from "@repocrew/core";
import type { EngineAdapter } from "./types.js";

const editPath = z
  .string()
  .max(240)
  .refine((path) =>
    path
      .split("/")
      .every((segment) =>
        Boolean(segment && !segment.startsWith(".") && !/[\\\0]/.test(segment)),
      ),
  );
const mockScript = z.record(
  nameSchema,
  z
    .array(
      z.strictObject({
        finalText: z.string().max(100000),
        exitCode: z.number().int().min(0).max(255).default(0),
        usage: usageSchema.optional(),
        edits: z.record(editPath, z.string().max(100000)).optional(),
      }),
    )
    .max(100),
);

export function makeMock(source: string): EngineAdapter {
  const script = mockScript.parse(JSON.parse(source));
  const offsets = new Map<string, number>();
  return {
    id: "mock",
    requiredSecrets: () => [],
    async install() {},
    async run(options) {
      const index = offsets.get(options.name) ?? 0;
      const response = script[options.name]?.[index];
      if (!response)
        throw new Error(
          `Add response ${index + 1} for agent ${options.name} to the mock script.`,
        );
      offsets.set(options.name, index + 1);
      if (
        options.tools === "read_only" &&
        Object.keys(response.edits ?? {}).length
      ) {
        throw new Error("Remove file edits from the read-only mock response.");
      }
      for (const [path, content] of Object.entries(response.edits ?? {})) {
        let target = options.cwd;
        for (const part of path.split("/")) {
          target = join(target, part);
          const file = await lstat(target).catch(() => undefined);
          if (file?.isSymbolicLink())
            throw new Error("Use a regular file for mock edits.");
        }
        await mkdir(dirname(target), { recursive: true });
        await writeFile(target, content);
      }
      return response;
    },
  };
}
