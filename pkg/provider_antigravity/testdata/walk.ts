// Walks Antigravity setup through a running TypeScript server and a running Blood one, both with bin/agy in place of
// Google's CLI, and compares what the clients see, what the agent is asked and the profile left on disk.
//   HARNESS=<repo>/harness T3_BLOOD=<binary> node walk.ts [--show]
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";

const harness = process.env.HARNESS!;
const { sleep } = await import(path.join(harness, "lib/clock.ts"));
const { session } = await import(path.join(harness, "lib/client.ts"));
const { http: request, exchange, Rpc } = await import(path.join(harness, "lib/rpc.ts"));
const { start, target, freePort, removeRoot } = await import(path.join(harness, "lib/server.ts"));

const agent = path.join(import.meta.dirname, "bin/agy");
const tree = (dir: string, at = ""): string[] =>
  fs.readdirSync(path.join(dir, at), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1)).flatMap((e) => {
    const rel = path.join(at, e.name);
    // Files here are for this user; whether the umask lets the group write them says nothing.
    const mode = (fs.lstatSync(path.join(dir, rel)).mode & (e.isDirectory() ? 0o777 : 0o755)).toString(8);
    if (e.isSymbolicLink()) return [`${rel} -> ${fs.readlinkSync(path.join(dir, rel))}`];
    if (e.isDirectory()) return [`${rel}/ ${mode}`, ...tree(dir, rel)];
    const body = fs.readFileSync(path.join(dir, rel), "utf8");
    return [`${rel} ${mode} ${body.length < 400 ? JSON.stringify(body) : body.length}`];
  });

