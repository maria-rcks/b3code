// Asks the TypeScript server (rig.ts) what it lists to every kind of caller and writes the Blood
// catalog from its bytes: gen.mjs <rig url> <meta.json> <out directory>
import * as fs from "node:fs";
import { open, post, rpc, rawArray, token, INIT } from "./client.mjs";
import { combos, label } from "./combos.mjs";

const [url, metaPath, outDir] = process.argv.slice(2);
const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));

const tools = new Map();
const lists = [];
let envelope;
for (const spec of combos()) {
  const { headers } = await open(url, token(spec));
  const response = await post(url, rpc(2, "tools/list"), headers);
  const raw = rawArray(response.text, "tools");
  const rest = response.text.replace(raw.join(","), "").trim();
  envelope ??= rest;
  if (rest !== envelope) throw new Error(`the list envelope differs for ${label(spec)}: ${rest}`);
  const names = [];
  for (const text of raw) {
    const name = JSON.parse(text).name;
    names.push(name);
    if (!tools.has(name)) tools.set(name, text);
    else if (tools.get(name) !== text) throw new Error(`${name} differs for ${label(spec)}`);
  }
  lists.push({ spec, names });
}

// `tool_search` and `tool_call` are listed only to a provider session that defers tools.
{
  const { headers } = await open(url, token({}), { "t3-tool-exposure": "deferred-proxy" });
  const response = await post(url, rpc(2, "tools/list"), headers);
  const names = [];
  for (const text of rawArray(response.text, "tools")) {
    const name = JSON.parse(text).name;
    names.push(name);
    if (!tools.has(name)) tools.set(name, text);
  }
  lists.push({ spec: undefined, names });
}

// A deferring session that has searched shows where `tool_search` sits among the rest.
{
  const { headers } = await open(url, token({ thread: "gen-search" }), { "t3-tool-exposure": "deferred" });
  for (const name of [...tools.keys()]) {
    await post(url, rpc(3, "tools/call", { name: "tool_search", arguments: { query: name } }), headers);
  }
  const response = await post(url, rpc(2, "tools/list"), headers);
  lists.push({ spec: undefined, names: rawArray(response.text, "tools").map((t) => JSON.parse(t).name) });
}

// The 2026-07-28 revision also advertises each tool's output schema.
const outputs = new Map();
{
  const meta = {
    _meta: {
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientInfo": INIT.clientInfo,
      "io.modelcontextprotocol/clientCapabilities": {},
    },
  };
  const everything = { linkedEnvironments: true, agentFeedback: "ask", workflows: true, capabilities: ["orchestration", "worktree", "pull-requests", "issues", "background-wait"] };
  for (const [spec, exposure] of [
    [everything, undefined],
    [{ client: { linked: true }, linkedEnvironments: true, agentFeedback: "ask", workflows: true }, undefined],
    [{}, "deferred-proxy"],
  ]) {
    const response = await post(url, rpc(1, "tools/list", meta), {
      authorization: `Bearer ${token(spec)}`,
      "mcp-protocol-version": "2026-07-28",
      "mcp-method": "tools/list",
      ...(exposure ? { "t3-tool-exposure": exposure } : {}),
    });
    for (const text of rawArray(response.text, "tools")) {
      const name = JSON.parse(text).name;
      const base = tools.get(name);
      // Everything but the output schema must be the same bytes.
      const at = base.indexOf(',"annotations":{');
      const head = base.slice(0, at);
      const tail = base.slice(at);
      if (!text.startsWith(head) || !text.endsWith(tail)) throw new Error(`${name} differs in 2026-07-28`);
      outputs.set(name, text.slice(head.length, text.length - tail.length));
    }
  }
  const missing = [...tools.keys()].filter((name) => !outputs.has(name));
  if (missing.length) console.error(`no 2026-07-28 listing for: ${missing.join(", ")}`);
}

// The rig's stubbed services let the message toolkit register before the HTML ones. A real server
// lists `send_to_user` after them.
for (const { names } of lists) {
  const at = names.indexOf("send_to_user");
  const html = names.indexOf("html_preview");
  if (at >= 0 && html > at) {
    names.splice(at, 1);
    names.splice(html, 0, "send_to_user");
  }
}

// One registration order that every list is a subsequence of.
const after = new Map([...tools.keys()].map((name) => [name, new Set()]));
for (const { names } of lists)
  for (let i = 1; i < names.length; i++) after.get(names[i]).add(names[i - 1]);
const order = [];
const placed = new Set();
const visit = (name) => {
  if (placed.has(name)) return;
  placed.add(name);
  for (const before of after.get(name)) visit(before);
  order.push(name);
};
for (const name of tools.keys()) visit(name);
for (const { names } of lists) {
  const expected = order.filter((name) => names.includes(name));
  if (expected.join() !== names.join()) throw new Error("no single order explains the lists");
}

const unlisted = Object.keys(meta).filter((name) => !tools.has(name));
if (unlisted.length) console.error(`never listed by a direct list: ${unlisted.join(", ")}`);

