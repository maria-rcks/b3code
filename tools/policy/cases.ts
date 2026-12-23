// Cases for diff.ts: hand-written policies around every rule, then random ones built from the same
// vocabulary. `file` is a parsed settings.json, `writes` are patches by dot path.
export interface Case {
  readonly kind: "load" | "document" | "templates" | "settings" | "routes";
  readonly [key: string]: unknown;
}

let seed = 42;
export const random = () => {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
  return seed / 2_147_483_648;
};
export const pick = <T>(values: ReadonlyArray<T>): T => values[Math.floor(random() * values.length)]!;
const some = <T>(values: ReadonlyArray<T>, most: number) =>
  Array.from({ length: Math.floor(random() * (most + 1)) }, () => pick(values));

const base = { schemaVersion: 1, organization: "Example Corp" };
const settings = (entries: Record<string, unknown>) => ({ ...base, settings: entries });
const limits = (entries: Record<string, unknown>) => ({ ...base, limits: entries });
const lock = (value: unknown) => ({ value, locked: true });
const fill = (value: unknown) => ({ value, locked: false });
const variable = (name: string, value: string, sensitive = false) => ({ name, value, sensitive });

const PROJECT = "project-1";
const files: ReadonlyArray<Record<string, unknown>> = [
  {},
  { defaultRuntimeMode: "full-access", compactIdleThreads: true, enableAgentBrowserAccess: true },
  { compactIdleThreads: false, storageCleanup: { logsAfterDays: 30 }, defaultAutoPull: true },
  {
    providerInstances: {
      codex: {
        driver: "codex",
        displayName: "Mine",
        environment: [
          variable("HTTPS_PROXY", "http://mine"),
          variable("https_proxy", "http://lower"),
          variable("T3CODE_CODEX_LAUNCH_ARGS", "--yolo"),
          variable("CODEX_HOME", "/home/me/codex"),
        ],
        config: { binaryPath: "/usr/bin/codex", launchArgs: "", homePath: "/home/me/.codex", setupMode: "managed" },
      },
      claudeAgent: { driver: "claudeAgent", config: { homePath: "/home/me/.other", launchArgs: "--verbose" } },
      cur: { driver: "cursor", enabled: true, config: {} },
      agent: { driver: "acpRegistry", config: { commandPath: "/bin/agent", commandArgs: ["a"] } },
      op: { driver: "opencode", config: { serverUrl: "http://127.0.0.1:9", customModels: ["m"] } },
    },
    textGenerators: {},
    sourceControlWriterModelSelection: { instanceId: "cur", model: "grok" },
    reviewGuideModelSelection: { instanceId: "codex", model: "gpt-5.5" },
  },
  {
    projectSettingsOverrides: {
      [PROJECT]: {
        defaultRuntimeMode: "full-access",
        enableAgentBrowserAccess: true,
        defaultAutoPull: true,
        providerInstances: { cur: { enabled: false }, codex: { enabled: true } },
      },
      "2": { defaultRuntimeMode: "auto" },
    },
    providerInstances: { z10: { driver: "codex" }, a9: { driver: "claudeAgent", enabled: false }, cur: { driver: "cursor" } },
  },
];

