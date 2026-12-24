// Asks the TypeScript policy code and `policy_oracle` the same questions and compares the answers.
// Copied into a checkout's apps/server/src/policy by diff.sh:  node zz-diff.ts <oracle> <rounds>
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ServerSettings, managedRuntimeModeDenial, ProviderDriverKind } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { parseTailscaleServeRoutesTo } from "@t3tools/tailscale";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import { loopbackBindAddress } from "../auth/utils.ts";
import { readManagedPolicyFile } from "@t3tools/shared/managedPolicyFile";
import { describePolicyForDiff } from "./zz-describe.ts";
import * as ManagedLimits from "./managedLimits.ts";
import * as ManagedPolicy from "./ManagedPolicy.ts";
import * as ManagedProviders from "./managedProviders.ts";
import { listManageableSettings } from "./managedSettings.ts";
import { managedUpdateRefusal } from "./managedUpdates.ts";
import { macosProfile, windowsAdml, windowsAdmx } from "./policyTemplates.ts";
import { type Case, cases } from "./zz-cases.ts";

const [oracle = "", rounds = "300"] = process.argv.slice(2);
const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "policy-diff-"));
const encode = Schema.encodeSync(ServerSettings);
const decode = Schema.decodeUnknownExit(ServerSettings);
// Member order counts too: it is what `t3 policy check` prints and the fingerprint hashes.
const sameText = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
const json = (value: unknown) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

const setPath = (tree: any, path: string, value: unknown) => {
  const next = structuredClone(tree);
  let node = next;
  const segments = path.split(".");
  for (const segment of segments.slice(0, -1)) node = node[segment] = typeof node[segment] === "object" && node[segment] !== null && !Array.isArray(node[segment]) ? node[segment] : {};
  node[segments.at(-1)!] = value;
  return next;
};

const run = <A>(effect: Effect.Effect<A, any, any>, platform = "linux") =>
  Effect.runPromise(
    effect.pipe(
      Effect.catch((error: any) => Effect.succeed({ error: error.message })),
      Effect.provideService(HostProcess.Platform, platform as NodeJS.Platform),
      Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ) as Effect.Effect<any>,
  );

const answer = (test: Case) =>
  Effect.gen(function* () {
    if (test.kind === "templates") return [windowsAdmx(), windowsAdml()];
    if (test.kind === "settings") {
      return listManageableSettings().map(([path, value]) => `${path} = ${value === undefined ? "(no default)" : JSON.stringify(value)}`).join("\n");
    }
    if (test.kind === "routes") {
      return json(parseTailscaleServeRoutesTo(test.text as string, { host: test.host as string, port: 3773 }) ?? null);
    }
    const policy =
      test.kind === "load"
        ? yield* ManagedPolicy.load(test.path as string)
        : yield* readManagedPolicyFile(test.path as string).pipe(Effect.flatMap((document) => ManagedPolicy.fromDocument("/p.json", document)));
    const out: Record<string, unknown> = {
      summary: policy.summary ?? null,
      described: describePolicyForDiff(policy, yield* ManagedPolicy.loadedPolicy(policy)),
    };
    const { document } = policy;
    if (document !== undefined) {
      const profile = macosProfile(document, { profile: "PROFILE", payload: "PAYLOAD" });
      out.profile = profile._tag === "Valid" ? profile.profile : profile.reason;
      out.modes = Object.fromEntries((["approval-required", "auto-accept-edits", "auto", "full-access"] as const).map((mode) => [mode, managedRuntimeModeDenial(policy.summary, mode) ?? ""]));
      out.refusals = [
        managedUpdateRefusal(document) ?? "",
        managedUpdateRefusal(document, "nightly") ?? "",
        ManagedProviders.disallowedDriverReason(policy.summary, ProviderDriverKind.make("cursor")) ?? "",
        ManagedProviders.disallowedDriverReason(policy.summary, ProviderDriverKind.make("codex")) ?? "",
        ManagedLimits.allowsConnect(policy),
        ManagedLimits.allowsRemoteClients(policy),
      ];
      out.hosts = yield* Effect.forEach(["-", "", "localhost", "127.0.0.1", "0.0.0.0", "[::1]", "LOCALHOST.", "box.local"], (host) =>
        ManagedLimits.checkServerReachability(policy, {
          authPolicy: loopbackBindAddress(host === "-" ? undefined : host) === undefined ? "remote-reachable" : "loopback-browser",
          host: host === "-" ? undefined : host,
          tailscaleServeEnabled: false,
        }).pipe(Effect.catch((error) => Effect.succeed(error.message))),
      );
    }
    if (test.file !== undefined) {
      const stored = decode(policy.settings.withDefaults(test.file));
      if (Exit.isFailure(stored)) return { ...out, settings: "refused" };
      out.settings = encode(stored.value);
      out.effective = encode(policy.providers.applyLimits(policy.settings.applyLocks(stored.value)));
      out.writes = (test.writes as ReadonlyArray<Record<string, unknown>>).map((patch) => {
        let tree: unknown = encode(stored.value);
        let sent: unknown = {};
        for (const [path, value] of Object.entries(patch)) {
          tree = setPath(tree, path, value);
          sent = setPath(sent, path, value);
        }
        const next = decode(tree);
        if (Exit.isFailure(next)) return "refused";
        const vetted = policy.settings.vetWrite(stored.value, next.value, sent);
        if (vetted._tag === "Locked") return `locked ${vetted.path}`;
        const providers = policy.providers.vetWrite(stored.value, vetted.settings);
        if (providers._tag === "Locked") return `locked ${providers.path}`;
        if (providers._tag === "Disallowed") return `disallowed ${providers.instanceId} ${providers.label}`;
        const atomic = new Set(test.atomic as ReadonlyArray<string>);
        return {
          kept: encode(providers.settings),
          file: policy.settings.keepStored?.({}, providers.settings, test.file, (key) => atomic.has(key)) ?? null,
        };
      });
    }
    return out;
  });

