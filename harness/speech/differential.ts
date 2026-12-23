// Runs the same voice requests against the TypeScript server and the candidate, and compares each
// answer and every request that reached the fake providers. Start it with run.sh.
//   --reference ts-src --candidate blood --verbose
import * as fs from "node:fs";
import * as path from "node:path";
import { parseArgs } from "node:util";

import { sleep } from "../lib/clock.ts";
import { exchange, http, type HttpResult } from "../lib/rpc.ts";
import { CHECKOUT, removeRoot, start, target, type Server } from "../lib/server.ts";
import { firstDifference } from "../parity/core.ts";
import { startFake, type ModelFile, type Seen } from "./fake.ts";

const { values: args } = parseArgs({
  options: {
    reference: { type: "string", default: "ts-src" },
    candidate: { type: "string", default: "blood" },
    verbose: { type: "boolean", default: false },
  },
});

const catalog: ModelFile[] = JSON.parse(fs.readFileSync(path.join(CHECKOUT, "apps/server/src/speech/catalog.json"), "utf8")).models;
const small = [...catalog].sort((a, b) => a.size - b.size);
// Real catalog entries, so sizes and digests are the servers' own; the fake cannot make a digest match.
const models = { redirected: small[0]!, slow: small[1]!, missing: small[2]!, wrongSize: small[3]! };
const fake = await startFake(models);

interface Step {
  name: string;
  status: number;
  type: string | undefined;
  body: unknown;
  upstream: Seen[];
}

const options = {
  speechLanguage: "en",
  speechTranslateToEnglish: false,
  speechCustomWords: [
    { term: "T3 Code", aliases: ["tee three code"] },
    { term: "Kubernetes", aliases: [] },
    { term: "Claude", aliases: ["Clod"] },
  ],
  speechHints: ["proj <ect>", "Ünï"],
  speechRemoveFillerWords: true,
  speechSilenceFiltering: true,
};
const pcm = (() => {
  const samples = new Float32Array(16_000);
  for (let i = 0; i < samples.length; i++) samples[i] = Math.sin(i / 9) * (i % 3 === 0 ? 1 : 0.37);
  samples.set([0, 1, -1, 0.5, -0.5, 1e-6, -1e-6, 0.99999, -0.99999]);
  return new Uint8Array(samples.buffer);
})();
const recording = (over: object = {}, audio = pcm) => {
  const metadata = new TextEncoder().encode(JSON.stringify({ ...options, ...over }));
  const out = new Uint8Array(4 + metadata.length + audio.length);
  new DataView(out.buffer).setUint32(0, metadata.length, true);
  out.set(metadata, 4);
  out.set(audio, 4 + metadata.length);
  return out;
};

/** What `fetch` and Effect's tracing add on their own, which describes the client and not the request. */
const CLIENT_HEADERS = ["connection", "accept", "accept-language", "sec-fetch-mode", "user-agent", "accept-encoding", "b3", "traceparent"];

/** `pkg/http` puts a content type on an empty body, which Node does not; it means nothing there. */
const typeOf = (r: HttpResult) => (r.body === "" ? undefined : r.headers["content-type"]);

