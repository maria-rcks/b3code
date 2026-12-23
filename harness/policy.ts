// Starts the TypeScript and the Blood server with the same managed policy and settings file and
// compares what each does: whether it starts, its exit code and refusal, what clients are told, the
// effective settings, which writes are refused, the settings file afterwards, the runtime record and
// the `tailscale` commands it runs.
//   harness/run.sh <vm> 'T3_BLOOD=~/path/t3-blood node policy.ts'
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { sleep } from "./lib/clock.ts";
import { exchange, Rpc } from "./lib/rpc.ts";
import { freePort, target, type Target } from "./lib/server.ts";

interface Scenario {
  readonly name: string;
  readonly policy: unknown;
  readonly host?: string;
  readonly settings?: unknown;
  readonly writes?: ReadonlyArray<unknown>;
  /** Saves scheduled tasks and calls hook URLs, and lists the providers. */
  readonly work?: true;
  /** What the fake `tailscale serve status --json` prints; `{port}` is the server's. */
  readonly serve?: string;
}

const base = { schemaVersion: 1, organization: "Example Corp" };
const lock = (value: unknown) => ({ value, locked: true });
const fill = (value: unknown) => ({ value, locked: false });
const mine = {
  enableAgentBrowserAccess: true,
  defaultRuntimeMode: "full-access",
  providerInstances: {
    codex: { driver: "codex", environment: [{ name: "HTTPS_PROXY", value: "http://mine", sensitive: false }], config: { launchArgs: "--mine" } },
    cur: { driver: "cursor", enabled: false },
  },
};
const writes = [
  { patch: { enableAgentBrowserAccess: true } },
  { patch: { enableAgentBrowserAccess: false, branchNamePrefix: "x/" } },
  { patch: { defaultRuntimeMode: "auto" } },
  { patch: { defaultAutoPull: true } },
  { patch: { defaultAutoPull: false } },
  { patch: {}, providerInstanceMutation: { operation: "create", instanceId: "cur2", instance: { driver: "cursor", enabled: true } } },
  { patch: {}, providerInstanceMutation: { operation: "create", instanceId: "codex2", instance: { driver: "codex", config: { launchArgs: "--mine" } } } },
  { patch: { projectSettingsOverrides: { p: { enableAgentBrowserAccess: true } } } },
];
const local = { clients: ["desktop", "local-browser"] };
const route = (proxy: string) => JSON.stringify({ Web: { "box.tailnet.ts.net:443": { Handlers: { "/": { Proxy: proxy } } } } });

const scenarios: Array<Scenario> = [
  { name: "no policy", policy: undefined, settings: mine, writes },
  { name: "locks and defaults", policy: { ...base, supportUrl: "https://it.example/t3", settings: { enableAgentBrowserAccess: lock(false), defaultAutoPull: fill(true), idleCompaction: fill("beforeCacheExpires") } }, settings: mine, writes },
  { name: "defaults on a fresh home", policy: { ...base, settings: { defaultAutoPull: fill(true), defaultRuntimeMode: fill("approval-required") } }, settings: {}, writes },
  { name: "a ceiling", policy: { ...base, limits: { maxRuntimeMode: "auto-accept-edits" } }, settings: mine, writes },
  {
    name: "providers",
    policy: { ...base, limits: { providers: { allowedDrivers: ["codex", "claudeAgent"], instances: { codex: { locked: true, launchArgs: "--strict-config", environment: [{ name: "HTTPS_PROXY", value: "http://gateway" }] } } } } },
    settings: { ...mine, textGenerationModelSelection: { instanceId: "cur", model: "grok" } },
    writes,
  },
  { name: "capabilities and updates", policy: { ...base, limits: { webhookTasks: false, telemetry: false, connect: false, previewTunnel: false, updates: { mode: "auto", feedUrl: "https://u.example/t3?token=1", allowNightly: false } } } },
  { name: "local clients only", policy: { ...base, limits: local }, serve: "null" },
  { name: "local clients only, a Tailscale route here", policy: { ...base, limits: local }, serve: route("http://127.0.0.1:{port}") },
  { name: "local clients only, a Tailscale route that may be ours", policy: { ...base, limits: local }, serve: route("http://localhost:{port}") },
  { name: "local clients only, Tailscale unreadable", policy: { ...base, limits: local }, serve: "nonsense" },
  { name: "local clients only, on every interface", policy: { ...base, limits: local }, host: "0.0.0.0" },
  { name: "desktop only", policy: { ...base, limits: { clients: ["desktop"] } } },
  { name: "not JSON", policy: "{ nope" },
  { name: "an unknown limit", policy: { ...base, limits: { futureLimit: true } } },
  { name: "an unknown setting", policy: { ...base, settings: { nope: lock(1) } } },
  { name: "a credential", policy: { ...base, settings: { providerInstances: lock({ g: { driver: "antigravity", config: { apiKey: "corp-key" } } }) } } },
  { name: "an unknown driver", policy: { ...base, limits: { providers: { allowedDrivers: ["nope"] } } } },
];

