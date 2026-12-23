// The command lines `compare.mjs` runs. A case is `{ name, argv, env?, stdin?, cwd? }`, or
// `{ name, both() }` when the two sides need more than one command.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync } from "node:sqlite";

const quote = (argv) => argv.map((a) => (/^[\w@%+=:,./<>-]+$/.test(a) ? a : JSON.stringify(a))).join(" ");
const plain = (argv, extra = {}) => ({ name: `${extra.env ? `${Object.entries(extra.env).map(([k, v]) => `${k}=${v}`).join(" ")} ` : ""}${quote(argv)}`, argv, ...extra });

/** Every command there is, from the help of the TypeScript CLI, plus the ones help does not list. */
async function commands({ run }) {
  const out = [[]];
  const hidden = ["start", "acp-mcp-bridge", "acp-mcp-call", "connect", "__service-launcher", "__claude-history", "__speech-worker", "__ssh-helper", "__service-preflight"].map((c) => [c]);
  const visit = async (argv) => {
    const { stdout } = await run("ts", [...argv, "--help"]);
    const section = /^SUBCOMMANDS\n((?: {2}.*\n)*)/m.exec(`${stdout}\n`)?.[1] ?? "";
    const names = [...section.matchAll(/^ {2}(\S+)/gm)].map((m) => m[1]);
    const children = names.map((n) => [...argv, n]);
    out.push(...children);
    await Promise.all(children.map(visit));
  };
  await Promise.all([visit([]), ...hidden.map((c) => (out.push(c), visit(c)))]);
  return out.map((c) => c.join(" ")).sort().map((c) => (c === "" ? [] : c.split(" ")));
}

const CONNECT = { T3CODE_RELAY_URL: "https://relay.example.com", T3CODE_CLERK_PUBLISHABLE_KEY: "pk_test_Y2xlcmsuZXhhbXBsZS5jb20k", T3CODE_CLERK_CLI_OAUTH_CLIENT_ID: "abc" };

/** Statements run on a home's database, as something else than either CLI would have written it. */
const sql = (base, statements) => {
  const db = new DatabaseSync(path.join(base, "userdata/statev2.sqlite"));
  for (const s of statements) db.exec(s);
  db.close();
};

const sorted = (text) => {
  try {
    return `${JSON.stringify(JSON.parse(text).sort((a, b) => a.title.localeCompare(b.title)))}\n`;
  } catch {
    // The ids in front are random.
    const rest = (line) => line.replace(/^\S+/, "");
    return text.split("\n").sort((a, b) => rest(a).localeCompare(rest(b))).join("\n");
  }
};

/**
 * Runs steps on both sides at once, each in a folder of its own (`side-a`, `side-b`) that the
 * comparison treats as one. `<name>` in an argument is what an earlier step kept.
 */
const session = (context, name, steps) => async () => {
  const play = async (side) => {
    const root = path.join(context.root, side === "ts" ? "side-a" : "side-b", name);
    fs.rmSync(root, { recursive: true, force: true });
    fs.mkdirSync(root, { recursive: true });
    const vars = { root, base: path.join(root, "home"), side };
    const fill = (text) => text.replace(/<(\w+)>/g, (_, k) => vars[k] ?? `<${k}>`);
    const results = [];
    for (const step of steps) {
      if (typeof step === "function") {
        await step(vars, side);
        continue;
      }
      if (step.value) {
        results.push({ name: `${name}: ${step.note}`, result: { code: 0, stdout: step.value(vars), stderr: "" } });
        continue;
      }
      const result = await context.run(step.by ?? side, step.argv.map(fill), { ...step, cwd: step.cwd && fill(step.cwd), env: step.pathOf ? { ...step.env, ...step.pathOf(vars) } : step.env });
      if (step.keep) step.keep(vars, result.stdout, result.stderr);
      // Threads that moved in the background reorder a list from one run to the next.
      if (step.unordered) result.stdout = sorted(result.stdout);
      results.push({ name: `${name}: ${quote(step.argv)}`, result });
    }
    return results;
  };
  const [ts, blood] = await Promise.all([play("ts"), play("blood")]);
  return ts.map((r, i) => ({ name: r.name, both: async () => [r.result, blood[i].result] }));
};

/** Starts a server of `kind` for `vars.base` and leaves it running until `stop`. Takes `port` and the next one. */
const server = (context, kind, port, extra = []) => ({
  start: async (vars) => {
    vars.server = await context.serve(kind, ["serve", "--base-dir", vars.base, "--port", `${vars.side === "ts" ? port : port + 1}`, ...extra]);
  },
  stop: async (vars) => vars.server.stop(),
});

const step = (argv, extra = {}) => ({ argv, ...extra });

const accessSteps = (at) => {
  const id = (key) => (vars, out) => (vars[key] = /[0-9a-f-]{36}/.exec(out)?.[0]);
  const thumb = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcde";
  return [
    step(["auth", "pairing", "list", ...at]),
    step(["auth", "pairing", "list", "--json", ...at]),
    step(["auth", "session", "list", ...at]),
    step(["auth", "session", "list", "--json", ...at]),
    step(["auth", "pairing", "create", ...at], { keep: id("link") }),
    step(["auth", "pairing", "create", "--label", "my phone", "--scope", "orchestration:read", "--scope", "orchestration:read", "--ttl", "15 minutes", "--json", ...at]),
    step(["auth", "pairing", "create", "--base-url", "https://me:pw@x.example.com:8443/foo?token=1&b=2#z", ...at]),
    step(["auth", "pairing", "create", "--base-url", "HTTP://X.example.com", "--json", ...at]),
    step(["auth", "pairing", "create", "--ttl", "0s", ...at]),
    step(["auth", "pairing", "list", ...at]),
    step(["auth", "pairing", "list", "--json", ...at]),
    step(["auth", "pairing", "revoke", "<link>", ...at]),
    step(["auth", "pairing", "revoke", "<link>", ...at]),
    step(["auth", "pairing", "revoke", " nope ", ...at]),
    step(["auth", "session", "issue", "--label", "L", "--subject", "me", "--scope", "terminal:read", ...at], { keep: id("session") }),
    step(["auth", "session", "issue", "--json", "--ttl", "1h", ...at]),
    step(["auth", "session", "issue", "--token-only", ...at]),
    step(["auth", "session", "list", ...at]),
    step(["auth", "session", "list", "--json", ...at]),
    step(["auth", "session", "revoke", "<session>", ...at]),
    step(["auth", "session", "revoke", "<session>", ...at]),
    step(["auth", "session", "revoke", " nope", ...at]),
    step(["auth", "connect-device", "list", ...at]),
    step(["auth", "connect-device", "list", "--json", ...at]),
    step(["auth", "connect-device", "approve", "ABCD-EFGH", ...at]),
    step(["auth", "connect-device", "revoke", "ABCD-EFGH", ...at]),
    (vars) =>
      sql(vars.base, [
        `INSERT INTO auth_pairing_links (id, credential, method, scopes, subject, label, proof_key_thumbprint, requires_connect_approval, requested_client_json, created_at, expires_at) VALUES ('l1', 'CRED1', 'one-time-token', '["orchestration:read"]', 'cloud-connect', 'T3 Connect', '${thumb}', 1, '{"label":"Pixel","deviceType":"mobile","os":"Android"}', '2026-01-01T00:00:00.000Z', '2999-01-01T00:00:00.000Z')`,
      ]),
    step(["auth", "connect-device", "list", ...at]),
    step(["auth", "connect-device", "list", "--json", ...at]),
    step(["auth", "pairing", "list", ...at]),
    step(["auth", "connect-device", "approve", "zz", ...at]),
    // The code of `thumb`, typed the way people do.
    step(["auth", "connect-device", "approve", "2vnh p9hz", ...at], { note: "wrong code" }),
    (vars) => (vars.code = verification(thumb)),
    step(["auth", "connect-device", "approve", "<code>", ...at]),
    step(["auth", "connect-device", "list", ...at]),
    step(["auth", "connect-device", "list", "--json", ...at]),
    step(["auth", "connect-device", "revoke", "<code>", ...at]),
    step(["auth", "connect-device", "list", ...at]),
  ];
};