const record = async (name: string) => {
  const steps: Step[] = [];
  let server: Server = await start(target(name), 9, { env: { NODE_EXTRA_CA_CERTS: path.join(process.env.T3_FAKE_DIR!, "ca.pem") } });
  let token = await exchange(server.origin, server.credential);
  fake.take();
  // The helper model for silence detection belongs to the engine; see docs/GAPS.md.
  const upstream = () => fake.take().filter((r) => !r.url.includes("silero-vad"));
  const shaped = (value: any): any =>
    JSON.parse(JSON.stringify(value ?? null, (key, v) => (key === "traceId" ? "<trace>" : typeof v === "string" ? v.replaceAll(server.root, "<root>") : v)));
  const call = async (label: string, method: string, url: string, init: Parameters<typeof http>[3] = {}) => {
    const r = await http(server.origin, method, `/api/voice${url}`, { token, ...init });
    steps.push({ name: label, status: r.status, type: typeOf(r), body: shaped(r.body), upstream: upstream() });
    return r;
  };
  const audio = (body: Uint8Array) => ({ body, headers: { "content-type": "application/octet-stream" } });
  const setKey = (provider: string, key: unknown, label = `${provider} key`) => call(label, "POST", `/cloud/${provider}/key`, { json: { key } });
  const say = (label: string, provider: string, body = recording(), query = "") =>
    call(`${provider}: ${label}`, "POST", `/cloud/${provider}/transcribe${query}`, audio(body));

  // Keys.
  await call("keys, none", "GET", "/cloud/keys");
  await say("without a key", "openai");
  await setKey("openai", "sk-one");
  await setKey("xai", "  xk-two  ");
  for (const bad of ["", "with space", "op://Work/key", "é", 5, { provider: "work" }]) await setKey("xai", bad, `bad key ${JSON.stringify(bad)}`);
  await setKey("nobody", "k", "key of an unknown provider");
  await call("keys, two", "GET", "/cloud/keys");
  const saved = JSON.parse(fs.readFileSync(path.join(server.baseDir, "userdata/settings.json"), "utf8"));
  steps.push({ name: "settings.json holds no key", status: 0, type: undefined, body: { ...{ openrouter: "" }, ...saved.cloudSpeechCredentials }, upstream: [] });
  const secret = path.join(server.baseDir, "userdata/secrets/voice-cloud-xai.bin");
  steps.push({ name: "stored secret", status: 0, type: undefined, body: fs.existsSync(secret) ? fs.readFileSync(secret, "utf8") : null, upstream: [] });

  // Recordings each provider gets.
  for (const provider of ["openai", "xai"]) {
    await say("english", provider);
    await say("detected language", provider, recording({ speechLanguage: "auto" }));
    await say("language no provider takes", provider, recording({ speechLanguage: "xx" }));
    await say("german, cue, no filter", provider, recording({ speechLanguage: "de", speechCorrectionWord: "sorry", speechSilenceFiltering: false }));
    await say("fillers kept", provider, recording({ speechRemoveFillerWords: false, speechHints: undefined, speechCustomWords: [] }));
    await say("default silence filtering", provider, recording({ speechSilenceFiltering: undefined }));
    const many = Array.from({ length: 99 }, (_, i) => ({ term: `word${i}`, aliases: [] }));
    await say("100 term cap", provider, recording({ speechCustomWords: many }));
    for (const key of ["status-401", "status-402", "status-403", "status-404", "status-429", "status-500", "status-302", "not-json", "no-text"]) {
      await setKey(provider, key, `${provider} key ${key}`);
      await say(key, provider);
    }
  }
  await setKey("openai", "sk-one");
  await setKey("openai", { provider: "work", reference: "op://Work/Voice/key" }, "key by reference");
  await call("keys, reference", "GET", "/cloud/keys");
  await say("unreadable reference", "openai");

  // Bad recordings.
  await setKey("openai", "sk-one");
  await say("empty body", "openai", new Uint8Array(0));
  await say("bad length", "openai", new Uint8Array([255, 255, 255, 255, 1]));
  await say("bad options", "openai", recording({ speechLanguage: "e" }));
  await say("half a sample", "openai", recording({}, new Uint8Array(3)));
  await say("a sample out of range", "openai", recording({}, new Uint8Array(new Float32Array([1.5]).buffer)));
  await say("not a number", "openai", recording({}, new Uint8Array(new Float32Array([NaN]).buffer)));
  await say("over five minutes", "openai", recording({}, new Uint8Array(19_200_004)));
  await say("over the body limit", "openai", new Uint8Array(19_500_005));
  await say("unknown provider", "nobody");

  // OpenRouter, whose catalog is fetched once.
  await say("no key", "openrouter", recording(), "?model=acme/transcribe-1");
  await setKey("openrouter", "or-three");
  await say("no model", "openrouter");
  await say("router shortcut", "openrouter", recording(), "?model=openrouter%2Fauto");
  await call("openrouter models", "GET", "/cloud/openrouter/models");
  await say("listed", "openrouter", recording(), "?model=acme%2Ftranscribe-1");
  await say("detected language", "openrouter", recording({ speechLanguage: "auto" }), "?model=acme/transcribe-2");
  await say("not listed", "openrouter", recording(), "?model=acme/gone");
  await setKey("openrouter", "status-404", "openrouter key status-404");
  await say("404", "openrouter", recording(), "?model=acme/transcribe-1");
  await setKey("openrouter", null, "openrouter key cleared");
  await call("keys, cleared", "GET", "/cloud/keys");

  // The catalog and its files.
  await call("models", "GET", "/models");
  await call("models with benchmarks", "GET", "/models?benchmarks=1");
  await call("models with a bad query", "GET", "/models?benchmarks=2");
  const only = (body: any, id: string) => ({ ...body, models: body?.models?.filter((m: any) => m.id === id) });
  const model = async (label: string, route: string, id: string, json: object = { modelId: id }) => {
    const r = await http(server.origin, "POST", `/api/voice/models/${route}`, { token, json });
    steps.push({ name: label, status: r.status, type: typeOf(r), body: shaped(r.body?.models ? only(r.body, id) : r.body), upstream: upstream() });
    return r;
  };
  await model("select one that is not there", "select", models.slow.id);
  await model("select an unknown model", "select", "nope");
  await model("select nothing", "select", "", {});
  await model("cancel nothing", "cancel", models.slow.id);
  await model("download an unknown model", "download", "nope");
  await model("download a missing file", "download", models.missing.id);
  await model("download with the wrong length", "download", models.wrongSize.id);
  await model("download through a redirect, wrong digest", "download", models.redirected.id);
  const folder = path.join(server.baseDir, "userdata/speech/models");
  const files = () => fs.readdirSync(folder).filter((f) => !f.includes("silero")).sort();
  const note = (label: string, body: unknown) => steps.push({ name: label, status: 0, type: undefined, body, upstream: [] });
  note("files after failures", files());

  // A download that is watched, refused to others, cancelled, then resumed.
  const pending = http(server.origin, "POST", "/api/voice/models/download", { token, json: { modelId: models.slow.id } });
  const part = path.join(folder, `${models.slow.filename}.part`);
  const until = async (what: string, ready: () => boolean | Promise<boolean>) => {
    for (let i = 0; i < 400; i++) {
      if (await ready()) return;
      await sleep(25);
    }
    throw new Error(`${name}: ${what} never happened`);
  };
  const progress = async () => {
    const r = await http(server.origin, "GET", "/api/voice/models", { token });
    return only(r.body, models.slow.id).models[0];
  };
  await until("one megabyte", async () => fs.existsSync(part) && fs.statSync(part).size === 1_000_000 && (await progress()).downloaded === 1_000_000);
  note("download in progress", await progress());
  await model("download another meanwhile", "download", models.missing.id);
  await model("remove meanwhile", "remove", models.redirected.id);
  await model("cancel", "cancel", models.slow.id);
  const stopped = await pending;
  note("cancelled download", { status: stopped.status, body: only(stopped.body, models.slow.id) });
  note("files after cancelling", files().map((f) => [f, fs.statSync(path.join(folder, f)).size]));
  note("first request", upstream());
  await model("resumed, wrong digest", "download", models.slow.id);
  note("files after resuming", files());

  // Right size is enough for the list; digests are checked before use.
  const put = (m: ModelFile) => {
    fs.writeFileSync(path.join(folder, m.filename), "");
    fs.truncateSync(path.join(folder, m.filename), m.size);
  };
  put(models.redirected);
  put(models.slow);
  await model("select", "select", models.slow.id);
  await model("remove the selected model", "remove", models.slow.id);
  await call("models after removal", "GET", "/models");
  const elsewhere = path.join(server.root, "elsewhere", "deep");
  fs.mkdirSync(elsewhere, { recursive: true });
  fs.renameSync(path.join(folder, models.redirected.filename), path.join(elsewhere, "renamed.gguf"));
  await model("link a file with another digest", "link", "", { path: path.join(server.root, "elsewhere") });
  await model("link a missing folder", "link", "", { path: "/nope" });
  await model("link a blank path", "link", "", { path: "  " });
  await model("unload", "unload", "");
  fs.symlinkSync(path.join(elsewhere, "renamed.gguf"), path.join(folder, models.redirected.filename));
  await call("models with a linked file", "GET", "/models");
  await call("acceleration, bad", "POST", "/acceleration", { json: { acceleration: "fast" } });
  await call("unload timeout, bad", "POST", "/model-unload-timeout", { json: { timeout: "soon" } });
  await http(server.origin, "POST", "/api/voice/acceleration", { token, json: { acceleration: "cpu" } });
  await http(server.origin, "POST", "/api/voice/model-unload-timeout", { token, json: { timeout: "hour_1" } });
  const after = JSON.parse(fs.readFileSync(path.join(server.baseDir, "userdata/settings.json"), "utf8"));
  note("settings after changes", [after.speechAcceleration, after.speechModelUnloadTimeout, after.speechModelId]);
  await call("local transcription, bad body", "POST", "/transcribe", audio(new Uint8Array(3)));
  await call("clean up nothing", "POST", "/post-process", {
    json: { options: { speechCustomWords: [], speechPostProcessingPrompt: { mode: "default", customInstructions: "" } }, transcript: "  ", draft: { text: "", selection: { start: 0, end: 0 } } },
  });
  await call("no session", "GET", "/status", { token: "nope" });

  // Permissions, from sessions of a restarted server.
  for (const scope of ["orchestration:operate", "settings:write", "settings:write orchestration:operate providers:manage", "relay:read"]) {
    await server.stop();
    server = await start(server.target, 9, { root: server.root, env: { NODE_EXTRA_CA_CERTS: path.join(process.env.T3_FAKE_DIR!, "ca.pem") } });
    token = await exchange(server.origin, server.credential, scope);
    fake.take();
    const as = (label: string) => `[${scope}] ${label}`;
    await call(as("keys"), "GET", "/cloud/keys");
    await call(as("key"), "POST", "/cloud/xai/key", { json: { key: "k" } });
    await call(as("key by reference"), "POST", "/cloud/xai/key", { json: { key: { provider: "work", reference: "op://a/b" } } });
    await call(as("undecodable key"), "POST", "/cloud/xai/key", { json: {} });
    await call(as("models"), "GET", "/models");
    await call(as("link"), "POST", "/models/link", { json: { path: "/nope" } });
    await call(as("unload"), "POST", "/models/unload");
    await call(as("transcribe"), "POST", "/cloud/openai/transcribe", audio(new Uint8Array(3)));
    for (const route of ["download", "select", "remove", "cancel"]) await call(as(route), "POST", `/models/${route}`, { json: { modelId: "nope" } });
    const socket = await http(server.origin, "GET", "/ws/voice", { token });
    if (scope !== "orchestration:operate" && !scope.includes(" ")) note(as("voice socket"), socket.status);
  }
  await server.stop();
  removeRoot(server);
  return steps;
};

