// What a host's TypeScript driver needs: the case loop and the layers both sides stand on. run.sh
// copies this and <host>/driver.ts into a T3 Code checkout's packages/ directory.
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as TestHost from "../source-control-testing/src/TestSourceControlHost.ts";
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
    process.stdout.write(`RESULT ${JSON.stringify(out)}\n`);
  }
};

// Options unwrapped, errors as their data without causes, DateTimes as ISO strings.
export const plain = (value: any): any => {
  if (value === null || value === undefined || typeof value !== "object") return value;
  if (value._id === "Option") return value._tag === "Some" ? plain(value.value) : null;
  if (value._id === "DateTime" || value.epochMilliseconds !== undefined) return new Date(value.epochMilliseconds).toISOString();
  if (value instanceof Map) return plain(Object.fromEntries(value));
  if (value instanceof Set) return [...value].map(plain);
  if (Array.isArray(value)) return value.map(plain);
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(value)) if (key !== "cause" && key !== "stack") out[key] = plain(value[key]);
  return out;
};

export { NodeServices, TestHost };
