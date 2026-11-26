import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { execa } from "execa";

export function privatePath(path: string) {
  return (
    path.split("/").some((part) => {
      const name = part.toLowerCase();
      return (
        name === ".git" ||
        name.startsWith(".env") ||
        name === ".cursor" ||
        name === ".claude" ||
        name === ".codex" ||
        name === ".mcp.json" ||
        name === "node_modules"
      );
    }) || /^\.github\/(?:workflows|repocrew)(?:\/|$)/i.test(path)
  );
}

async function safeSource(root: string, path: string) {
  const segments = path.split("/");
  let current = root;
  for (const [index, segment] of segments.entries()) {
    current = join(current, segment);
    const entry = await lstat(current).catch(() => undefined);
    if (
      !entry ||
      (index === segments.length - 1 ? !entry.isFile() : !entry.isDirectory())
    )
      return undefined;
  }
  return current;
}

async function listFiles(root: string, dir = ""): Promise<string[]> {
  const collected: string[] = [];
  for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
    const path = dir ? `${dir}/${entry.name}` : entry.name;
    if (privatePath(path)) continue;
    if (entry.isDirectory()) collected.push(...(await listFiles(root, path)));
    else if (entry.isFile()) collected.push(path);
  }
  return collected;
}

async function writeFileTo(from: string, root: string, path: string) {
  let targetParent = root;
  const segments = path.split("/");
  const name = segments.pop()!;
  for (const segment of segments) {
    targetParent = join(targetParent, segment);
    const existing = await lstat(targetParent).catch(() => undefined);
    if (existing && !existing.isDirectory())
      throw new Error("Use regular directories for agent edits.");
    if (!existing) await mkdir(targetParent);
  }
  const target = join(targetParent, name);
  const existing = await lstat(target).catch(() => undefined);
  if (existing && !existing.isFile())
    throw new Error("Use regular files for agent edits.");
  await copyFile(from, target);
}

export async function withWorkspace<T>(
  cwd: string,
  temp: string,
  write: boolean,
  secrets: string[],
  run: (snapshot: string) => Promise<T>,
  accept: (result: T) => boolean = () => true,
): Promise<T> {
  await mkdir(temp, { recursive: true });
  const snapshot = await mkdtemp(join(temp, "workspace-"));
  try {
    const list = await execa(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { cwd },
    );
    const original = new Set<string>();
    for (const path of new Set(list.stdout.split("\0").filter(Boolean))) {
      if (privatePath(path)) continue;
      const source = await safeSource(cwd, path);
      if (!source) continue;
      original.add(path);
      const target = join(snapshot, path);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(source, target);
    }
    const result = await run(snapshot);
    if (write && accept(result)) {
      const files = new Set(await listFiles(snapshot));
      const additions = [...files].filter((path) => !original.has(path));
      if (additions.length) {
        const ignored = await execa("git", ["check-ignore", "-z", "--stdin"], {
          cwd,
          input: additions.join("\0") + "\0",
          reject: false,
        });
        if ((ignored.exitCode ?? 2) > 1)
          throw new Error("Check .gitignore before accepting agent edits.");
        for (const path of ignored.stdout.split("\0")) files.delete(path);
      }
      const updates: [string, string][] = [];
      for (const path of files) {
        const source = join(snapshot, path);
        const existing = await safeSource(cwd, path);
        const content = await readFile(source);
        if (existing && content.equals(await readFile(existing))) continue;
        if (secrets.some((value) => value && content.includes(value))) {
          throw new Error(
            "An agent edit contained a credential. Review the engine logs and try again.",
          );
        }
        updates.push([source, path]);
      }
      for (const path of original) {
        if (
          !files.has(path) &&
          !(await lstat(join(snapshot, path)).catch(() => undefined))
        ) {
          await rm(join(cwd, path), { force: true });
        }
      }
      for (const [source, path] of updates)
        await writeFileTo(source, cwd, path);
    }
    return result;
  } finally {
    await rm(snapshot, { recursive: true, force: true });
  }
}
