import { isCancel } from "@clack/prompts";

export function answer<T>(value: T | symbol): T {
  if (isCancel(value))
    throw new Error(
      "Setup canceled. Run the command again when you are ready.",
    );
  return value;
}

export function interactive() {
  return Boolean(process.stdin.isTTY && process.stdout.isTTY);
}