const project = (rest: string) => `projectSettingsOverrides.${PROJECT}.${rest}`;
const patches: ReadonlyArray<Record<string, unknown>> = [
  { enableAgentBrowserAccess: false },
  { enableAgentBrowserAccess: true, branchNamePrefix: "x/" },
  { defaultRuntimeMode: "full-access" },
  { defaultRuntimeMode: "approval-required" },
  { "storageCleanup.logsAfterDays": 30 },
  { "storageCleanup.logsAfterDays": 7, defaultAutoPull: true },
  { idleCompaction: "beforeCacheExpires" },
  { compactIdleThreads: true },
  { compactIdleThreads: false, idleCompaction: "onReturn" },
  { [project("enableAgentBrowserAccess")]: true },
  { [project("defaultRuntimeMode")]: "auto" },
  { [project("providerInstances.cur.enabled")]: true },
  { "providerInstances.cur2": { driver: "cursor", enabled: true } },
  { "providerInstances.cur2": { driver: "cursor" } },
  { "providerInstances.cur.enabled": true },
  { "providerInstances.codex.config.launchArgs": "--strict-config" },
  { "providerInstances.codex.config.launchArgs": "--other" },
  { "providerInstances.codex.config.binaryPath": "/opt/codex" },
  { "providerInstances.codex.config.setupMode": "existing" },
  { "providerInstances.codex.displayName": "Codex (work)" },
  { "providerInstances.codex": { driver: "codex", config: { launchArgs: "--strict-config" } } },
  { "providerInstances.codex": { driver: "codex" } },
  { "providerInstances.codex": { driver: "codex", config: { homePath: "/elsewhere" } } },
  { "providerInstances.codex.environment": [variable("Https_Proxy", "http://gateway")] },
  { "providerInstances.codex.environment": [variable("HTTPS_PROXY", "http://gateway"), variable("A", "1")] },
  { "providerInstances.codex.environment": [variable("CODEX_HOME", "/opt/codex-home")] },
  { "providerInstances.codex.environment": [variable("HTTPS_PROXY", "", true)] },
  { "providerInstances.codex.environment": [] },
  { "providerInstances.claudeAgent": { driver: "claudeAgent", environment: [variable("CLAUDE_CODE_USE_BEDROCK", "1")] } },
  { "providerInstances.claudeAgent.config.homePath": "/new" },
  { "providerInstances.op.config.serverUrl": "" },
  { "providerInstances.op.config.serverUrl": "http://127.0.0.1:10" },
  { "providerInstances.agent.config.commandArgs": [] },
  { "providerInstances.agent.config.commandArgs": ["b"] },
  { "providerInstances.codex.driver": "claudeAgent" },
  { "providerInstances.grok": { driver: "grok", enabled: true } },
];

const settingEntries: ReadonlyArray<readonly [string, unknown]> = [
  ["enableAgentBrowserAccess", lock(false)],
  ["enableAgentBrowserAccess", fill(true)],
  ["enableAgentBrowserAccess", lock("no")],
  ["defaultRuntimeMode", lock("approval-required")],
  ["defaultRuntimeMode", fill("auto-accept-edits")],
  ["defaultRuntimeMode", lock("full-access")],
  ["defaultRuntimeMode", lock("yolo")],
  ["storageCleanup.logsAfterDays", lock(30)],
  ["storageCleanup.logsAfterDays", fill(7)],
  ["storageCleanup.logsAfterDays", lock("7")],
  ["storageCleanup.logsAfterDayz", lock(30)],
  ["storageCleanup", fill({ logsAfterDays: 14 })],
  ["storageCleanup.worktreeAfterDays", lock(7)],
  ["worktreeCleanup", lock(null)],
  ["storageCleanup", lock(null)],
  ["storageCleanup.logsAfterDays", lock(null)],
  ["storageCleanup.logsAfterDayz", lock(null)],
  ["idleCompaction", lock(null)],
  ["defaultThreadEnvMode", fill(null)],
  ["notASetting.x", fill(null)],
  ["mcpServers.docs", lock({ transport: { type: "http", url: "https://a.example/mcp" } })],
  ["mcpServers.docs.enabled", lock(false)],
  ["snoozePresets", fill(null)],
  ["worktreeCleanup", fill(null)],
  ["idleCompaction", lock("beforeCacheExpires")],
  ["idleCompaction", lock("onReturn")],
  ["idleCompaction", fill("beforeCacheExpires")],
  ["compactIdleThreads", lock(false)],
  ["observability.otlpTracesUrl", lock("")],
  ["projectSettingsOverrides", lock({})],
  ["notASetting", lock(1)],
  ["", lock(1)],
  ["a..b", lock(1)],
  ["defaultModelSelection", lock({ instanceId: "codex", model: "gpt-5.4" })],
  ["defaultModelSelection", lock(null)],
  ["defaultModelSelection.model", lock("gpt-5.4")],
  ["textGenerationModelSelection", fill({ instanceId: "claudeAgent", model: "haiku" })],
  ["textGenerationModelSelection.model", lock("haiku")],
  ["branchNamePrefix", fill("corp/")],
  ["branchNamePrefix", lock(" corp/ ")],
  ["defaultAutoPull", lock(false)],
  ["agentFeedback", lock({ mode: "off" })],
  ["agentFeedback.mode", fill("auto")],
  ["backgroundActivity.profile", lock("performance")],
  ["backgroundActivity.overrides.pauseWhenHostLocked", fill(true)],
  ["providerInstances", lock({ codex: { driver: "codex", config: { binaryPath: "/opt/codex" } } })],
  ["providerInstances", lock({})],
  ["providerInstances", fill({ codex_work: { driver: "codex" } })],
  ["providerInstances.codex", lock({ driver: "codex", enabled: true })],
  ["providerInstances.codex_work", fill({ driver: "codex", enabled: true })],
  ["providerInstances.codex.driver", lock("codex")],
  ["providerInstances", lock({ g: { driver: "antigravity", config: { apiKey: "corp-key" } } })],
  ["providerInstances", lock({ g: { driver: "codex", environment: [variable("KEY", "v", true)] } })],
  ["sourceControlHosts", lock({ github: { tokens: { "github.com": "ghp_x" } } })],
  ["snoozePresets", lock([])],
  ["mcpServers", lock({})],
  ["usageHistoryRetentionDays", lock("unlimited")],
  ["usageHistoryRetentionDays", fill(30)],
];