const verification = (thumbprint) => {
  const code = [...thumbprint.slice(0, 8)].map((c) => "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"["ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_".indexOf(c) % 32]).join("");
  return `${code.slice(0, 4)}-${code.slice(4)}`.toLowerCase();
};

const id = (key) => (vars, out) => (vars[key] = /(mcp:)?[0-9a-f]{8}-[0-9a-f-]{27}/.exec(out)?.[0]);
const pause = (ms) => () => new Promise((resolve) => setTimeout(resolve, ms));
const replay = ["--provider", "devReplay", "--model", "multi-turn"];

/** Threads of the Replay (dev) provider, so no agent and no account is involved. */
const threadSteps = (context) => {
  const at = ["--base-dir", "<base>"];
  const project = "<root>/project";
  const elsewhere = "<root>/tree";
  const git = (cwd, ...argv) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...argv], { cwd, stdio: "ignore" });
  return [
    ({ root }) => {
      const project = path.join(root, "project");
      const elsewhere = path.join(root, "tree");
      fs.mkdirSync(path.join(project, "deep"), { recursive: true });
      fs.writeFileSync(path.join(project, "deep/a.txt"), "a");
      git(project, "init", "-q", "-b", "main");
      git(project, "add", ".");
      git(project, "commit", "-qm", "init");
      git(project, "worktree", "add", "-q", elsewhere);
    },
    step(["thread", "list", ...at]),
    step(["thread", "list", ...at], { cwd: project, unordered: true }),
    step(["project", "add", project, "--title", "Proj", ...at], { by: "ts", keep: id("project") }),
    step(["thread", "list", ...at], { cwd: project, unordered: true }),
    step(["thread", "list", "--json", ...at], { cwd: path.join(project, "deep") }),
    step(["thread", "list", "--project", "<project>", ...at]),
    step(["thread", "list", "--project", elsewhere, ...at]),
    step(["thread", "list", "--project", path.join(elsewhere, "deep/a.txt"), ...at]),
    step(["thread", "list", "--project", path.join(project, "gone/below"), ...at]),
    step(["thread", "list", "--project", "/nowhere/at/all", ...at]),
    step(["thread", "list", "--project", "/", ...at]),
    step(["thread", "start", project, "  ", ...at]),
    step(["thread", "start", project, "-", ...at], { stdin: "" }),
    step(["thread", "start", project, "hi", "--branch", "b", ...at]),
    step(["thread", "start", project, "hi", "--provider", "devReplay", ...at]),
    step(["thread", "start", project, "hi", "--option", "a=b", ...at]),
    step(["thread", "start", project, "hi", ...replay, "--option", "a", ...at]),
    step(["thread", "start", project, "hi", ...replay, "--option", "a=1", "--option", "a=2", ...at]),
    step(["thread", "start", project, "hi", "--title", " ", ...at]),
    step(["thread", "start", project, "hi", "--output-schema", "/nope", ...at]),
    step(["thread", "start", project, "hi", "--output-schema", path.join(project, "deep/a.txt"), ...at]),
    step(["thread", "start", "/nowhere", "hi", ...replay, ...at]),
    step(["thread", "start", project, "say hello", ...replay, ...at], { keep: id("thread") }),
    step(["thread", "start", project, `${"word ".repeat(30)}\nsecond line`, ...replay, "--wait", ...at]),
    step(["thread", "start", ".", "-", ...replay, "--wait", "--json", ...at], { stdin: "from stdin", cwd: project }),
    step(["thread", "start", project, "in a tree", ...replay, "--worktree", "main", "--branch", "t3/made", "--title", "Tree", "--wait", ...at]),
    step(["thread", "start", project, "ask me", "--provider", "devReplay", "--model", "question", "--wait", ...at], { keep: (vars, out, err) => id("asking")(vars, err) }),
    step(["thread", "show", "<asking>", ...at]),
    step(["thread", "start", project, "ask me", "--provider", "devReplay", "--model", "question", "--wait", "--json", ...at]),
    step(["thread", "start", project, "/compact", ...replay, ...at]),
    step(["thread", "start", project, "show it", "--provider", "devReplay", "--model", "showcase", "--json", "--wait", ...at], { keep: id("shown") }),
    step(["thread", "start", project, "name me", ...replay, "--generate-title", ...at]),
    step(["thread", "show", "<shown>", "--json", "--messages", "3", ...at]),
    step(["thread", "send", "<thread>", "again", "--wait", ...at]),
    step(["thread", "send", "<thread>", "again", "--wait", "--json", ...at]),
    step(["thread", "send", "<thread>", "", ...at]),
    step(["thread", "send", "nope", "again", ...at]),
    step(["thread", "send", " ", "again", ...at]),
    step(["thread", "show", "<thread>", ...at]),
    step(["thread", "show", "<thread>", "--messages", "1", ...at]),
    step(["thread", "show", "<thread>", "--messages", "0", ...at]),
    step(["thread", "show", "<thread>", "--json", ...at]),
    step(["thread", "show", "nope", ...at]),
    step(["thread", "list", ...at], { cwd: project, unordered: true }),
    step(["thread", "list", "--json", ...at], { cwd: project, unordered: true }),
  ];
};

const WORKFLOW = `
const { workflow, step, ask, stop, title } = T3;
export default workflow(
  "release",
  { version: 1, payload: Schema.Struct({ name: Schema.String }) },
  Effect.fn(function* (payload) {
    yield* title(\`Release \${payload.name}\`);
    const notes = yield* step("notes", { returns: Schema.String }, Effect.succeed("3 fixes"));
    const answer = yield* ask("ship", { title: \`Ship \${payload.name}? \${notes}\`, choices: ["Ship", "Hold"] });
    if (Option.isNone(answer) || answer.value.choice !== "Ship") return yield* stop("held back");
    return { shipped: payload.name };
  }),
);
`;