const all: Array<Case> = cases(Number(rounds)).map((test, index) => {
  if (test.kind !== "document") return test;
  const path = NodePath.join(dir, `${index}.json`);
  NodeFS.writeFileSync(path, test.text as string);
  return { ...test, path, atomic: ["backgroundActivity", "defaultModelSelection", "textGenerationModelSelection"] };
});
// Through the file reader: what is on disk decides, down to its bytes and permissions.
const file = (name: string, contents: string | Buffer) => {
  const path = NodePath.join(dir, name);
  NodeFS.writeFileSync(path, contents);
  return path;
};
const good = '{"schemaVersion":1,"organization":"Example Corp"}';
const unreadable = file("unreadable.json", good);
NodeFS.chmodSync(unreadable, 0);
NodeFS.symlinkSync(NodePath.join(dir, "gone"), NodePath.join(dir, "dangling.json"));
NodeFS.symlinkSync(file("target.json", good), NodePath.join(dir, "link.json"));
NodeFS.mkdirSync(NodePath.join(dir, "folder.json"));
NodeFS.mkdirSync(NodePath.join(dir, "locked"));
file("locked/policy.json", good);
NodeFS.chmodSync(NodePath.join(dir, "locked"), 0);
for (const path of [
  NodePath.join(dir, "missing.json"),
  file("good.json", good),
  file("bom.json", `\ufeff${good}`),
  file("latin1.json", Buffer.from('{"schemaVersion":1,"organization":"Soci\xe9t\xe9"}', "latin1")),
  file("empty.json", ""),
  unreadable,
  NodePath.join(dir, "dangling.json"),
  NodePath.join(dir, "link.json"),
  NodePath.join(dir, "folder.json"),
  NodePath.join(dir, "locked/policy.json"),
  `${NodePath.join(dir, "good.json")}/policy.json`,
]) {
  all.push({ kind: "load", path });
}

const input = all.map((test) => JSON.stringify(test)).join("\n");
const started = performance.now();
const child = NodeChildProcess.spawnSync(oracle, [], { input, maxBuffer: 2 ** 31 - 1, encoding: "utf8" });
const oracleMs = Math.round(performance.now() - started);
const answers = child.stdout.split("\n");
const counts = new Map<string, number>();
let differ = 0;
for (const [index, test] of all.entries()) {
  const expected = json(await run(answer(test), (test.platform as string) ?? "linux"));
  let actual: unknown = answers[index];
  try {
    actual = JSON.parse(answers[index]!);
  } catch {}
  const outcome = test.kind === "document" ? (expected?.error === undefined ? "document accepted" : "document refused") : test.kind;
  counts.set(outcome, (counts.get(outcome) ?? 0) + 1);
  for (const write of expected?.writes ?? []) {
    const verdict = typeof write === "string" ? `write ${write.split(" ")[0]}` : "write allowed";
    counts.set(verdict, (counts.get(verdict) ?? 0) + 1);
  }
  if (sameText(actual, expected)) continue;
  differ++;
  if (differ > 12) continue;
  console.log(`DIFFER ${JSON.stringify({ ...test, writes: undefined }).slice(0, 900)}`);
  if (expected?.error !== undefined || (actual as any)?.error !== undefined) {
    console.log(`  ts    ${expected?.error ?? "accepted"}\n  blood ${(actual as any)?.error ?? "accepted"}`);
    continue;
  }
  const keys = expected !== null && typeof expected === "object" && actual !== null && typeof actual === "object" ? new Set([...Object.keys(expected), ...Object.keys(actual)]) : [""];
  for (const key of keys) {
    const [want, got] = key === "" ? [expected, actual] : [expected[key], (actual as any)[key]];
    if (sameText(want, got)) continue;
    if (key === "writes") {
      want?.forEach((item: unknown, at: number) => {
        if (!sameText(item, got?.[at])) console.log(`  write ${JSON.stringify((test.writes as any)[at])}\n    ts    ${show(item, got?.[at])}\n    blood ${show(got?.[at], item)}`);
      });
    } else console.log(`  ${key}\n    ts    ${show(want, got)}\n    blood ${show(got, want)}`);
  }
}
function show(value: any, other: any): string {
  if (value === null || other === null || typeof value !== "object" || typeof other !== "object") return JSON.stringify(value)?.slice(0, 700) ?? "undefined";
  return Object.keys(value).filter((key) => !sameText(value[key], other?.[key])).map((key) => `${key}: ${JSON.stringify(value[key])?.slice(0, 600)}`).join("; ");
}
NodeFS.chmodSync(NodePath.join(dir, "locked"), 0o700);
NodeFS.rmSync(dir, { recursive: true });
console.log(`${all.length} cases, ${differ} differ; oracle ${oracleMs} ms, exit ${child.status}; ${[...counts].map(([name, count]) => `${name} ${count}`).join(", ")}`);
process.exitCode = differ === 0 && child.status === 0 ? 0 : 1;
