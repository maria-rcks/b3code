// Local transcription on both servers: the same clips, the same models, the text, the time and the
// memory of each. Needs the models, the engine program and ffmpeg with flite; nothing else leaves
// the machine. Run in the VM:
//   T3CODE_TRANSCRIBE_CLI=<transcribe-cli> node speech/local.ts --models <dir> [--only <model,...>]
// The clips are synthetic speech (flite) and, when given with --jfk, President Kennedy's
// inaugural address, which is in the public domain.
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { parseArgs } from "node:util";

import { now } from "../lib/clock.ts";
import { descendants } from "../lib/proc.ts";
import { exchange, http } from "../lib/rpc.ts";
import { CHECKOUT, removeRoot, start, target } from "../lib/server.ts";

const { values: args } = parseArgs({
  options: {
    reference: { type: "string", default: "ts-src" },
    candidate: { type: "string", default: "blood" },
    models: { type: "string" },
    only: { type: "string", default: "moonshine-tiny,whisper-tiny.en,canary-180m-flash,parakeet-unified-en-0.6b" },
    jfk: { type: "string" },
    // Writes the clips here as float WAV files, to run the engine on one by hand.
    keep: { type: "string" },
  },
});

const catalog: { id: string; filename: string }[] = JSON.parse(
  fs.readFileSync(path.join(CHECKOUT, "apps/server/src/speech/catalog.json"), "utf8"),
).models;
const clipDir = fs.mkdtempSync(path.join(os.tmpdir(), "t3-clips-"));

const ffmpeg = (...argv: string[]) => {
  const run = spawnSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...argv], { maxBuffer: 1 << 28 });
  if (run.status !== 0) throw new Error(`ffmpeg: ${run.stderr}`);
};
const read = (file: string) => {
  const raw = path.join(clipDir, "out.f32");
  ffmpeg("-i", file, "-ac", "1", "-ar", "16000", "-f", "f32le", raw);
  return new Uint8Array(fs.readFileSync(raw));
};
const say = (text: string, voice = "slt") => {
  const words = path.join(clipDir, "words.txt");
  fs.writeFileSync(words, text);
  const wav = path.join(clipDir, "say.wav");
  ffmpeg("-f", "lavfi", "-i", `flite=textfile=${words}:voice=${voice}`, "-ac", "1", "-ar", "16000", wav);
  return read(wav);
};
const silence = (seconds: number) => new Uint8Array(Math.round(seconds * 16000) * 4);
const join = (...parts: Uint8Array[]) => new Uint8Array(Buffer.concat(parts));

const sentences = [
  "The build finished a few minutes ago and every check is green.",
  "Please open the settings page and look at the provider list.",
  "We should move the retry logic out of the request handler.",
  "Can you explain why the test fails only on the second run?",
  "The database migration took forty two seconds on my machine.",
  "Rename the function, update the callers, and write a short note.",
];
const long = (count: number, pause: number) =>
  join(...Array.from({ length: count }, (_, i) => join(say(sentences[i % sentences.length]!, i % 2 ? "rms" : "slt"), silence(pause))));

const clips: Record<string, Uint8Array> = {
  short: say(sentences[1]!),
  names: say("Um, ask tee three code to restart the Kubernetes cluster, uh, and tell Claude about it.", "rms"),
  gaps: join(silence(2), say(sentences[0]!), silence(4), say(sentences[4]!), silence(2)),
  minute: long(14, 0.7),
  "three minutes": long(42, 0.5),
  "no pauses": long(30, 0),
  silence: silence(5),
  blip: say("Yes.").slice(0, 16000 * 4),
  ...(args.jfk ? { jfk: read(args.jfk) } : {}),
};

if (args.keep) {
  fs.mkdirSync(args.keep, { recursive: true });
  for (const [name, samples] of Object.entries(clips)) {
    const raw = path.join(clipDir, "keep.f32");
    fs.writeFileSync(raw, samples);
    ffmpeg("-f", "f32le", "-ar", "16000", "-ac", "1", "-i", raw, "-c:a", "pcm_f32le", path.join(args.keep, `${name.replaceAll(" ", "-")}.wav`));
  }
}

const base = {
  speechLanguage: "en",
  speechTranslateToEnglish: false,
  speechCustomWords: [] as unknown[],
  speechRemoveFillerWords: true,
  speechSilenceFiltering: true,
};
const dictionary = {
  speechCustomWords: [
    { term: "T3 Code", aliases: ["tee three code"] },
    { term: "Kubernetes", aliases: [] },
  ],
  speechHints: ["Claude", "retry"],
};
const variants: [string, object][] = [
  ...Object.keys(clips).map((clip): [string, object] => [clip, {}]),
  ["names", dictionary],
  ["names", { speechRemoveFillerWords: false }],
  ["gaps", { speechSilenceFiltering: false }],
  ["minute", { speechSilenceFiltering: false }],
  ["short", { speechLanguage: "auto", speechTranslateToEnglish: true }],
];
const recording = (over: object, audio: Uint8Array) => {
  const meta = new TextEncoder().encode(JSON.stringify({ ...base, ...over }));
  const out = new Uint8Array(4 + meta.length + audio.length);
  new DataView(out.buffer).setUint32(0, meta.length, true);
  out.set(meta, 4);
  out.set(audio, 4 + meta.length);
  return out;
};

