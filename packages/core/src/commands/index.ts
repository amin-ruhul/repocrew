import { z } from "zod";
import { STATUS_MARKER, TRIGGER_PREFIX } from "../constants.js";

const name = z
  .string()
  .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/)
  .max(48);
export type Command =
  | { type: "start"; pipeline: string; instructions: string }
  | { type: "reject"; reason: string }
  | { type: "help" }
  | { type: "status" }
  | { type: "stop" }
  | { type: "approve" };

export function parseCommand(
  body: string,
  prefix = TRIGGER_PREFIX,
): Command | undefined {
  if (body.includes(STATUS_MARKER)) return undefined;
  const [firstLine = ""] = body.split(/\r?\n/, 1);
  const [command = "", verb = "", ...remainder] = firstLine
    .trim()
    .split(/[\t ]+/);
  if (command.toLowerCase() !== prefix.toLowerCase()) return undefined;
  const word = verb.toLowerCase();
  const instructions = remainder.join(" ").slice(0, 4000);
  switch (word) {
    case "reject":
      return { type: "reject", reason: instructions };
    case "help":
    case "status":
    case "stop":
    case "approve":
      return { type: word };
    default:
      return name.safeParse(word).success
        ? { type: "start", pipeline: word, instructions }
        : { type: "help" };
  }
}
