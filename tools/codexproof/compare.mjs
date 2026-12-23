// Runs the TypeScript driver and the Blood one on identical isolated homes and compares every field.
// node compare.mjs CHECKOUT LIVE_BINARY WORKDIR
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

const [checkout, live, work] = process.argv.slice(2).map((p) => path.resolve(p));
const probe = path.join(import.meta.dirname, "probe.ts");
const skill = (name) => `---\nname: ${name}\ndescription: Does ${name}\n---\nBody\n`;
const HUB = `service_tier = "fast"\nmodel_provider = "hub"\n[model_providers.hub]\nname = "Hub"\nbase_url = "http://127.0.0.1:9/v1"\nwire_api = "responses"\n`;
const OLD = `#!/bin/sh\n[ "$1" = "--version" ] && { echo "codex-cli 0.41.0"; exit 0; }\necho "error: unrecognized subcommand" >&2\nexit 2\n`;
/** Records what it was given and answers as a signed-out Codex. */
const SPY = `#!${process.execPath}
const fs = require("node:fs");
// agentproc starts the child through a shell, which rewrites these three to its own.
const { PWD, OLDPWD, _, ...env } = process.env;
const seen = { argv: process.argv.slice(2), cwd: process.cwd(), env, frames: [] };
const save = () => fs.appendFileSync(process.env.CODEX_HOME + "/seen", JSON.stringify(seen) + "\\n");
if (seen.argv[0] === "--version") { save(); console.log("codex-cli 0.170.0"); process.exit(0); }
let rest = "";
process.stdin.on("data", (d) => {
  const lines = (rest + d).split("\\n");
  rest = lines.pop();
  for (const line of lines) {
    const frame = JSON.parse(line);
    seen.frames.push(frame);
    if (frame.method === "initialize") console.log(JSON.stringify({ id: frame.id, result: { codexHome: "/h", platformFamily: "unix", platformOs: "linux", userAgent: "x/1.2.3 y" } }));
    if (frame.method === "account/read") { save(); console.log(JSON.stringify({ id: frame.id, result: { requiresOpenaiAuth: true } })); }
  }
});
`;
/** A Codex signed in to ChatGPT, without a login: scripted answers for what the real one needs an account for. */
const signedIn = (script = {}) => `#!${process.execPath}
const fs = require("node:fs");
const script = ${JSON.stringify(script)};
if (process.argv[2] === "--version") { console.log("codex-cli 0.170.0"); process.exit(0); }
const model = (id, extra) => ({ id, model: id, displayName: id.toUpperCase(), description: "d", hidden: false, isDefault: false, defaultReasoningEffort: "medium",
  supportedReasoningEfforts: ["none", "low", "medium", "high", "xhigh", "odd"].map((reasoningEffort) => ({ description: "", reasoningEffort })), ...extra });
let lists = 0;
const answers = {
  initialize: () => ({ codexHome: process.env.CODEX_HOME, platformFamily: "unix", platformOs: "linux", userAgent: "T3 Code/0.170.0 (x)" }),
  "account/read": () => ({ requiresOpenaiAuth: true, account: { type: "chatgpt", email: "a@example.com", planType: "plus" } }),
  "skills/list": (p) => ({ data: [{ cwd: p.cwds[0], errors: [], skills: [{ name: "s", path: "/s", enabled: false, description: "d", scope: "system", shortDescription: null, interface: { displayName: "S", shortDescription: "short" } }] }] }),
  "model/list": (p) => {
    if (!p.cursor && ++lists === 1 && !script.stale) fs.writeFileSync(process.env.CODEX_HOME + "/models_cache.json", JSON.stringify({ fetched_at: new Date(Date.now() + 1000).toISOString() }));
    return p.cursor
      ? { data: [model("openai.gpt-6-astra", { availableAccessPrograms: { cyber: ["daybreakRed", "daybreakBlue"] } }), model("gpt-old", { additionalSpeedTiers: ["fast", "slow"] })], nextCursor: null }
      : { data: [model("gpt-" + lists, { isDefault: true, defaultServiceTier: "flex", serviceTiers: [{ id: "priority", name: "Fast", description: "quick" }, { id: "flex", name: "Flex", description: "" }, { id: "ultrafast", name: "Ultrafast", description: "x" }] })], nextCursor: "2" };
  },
  "config/read": () => ({ config: { service_tier: "fast", daybreak: true }, origins: {} }),
  "account/rateLimits/read": () => ({ accountId: " ws-1 ", rateLimits: { limitId: "codex", planType: "pro", primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1900000000 }, secondary: { usedPercent: 101, windowDurationMins: 10080, resetsAt: null } }, rateLimitResetCredits: { availableCount: 2, credits: [{ id: "c", grantedAt: 1, resetType: "codexRateLimits", status: "available", expiresAt: 1900000100 }] } }),
};
let rest = "";
process.stdin.on("data", (d) => {
  const lines = (rest + d).split("\\n");
  rest = lines.pop();
  for (const line of lines) {
    const { id, method, params } = JSON.parse(line);
    if (id === undefined) continue;
    const own = script[method];
    if (own === "silent") continue;
    console.log(JSON.stringify(own?.error ? { id, error: own.error } : { id, result: own ?? answers[method](params) }));
  }
});
process.stdin.on("end", () => process.exit(0));
`;
// `key` is a made-up API key: it makes Codex answer as signed in without any login or request.
const key = { "auth.json": '{"OPENAI_API_KEY":"sk-not-a-key"}' };