const rssMb = (pid: number) => {
  try {
    return Number(/^VmRSS:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${pid}/status`, "utf8"))?.[1] ?? 0) / 1024;
  } catch {
    return 0;
  }
};
/** The server with every child it has, sampled while something runs. */
const measured = async <T>(pid: number, run: () => Promise<T>) => {
  let peak = 0;
  const sample = () => {
    peak = Math.max(peak, [pid, ...descendants(pid)].reduce((sum, p) => sum + rssMb(p), 0));
  };
  const timer = setInterval(sample, 10);
  const begun = now();
  const value = await run();
  const ms = now() - begun;
  sample();
  clearInterval(timer);
  return { value, ms, peak };
};

const run = async (name: string, model: { id: string; filename: string }, slot: number) => {
  const server = await start(target(name), slot, {
    settings: { speechModelId: model.id },
    env: process.env.T3CODE_TRANSCRIBE_CLI ? { T3CODE_TRANSCRIBE_CLI: process.env.T3CODE_TRANSCRIBE_CLI } : {},
    setupProject: () => {},
  });
  const folder = path.join(server.baseDir, "userdata/speech/models");
  fs.mkdirSync(folder, { recursive: true });
  for (const file of [model.filename, "silero-vad-v6.2-F32.gguf"])
    fs.symlinkSync(path.resolve(args.models!, file), path.join(folder, file));
  const token = await exchange(server.origin, server.credential);
  const post = async (url: string, body?: Uint8Array) => {
    const response = await fetch(`${server.origin}/api/voice${url}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/octet-stream" },
      body: body as BodyInit | undefined,
    });
    const text = await response.text();
    return { status: response.status, body: text && JSON.parse(text) };
  };
  const status = async () => {
    const { body } = await http(server.origin, "GET", "/api/voice/status", { token });
    return { supported: body.supported, state: body.state, load: body.modelLoadState, tier: body.benchmarkTier };
  };
  const before = await status();
  const idle = rssMb(server.pid);
  const prepared = await measured(server.pid, () => post("/models/prepare"));
  const answers = [];
  for (const [clip, over] of variants) {
    const got = await measured(server.pid, () => post("/transcribe", recording(over, clips[clip]!)));
    const text = got.value.status === 200 ? got.value.body.text : `${got.value.status} ${got.value.body.reason}`;
    answers.push({ clip, over, text, ms: got.ms, peak: got.peak });
  }
  const after = await status();
  const left = [server.pid, ...descendants(server.pid)].reduce((sum, p) => sum + rssMb(p), 0);
  const log = server.output();
  await server.stop();
  removeRoot(server);
  return { before, after, idle, left, prepared, answers, log };
};

let differ = 0;
let compared = 0;
for (const short of args.only!.split(",")) {
  const model = catalog.find((m) => m.id === `handy-computer/${short}-gguf`);
  if (!model) throw new Error(`no model ${short}`);
  const a = await run(args.reference!, model, 1);
  const b = await run(args.candidate!, model, 2);
  console.log(`\n## ${short}`);
  console.log(`status before: ts ${JSON.stringify(a.before)}\n             blood ${JSON.stringify(b.before)}`);
  console.log(`status after:  ts ${JSON.stringify(a.after)}\n             blood ${JSON.stringify(b.after)}`);
  console.log(`prepare: ts ${a.prepared.value.status} ${a.prepared.ms.toFixed(0)} ms, blood ${b.prepared.value.status} ${b.prepared.ms.toFixed(0)} ms`);
  console.log(`memory MB: idle ts ${a.idle.toFixed(0)} blood ${b.idle.toFixed(0)}; afterwards ts ${a.left.toFixed(0)} blood ${b.left.toFixed(0)}`);
  console.log("| clip | seconds | ts ms | blood ms | ts peak MB | blood peak MB | same text |");
  console.log("|---|---|---|---|---|---|---|");
  for (const [i, x] of a.answers.entries()) {
    const y = b.answers[i]!;
    compared++;
    const same = x.text === y.text;
    if (!same) differ++;
    const label = `${x.clip}${Object.keys(x.over).length ? ` (${Object.keys(x.over).join(", ")})` : ""}`;
    console.log(`| ${label} | ${(clips[x.clip]!.length / 64000).toFixed(1)} | ${x.ms.toFixed(0)} | ${y.ms.toFixed(0)} | ${x.peak.toFixed(0)} | ${y.peak.toFixed(0)} | ${same ? "yes" : "NO"} |`);
    if (!same) console.log(`  ts:    ${JSON.stringify(x.text)}\n  blood: ${JSON.stringify(y.text)}`);
  }
  console.log(`sample: ${JSON.stringify(a.answers[0]!.text)}`);
  if (b.answers.some((x) => x.text.startsWith("500"))) console.log(b.log.slice(-3000));
}
fs.rmSync(clipDir, { recursive: true, force: true });
console.log(JSON.stringify({ compared, differ }));
process.exit(differ ? 1 : 0);