const reference = await record(args.reference);
const candidate = await record(args.candidate);
fake.close();

let differ = 0;
let requests = 0;
const own = new Set<string>();
for (const [i, a] of reference.entries()) {
  const b = candidate[i];
  const strip = (s: Step | undefined) =>
    s && {
      ...s,
      upstream: s.upstream.map((r) => {
        const headers = Object.fromEntries(Object.entries(r.headers).filter(([k]) => !CLIENT_HEADERS.includes(k)));
        return { ...r, headers };
      }),
    };
  for (const [which, step] of [["reference", a], ["candidate", b]] as const)
    for (const r of step?.upstream ?? []) own.add(`${which}: ${CLIENT_HEADERS.slice(0, 6).map((h) => `${h}=${r.headers[h] ?? "-"}`).join(" ")}`);
  requests += a.upstream.length;
  const difference = firstDifference(strip(a), strip(b));
  if (difference) differ++;
  if (difference || args.verbose) console.log(`${difference ? "DIFFER" : "same  "} ${a.name}: ${a.status}${a.upstream.length ? ` upstream ${a.upstream.map((r) => `${r.method} ${r.host}${r.headers.range ? ` ${r.headers.range}` : ""} ${r.bytes}`).join(", ")}` : ""}${difference ? `\n       ${difference}` : ""}`);
}
for (const line of own) console.log(`client headers, ${line}`);
console.log(JSON.stringify({ steps: reference.length, differ, upstreamRequests: requests }));
process.exit(differ ? 1 : 0);
