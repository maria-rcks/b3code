// Records what projectTurnItemForDetail and commandItemOutput make of stored turn items, one JSON object per line.
// Run in apps/server of a T3 Code checkout: node detail-cases.mjs <count> <seed> > detail.jsonl
// "<<x*N>>" in an item stands for x repeated N times, so the big values stay out of the file.
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";
import path from "node:path";
import { createRequire } from "node:module";
const at = (p) => import(pathToFileURL(path.resolve(p)).href);
const require = createRequire(path.resolve("package.json"));
const Schema = await import(pathToFileURL(require.resolve("effect/Schema")).href);
const contracts = await at("../../packages/contracts/src/index.ts");
const { projectTurnItemForDetail } = await at("src/orchestration-v2/WireProjection.ts");
const { commandItemOutput } = await at("../../packages/shared/src/commandOutput.ts");
const decode = Schema.decodeUnknownSync(Schema.fromJsonString(contracts.OrchestrationV2TurnItemJsonSchema ?? contracts.OrchestrationV2TurnItemJson));
const encode = Schema.encodeUnknownSync(Schema.toCodecJson(contracts.OrchestrationV2TurnItem));
let seed = Number(process.argv[3] ?? 1);
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed / 2147483648);
const int = (n) => Math.floor(rnd() * n);
const pick = (xs) => xs[int(xs.length)];
const L = 262144;
const text = () => pick(["", " ", "\u00a0\ufeff", "plain", "é進👍 \"quoted\" \\ \n\t\u0001", `<<x*${L - 1 + int(3)}>>`, `<<é*${L / 2 - 1 + int(3)}>>`, `a<<é*${L / 2 + int(3)}>>`, `<<進*${Math.floor(L / 3) + int(3)}>>`, `ab<<👍*${L / 4 + int(3)}>>`, `<<line\n*60000>>`]);
const image = () => pick([
  { type: "image", mimeType: "image/png", data: "AAAA" }, { type: "image", mimeType: "IMAGE/JPEG", data: "<<QUJD*90000>>" },
  { type: "image", mimeType: "image/svg+xml", data: "PHN2Zz4=" }, { type: "image", mimeType: "image/webp" },
  { type: "image", source: { type: "base64", media_type: "image/gif", data: "R0lG" } }, { type: "image", source: { type: "url", url: "https://a.b/c.png" } },
  { type: "image", source: null, mimeType: "image/png", data: "AA" }, { type: "image", mimeType: "image/png", data: 5, extra: [1] },
]);
const block = () => pick([() => ({ type: "text", text: text() }), image, image, () => text(), () => null, () => 3.25, () => [image()]])();
const app = () => pick([
  { attachmentId: "a", server: "s", tool: "t", resourceUri: "ui://x/y" },
  { attachmentId: "a", server: "s", tool: "t", resourceUri: "ui://x", csp: { connectDomains: ["https://a.b", "https://*.a.b:443", "http://a..b", "javascript:x", "wss://A.B", "https://a.b/", "https://a.b:123456", 4], frameDomains: [], other: ["https://a"] }, permissions: { camera: {}, microphone: true, clipboardWrite: { a: 1 } }, prefersBorder: false, junk: 1 },
  { attachmentId: " ", server: "s", tool: "t", resourceUri: "ui://x" }, { attachmentId: "a", server: "s", tool: "t", resourceUri: "https://x" },
  { attachmentId: "<<é*256>>", server: "s", tool: "t", resourceUri: "ui://x" }, { attachmentId: "<<é*257>>", server: "s", tool: "t", resourceUri: "ui://x" }, null, [], "x",
]);
const value = () => pick([
  () => text(), () => ({ a: text(), b: [1, 2.5, true, null, 1e21, -0.001] }), () => Array.from({ length: int(12) }, block), () => ({ content: Array.from({ length: 1 + int(10) }, block), isError: false, "ké\"y": 1 }),
  () => image(), () => null, () => 0, () => ({}), () => [], () => ({ result: value(), t3McpApp: app() }), () => ({ result: value(), t3McpApp: app() }), () => ({ result: value() }), () => ({ content: "x", structuredContent: { image: "image" } }),
])();
const maybe = (key, make) => (rnd() < 0.7 ? { [key]: make() } : {});
const when = () => pick(["2026-10-05T10:00:00.000Z", "2026-10-07T23:59:59.999Z", "2026-10-08T00:00:00.000Z", "2026-12-01T00:00:00.000Z"]);
const envelope = () => pick(["", " \n"]) + JSON.stringify({ stdout: pick(["", " \n", "out", "out\n", "é"]), stderr: pick(["", "\t", "err", "err\n"]), interrupted: false, isImage: false });
const kinds = {
  command_execution: () => ({ input: text(), ...maybe("output", () => pick([text, envelope, () => '{"stdout":"cut'])()), ...maybe("exitCode", () => int(3)) }),
  dynamic_tool: () => ({ toolName: pick([null, "mcp__a__b"]), input: value(), ...maybe("output", value) }),
  subagent: () => ({ subagentId: "n1", origin: "provider_native", driver: "codex", providerInstanceId: "codex", childThreadId: null, prompt: text(), ...maybe("progress", text), result: pick([null, text()]) }),
  file_change: () => ({ fileName: "a.ts", ...maybe("diffStr", text), ...maybe("oldStr", text), ...maybe("newStr", text), additions: 1 }),
  notification: () => ({ source: pick([{ kind: "command" }, { kind: "monitor" }]), outcome: "completed", summary: "s", ...maybe("detail", text) }),
  reasoning: () => ({ text: text(), streaming: false }),
};
const expand = (json) => json.replace(/<<(.+?)\*(\d+)>>/gs, (_, x, n) => x.repeat(Number(n)));
const digest = (s) => createHash("sha256").update(s).digest("hex").slice(0, 32);
for (let i = 0; i < Number(process.argv[2] ?? 200); i++) {
  const type = pick(Object.keys(kinds));
  const row = JSON.stringify({ id: "i1", threadId: "t1", runId: null, nodeId: null, providerThreadId: null, providerTurnId: null, nativeItemRef: pick([null, { driver: "claudeAgent", nativeId: "x", strength: "strong" }, { driver: "claudeAgent", nativeId: "x", strength: "strong" }, { driver: "codex", nativeId: "x", strength: "strong" }]), parentItemId: null, ordinal: 1, status: pick(["completed", "failed", "running"]), title: null, startedAt: pick([null, when()]), completedAt: null, updatedAt: when(), type, ...kinds[type]() });
  const item = decode(expand(row));
  // The projection sets absent members to undefined, which the codec writes as null. Clients read both as absent, and
  // Blood leaves them out.
  const projected = encode(projectTurnItemForDetail(item));
  for (const key of ["output", "progress"]) if (projected[key] === null) delete projected[key];
  const out = JSON.stringify(projected);
  const shown = type === "command_execution" ? (commandItemOutput(item) ?? null) : null;
  // Members sorted, so key order does not matter.
  const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
  const canonical = JSON.stringify(sorted(JSON.parse(out)));
  console.log(JSON.stringify({ item: row, size: Buffer.byteLength(canonical), digest: digest(canonical), shown: shown === null ? null : digest(shown), ...(process.argv[4] ? { full: canonical } : {}) }));
}
