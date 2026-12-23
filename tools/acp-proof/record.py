#!/usr/bin/env python3
"""Records what the TypeScript ACP adapter is called with and what it emits, per replay fixture.
Run on a VM with a t3code checkout: record.py <t3code> <out>. Patches the adapter, runs the fixtures, restores it."""
import pathlib, subprocess, sys, os, shutil

root = pathlib.Path(sys.argv[1])
out = pathlib.Path(sys.argv[2]).resolve()
shutil.rmtree(out, ignore_errors=True)
out.mkdir(parents=True)
adapter = root / "packages/provider-acp/src/server/adapter.ts"
original = adapter.read_text()

helpers = r'''
import * as RecordFs from "node:fs";
const recordLine = (scenario: string, value: unknown) => {
  const dir = process.env.ACP_RECORD_DIR;
  if (dir) RecordFs.appendFileSync(`${dir}/${scenario}.jsonl`, `${JSON.stringify(value)}\n`);
};
'''

def sub(text, old, new, count=1):
    assert text.count(old) >= 1, old
    return text.replace(old, new, count)

s = sub(original, 'export const ACP_PROTOCOL', helpers + '\nexport const ACP_PROTOCOL')
s = sub(s, '  return ProviderAdapter.ProviderAdapterV2.of({', '''  const recordKey = () => (globalThis as { acpScenario?: string }).acpScenario ?? "unknown";
  const recorded = ProviderAdapter.ProviderAdapterV2.of({''')
# wrap the runtime that openSession returns
start = s.index('  const recorded = ProviderAdapter.ProviderAdapterV2.of({')
end = s.index('\n  });\n', start) + len('\n  });\n')
s = s[:end] + '''  return ProviderAdapter.ProviderAdapterV2.of({
    ...recorded,
    openSession: (input: ProviderAdapter.ProviderAdapterV2OpenSessionInput) =>
      Effect.suspend(() => {
        (globalThis as { acpScenario?: string }).acpScenario = String(input.threadId).split(":")[2];
        recordLine(recordKey(), { call: "openSession", input });
        return recorded.openSession(input);
      }).pipe(
        Effect.map((session) => {
          const wrapped: Record<string, unknown> = { ...session };
          for (const [name, member] of Object.entries(session)) {
            if (typeof member !== "function") continue;
            wrapped[name] = (...args: Array<unknown>) =>
              Effect.suspend(() => {
                recordLine(recordKey(), { call: name, input: args[0] });
                return (member as (...a: Array<unknown>) => Effect.Effect<unknown, unknown>)(...args).pipe(
                  Effect.tap((result) => Effect.sync(() => recordLine(recordKey(), { reply: name, result }))),
                  Effect.tapError((error) => Effect.sync(() => recordLine(recordKey(), { fail: name, error: String(error) }))),
                );
              });
          }
          return wrapped as unknown as typeof session;
        }),
      ),
  });
''' + s[end:]
s = sub(s, '        const emitProviderEvent = (event: ProviderAdapter.ProviderAdapterV2Event) =>\n',
        '        const emitProviderEvent = (event: ProviderAdapter.ProviderAdapterV2Event) =>\n          Effect.sync(() => recordLine((globalThis as { acpScenario?: string }).acpScenario ?? "unknown", { event })).pipe(Effect.andThen(\n')
i = s.index('          Effect.sync(() => recordLine((globalThis as { acpScenario?: string }).acpScenario ?? "unknown", { event }))')
j = s.index(';\n', i)
s = s[:j] + '))' + s[j:]
adapter.write_text(s)

tests = {"kiro": "Kiro", "fx": "Fx", "acpRegistry": "AcpRegistry"}
try:
    for driver, name in tests.items():
        d = out / driver
        d.mkdir(parents=True)
        env = dict(os.environ, ACP_RECORD_DIR=str(d))
        r = subprocess.run(["vp", "test", "run", f"src/orchestration-v2/testkit/{name}ReplayFixtures.integration.test.ts"], cwd=root / "apps/server", env=env, capture_output=True, text=True, timeout=500)
        print(driver, "ok" if r.returncode == 0 else "FAILED " + r.stdout[-3000:], {p.stem: len(p.read_text().splitlines()) for p in d.glob("*.jsonl")}, flush=True)
finally:
    adapter.write_text(original)