const cases = [
  { name: "signed out", what: "check" },
  { name: "signed out, usage", what: "usage" },
  { name: "api key", what: "check", files: key },
  { name: "api key, usage", what: "usage", files: key },
  { name: "api key, custom models", what: "check", files: { ...key, "config.toml": 'service_tier = "priority"\n' }, config: { customModels: ["mine", { slug: "gpt-5.5", name: "Renamed" }, { slug: "own", name: "Own", capabilities: { optionDescriptors: [] } }] } },
  { name: "custom provider", what: "check", files: { "config.toml": HUB, "skills/demo/SKILL.md": skill("demo") } },
  { name: "custom provider, skills", what: "skills", files: { "config.toml": HUB, "skills/demo/SKILL.md": skill("demo") }, project: { ".codex/skills/here/SKILL.md": skill("here"), ".git/HEAD": "ref: refs/heads/main\n" } },
  { name: "broken config", what: "check", files: { "config.toml": "model = [\n" } },
  { name: "strict launch arguments", what: "check", files: { "config.toml": HUB }, config: { launchArgs: "--strict-config -c model_context_window=1000" } },
  { name: "strict launch arguments, launch", what: "launch", config: { launchArgs: "--strict-config" } },
  { name: "unknown launch argument", what: "check", config: { launchArgs: "--no-such-flag" } },
  { name: "shadow home", what: "check", files: { "config.toml": HUB, "auth.json": key["auth.json"], "log/x": "", "models_cache.json": "{}" }, shadow: { "auth.json": '{"OPENAI_API_KEY":"sk-other"}' } },
  { name: "shadow home, launch", what: "launch", shadow: {} },
  { name: "missing binary", what: "check", config: { binaryPath: "/nowhere/codex" } },
  { name: "old binary", what: "check", bin: OLD },
  { name: "wrapper without an interpreter", what: "check", bin: "#!/nowhere/sh\n" },
  { name: "what the child receives", what: "check", bin: SPY, config: { launchArgs: "--strict-config -c 'a=\"b c\"'" } },
  { name: "what the child receives in a shadow home", what: "check", bin: SPY, shadow: {} },
  { name: "ChatGPT", what: "check", bin: signedIn() },
  { name: "ChatGPT, usage", what: "usage", bin: signedIn() },
  { name: "ChatGPT, skills", what: "skills", bin: signedIn() },
  { name: "ChatGPT, usage refused", what: "check", bin: signedIn({ "account/rateLimits/read": { error: { code: -32000, message: "no" } } }) },
  { name: "ChatGPT, usage of another shape", what: "check", bin: signedIn({ "account/rateLimits/read": { rateLimits: { primary: { usedPercent: "12" } } } }) },
  { name: "ChatGPT, config refused", what: "check", bin: signedIn({ "config/read": { error: { code: -1, message: "no" } } }) },
  { name: "ChatGPT, config of another shape", what: "check", bin: signedIn({ "config/read": { config: { features: [], model_providers: 3 }, origins: {} } }) },
  { name: "ChatGPT, stale catalog", what: "check", bin: signedIn({ stale: true }) },
  { name: "ChatGPT, models of another shape", what: "check", bin: signedIn({ "model/list": { data: [{}] } }) },
  { name: "ChatGPT, account refused", what: "check", bin: signedIn({ "account/read": { error: { code: -5, message: "account trouble" } } }) },
  { name: "ChatGPT, models never answer", what: "check", bin: signedIn({ "model/list": "silent", "skills/list": "silent" }) },
  { name: "ChatGPT, account never answers", what: "check", bin: signedIn({ "account/read": "silent" }) },
  { name: "disabled", what: "check", config: { enabled: false } },
];