const walk = async (name: string) => {
  const redirect = await freePort();
  const bin = fs.mkdtempSync("/tmp/agywalk-");
  const log = path.join(bin, "log");
  const home = path.join(bin, "home");
  fs.mkdirSync(path.join(home, ".gemini/config/skills/review"), { recursive: true });
  fs.writeFileSync(path.join(home, ".gemini/config/skills/review/SKILL.md"), "---\nname: review\ndescription: Reviews\n---\nx\n");
  fs.copyFileSync(agent, path.join(bin, "agy"));
  fs.chmodSync(path.join(bin, "agy"), 0o755);
  fs.writeFileSync(log, "");
  const instance = (config: object, environment: object[] = []) => ({ driver: "antigravity", enabled: true, environment, config: { binaryPath: path.join(bin, "agy"), ...config } });
  const off = (driver: string) => ({ driver, enabled: false, config: {} });
  const server = await start(target(name), 9, {
    env: { AGY_LOG: log, HOME: home, DISPLAY: ":7" },
    settings: {
      providerInstances: {
        antigravity: instance({ authMethod: "oauth-personal" }),
        work: instance({ authMethod: "oauth-business", gcpProject: "p", gcpLocation: "l" }, [{ name: "AGY_LINK", value: `${redirect}`, sensitive: false }]),
        key: instance({ authMethod: "gemini-api-key" }),
        old: instance({ authMethod: "oauth-personal" }, [{ name: "AGY_VERSION", value: "1.5.0", sensitive: false }]),
        gone: instance({ binaryPath: "/nowhere/agy" }),
        ...Object.fromEntries(["codex", "claudeAgent", "cursor", "opencode", "fx", "kiro", "pi", "muse", "grok"].map((d) => [d, off(d)])),
      },
    },
  });
  const steps: Array<[string, unknown]> = [];
  const clean = (v: unknown) =>
    JSON.parse(
      JSON.stringify(v ?? null, (k, x) => (/^(checkedAt|updatedAt|startedAt|expiresAt|refreshedAt|observedAt)$/.test(k) ? typeof x : k === "flowId" || k === "operationId" || k === "interactionId" ? "<id>" : x))
        .replaceAll(/,"usageLimits":null/g, "")
        // The Blood server cannot generate text with Antigravity yet (docs/GAPS.md).
        .replaceAll(/"supportsTextGeneration":true/g, '"supportsTextGeneration":false').replaceAll(bin, "<bin>").replaceAll(server.root, "<root>").replaceAll(`${redirect}`, "<port>").replace(/"[0-9a-f-]{36}"/g, '"<uuid>"'),
    );
  const note = (what: string, v: unknown) => steps.push([what, clean(v)]);
  try {
    const { token, rpc } = await session(server);
    const minted = await request(server.origin, "POST", "/api/auth/pairing-token", { token, json: {} });
    const other = await Rpc.connect(server.origin, await exchange(server.origin, minted.body.credential));
    const attempt = async (what: string, client: any, method: string, payload: object) => {
      const r = client.request(method, payload);
      const exit: any = await Promise.race([r.done, sleep(30_000).then(() => "timeout")]);
      note(what, exit);
      return exit.value;
    };
    const provider = async (id: string) => (await rpc.call("server.getConfig", {})).providers.find((p: any) => p.instanceId === id);
    const settled = async (what: string, id: string, ok: (p: any) => boolean) => {
      let p: any;
      for (let i = 0; i < 400; i++) {
        p = await provider(id);
        if (p && ok(p)) break;
        await sleep(50);
      }
      note(what, p);
    };
    const views = new Map<string, any[]>();
    const follow = async (client: any, who: string, id: string) => {
      const seen: any[] = [];
      views.set(`${who} ${id}`, seen);
      await client.subscribe("provider.auth.subscribe", { instanceId: id }, () => true, (v: any) => seen.push(v));
    };
    const phase = async (who: string, id: string, want: string) => {
      const seen = views.get(`${who} ${id}`)!;
      for (let i = 0; i < 400 && seen.at(-1)?.phase !== want; i++) await sleep(50);
      return seen.at(-1);
    };

    for (const id of ["antigravity", "work", "key", "old", "gone"]) await settled(`status of ${id} at start`, id, (p) => p.message !== undefined && !/^Checking/.test(p.message) && (id === "key" || id === "gone" || p.usageLimits));
    for (const id of ["antigravity", "work"]) for (const [c, who] of [[rpc, "me"], [other, "them"]] as const) await follow(c, who, id);

    // By code.
    await attempt("start", rpc, "provider.auth.start", { instanceId: "antigravity" });
    await attempt("start from another client", other, "provider.auth.start", { instanceId: "antigravity" });
    const shown = await phase("me", "antigravity", "waiting");
    const flow = shown?.flowId, interactionId = shown?.interaction?.id;
    const respond = (code: string) => ({ instanceId: "antigravity", flowId: flow, interactionId, response: { type: "credentials", values: { code } } });
    await attempt("a code with a space", rpc, "provider.auth.respond", respond("two words"));
    await attempt("a code from another client", other, "provider.auth.respond", respond("4/good"));
    await attempt("the code", rpc, "provider.auth.respond", respond("4/good"));
    await phase("me", "antigravity", "succeeded");
    await settled("signed in", "antigravity", (p) => p.slashCommands.length > 0 && p.usageLimits);

    // By redirect.
    let delivered = "";
    const listener = http.createServer((q, r) => {
      delivered = q.url!;
      fs.writeFileSync(`${log}.delivered`, q.url!.includes("error=") ? "denied" : "ok");
      r.end("ok");
    });
    await new Promise<void>((done) => listener.listen(redirect, "127.0.0.1", done));
    for (const [answer, end] of [["error=access_denied", "failed"], ["code=c1", "succeeded"]] as const) {
      fs.rmSync(`${log}.delivered`, { force: true });
      const begun = await attempt(`start by redirect (${answer})`, rpc, "provider.auth.start", { instanceId: "work" });
      await phase("me", "work", "waiting");
      const back = (state: string) => ({ instanceId: "work", flowId: begun?.flowId, callbackUrl: `http://127.0.0.1:${redirect}/?state=${state}&${answer}` });
      await attempt("a callback of another sign-in", rpc, "provider.auth.complete", back("no"));
      await attempt("the callback", rpc, "provider.auth.complete", back("s2"));
      await phase("me", "work", end);
      note("delivered", delivered);
    }
    await settled("work signed in", "work", (p) => p.models.length > 0 && p.usageLimits);
    fs.rmSync(`${log}.delivered`, { force: true });
    const third = await attempt("start again", rpc, "provider.auth.start", { instanceId: "work" });
    await phase("me", "work", "waiting");
    await attempt("cancel", rpc, "provider.auth.cancel", { instanceId: "work", flowId: third?.flowId });
    await attempt("cancel twice", rpc, "provider.auth.cancel", { instanceId: "work", flowId: third?.flowId });
    listener.close();

    // Refusals and sign-out.
    await attempt("a key instance without a key", rpc, "provider.auth.start", { instanceId: "key" });
    await follow(rpc, "me", "old");
    await attempt("an old agent", rpc, "provider.auth.start", { instanceId: "old" });
    await phase("me", "old", "failed");
    await follow(rpc, "me", "gone");
    await attempt("no agent", rpc, "provider.auth.start", { instanceId: "gone" });
    await phase("me", "gone", "failed");
    await attempt("sign out", rpc, "provider.auth.logout", { instanceId: "antigravity" });
    await settled("signed out", "antigravity", (p) => p.models.length === 0 && !p.usageLimits);
    for (const m of ["start", "remove"]) await attempt(`install ${m}`, rpc, `provider.install.${m}`, { instanceId: "antigravity" });
    await attempt("cancel an installation", rpc, "provider.install.cancel", { instanceId: "antigravity", operationId: "x" });
    await sleep(500);

    for (const [who, seen] of views) {
      const lines = seen.map((v) => JSON.stringify(clean(v)));
      note(`what ${who} saw`, lines.filter((l, i) => l !== lines[i - 1]));
    }
    // Limits are read beside the model list, so their order differs from run to run.
    note("agent log", fs.readFileSync(log, "utf8").split("\n").sort());
    note("on disk", tree(path.join(server.baseDir, "userdata/providers")));
    rpc.close();
    other.close();
  } finally {
    await server.stop();
    removeRoot(server);
    fs.rmSync(bin, { recursive: true, force: true });
  }
  return steps;
};

const [ts, blood] = [await walk("ts-src"), await walk("blood")];
if (process.env.OUT) fs.writeFileSync(process.env.OUT, JSON.stringify({ ts, blood }, null, 1));
let wrong = 0;
for (let i = 0; i < Math.max(ts.length, blood.length); i++) {
  const [a, b] = [JSON.stringify(ts[i]?.[1], null, 1), JSON.stringify(blood[i]?.[1], null, 1)];
  if (a === b) {
    if (process.argv.includes("--show")) console.log(`same: ${ts[i]![0]} ${a.slice(0, 300)}`);
    continue;
  }
  wrong++;
  const [x, y] = [a?.split("\n") ?? [], b?.split("\n") ?? []];
  console.log(`differ: ${ts[i]?.[0]}\n  ts    ${x.filter((l) => !y.includes(l)).slice(0, 14).join("\n        ")}\n  blood ${y.filter((l) => !x.includes(l)).slice(0, 14).join("\n        ")}`);
}
console.log(`steps=${ts.length} differ=${wrong}`);