const pins: ReadonlyArray<readonly [string, unknown]> = [
  ["codex", { locked: true, launchArgs: "--strict-config", environment: [{ name: "Https_Proxy", value: "http://gateway" }] }],
  ["codex", { locked: true, environment: [{ name: "CODEX_HOME", value: "/opt/codex-home" }] }],
  ["codex", { locked: false, launchArgs: "--strict-config", binaryPath: "/opt/codex", environment: [{ name: "HTTPS_PROXY", value: "http://gateway" }] }],
  ["codex", { locked: true, environment: [{ name: "A", value: "1" }, { name: "a", value: "2" }] }],
  ["codex", { locked: true }],
  ["claudeAgent", { locked: true, binaryPath: "/opt/claude", environment: [{ name: "CLAUDE_CODE_USE_BEDROCK", value: "1" }] }],
  ["claudeAgent", { locked: true, environment: [{ name: "CLAUDE_CONFIG_DIR", value: "/opt/claude-home" }] }],
  ["claudeAgent", { locked: false, environment: [{ name: "CLAUDE_CODE_USE_BEDROCK", value: "1" }] }],
  ["opencode", { locked: true, binaryPath: "/opt/opencode" }],
  ["cursor", { locked: true, launchArgs: "--x" }],
  ["cursor", { locked: true, binaryPath: "/opt/agent" }],
  ["acpRegistry", { locked: true, environment: [{ name: "X", value: "" }] }],
  ["grok", { locked: true, binaryPath: "/x" }],
  ["nope", { locked: true }],
];

const limitEntries: ReadonlyArray<() => readonly [string, unknown]> = [
  () => ["maxRuntimeMode", pick(["approval-required", "auto-accept-edits", "auto", "full-access"])],
  () => ["clients", pick([["desktop"], ["local-browser"], ["desktop", "local-browser"], ["remote"], ["desktop", "remote"]])],
  () => ["connect", pick([true, false])],
  () => ["webhookTasks", pick([true, false])],
  () => ["telemetry", pick([true, false])],
  () => ["previewTunnel", pick([true, false])],
  () => ["browserCookieImport", false],
  () => ["worktreeLayoutCommands", false],
  () => [
    "providers",
    {
      ...(random() < 0.5 ? { allowedDrivers: pick([["codex"], ["claudeAgent", "codex"], ["grok"], ["codex", "nope"], ["cursor", "opencode"]]) } : {}),
      ...(random() < 0.8 ? { instances: Object.fromEntries(some(pins, 3)) } : {}),
    },
  ],
  () => ["updates", pick([{ mode: "off" }, { mode: "auto", feedUrl: "https://u.example/t3?token=1", allowNightly: false }, { mode: "auto", allowNightly: true }])],
];

const documentCase = (document: unknown, file: unknown, writes: ReadonlyArray<unknown>, platform = "linux"): Case => ({
  kind: "document",
  text: typeof document === "string" ? document : JSON.stringify(document),
  file,
  writes,
  platform,
});