const put = (root, files) => {
  fs.mkdirSync(root, { recursive: true });
  for (const [name, text] of Object.entries(files ?? {})) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), text);
  }
};
/** Names, types, modes and link targets, two levels down. */
const tree = (root) => {
  const out = {};
  const walk = (dir, prefix, depth) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      const st = fs.lstatSync(full);
      out[prefix + e.name] = e.isSymbolicLink() ? `-> ${fs.readlinkSync(full)}` : `${e.isDirectory() ? "d" : "f"}${(st.mode & 0o777).toString(8)}`;
      if (e.isDirectory() && depth > 0) walk(full, `${prefix}${e.name}/`, depth - 1);
    }
  };
  if (fs.existsSync(root)) walk(root, "", 1);
  return out;
};
const sorted = (v) => Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, k === "checkedAt" ? "T" : sorted(v[k])])) : v;

let failed = 0;
for (const c of cases) {
  const home = path.join(work, "home");
  const shadow = path.join(work, "shadow");
  const project = path.join(work, "project");
  const results = [];
  for (const side of ["ts", "blood"]) {
    for (const dir of [home, shadow, project]) fs.rmSync(dir, { recursive: true, force: true });
    put(home, c.files);
    put(project, c.project);
    if (c.shadow) put(shadow, c.shadow);
    const config = { ...c.config };
    if (c.shadow) config.shadowHomePath = shadow;
    if (c.bin) {
      config.binaryPath = path.join(work, "project", "codex-fake");
      fs.writeFileSync(config.binaryPath, c.bin, { mode: 0o755 });
    }
    const env = { ...process.env, CODEX_HOME: home };
    const args = [c.what, JSON.stringify(config), project];
    const started = Date.now();
    const stdout = execFileSync(side === "ts" ? process.execPath : live, side === "ts" ? ["--experimental-import-meta-resolve", probe, checkout, ...args] : args, { env, cwd: project, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    const seen = path.join(c.shadow ? shadow : home, "seen");
    results.push({ seen: fs.existsSync(seen) ? fs.readFileSync(seen, "utf8").trim().split("\n").map((l) => sorted(JSON.parse(l))) : [], value: sorted(JSON.parse(stdout.split("\n").find((l) => /^(\{|\[[{"\]]|null)/.test(l)))), ms: Date.now() - started, shadow: c.shadow ? tree(shadow) : {}, home: c.shadow ? Object.fromEntries(Object.entries(tree(home)).filter(([k]) => !k.includes("/") && !/sqlite|installation|^\.?tmp|lock|version|models_cache/.test(k))) : {} });
  }
  const [ts, blood] = results;
  const runtime = (t) => Object.fromEntries(Object.entries(t).filter(([k]) => !/\/|sqlite-|installation|^\.?tmp|version|models_cache/.test(k)));
  const a = JSON.stringify([ts.value, ts.seen, runtime(ts.shadow), ts.home], null, 1);
  const b = JSON.stringify([blood.value, blood.seen, runtime(blood.shadow), blood.home], null, 1);
  const same = a === b;
  const models = ts.value?.models?.length;
  console.log(`${same ? "same" : "DIFFERENT"}  ${c.name}  (ts ${ts.ms} ms, blood ${blood.ms} ms${models === undefined ? "" : `, ${models} models`}${ts.value?.message ? `, "${ts.value.message.slice(0, 90)}"` : ""})`);
  if (!same) {
    failed++;
    fs.writeFileSync(path.join(work, "ts.json"), a);
    fs.writeFileSync(path.join(work, "blood.json"), b);
    const la = a.split("\n"), lb = b.split("\n");
    for (let i = 0, shown = 0; i < Math.max(la.length, lb.length) && shown < 6; i++) if (la[i] !== lb[i]) { console.log(`   ts:    ${la[i]}\n   blood: ${lb[i]}`); shown++; }
  }
}
console.log(failed === 0 ? `all ${cases.length} cases the same` : `${failed} of ${cases.length} differ`);
process.exit(failed === 0 ? 0 : 1);