scenarios.push(
  { name: "work without a policy", policy: undefined, work: true },
  { name: "work with webhooks off and a ceiling", policy: { ...base, limits: { webhookTasks: false, maxRuntimeMode: "auto-accept-edits" } }, work: true },
  { name: "work with one provider allowed", policy: { ...base, limits: { providers: { allowedDrivers: ["opencode"] } } }, work: true },
);

const REFUSAL = /(T3 Code cannot use the managed policy[^\n]*?fixes this\.|Example Corp's policy does not allow[^\n]*)/;

const observe = async (server: Target, scenario: Scenario) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "t3p-"));
  const port = await freePort();
  const at = (...parts: string[]) => path.join(root, ...parts);
  for (const dir of ["base/userdata", "home", "bin", "project", "work"]) fs.mkdirSync(at(dir), { recursive: true });
  const policyPath = at("policy.json");
  if (scenario.policy !== undefined) {
    fs.writeFileSync(policyPath, typeof scenario.policy === "string" ? scenario.policy : JSON.stringify(scenario.policy));
  }
  if (scenario.settings !== undefined) fs.writeFileSync(at("base/userdata/settings.json"), JSON.stringify(scenario.settings));
  // Records what it is asked; `off` empties the config, as the real CLI's does.
  fs.writeFileSync(at("serve.json"), (scenario.serve ?? "null").replace("{port}", `${port}`));
  fs.writeFileSync(
    at("bin/tailscale"),
    `#!/bin/sh\ncase "$*" in\n"status --json") echo '{"BackendState":"Running","Self":{"DNSName":"box.tailnet.ts.net."}}';;\n"serve status --json") echo "$*" >> ${at("calls")}; cat ${at("serve.json")};;\n*off) echo "$*" >> ${at("calls")}; echo null > ${at("serve.json")};;\n*) echo "$*" >> ${at("calls")};;\nesac\n`,
    { mode: 0o755 },
  );
  const child = spawn(server.argv[0]!, [...server.argv.slice(1), "serve", "--base-dir", at("base"), "--port", `${port}`, "--host", scenario.host ?? "127.0.0.1", at("project")], {
    cwd: server.cwd,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: `${at("bin")}:${process.env.PATH}`,
      HOME: at("home"),
      USER: os.userInfo().username,
      SHELL: "/bin/bash",
      LANG: "C.UTF-8",
      OTEL_SDK_DISABLED: "true",
      T3CODE_TELEMETRY_ENABLED: "false",
      T3CODE_DEV_SEED: "0",
      T3CODE_DEV_MANAGED_POLICY_PATH: policyPath,
    },
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (output += chunk));
  let code: number | null | undefined;
  // Not `exit`: what it printed last may still be in the pipe.
  child.on("close", (exit) => (code = exit));
  let credential: string | undefined;
  for (let i = 0; i < 6000 && code === undefined && credential === undefined; i++) {
    credential = /^Token: (\S+)$/m.exec(output)?.[1];
    await sleep(10);
  }
  // Paths and ports differ between the two runs.
  const plain = (value: unknown) => JSON.parse((JSON.stringify(value) ?? "null").replaceAll(root, "<root>").replaceAll(`${port}`, "<port>"));
  const calls = () => (fs.existsSync(at("calls")) ? fs.readFileSync(at("calls"), "utf8").trim().split("\n") : []);
  const seen: Record<string, unknown> = {};
  if (credential === undefined) {
    seen.exit = code ?? "never started";
    // The TypeScript server wraps its log lines; the message itself has single spaces.
    seen.refusal = REFUSAL.exec(output.replace(/\u001b\[[0-9;]*m/g, ""))?.[1] ?? output.slice(-1200);
  } else {
    const origin = `http://127.0.0.1:${port}`;
    const rpc = await Rpc.connect(origin, await exchange(origin, credential));
    const ask = async (method: string, payload: unknown = {}): Promise<any> => {
      const exit = await rpc.request(method, payload).done;
      return exit._tag === "Success" ? exit.value : { error: exit.cause.map((cause) => cause.error ?? cause._tag) };
    };
    const config = await ask("server.getConfig");
    seen.managedPolicy = config.managedPolicy ?? null;
    seen.authPolicy = config.auth.policy;
    seen.settings = await ask("server.getSettings");
    seen.configSettings = config.settings;
    seen.writes = [];
    for (const write of scenario.writes ?? []) {
      const answer = await ask("server.updateSettings", write);
      (seen.writes as Array<unknown>).push(answer.error === undefined ? { ok: answer } : answer);
    }
    seen.file = scenario.settings === undefined ? null : JSON.parse(fs.readFileSync(at("base/userdata/settings.json"), "utf8"));
    // Set once a load sees a project, and the TypeScript server adds one for its folder while it starts.
    if (seen.file !== null) delete (seen.file as Record<string, unknown>).projectSettingsFolded;
    if (scenario.work) {
      const task = (extra: object) => ({
        title: "T", prompt: "p", enabled: true, schedule: { type: "interval", everyMs: 3_600_000 }, projectId: "p", workspaceStrategy: { type: "root" },
        modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" }, runtimeMode: "approval-required", interactionMode: "default", ...extra,
      });
      const hook = { type: "webhook", signature: null };
      const saved = await ask("scheduledTasks.upsert", task({ enabled: false, schedule: hook }));
      const answers = [
        saved,
        await ask("scheduledTasks.upsert", task({ schedule: hook })),
        await ask("scheduledTasks.upsert", task({ runtimeMode: "full-access" })),
        await ask("scheduledTasks.setEnabled", { id: saved.task?.id ?? "nope", enabled: true }),
        await ask("server.prepareAcpRegistryAgent", { agentId: "no such agent" }),
      ];
      // Commands follow the ceiling whoever sends them.
      await ask("projects.mutate", { type: "project.create", commandId: "policy-project", projectId: "policy-project", title: "P", workspaceRoot: at("work") });
      let sent = 0;
      const command = async (type: string, fields: object) => {
        const answer = await ask("orchestration.dispatchCommand", { type, commandId: `policy-${sent++}`, ...fields });
        return answer.error === undefined ? "taken" : answer;
      };
      seen.threads = [];
      for (const runtimeMode of ["approval-required", "auto-accept-edits", "full-access"])
        (seen.threads as unknown[]).push(await command("thread.create", {
          threadId: `t-${runtimeMode}`, projectId: "policy-project", title: "T", createdBy: "user", creationSource: "web", modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" },
          runtimeMode, interactionMode: "default", branch: null, worktreePath: null,
        }));
      for (const runtimeMode of ["auto-accept-edits", "full-access"])
        (seen.threads as unknown[]).push(await command("thread.runtime-mode.set", { threadId: "t-approval-required", runtimeMode }));
      const url = saved.task?.webhook?.path as string | undefined;
      const hooks = [];
      for (const hookPath of [url, "/api/hooks/nope/token", "/api/hooks/wf-nope/token"]) {
        if (hookPath === undefined) continue;
        const response = await fetch(`${origin}${hookPath}`, { method: "POST", body: "{}" });
        hooks.push([response.status, response.headers.get("x-t3-hook-outcome"), (await response.text()).replace(/delivery:[0-9a-f-]+/, "<delivery>")]);
      }
      const drop = (value: any): any => Array.isArray(value) ? value.map(drop) : value !== null && typeof value === "object" ? Object.fromEntries(Object.entries(value).filter(([key]) => !["id", "path", "taskId", "createdAt", "updatedAt", "nextRunAt"].includes(key)).map(([key, item]) => [key, drop(item)])) : value;
      seen.tasks = drop(answers);
      seen.hooks = hooks;
      // Whether a driver is there depends on what each server ships; who the policy shuts out does not.
      seen.shutOut = config.providers.filter((provider: any) => provider.unavailableReason?.includes("policy")).map((provider: any) => [provider.instanceId, provider.availability, provider.unavailableReason]).sort();
    }
    seen.runtime = JSON.parse(fs.readFileSync(at("base/userdata/server-runtime.json"), "utf8")).managedPolicy;
    rpc.close();
  }
  seen.tailscale = calls();
  if (code === undefined) {
    child.kill("SIGTERM");
    for (let i = 0; i < 1500 && code === undefined; i++) await sleep(10);
    if (code === undefined) child.kill("SIGKILL");
  }
  fs.rmSync(root, { recursive: true, force: true });
  return plain(seen);
};