const ACCESS = {
  "": "Reads",
  reads: "Reads",
  readsHistory: "Reads",
  either: "ByArguments",
  readsAsCaller: "ReadsAsCaller",
  actsAsCaller: "ActsAsCaller",
  writes: "Writes",
  writesThread: "Writes",
  writesThreads: "Writes",
  writesWithCapability: "Writes",
  writesEnvironment: "Writes",
  startsThreads: "Writes",
  afterForwarding: "Writes",
};

const literal = (text) => {
  if (text.includes('"#')) throw new Error(`cannot quote ${text.slice(0, 80)}`);
  return `r#"${text}"#`;
};
const PREDICATES = {
  "": "Always",
  hiddenFromSubagents: "NotSubagent",
  hiddenFromOutsideClients: "ThreadOnly",
  hiddenWithoutBackgroundWait: "BackgroundWait",
  hiddenFromThreads: "ClientOnly",
  linkedCallersOnly: "LinkedCaller",
  hiddenWhileLinksOff: "LinksOn",
  hiddenWhileFeedbackOff: "FeedbackOn",
  hiddenWithoutForge: "Forge",
};

const parsed = (name) => JSON.parse(tools.get(name));
let blood = `// Generated by tools/mcp-gen/run.sh from the TypeScript server's own tools/list. Do not edit.
//
/// Every tool \`/mcp\` serves, in the server's registration order. \`json\` is the bytes the
/// TypeScript server writes for the tool, so lists are byte-identical by construction.
///
/// Covers [[Tool]], [[Shown]], [[catalog]].
namespace mcp

/// Who is offered a tool: \`McpInvocationContext\`'s \`EnabledWhen\` predicates.
@derive(Eq, Show)
pub enum Shown { ${Object.values(PREDICATES).join(", ")} }

/// The rule the tool's handler declares in \`McpToolAccess\`, checked before it runs.
@derive(Eq, Show)
pub enum Access { Reads, ByArguments, ReadsAsCaller, ActsAsCaller, Writes }

pub struct Tool {
    pub name: str,
    pub shown: Shown,
    pub access: Access,
    /// \`failureMode: "return"\`: a declared failure is answered as its JSON, not its message.
    pub returns_failures: bool,
    /// The bytes of the tool's entry in \`tools/list\`.
    pub json: str,
    /// The \`,"outputSchema":…\` the 2026-07-28 listing adds before \`annotations\`.
    pub output: str,
    /// The parameter schema as \`validate.blood\` reads it.
    pub schema: str,
}

pub fn catalog() -> Vec<Tool> {
    let out: Vec<Tool> = Vec.with_capacity<Tool>(${order.length})
`;
const CHUNK = 20;
for (let i = 0; i < order.length; i += CHUNK) blood += `    catalog_${i / CHUNK}(mut out)\n`;
blood += `    out\n}\n`;
for (let i = 0; i < order.length; i += CHUNK) {
  blood += `\npriv fn catalog_${i / CHUNK}(mut out: Vec<Tool>) {\n`;
  for (const name of order.slice(i, i + CHUNK)) {
    const { shown: predicate, access: rule, schema, returnsFailures } = meta[name];
    const shown = PREDICATES[predicate];
    const access = ACCESS[rule];
    if (shown === undefined || access === undefined) throw new Error(`unknown rule for ${name}: ${predicate} ${rule}`);
    blood += `    out.push(Tool { name: "${name}", shown: .${shown}, access: .${access}, returns_failures: ${returnsFailures}, json: ${literal(tools.get(name))}, output: ${literal(outputs.get(name) ?? "")}, schema: ${literal(JSON.stringify(schema))} })\n`;
  }
  blood += "}\n";
}
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(`${outDir}/catalog_gen.blood`, blood);

let test = `// Generated by tools/mcp-gen/run.sh. Do not edit.
namespace mcp

`;
lists.forEach(({ spec, names }) => {
  if (!spec) return;
  const client = spec.client
    ? `.Some(Client { session_id: "session-rig", label: "rig client", access: "${spec.client.access}", linked: ${spec.client.linked} })`
    : ".None";
  const thread = spec.client
    ? ".None"
    : `.Some(ThreadCaller { thread_id: "t", provider_session_id: "p", provider_instance_id: "codex", subagent: ${spec.subagent} })`;
  const wait = spec.capabilities?.includes("background-wait") ?? false;
  test += `test "listed: ${label(spec)}" {
    assert listed_names(Scope { environment_id: "e", request_namespace: "n", thread: ${thread}, client: ${client}, background_wait: ${wait}, linked_environments: ${spec.linkedEnvironments}, agent_feedback: "${spec.agentFeedback}", workflows: ${spec.workflows}, forge: ${spec.client ? true : spec.forge} }) == ${literal(names.join(" "))}
}

`;
});
fs.writeFileSync(`${outDir}/listed_gen_tests.blood`, test);
console.log(`${order.length} tools, ${lists.length - 1} callers, ${Buffer.byteLength(blood)} bytes`);