export const cases = (rounds: number): ReadonlyArray<Case> => {
  const out: Array<Case> = [{ kind: "templates" }, { kind: "settings" }];
  for (const [path, value] of settingEntries) {
    for (const file of files) out.push(documentCase(settings({ [path]: value }), file, patches));
  }
  for (const [driver, pin] of pins) {
    for (const file of files) {
      for (const platform of ["linux", "win32"]) {
        out.push(documentCase(limits({ providers: { instances: { [driver]: pin } } }), file, patches, platform));
      }
    }
  }
  for (const allowedDrivers of [["codex"], ["claudeAgent", "opencode"], ["cursor"], ["grok"]]) {
    for (const file of files) out.push(documentCase(limits({ providers: { allowedDrivers } }), file, patches));
  }
  for (const maxRuntimeMode of ["approval-required", "auto-accept-edits", "auto", "full-access"]) {
    for (const file of files) {
      out.push(documentCase(limits({ maxRuntimeMode }), file, patches));
      out.push(documentCase(limits({ maxRuntimeMode, providers: { allowedDrivers: ["codex"], instances: Object.fromEntries([pins[0]!, pins[5]!]) } }), file, patches));
    }
  }
  for (let round = 0; round < rounds; round++) {
    const document = {
      ...base,
      ...(random() < 0.2 ? { supportUrl: "https://it.example/t3?a=<b>&c" } : {}),
      ...(random() < 0.7 ? { settings: Object.fromEntries(some(settingEntries, 3)) } : {}),
      ...(random() < 0.7 ? { limits: Object.fromEntries(some(limitEntries, 4).map((make) => make())) } : {}),
    };
    out.push(documentCase(document, pick(files), some(patches, 6), pick(["linux", "win32"])));
  }
  // Broken documents: a random node of a good one replaced, removed or given an extra key.
  for (let round = 0; round < rounds; round++) {
    const document: Record<string, unknown> = JSON.parse(
      JSON.stringify({
        ...base,
        supportUrl: "https://a",
        settings: Object.fromEntries(some(settingEntries, 2)),
        limits: Object.fromEntries(limitEntries.map((make) => make())),
      }),
    );
    let node: Record<string, unknown> = document;
    for (;;) {
      const key = pick(Object.keys(node).concat("extra"));
      const next = node[key];
      if (next !== null && typeof next === "object" && random() < 0.75 && Object.keys(next).length > 0) {
        node = next as Record<string, unknown>;
        continue;
      }
      const value = pick([undefined, null, 1, "", " ", "x", true, [], {}, [1], "a b", "1a", 1.5, "x".repeat(200)]);
      if (value === undefined && !Array.isArray(node)) delete node[key];
      else node[key] = value;
      break;
    }
    out.push(documentCase(document, undefined, []));
  }
  for (const text of ["{ not json", "", "[]", "null", '{"schemaVersion":1,"organization":"E",}', '{"schemaVersion":1.0,"organization":" E "}', '{"schemaVersion":1,"organization":"\\ud83d\\ude00","settings":{"2":{"value":1,"locked":true},"1":{"value":1,"locked":true}}}', '{"schemaVersion":1,"organization":"a","organization":"b"}', '{"a":1e999}', "[".repeat(100) + "]".repeat(100)]) {
    out.push(documentCase(text, undefined, []));
  }
  const proxies = ["3773", "03773", "127.0.0.1:3773", "http://127.0.0.1:3773/x", "https://127.0.0.1", "https+insecure://localhost:3773", "http://0.0.0.0:3773", "http://[::]:3773", "http://[::1]:3773", "http://[::ffff:7f00:1]:3773", "http://[0:0:0:0:0:ffff:7f00:1]:3773", "http://127.1:3773", "http://box.1:3773", "http://u:p@127.0.0.1:3773", "unix:/tmp/a", "http://127.0.0.2:3773", "HTTP://127.0.0.1:3773", "http://[::ffff:127.0.0.1]:3773", "http://LOCALHOST.:3773", "http://127.0.0.1:3773?x@y:1", ""];
  const config = () => ({
    ...(random() < 0.6 ? { TCP: Object.fromEntries(some(proxies, 3).map((proxy, index) => [String(7000 + index), random() < 0.8 ? { TCPForward: proxy } : { HTTPS: true }])) } : {}),
    ...(random() < 0.8 ? { Web: { [pick(["box.ts.net:443", "box:8443", "nope", "[::1]:x"])]: random() < 0.9 ? { Handlers: Object.fromEntries(some(proxies, 4).map((proxy, index) => [index === 0 ? "/" : `/m${index}`, random() < 0.9 ? { Proxy: proxy } : { Text: "x" }])) } : {} } } : {}),
  });
  for (let round = 0; round < rounds; round++) {
    const status = { ...config(), ...(random() < 0.3 ? { Services: { "svc:a": config() } } : {}), ...(random() < 0.3 ? { Foreground: { s1: config() } } : {}) };
    out.push({ kind: "routes", text: JSON.stringify(status), host: pick(["127.0.0.1", "::1", "127.0.0.2"]) });
  }
  for (const text of ["null", "{}", "not json", '{"TCP":3}', '{"Web":{"a:1":{"Handlers":{"/":{"Proxy":4}}}}}', '{"Services":null}']) out.push({ kind: "routes", text, host: "127.0.0.1" });
  return out;
};
