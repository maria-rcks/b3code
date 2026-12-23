// The case loop of a TypeScript driver, for packages that need nothing else (the issue trackers).
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as readline from "node:readline";

export interface Case {
  readonly name: string;
  readonly op: string;
  readonly args: any;
  readonly settings: any;
  readonly cwd: string;
}

/** `run` returns a promise of the operation's value and rejects with its typed error. */
export const serve = async (run: (input: Case) => Promise<unknown>) => {
  for await (const line of readline.createInterface({ input: process.stdin })) {
    const input = JSON.parse(line) as Case;
    let out: unknown;
    try {
      out = { ok: plain(await run(input)) };
    } catch (error) {
      out = { err: plain(error) };
    }
    // readline also ends a line at these two.
    process.stdout.write(`RESULT ${JSON.stringify(out).replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029")}\n`);
  }
};

// Options unwrapped, errors as their data without causes, DateTimes as ISO strings.
export const plain = (value: any): any => {
  if (value === null || value === undefined || typeof value !== "object") return value;
  if (Option.isOption(value)) return Option.isSome(value) ? plain(value.value) : null;
  if (DateTime.isDateTime(value)) return new Date(value.epochMilliseconds).toISOString();
  if (value instanceof Map) return plain(Object.fromEntries(value));
  if (value instanceof Set) return [...value].map(plain);
  if (Array.isArray(value)) return value.map(plain);
  const out: Record<string, unknown> = {};
  // A pull request has a `stack` too.
  const dropped = value instanceof Error ? ["cause", "stack"] : ["cause"];
  for (const key of Object.keys(value)) if (!dropped.includes(key)) out[key] = plain(value[key]);
  return out;
};