const workflowSteps = () => {
  const at = ["--base-dir", "<base>"];
  const wf = (...argv) => step(["workflow", ...argv, ...at]);
  const run = (key) => (vars, out) => (vars[key] = /^(\S+)  /m.exec(out)?.[1] ?? JSON.parse(out || "{}").run?.runId);
  const start = (key, extra = {}) => step(["workflow", "start", "release", "--input", '{ "name": "1.0" }', "--key", key, ...at], { keep: run(key), ...extra });
  return [
    wf("list"),
    wf("list", "--json"),
    wf("start", "release", "--input", "{", "--key", "k"),
    wf("start", "release", "--input", "{}", "--key", " "),
    wf("start", "release", "--input", "{}", "--key", "bad"),
    wf("start", "nope", "--key", "k0"),
    start("one"),
    pause(3_000),
    start("one"),
    wf("show", "<one>"),
    wf("questions"),
    wf("questions", "--json"),
    wf("questions", "--kind", "none"),
    wf("signal", '{"choice":"Ship"}'),
    wf("signal", '{"choice":"Ship"}', "--run", "<one>"),
    wf("signal", '{"choice":"Ship"}', "--run", "<one>", "--wait", "ship", "--channel", "c"),
    wf("signal", "nope", "--run", "<one>", "--wait", "ship"),
    wf("signal", '{"choice":"Ship"}', "--run", "<one>", "--wait", "ship", "--id", "s1"),
    wf("signal", '{"choice":"Ship"}', "--run", "<one>", "--wait", "ship", "--id", "s1"),
    wf("signal", "1", "--workflow", "release", "--channel", "later"),
    pause(3_000),
    step(["workflow", "show", "<one>", "--json", ...at]),
    wf("show", "<one>"),
    wf("cancel", "<one>"),
    wf("resume", "<one>", "--json"),
    start("two"),
    pause(3_000),
    wf("withdraw", "--run", "<two>", "--wait", "other"),
    wf("withdraw", "--run", "<two>", "--wait", "ship", "--reason", "no answer"),
    start("three"),
    pause(3_000),
    wf("cancel", "<three>", "--reason", "not today"),
    wf("list"),
    wf("list", "--json"),
    wf("list", "--status", "cancelled"),
    wf("list", "--tag", "none", "--subject", "http://x.test/1"),
    wf("show", "nope"),
    wf("hooks"),
    wf("hooks", "--json"),
    wf("store", "list"),
    wf("store", "set", "a/b", '{ "on": true }'),
    wf("store", "set", "a/c", "[1, 2.50]"),
    wf("store", "set", "a/d", "x"),
    wf("store", "list"),
    wf("store", "list", "a/c", "--json"),
    wf("store", "delete", "a/b"),
    wf("store", "delete", "a/b"),
  ];
};

const span = (name, ms, end, more = {}) => JSON.stringify({ name, durationMs: ms, endTimeUnixNano: `${end}`, ...more });

const projectSteps = () => {
  const at = ["--base-dir", "<base>"];
  const pr = (...argv) => step(["project", ...argv, ...at]);
  const add = (key, ...argv) => step(["project", "add", ...argv, ...at], { keep: id(key) });
  const git = (cwd) => execFileSync("git", ["init", "-q", "-b", "main"], { cwd, stdio: "ignore" });
  return [
    ({ root }) => {
      for (const dir of ["one", "two/api", "two/web", "three", "extra/lib", " spaced"]) fs.mkdirSync(path.join(root, dir), { recursive: true });
      for (const dir of ["one", "two/api", "two/web"]) git(path.join(root, dir));
      fs.writeFileSync(path.join(root, "file"), "");
    },
    pr("add", "  "),
    pr("add", "<root>/missing"),
    pr("add", "<root>/file"),
    pr("add", "<root>/one", "--track", " "),
    pr("add", "<root>/one", "--title", " "),
    pr("remove", " "),
    pr("remove", "nope"),
    pr("rename", "nope", "x"),
    add("one", "<root>/one"),
    pr("add", "<root>/one/"),
    add("two", "<root>/two", "--title", " Two  repos "),
    add("three", "<root>/three", "--track", "<root>/extra", "--track", "<root>/extra/", "--track", "<root>/one"),
    step(["project", "add", " spaced", ...at], { cwd: "<root>" }),
    step(["project", "add", "extra", ...at], { cwd: "<root>" }),
    pr("rename", "<one>", "First"),
    pr("rename", "<root>/one", "First"),
    pr("rename", "<root>/one/../two", "  "),
    pr("rename", "<root>/two", "Second"),
    (vars) => sql(vars.base, [`UPDATE projection_projects SET archived_at = '2026-01-01T00:00:00.000Z' WHERE workspace_root = '${vars.root}/three'`]),
    pr("add", "<root>/three", "--track", "<root>/one", "--track", "<root>/two", "--title", "Third"),
    ({ root }) => fs.rmSync(path.join(root, "extra"), { recursive: true }),
    pr("remove", "<root>/extra"),
    pr("remove", "<one>"),
    pr("remove", "<one>"),
    pr("remove", "<root>/two", "--force"),
    (vars) => (vars.rows = rows(vars.base, "SELECT title, has_custom_title, replace(workspace_root, '" + vars.root + "', '') AS root, replace(tracked_folders_json, '" + vars.root + "', '') AS folders, archived_at IS NULL AS live, deleted_at IS NULL AS kept FROM projection_projects ORDER BY created_at, title")),
    { note: "projection_projects", value: (vars) => vars.rows },
  ];
};

const rows = (base, query) => {
  const db = new DatabaseSync(path.join(base, "userdata/statev2.sqlite"), { readOnly: true });
  const out = db.prepare(query).all();
  db.close();
  return JSON.stringify(out, null, 1);
};

/** Programs a command finds on PATH, answering as the test needs. */
const fake = (dir, programs) => {
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, body] of Object.entries(programs)) fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
};

/**
 * Clerk's device sign-in and the relay on one https port of this machine: `serve` starts it, and its
 * answers follow from the user code it handed out. Both CLIs reach it through `NODE_EXTRA_CA_CERTS`.
 */
const cloud = async (root, port) => {
  const { createServer } = await import("node:https");
  const pem = (name) => path.join(root, name);
  fs.mkdirSync(root, { recursive: true });
const openssl = (...argv) => execFileSync("openssl", argv, { stdio: "ignore" });
  const ec = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"];
  // A server certificate of its own: Blood's TLS refuses one that is also an authority.
  openssl("req", "-x509", ...ec, "-days", "2", "-subj", "/CN=stand-in authority", "-addext", "keyUsage=critical,keyCertSign", "-keyout", pem("ca-key.pem"), "-out", pem("ca.pem"));
  openssl("req", ...ec, "-subj", "/CN=stand-in", "-keyout", pem("key.pem"), "-out", pem("request.pem"));
  fs.writeFileSync(pem("extensions"), "subjectAltName=IP:127.0.0.1\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\n");
  openssl("x509", "-req", "-in", pem("request.pem"), "-CA", pem("ca.pem"), "-CAkey", pem("ca-key.pem"), "-CAcreateserial", "-days", "2", "-extfile", pem("extensions"), "-out", pem("cert.pem"));
  const state = { answers: [], relay: 200, lifetime: 600, refresh: 400, seen: [], asked: {} };
  const claims = (who) => `x.${Buffer.from(JSON.stringify(who)).toString("base64url")}.y`;
  const server = createServer({ key: fs.readFileSync(pem("key.pem")), cert: fs.readFileSync(pem("cert.pem")) }, async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const form = Object.fromEntries(new URLSearchParams(body));
    const say = (status, value) => (res.writeHead(status, { "content-type": "application/json" }), res.end(JSON.stringify(value)));
    if (req.url === "/oauth/device_authorization") {
      const code = `d${Object.keys(state.asked).length}`;
      state.asked[code] = [...state.answers];
      return say(200, { device_code: code, user_code: "WXYZ-1234", verification_uri: "https://sign.in/device", ...(state.complete ? { verification_uri_complete: "https://sign.in/device?code=WXYZ-1234" } : {}), expires_in: state.lifetime, interval: 1 });
    }
    if (req.url === "/oauth/token") {
      state.seen.push(`${form.grant_type} ${form.client_id}`);
      if (form.grant_type === "refresh_token") return state.refresh === 200 ? say(200, { access_token: "again", expires_in: 3600, token_type: "Bearer" }) : say(state.refresh, { error: "invalid_grant" });
      const next = state.asked[form.device_code].shift();
      if (next === 500) return say(500, {});
      return typeof next === "string" ? say(400, { error: next }) : say(200, { access_token: "tok", refresh_token: "ref", expires_in: 3600, token_type: "Bearer", ...(next && { id_token: claims(next) }) });
    }
    state.seen.push(`${req.method} ${req.url.replace(/[0-9a-f-]{36}/, "<id>")} ${req.headers.authorization}`);
    return say(state.relay, state.relay === 200 ? { ok: true } : state.relay === 201 ? { ok: false } : { error: "no" });
  });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  return { state, close: () => (server.closeAllConnections(), new Promise((r) => server.close(r))), env: {
    NODE_EXTRA_CA_CERTS: pem("ca.pem"), T3CODE_RELAY_URL: `https://127.0.0.1:${port}`, T3CODE_CLERK_CLI_OAUTH_CLIENT_ID: "cli",
    T3CODE_CLERK_PUBLISHABLE_KEY: `pk_test_${Buffer.from(`127.0.0.1:${port}$`).toString("base64").replace(/=+$/, "")}`,
  } };
};

