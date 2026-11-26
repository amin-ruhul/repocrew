import { deflateRawSync, inflateRawSync } from "node:zlib";
import { z } from "zod";
import { STATUS_MARKER } from "../constants.js";
import { stateSchema } from "../schema/state.js";
import type { RunState } from "../schema/state.js";

const compressedState = z.strictObject({
  encoding: z.literal("deflate"),
  data: z
    .string()
    .max(65000)
    .regex(/^[a-zA-Z0-9_-]+$/),
});

export function encodeState(state: RunState, compress = false): string {
  const json = JSON.stringify(state);
  const payload = compress
    ? JSON.stringify({
        encoding: "deflate",
        data: deflateRawSync(json).toString("base64url"),
      })
    : json;
  return Buffer.from(payload).toString("base64url");
}

export function decodeState(body: string): RunState | undefined {
  if (!body.includes(STATUS_MARKER)) return undefined;
  const match = /^<!-- repocrew-state:([a-zA-Z0-9_-]{1,65000}) -->$/m.exec(
    body,
  );
  if (!match?.[1]) return undefined;
  try {
    const value: unknown = JSON.parse(
      Buffer.from(match[1], "base64url").toString("utf8"),
    );
    const envelope = compressedState.safeParse(value);
    const data: unknown = envelope.success
      ? JSON.parse(
          inflateRawSync(Buffer.from(envelope.data.data, "base64url"), {
            maxOutputLength: 4 * 1024 * 1024,
          }).toString("utf8"),
        )
      : value;
    const parsed = stateSchema.safeParse(data);
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
