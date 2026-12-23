// Records every value the contracts tests decode, keyed by schema.
import * as fs from "node:fs";
import { afterAll, vi } from "vite-plus/test";
const seen = vi.hoisted(() => [] as Array<[unknown, unknown]>);
vi.mock("effect/Schema", async (original) => {
  const actual = await original<Record<string, any>>();
  const wrap = (name: string) => (schema: unknown, ...rest: unknown[]) => {
    const run = actual[name](schema, ...rest);
    return (input: unknown, ...more: unknown[]) => {
      seen.push([schema, input]);
      return run(input, ...more);
    };
  };
  const names = Object.keys(actual).filter((n) => /^decode(Unknown)?(Sync|Effect|Exit|Result|Option|Promise)$/.test(n));
  return { ...actual, ...Object.fromEntries(names.map((n) => [n, wrap(n)])) };
});
afterAll(async () => {
  const index: Record<string, unknown> = await import("../src/index.ts");
  const byIdentity = new Map(Object.entries(index).map(([name, value]) => [value, name]));
  const lines: string[] = [];
  for (const [schema, input] of seen) {
    const name = byIdentity.get(schema);
    if (!name) continue;
    try {
      const text = JSON.stringify(input);
      if (text !== undefined && text.length < 100_000) lines.push(`${name}\t${text}\n`);
    } catch {}
  }
  fs.appendFileSync(new URL("./fixtures.ndjson", import.meta.url), lines.join(""));
});