export const groups = {
  async connect(context) {
    const at = ["--base-dir", "<base>"];
    // Each side has a stand-in of its own, so neither uses up the other's answers.
    const sides = { ts: await cloud(path.join(context.root, "cloud-a"), 4917), blood: await cloud(path.join(context.root, "cloud-b"), 4918) };
    const client = path.join(context.root, "cloudflared");
    fs.writeFileSync(client, '#!/bin/sh\necho "cloudflared version 2026.10.4 (built 2026-10-01-00:00 UTC)"\n', { mode: 0o755 });
    const set = (value) => (vars, side) => void Object.assign(sides[side].state, value);
    const withClient = (vars) => ({ ...sides[vars.side].env, T3CODE_CLOUDFLARED_PATH: client });
    const without = (vars) => sides[vars.side].env;
    const c = (...argv) => step(["connect", ...argv, ...at], { pathOf: withClient });
    const bare = (...argv) => step(["connect", ...argv, ...at], { pathOf: without });
    const secrets = (vars) => path.join(vars.base, "userdata/secrets");
    const put = (name, value) => (vars) => (fs.mkdirSync(secrets(vars), { recursive: true }), fs.writeFileSync(path.join(secrets(vars), `${name}.bin`), value));
    const kept = { note: "secrets", value: (vars) => {
      const dir = secrets(vars);
      return fs.readdirSync(dir).filter((f) => f.startsWith("cloud")).sort().map((f) => `${f} ${fs.readFileSync(path.join(dir, f), "utf8").replace(/\d{13}(\.0)?/, "<ms>")}`).join("\n");
    } };
    const heard = { note: "requests", value: (vars) => sides[vars.side].state.seen.splice(0).join("\n") };
    const status = [c("status"), c("status", "--json")];
    const s = (kind, port, base) => server(context, kind, port, base);
    const expired = JSON.stringify({ accessToken: "old", refreshToken: "ref", expiresAtEpochMs: 5, identity: "me" });
    const offline = [
      ...status, bare("status"), bare("status", "--json"), bare("link"), c("publish"), c("publish", "--disable"), kept, c("unlink"), c("logout"), heard,
      set({ answers: ["authorization_pending", { email: "a@b.c", sub: "s" }], complete: true }), c("login"), kept, heard, ...status, c("login"), c("publish"), ...status, c("publish"), c("publish", "--disable"), kept,
      c("link", "--publish-only"), kept, ...status, c("link"), kept, ...status, c("link", "--headless"),
      put("cloud-linked-user-id", "user_1"), put("cloud-relay-url", "https://relay.example.com"), ...status, put("cloud-link-revoked", "1"), ...status, c("link"), kept,
      put("cloud-linked-user-id", "user_1"), c("publish"), c("publish", "--disable"), c("unlink"), kept, heard, ...status,
      set({ relay: 201 }), c("unlink"), set({ relay: 500 }), c("unlink"), set({ relay: 200 }),
      put("cloud-cli-oauth-token", expired), c("link"), heard, set({ answers: [{ sub: "s" }] }), c("login"), kept,
      put("cloud-cli-oauth-token", expired), set({ refresh: 200 }), c("login"), kept, c("logout"), kept, heard,
      set({ answers: ["access_denied"], complete: false }), c("login"), set({ answers: ["expired_token"] }), c("login"), set({ answers: ["odd"] }), c("login"), set({ answers: ["authorization_pending", "authorization_pending", "authorization_pending"], lifetime: 2 }), c("login"),
      put("cloud-cli-oauth-token", "nope"), ...status, c("unlink"), c("logout"),
      (vars) => fs.writeFileSync(path.join(vars.base, "userdata/server-runtime.json"), JSON.stringify({ version: 1, pid: 4194300, port: 1, origin: "http://127.0.0.1:1", startedAt: "2026-01-01T00:00:00.000Z" })), c("unlink"),
    ];
    const live = (kind, port) => {
      const up = s(kind, port);
      return session(context, `connect-${kind}`, [set({ answers: [{ email: "a@b.c" }] }), up.start, c("login"), c("link"), ...status, c("unlink"), up.stop])();
    };
    const out = [...(await session(context, "connect-offline", offline)())];
    out.push(...(await live("ts", 4936)), ...(await live("blood", 4938)));
    await Promise.all(Object.values(sides).map((x) => x.close()));
    return out;
  },

  async theme(context) {
    const at = ["--base-dir", "<base>"];
    const show = step(["theme", "show", ...at]);
    const file = (name, value) => (vars) => {
      const to = path.join(vars.root, name.replace("<themes>", "home/userdata/themes"));
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, typeof value === "string" ? value : JSON.stringify(value));
    };
    const settings = (value) => file("home/userdata/settings.json", value);
    const kept = { note: "files", value: (vars) => {
      const dir = path.join(vars.base, "userdata/themes");
      const all = fs.existsSync(dir) ? fs.readdirSync(dir).sort().map((f) => `${f} ${fs.statSync(path.join(dir, f)).isDirectory() ? "dir" : fs.readFileSync(path.join(dir, f), "utf8").slice(0, 200)}`) : [];
      const at = path.join(vars.base, "userdata/settings.json");
      return `${all.join("\n")}\n${fs.existsSync(at) ? fs.readFileSync(at, "utf8") : "no settings"}`;
    } };
    const set = (...argv) => step(["theme", "set", ...argv, ...at]);
    const good = { name: "Night", appearance: "dark", canvas: "#101010", accent: "#ff8800" };
    return session(context, "theme", [
      show, step(["theme", "clear", ...at]), kept, set("ocean"), show, kept, set("t3-code"), kept, set("nope"), set("Nope!"), set(" "), set("dark"), set("ocean", "--id", "x"),
      set("./none.json"), set("<root>/none.json"), set("<root>/none"), set("~/none.json"),
      file("Night Fall.json", good), set("<root>/Night Fall.json"), set("<root>/Night Fall.json", "--id", "nightfall"), show, kept, set("<root>/Night Fall.json", "--id", "ocean"), set("<root>/Night Fall.json", "--id", "UP"),
      file("two.json", { ...good, name: "Two" }), set("<root>/two.json"), show, kept, file("two.json", { ...good, name: "Two again", css: ":root{}" }), set("<root>/two.json"), kept, set("nightfall"), set("missing"),
      file("bad.json", "{"), set("<root>/bad.json"), file("plain.json", { name: "x", appearance: "dark" }), set("<root>/plain.json"), file("big.json", { ...good, css: "x".repeat(700_000) }), set("<root>/big.json"),
      (vars) => fs.mkdirSync(path.join(vars.root, "dir.json")), set("<root>/dir.json"),
      (vars) => fs.symlinkSync(path.join(vars.root, "two.json"), path.join(vars.root, "link.json")), set("<root>/link.json"),
      (vars) => fs.mkdirSync(path.join(vars.base, "userdata/themes/taken.json"), { recursive: true }), set("<root>/two.json", "--id", "taken"),
      (vars) => fs.mkdirSync(path.join(vars.base, "userdata/themes/.t3-theme-publish.lock")), set("<root>/two.json", "--id", "busy"),
      (vars) => fs.utimesSync(path.join(vars.base, "userdata/themes/.t3-theme-publish.lock"), 1, 1), set("<root>/two.json", "--id", "stale"),
      show, step(["theme", "clear", ...at]), show, kept,
      settings('// mine\n{ "defaultTheme": "x", "other": { "b": 1, "a": [1, 2,], }, }'), show, set("iris"), kept,
      settings("[1]"), show, set("iris"), step(["theme", "clear", ...at]), set("<root>/two.json", "--id", "later"), kept, settings(" "), set("iris"), kept,
      (vars) => { for (let i = 0; i < 40; i += 1) file(`<themes>/many-${String(i).padStart(2, "0")}.json`, good)(vars); }, show, set("<root>/two.json", "--id", "zz"), kept,
      (vars) => { fs.rmSync(path.join(vars.base, "userdata/settings.json")); fs.mkdirSync(path.join(vars.base, "userdata/settings.json")); }, show, set("iris"),
    ])();
  },

  async feedback(context) {
    const at = ["--base-dir", "<base>"];
    const report = ["feedback", "--kind", "bug", "--subject", "t3 thread send", "--expected", "it \"works\"", "--actual", "it did not\nat all", ...at];
    const mode = (value) => (vars) => {
      fs.mkdirSync(path.join(vars.base, "userdata"), { recursive: true });
      fs.writeFileSync(path.join(vars.base, "userdata/settings.json"), value);
    };
    const row = (id, more) => `INSERT INTO agent_feedback (id, thread_id, run_id, created_at, kind, subject, expected, actual, workaround, user_requested, trace, source, error_code, sent) VALUES ('${id}', ${more})`;
    const trace = JSON.stringify({ turns: 1, textTurns: 1, truncated: false, entries: [{ turn: 1, type: "tool", tool: "Bash", outcome: "ok", durationMs: 5 }, { turn: 1, type: "assistant", length: 3, text: "hey" }] });
    const lists = [step(["feedback", "list", ...at]), step(["feedback", "list", "--json", ...at])];
    const offline = session(context, "feedback-offline", [
      ...lists,
      step(report),
      mode('{"agentFeedback":{"mode":"auto"}}'),
      ...lists,
      step(["auth", "session", "list", ...at]),
      ...lists,
      (vars) => sql(vars.base, [
        row("f1", "NULL, NULL, '2026-01-01T00:00:00.000Z', 'bug', 'general', 'a', 'b', '', 0, NULL, 'cli', NULL, 1"),
        row("f2", `'t1', 'r1', '2026-01-02T00:00:00.000Z', 'missing_capability', '', 'a', 'b', 'did c', 1, NULL, 'mcp', NULL, 0`),
      ]),
      ...lists,
      (vars) => sql(vars.base, [`UPDATE agent_feedback SET trace = '${trace}' WHERE id = 'f2'`]),
      ...lists,
      (vars) => sql(vars.base, ["UPDATE agent_feedback SET trace = '{}' WHERE id = 'f2'"]),
      ...lists,
      mode('{"agentFeedback":{"mode":"off"}}'),
      ...lists,
      mode("not json"),
      ...lists,
    ])();
    const against = (kind, port) => {
      const s = server(context, kind, port);
      return session(context, `feedback-${kind}`, [mode('{"agentFeedback":{"mode":"auto"}}'), s.start, step(report), step([...report, "--workaround", "w"]), ...lists, s.stop, mode('{"agentFeedback":{"mode":"on-request"}}'), s.start, step(report), ...lists, s.stop, mode('{"agentFeedback":{"mode":"off"}}'), s.start, step(report), ...lists, s.stop])();
    };
    return (await Promise.all([offline, against("ts", 4944), against("blood", 4946)])).flat();
  },

  async ssh(context) {
    const helper = (...argv) => step(["__ssh-helper", ...argv]);
    const write = (name, value) => (vars) => fs.writeFileSync(path.join(vars.root, name), typeof value === "string" ? value : JSON.stringify(value));
    const version = JSON.parse(fs.readFileSync(path.join(context.checkout, "apps/server/package.json"), "utf8")).version;
    const listener = (port, status) => async (vars) => {
      const { createServer } = await import("node:http");
      vars.http = createServer((_, res) => (res.writeHead(status), res.end("ok")));
      await new Promise((r) => vars.http.listen(vars.side === "ts" ? port : port + 1, "127.0.0.1", r));
      vars.port = `${vars.side === "ts" ? port : port + 1}`;
    };
    const close = (vars) => (vars.http.closeAllConnections(), new Promise((r) => vars.http.close(r)));
    const runtime = (value) => write("runtime.json", { pid: process.pid, port: 4000, origin: "http://127.0.0.1:4000", serverVersion: version, ...value });
    const s = server(context, "ts", 4948);
    const steps = [
      helper("pick-port", "<root>/none", "4911", "3"),
      write("port", "4913\n"),
      helper("pick-port", "<root>/port", "4911", "3"),
      write("port", "x"),
      helper("pick-port", "<root>/port", "4911", "0"),
      helper("pick-port", "<root>/port", "x", "0"),
      helper("wait-ready", "4919", "250", "100"),
      listener(4915, 200), helper("wait-ready", "<port>", "3000", "1000"), helper("pick-port", "<root>/none", "<port>", "1"), close,
      listener(4915, 503), helper("wait-ready", "<port>", "300", "100"), close,
      listener(4915, 302), helper("wait-ready", "<port>", "300", "100"), close,
      helper("runtime-port", "<root>/none"),
      ...[{}, { origin: "http://localhost:4000" }, { origin: "https://localhost:4000" }, { origin: "http://10.0.0.1:4000" }, { origin: 5 }, { pid: 0 }, { pid: 4194300 }, { pid: `${process.pid}`, port: "4000" }, { port: 1.5 }].flatMap((v) => [runtime(v), helper("runtime-port", "<root>/runtime.json")]),
      ...[{}, { serverVersion: "0.0.1" }, { serverVersion: "999.0.0" }, { serverVersion: "999" }, { serverVersion: undefined }].flatMap((v) => [runtime(v), helper("keep-server", "<root>/runtime.json", `${process.pid}`)]),
      helper("keep-server", "<root>/runtime.json", "1"),
      helper("keep-server", "<root>/none", "1"),
      helper("update-remaining", "<root>/none"),
      write("marker", { startedAt: 0, expiresAt: 9e15 }), helper("update-remaining", "<root>/marker"),
      write("marker", { startedAt: 9e14, expiresAt: 9e15 }), helper("update-remaining", "<root>/marker"),
      write("marker", { startedAt: 0, expiresAt: 5 }), helper("update-remaining", "<root>/marker"),
      write("marker", "{"), helper("update-remaining", "<root>/marker"),
      helper("home-owned", "<base>"),
      s.start, helper("home-owned", "<base>"), s.stop, helper("home-owned", "<base>"),
      (vars) => {
        fs.mkdirSync(path.join(vars.base, "runtime"), { recursive: true });
        vars.lock = new DatabaseSync(path.join(vars.base, "runtime/service-serving.lock"));
        vars.lock.exec("BEGIN EXCLUSIVE");
      },
      helper("home-owned", "<base>"),
      (vars) => vars.lock.close(),
      helper("home-owned", "<base>"),
    ];
    return session(context, "ssh", steps)();
  },

  async browser(context) {
    const setup = (extra = [], env = {}) => step(["browser", "setup", ...extra], { env });
    const at = ["--base-dir", "<root>/a home"];
    const shell = (body) => (vars) => fake(path.join(vars.root, "a home/tools/chrome-headless-shell/linux/1"), { "chrome-headless-shell": body });
    return session(context, "browser", [
      setup(), setup(at), setup([], { T3CODE_HOME: "/tmp/x" }),
      shell("echo 'Google Chrome 1'"), setup(at),
      shell("echo 'chrome: error while loading shared libraries: libnope.so.1: cannot open shared object file' >&2; exit 127"), setup(at),
    ])();
  },

  async triage(context) {
    const at = ["--base-dir", "<base>"];
    const rootPath = (vars) => path.join(vars.root, "bin");
    const says = 'echo "$0" "$@"; pwd';
    const env = (vars) => ({ PATH: `${rootPath(vars)}:/usr/bin:/bin` });
    const read = (name) => ({ note: name, value: (vars) => {
      const dir = path.join(vars.base, "userdata/triage");
      const last = fs.readdirSync(dir).sort().at(-1);
      return fs.readFileSync(path.join(dir, last, name), "utf8").replaceAll(last, "<session>").replace(/^- Node: .*$/m, "- Node: <node>");
    } });
    const t = (...argv) => step(["triage", ...at, ...argv], { pathOf: env });
    return session(context, "triage", [
      t(), read("context.md"), read("triage-playbook.md"), t("--agent", "codex"),
      (vars) => fake(rootPath(vars), { codex: says }), t(), t("--model", "m x"),
      (vars) => fake(rootPath(vars), { agy: says }), t(), t("--agent", "antigravity"), t("--agent", "claude"),
      (vars) => fake(rootPath(vars), { claude: "exit 3" }), t("--agent", "claude"),
      (vars) => fake(rootPath(vars), { claude: "kill -9 $$" }), t("--agent", "claude"),
    ])();
  },

  async project(context) {
    const against = (kind, port) => {
      const s = server(context, kind, port);
      return session(context, `project-against-${kind}`, [s.start, ...projectSteps(), s.stop])();
    };
    return (await Promise.all([session(context, "project-offline", projectSteps())(), against("ts", 4940), against("blood", 4942)])).flat();
  },

  async workflow(context, kind = "ts", port = 4936) {
    const s = server(context, kind, port);
    const seed = ({ base }) => {
      fs.mkdirSync(path.join(base, "workflows"), { recursive: true });
      fs.writeFileSync(path.join(base, "workflows/release.ts"), WORKFLOW);
      fs.mkdirSync(path.join(base, "userdata"), { recursive: true });
      fs.writeFileSync(path.join(base, "userdata/settings.json"), '{ "workflowsEnabled": true }');
    };
    return session(context, `workflow-${kind}`, [seed, s.start, pause(5_000), ...workflowSteps(), s.stop])();
  },

  /** Both CLIs against the Blood server. */
  "workflow-blood": (context) => groups.workflow(context, "blood", 4912),
  "thread-blood"(context) {
    const s = server(context, "blood", 4910, ["--dev-url", "http://localhost:5733"]);
    return session(context, "thread-blood", [s.start, pause(8_000), ...threadSteps(context), s.stop])();
  },

  async trace(context) {
    const at = ["--base-dir", "<base>"];
    const file = ({ base }, name, lines) => {
      fs.mkdirSync(path.join(base, "userdata/logs"), { recursive: true });
      fs.writeFileSync(path.join(base, "userdata/logs", name), lines);
    };
    const t0 = 1_798_000_000_000_000_000n;
    const many = Array.from({ length: 200 }, (_, i) => span(["sql.execute", "Sql_x", "sql-a", "Zeta", "alpha", "beta.1", "beta.10", "9lives", "$x"][i % 9], (i * 37.77) % 5000, t0 + BigInt(i) * 1_234_567_891n, i % 13 === 0 ? { exit: { _tag: "Failure" } } : i % 17 === 0 ? { exit: { _tag: "Interrupted" } } : {}));
    return session(context, "trace", [
      step(["trace", "summary", ...at]),
      (v) => file(v, "server.trace.ndjson", "not json\n\n{}\n"),
      step(["trace", "summary", ...at]),
      (v) => file(v, "server.trace.ndjson", "junk\n"),
      step(["trace", "summary", "--since", "1h", ...at]),
      (v) => file(v, "server.trace.ndjson", `${span("one", 12.5, t0)}\n`),
      step(["trace", "summary", ...at]),
      (v) => {
        file(v, "server.trace.ndjson", many.slice(100).join("\n"));
        file(v, "server.trace.ndjson.1", `${many.slice(50, 100).join("\n")}\n`);
        file(v, "server.trace.ndjson.2", `${many.slice(0, 50).join("\n")}\nbroken\n${span("float", 3, "1.7980000000000e18")}\n${span("otlp", 0.4, t0, { status: { code: "2" } })}\n${span("otlp", 999.5, t0, { status: { code: "1", message: "Interrupted" } })}\n${span("otlp", 1, t0, { attributes: { "effect.fiber.interrupted": true } })}`);
      },
      step(["trace", "summary", ...at]),
      step(["trace", "summary", "--limit", "3", ...at]),
      step(["trace", "summary", "--limit", "10", ...at]),
      step(["trace", "summary", "--since", "1m", ...at]),
      step(["trace", "summary", "--since", "9000 weeks", ...at]),
      step(["trace", "summary", ...at], { env: { T3CODE_TRACE_MAX_FILES: "0" } }),
      step(["trace", "summary", ...at], { env: { T3CODE_TRACE_MAX_FILES: "x" } }),
      step(["trace", "summary", ...at], { env: { T3CODE_TRACE_FILE: "/nowhere/trace" } }),
      ({ base }) => {
        fs.rmSync(path.join(base, "userdata/logs/server.trace.ndjson"));
        fs.mkdirSync(path.join(base, "userdata/logs/server.trace.ndjson"));
      },
      step(["trace", "summary", "--limit", "2", ...at]),
    ])();
  },

  async doctor(context) {
    const at = ["--base-dir", "<base>"];
    const s = server(context, "ts", 4938);
    const grow = (vars) =>
      sql(vars.base, [
        "CREATE TABLE junk (x)",
        "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 3000) INSERT INTO junk SELECT zeroblob(1000) FROM n",
        "DROP TABLE junk",
      ]);
    const old = ({ base }) => fs.copyFileSync(path.join(base, "userdata/statev2.sqlite"), path.join(base, "userdata/state.sqlite"));
    return session(context, "doctor", [
      step(["doctor", "--dry-run", ...at]),
      step(["doctor", ...at]),
      step(["auth", "pairing", "create", "--json", ...at], { by: "ts" }),
      step(["doctor", ...at]),
      step(["doctor", "--fix", ...at]),
      grow,
      step(["doctor", "--dry-run", ...at]),
      step(["doctor", "--dry-run", "--fix", ...at]),
      step(["doctor", ...at]),
      step(["doctor", "--fix", ...at]),
      step(["doctor", ...at]),
      old,
      step(["doctor", ...at]),
      s.start,
      step(["doctor", "--fix", ...at]),
      s.stop,
      (vars) => sql(vars.base, ["PRAGMA auto_vacuum = NONE", "VACUUM"]),
      grow,
      step(["doctor", "--fix", ...at]),
    ])();
  },

  async thread(context) {
    const s = server(context, "ts", 4934, ["--dev-url", "http://localhost:5733"]);
    const none = session(context, "thread-none", [step(["thread", "list", "--base-dir", "<base>"]), step(["thread", "show", "x", "--json", "--base-dir", "<base>"])])();
    return (await Promise.all([none, session(context, "thread-ts", [s.start, pause(8_000), ...threadSteps(context), s.stop])()])).flat();
  },

  /** Policy, linked environments, install and the unlisted commands, run for real. */
  async rest(context) {
    const at = ["--base-dir", "<base>"];
    const policy = (vars) => {
      fs.writeFileSync(path.join(vars.root, "good.json"), JSON.stringify({ schemaVersion: 1, organization: "Example Corp", limits: { maxRuntimeMode: "auto-accept-edits", clients: ["desktop"], telemetry: false }, settings: { enableAssistantStreaming: false } }));
      fs.writeFileSync(path.join(vars.root, "bad.json"), '{ "schemaVersion": 1, "organization": "X", "settings": { "nope": 1 } }');
      fs.writeFileSync(path.join(vars.root, "garbage.json"), "not json");
    };
    const files = { note: "templates", value: (vars) => ["out/windows/t3code.admx", "out/windows/en-US/t3code.adml", "out/macos/t3code.mobileconfig"].map((f) => `${f}\n${fs.existsSync(path.join(vars.root, f)) ? fs.readFileSync(path.join(vars.root, f), "utf8") : "(missing)"}`).join("\n") };
    const offline = session(context, "rest-offline", [
      policy,
      step(["policy", "settings"]),
      step(["policy", "show", ...at]),
      step(["policy", "check", "<root>/good.json"]),
      step(["policy", "check", "<root>/bad.json"]),
      step(["policy", "check", "<root>/garbage.json"]),
      step(["policy", "check", "<root>/none.json"]),
      step(["policy", "templates", "<root>/out"]),
      files,
      step(["policy", "templates", "<root>/out", "--policy", "<root>/good.json"]),
      files,
      step(["policy", "templates", " "]),
      step(["policy", "templates", "<root>/out", "--policy", "<root>/none.json"]),
      step(["environment", "list", ...at]),
      step(["environment", "list", "--json", ...at]),
      step(["environment", "unlink", "nobody", ...at]),
      step(["environment", "link", ...at]),
      step(["environment", "link", "http://127.0.0.1:1", ...at]),
      step(["environment", "link", "http://127.0.0.1:1", "--pairing-code", "ABCDEFGHJKLM", ...at]),
      step(["environment", "link", "ftp://x", "--pairing-code", "ABCDEFGHJKLM", ...at]),
      step(["environment", "link", "http://127.0.0.1:1", "--from", "-", ...at]),
      step(["environment", "link", "--from", "-", ...at], { stdin: "# none\n\n" }),
      step(["environment", "link", "--from", "-", ...at], { stdin: "http://127.0.0.1:1 ABCDEFGHJKLM\nonlyone\n" }),
      step(["environment", "link", "--from", "<root>/none", ...at]),
      step(["acp-mcp-call", "t3_thread_list", "{}"]),
      step(["acp-mcp-call", "t3_thread_list", "nope"]),
      step(["acp-mcp-bridge"]),
      step(["__claude-history", "getSessionMessages", "00000000-0000-4000-8000-000000000000"]),
      step(["__claude-history", "nope", "x"]),
      step(["install", ...at]),
    ])();
    // One server links another, lists it and forgets it.
    const link = (kind, port) => {
      const far = server(context, kind, port + 10);
      const near = server(context, kind, port);
      const code = async (vars) => {
        vars.farBase = path.join(vars.root, "far");
      };
      const startFar = async (vars) => {
        const mine = { ...vars, base: vars.farBase };
        await far.start(mine);
        vars.far = mine.server;
        vars.farUrl = `http://127.0.0.1:${vars.side === "ts" ? port + 10 : port + 11}`;
      };
      const pairing = step(["auth", "pairing", "create", "--base-dir", "<farBase>", "--json"], { keep: (vars, out) => { vars.code = JSON.parse(out).credential; } });
      return session(context, `link-${kind}`, [
        code, near.start, startFar, pairing,
        step(["environment", "link", "<farUrl>", "--pairing-code", "<code>", "--access", "read-only", ...at]),
        step(["environment", "link", "<farUrl>", "--pairing-code", "<code>", ...at]),
        step(["environment", "list", ...at]),
        step(["environment", "list", "--json", ...at]),
        step(["serve", ...at, "--port", "4998"]),
        step([...at]),
        step(["start", ...at]),
        async (vars) => vars.far.stop(),
        step(["environment", "list", ...at]),
        near.stop,
      ])();
    };
    // Each side's own server: what it prints when it starts. Log lines interleave by chance.
    const printed = (port, extra) => {
      const start = async (vars) => (vars.server = await context.serve(vars.side, ["serve", "--base-dir", vars.base, "--port", `${vars.side === "ts" ? port : port + 1}`, ...extra]));
      const pick = { note: "output", value: (vars) => vars.server.output().split("\n").filter((l) => !/^(\[[\d:.]+\]|\d{4}-|  )/.test(l)).join("\n") };
      const stop = async (vars) => vars.server.stop();
      return session(context, `serve ${extra.join(" ")}`, [async (vars) => vars.side === "blood" && (await pause(8_000)()), start, pause(1_500), pick, stop])();
    };
    return (await Promise.all([offline, link("ts", 4940), link("blood", 4960), printed(4980, []), printed(4982, ["--host", "0.0.0.0"])])).flat();
  },

  async pair(context) {
    const at = ["--base-dir", "<base>"];
    const steps = [
      step(["pair", ...at]),
      step(["pair", "--label", "phone", "--scope", "orchestration:read", "--ttl", "1h", ...at]),
      step(["pair", "--log-level", "info", ...at]),
      step(["auth", "pairing", "list", ...at]),
      step(["auth", "session", "list", ...at]),
    ];
    const none = session(context, "pair-none", [step(["pair", ...at]), step(["pair"]), step(["pair", "--base-dir", " "]), step(["pair", "--base-dir", "<base>/with space"])])();
    const servers = [["ts", 4924, []], ["blood", 4926, []], ["ts", 4928, ["--host", "0.0.0.0"]], ["blood", 4930, ["--host", "0.0.0.0"]], ["ts", 4932, ["--dev-url", "http://localhost:5733"]]];
    const runs = servers.map(([kind, port, extra]) => {
      const s = server(context, kind, port, extra);
      return session(context, `pair-${kind}${extra.length > 0 ? `-${extra.at(-1).replace(/\W+/g, "-")}` : ""}`, [s.start, ...steps, s.stop, step(["pair", ...at])])();
    });
    return (await Promise.all([none, ...runs])).flat();
  },

  async auth(context) {
    const at = ["--base-dir", "<base>"];
    const offline = session(context, "auth-offline", accessSteps(at))();
    const against = async (kind, port) => {
      const s = server(context, kind, port);
      return session(context, `auth-against-${kind}`, [s.start, ...accessSteps(at), s.stop])();
    };
    return (await Promise.all([offline, against("ts", 4920), against("blood", 4922)])).flat();
  },

  async help(context) {
    const all = await commands(context);
    return [
      ...all.map((c) => plain([...c, "--help"])),
      ...[[], ["connect"], ["connect", "login"], ["connect", "link"], ["connect", "publish"], ["connect", "status"], ["connect", "unlink"], ["connect", "logout"]].map((c) => plain([...c, "--help"], { env: CONNECT })),
      ...["auth", "auth pairing", "project", "thread", "environment", "browser", "service", "theme", "trace", "policy", "workflow store", "__ssh-helper", "help"].map((c) => plain(c.split(" "))),
      plain(["--help"], { env: { FORCE_COLOR: "1" } }),
      plain(["up", "--help"], { env: { FORCE_COLOR: "1" } }),
      plain(["pair", "--nope"], { env: { FORCE_COLOR: "1" } }),
      plain(["--version"], { env: { FORCE_COLOR: "1" } }),
      plain(["--help"], { env: { FORCE_COLOR: "1", TERM: "dumb" } }),
      plain(["--help"], { env: { FORCE_COLOR: "1", NO_COLOR: "1" } }),
    ];
  },

  completions() {
    return ["bash", "sh", "zsh", "fish", "powershell", "pwsh"].flatMap((s) => [plain(["--completions", s]), ...(s === "zsh" ? [plain(["--completions", s], { env: CONNECT })] : [])]);
  },

  usage() {
    const lines = [
      ["--version"], ["-v"], ["-hv"], ["--help", "--version"], ["--version=false"], ["--no-version"], ["--help=maybe"], ["--no-help"],
      ["--completions"], ["--completions", "tcsh"], ["auth", "--completions"], ["auth", "--completions", "bash", "--nope"],
      ["nope"], ["nope", "--help"], ["pari"], ["projec"], ["has space"], ["quote\"d"], ["nope", "extra"],
      ["help", "pair"], ["help", "--nope"], ["auth", "-j"], ["auth", "--json", "pairing", "list"], ["--port", "1", "auth", "pairing", "list"],
      ["auth", "pairing", "lis"], ["auth", "pairing", "--bogus"], ["auth", "pairing", "list", "extra"], ["auth", "pairing", "list", "a", "b\"c"],
      ["auth", "pairing", "list", "--json=maybe"], ["auth", "pairing", "list", "--no-json=1"], ["auth", "pairing", "list", "--no-json", "false"],
      ["auth", "pairing", "list", "--json", "--json"], ["auth", "pairing", "list", "--base-dir"], ["auth", "pairing", "list", "--base-dir", "--json"],
      ["auth", "pairing", "list", "--jsn"], ["auth", "pairing", "list", "--no-jsn"], ["auth", "pairing", "list", "-x"], ["auth", "pairing", "list", "-xy=1"],
      ["auth", "pairing", "list", "--=x"], ["auth", "pairing", "list", "--", "--json"], ["auth", "pairing", "list", "-"], ["auth", "pairing", "list", "-5"],
      ["auth", "pairing", "revoke"], ["auth", "pairing", "revoke", ""], ["auth", "session", "revoke", "  "], ["environment", "unlink", ""], ["environment", "unlink"],
      ["auth", "pairing", "create", "--ttl", "foo"], ["auth", "pairing", "create", "--ttl", "5"], ["auth", "pairing", "create", "--ttl", ""], ["auth", "pairing", "create", "--ttl", "5 m"],
      ["auth", "pairing", "create", "--base-url", "ftp://x"], ["auth", "pairing", "create", "--base-url", "nope"], ["auth", "pairing", "create", "--dev-url", "nope"],
      ["auth", "pairing", "create", "--scope", "nope"], ["auth", "pairing", "create", "--scope"], ["environment", "link", "--access", "x"],
      ["--log-level", "foo"], ["--log-level"], ["auth", "pairing", "list", "--log-level", "foo"], ["auth", "--log-level", "info"],
      ["project", "list", "--base-dir", "x"], ["project", "add"], ["project", "remove"], ["project", "rename", "x"], ["thread", "wait"], ["thread", "show"], ["thread", "send"],
      ["thread", "show", "x", "--messages", "-1"], ["thread", "show", "x", "--messages", "1.5"], ["thread", "show", "x", "--messages", "x"],
      ["trace", "summary", "--limit", "0"], ["trace", "summary", "--limit", "-3"], ["trace", "summary", "--since", "x"], ["trace", "summry"],
      ["workflow", "start"], ["workflow", "signal", "a"], ["workflow", "store", "st"], ["status", "--jso"], ["doctor", "--bogsu"], ["policy", "sho"], ["theme", "set"],
      ["connect"], ["connect", "foo"], ["connect", "login", "--x"], ["__service-launcher", "bogus"], ["__ssh-helper", "pick-prot"], ["update", "-yz"], ["feedback"], ["feedback", "lst"],
      ["serve", "a", "b"], ["serve", "--auto-bootstrap-project-from-cwd"], ["\u0007bell"], ["auth", "\u001b[31mred"],
    ];
    const ports = ["x", "1.5", "", "0x10", " 5", "5 ", "-5", "0", "65536", "Infinity", "NaN", "1e9", "99999999999999999999", "1e3", "+7", ".5", "5.", "1_0"];
    return [...lines.map((l) => plain(l)), ...ports.map((p) => plain(["serve", "--port", p, "--bootstrap-fd", "zz"])), ...ports.map((p) => plain(["serve", `--port=${p}`, "--bootstrap-fd", "zz"]))];
  },

  config({ root }) {
    const base = path.join(root, "config-base");
    const list = ["auth", "pairing", "list", "--json", "--base-dir", base];
    const env = [
      { T3CODE_PORT: "abc" }, { T3CODE_PORT: "70000" }, { T3CODE_PORT: "1.5" }, { T3CODE_LOG_LEVEL: "foo" }, { T3CODE_LOG_LEVEL: "debug" }, { T3CODE_TRACE_MIN_LEVEL: "x" },
      { T3CODE_LAN: "maybe" }, { T3CODE_NO_BROWSER: "2" }, { T3CODE_MODE: "foo" }, { T3CODE_BOOTSTRAP_FD: "x" }, { VITE_DEV_SERVER_URL: "foo" }, { T3CODE_OTLP_PROTOCOL: "foo" },
      { T3CODE_TRACE_MAX_BYTES: "x" }, { T3CODE_TAILSCALE_SERVE_PORT: "0" }, { VITE_DEV_SERVER_URL: "http://localhost:5173", T3CODE_DEV_AUTH_TOKEN: "short" },
    ];
    const envelope = (name, text) => {
      const file = path.join(root, `envelope-${name}`);
      fs.writeFileSync(file, text);
      return { name: `serve --bootstrap-fd 0 (${name})`, argv: ["serve", "--base-dir", base, "--port", "4999", "--bootstrap-fd", "0"], stdin: text };
    };
    return [...env.map((e) => plain(list, { env: e })), envelope("garbage", "garbage\n"), envelope("wrong", '{"mode":"nope"}\n')];
  },
};