const canonical = (value: any): any =>
  Array.isArray(value) ? value.map(canonical) : value !== null && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])])) : value;
const same = (a: unknown, b: unknown) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const differences = (want: any, got: any, at: string): string[] => {
  if (same(want, got)) return [];
  if (want === null || got === null || typeof want !== "object" || typeof got !== "object") return [`${at}\n      ts    ${JSON.stringify(want)}\n      blood ${JSON.stringify(got)}`];
  return [...new Set([...Object.keys(want), ...Object.keys(got)])].flatMap((key) => differences(want[key], got[key], `${at}.${key}`));
};

let differ = 0;
const results = await Promise.all(
  scenarios.map(async (scenario) => {
    const [ts, blood] = await Promise.all([observe(target("ts-src"), scenario), observe(target("blood"), scenario)]);
    return { scenario, ts, blood };
  }),
);
for (const { scenario, ts, blood } of results) {
  const found = differences(ts, blood, "");
  if (found.length > 0) differ++;
  const what = ts.exit === undefined ? `starts, ${ts.writes.length} writes (${ts.writes.filter((write: any) => write.error).length} refused)` : `exit ${ts.exit}: ${ts.refusal}`;
  console.log(`${found.length === 0 ? "same  " : "DIFFER"} ${scenario.name}: ${what}${ts.tailscale.length > 0 ? ` [${ts.tailscale.join("; ")}]` : ""}`);
  for (const line of found.slice(0, 12)) console.log(`    ${line}`);
}
console.log(`${results.length} scenarios, ${differ} differ`);
process.exit(differ === 0 ? 0 : 1);
