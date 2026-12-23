// Sends the same requests to the TypeScript rig and the Blood probe and compares the answers byte
// for byte: parity.mjs <ts url> <blood url>
import { post, rpc, rawArray, token, INIT } from "./client.mjs";
import { combos, label } from "./combos.mjs";

const [tsUrl, bloodUrl] = process.argv.slice(2);
const groups = new Map();
const failures = [];
const handlerOwned = new Map();
// Both spellings of "a handler failed inside".
const STUBBED = "Tool execution failed due to an internal server error.";
const IMAGE_STUBBED = '"code":-32603,"message":"Internal error"';
const record = (group, name, a, b) => {
  const g = groups.get(group) ?? { same: 0, differ: 0 };
  groups.set(group, g);
  if (a === b) g.same++;
  // TypeScript answered from a handler's own checks; the probe has no handlers behind it. The
  // subsystem that owns the tool owes these answers, so they are counted apart.
  else if (group.startsWith("tools/call") && (b.includes(STUBBED) || b.includes(IMAGE_STUBBED)) && !a.includes(STUBBED) && !a.includes(IMAGE_STUBBED)) {
    g.handler = (g.handler ?? 0) + 1;
    handlerOwned.set(name, a.slice(a.indexOf('{"jsonrpc"')).slice(0, 260));
  } else {
    g.differ++;
    failures.push({ group, name, a, b });
  }
};

const KEPT = ["content-type", "mcp-protocol-version", "mcp-session-id", "www-authenticate", "cache-control", "allow"];
const view = (r, url) => {
  const headers = KEPT.flatMap((name) => {
    let value = r.headers.get(name);
    if (value === null) return [];
    if (name === "mcp-session-id") value = "<session>";
    return [`${name}: ${value.replaceAll(new URL(url).host, "<host>")}`];
  });
  return `${r.status}\n${headers.join("\n")}\n${r.text}`;
};

// A real server registers `send_to_user` after the HTML tools; the rig's stubs register it before them.
const realOrder = (text) => {
  if (!text.includes('"name":"send_to_user"') || !text.includes('"name":"html_preview"')) return text;
  const tools = rawArray(text, "tools");
  const names = tools.map((t) => JSON.parse(t).name);
  const moved = tools.splice(names.indexOf("send_to_user"), 1)[0];
  tools.splice(tools.findIndex((t) => JSON.parse(t).name === "html_preview") + 1, 0, moved);
  const whole = rawArray(text, "tools").join(",");
  return text.replace(whole, () => tools.join(","));
};

/** One request against both servers; `make(session)` builds it from that server's session. */
const both = async (group, name, sessions, make) => {
  const [a, b] = await Promise.all(
    [tsUrl, bloodUrl].map(async (url, i) => {
      const { method = "POST", body, headers } = make(sessions?.[i]);
      if (method === "POST") return view(await post(url, body, headers), url);
      const r = await fetch(url, { method, headers });
      return view({ status: r.status, headers: r.headers, text: await r.text() }, url);
    }),
  );
  record(group, name, group.startsWith("tools/list") ? realOrder(a) : a, b);
  return [a, b];
};

const openBoth = async (spec, extra = {}) =>
  Promise.all(
    [tsUrl, bloodUrl].map(async (url) => {
      const auth = { authorization: `Bearer ${token(spec)}`, ...extra };
      const init = await post(url, rpc(1, "initialize", INIT), auth);
      const session = { ...auth, "mcp-session-id": init.headers.get("mcp-session-id"), "mcp-protocol-version": "2025-06-18" };
      await post(url, { jsonrpc: "2.0", method: "notifications/initialized" }, session);
      return session;
    }),
  );

const req = (body) => (headers) => ({ body, headers });
const call = (name, args, id = 9) => req(rpc(id, "tools/call", { name, ...(args === undefined ? {} : { arguments: args }) }));

// initialize and tools/list for every kind of caller and exposure mode
for (const spec of combos()) {
  await both("initialize", label(spec), undefined, () => ({ body: rpc(1, "initialize", INIT), headers: { authorization: `Bearer ${token(spec)}` } }));
  for (const mode of [undefined, "deferred", "deferred-proxy"]) {
    const sessions = await openBoth(spec, mode ? { "t3-tool-exposure": mode } : {});
    await both(`tools/list ${mode ?? "full"}`, label(spec), sessions, req(rpc(2, "tools/list")));
  }
}

const thread = { linkedEnvironments: true, agentFeedback: "ask", workflows: true, capabilities: ["orchestration", "worktree", "pull-requests", "issues", "background-wait", "preview", "device"] };
const readOnly = { client: { access: "read-only" }, linkedEnvironments: true, agentFeedback: "ask", workflows: true };
const fullClient = { client: { access: "full-access" }, linkedEnvironments: true, agentFeedback: "ask", workflows: true };

const listOf = async (spec) => {
  const sessions = await openBoth(spec);
  const response = await post(tsUrl, rpc(2, "tools/list"), sessions[0]);
  return { sessions, tools: rawArray(response.text, "tools").map((t) => JSON.parse(t)) };
};

const sample = (schema, deep = true) => {
  if (!schema || typeof schema !== "object") return "a";
  if (schema.enum) return schema.enum[0];
  if (schema.anyOf) return sample(schema.anyOf[0], deep);
  switch (schema.type) {
    case "string": return "a";
    case "integer":
    case "number": return schema.minimum ?? (schema.exclusiveMinimum !== undefined ? schema.exclusiveMinimum + 1 : 1);
    case "boolean": return true;
    case "array": return deep ? [sample(schema.items, deep)] : [];
    case "object": return Object.fromEntries((schema.required ?? []).map((k) => [k, sample(schema.properties?.[k], deep)]));
    case "null": return null;
    default: return "a";
  }
};

const variants = (tool) => {
  const properties = Object.entries(tool.inputSchema.properties ?? {});
  const map = (f) => Object.fromEntries(properties.map(([k, s]) => [k, f(s)]));
  return [
    ["no arguments", undefined],
    ["empty", {}],
    ["unknown", { zzz: 1, yyy: 2, x1: 3, x2: 4, x3: 5, x4: 6 }],
    ["required only", sample(tool.inputSchema)],
    ["every property", map((s) => sample(s))],
    ["all null", map(() => null)],
    ["all numbers", map(() => -1.5)],
    ["all strings", map(() => "  ")],
    ["all booleans", map(() => false)],
    ["empty containers", map((s) => (s.type === "array" ? [] : s.type === "object" ? {} : ""))],
    ["long strings", map((s) => (s.type === "string" ? "x".repeat(600) : sample(s)))],
    ["nested wrong", map((s) => (s.type === "array" ? [5, {}] : s.type === "object" ? { a: 5, type: "zz" } : sample(s)))],
    ["partial objects", map((s) => (s.type === "array" ? [{}] : s.type === "object" ? {} : sample(s)))],
  ];
};

for (const [who, spec] of [["thread", thread], ["read-only client", readOnly], ["full client", fullClient]]) {
  const { sessions, tools } = await listOf(spec);
  for (const tool of tools) {
    for (const [variant, args] of variants(tool)) {
      await both(`tools/call ${who}: ${variant}`, tool.name, sessions, call(tool.name, args));
    }
  }
}

const proxy = await openBoth({}, { "t3-tool-exposure": "deferred-proxy" });
for (const tool of (await listOf({})).tools) {
  await both("tool_call", tool.name, proxy, call("tool_call", { name: tool.name, arguments: { zzz: 1 } }));
}
for (const args of [{}, { name: "" }, { name: "tool_search" }, { name: "tool_call" }, { name: "nope" }, { name: "delegate_task", arguments: 3 }, { name: "delegate_task" }, { name: 4 }, { name: " task_status ", arguments: {} }]) {
  await both("tool_call", JSON.stringify(args), proxy, call("tool_call", args));
}

const queries = ["thread", "preview click", "queue", "remind me later", "reminders", "pull request merge", "device screenshot", "delegate_task", "project create", "issue", "theme", "", "   ", "zzzz", "a", "t3", "schedule", "worktree handoff", "HTML render", "secret", "workflow", "feedback", "environment", "mcp server", "attachment upload"];
for (const mode of ["deferred", "deferred-proxy"]) {
  const sessions = await openBoth({ thread: `search-${mode}`, ...{ linkedEnvironments: true, agentFeedback: "ask", workflows: true } }, { "t3-tool-exposure": mode });
  for (const query of queries) {
    await both(`tool_search ${mode}`, query, sessions, call("tool_search", { query }));
    await both(`tools/list after search ${mode}`, query, sessions, req(rpc(2, "tools/list")));
  }
  await both(`tool_search ${mode}`, "wrong type", sessions, call("tool_search", { query: 5 }));
}

const s = await openBoth({});
const bearer = `Bearer ${token({})}`;
const plain = (body, extra = {}) => (h) => ({ body, headers: { ...h, ...extra } });
const bare = (body, headers) => () => ({ body, headers });
const without = (name) => (body) => (h) => { const { [name]: _, ...rest } = h; return { body, headers: rest }; };
const protocol = [
  ["ping", plain(rpc(1, "ping"))],
  ["string id", plain(rpc("abc", "ping"))],
  ["float id", plain(rpc(1.5, "ping"))],
  ["null id", plain(rpc(null, "ping"))],
  ["no jsonrpc", plain({ id: 1, method: "ping" })],
  ["string body", plain("\"x\"")],
  ["not rpc", plain("{\"a\":1}")],
  ["parse error", plain("{")],
  ["empty batch", plain("[]")],
  ["batch", plain([rpc(1, "ping"), rpc(2, "ping")])],
  ["unknown method", plain(rpc(4, "nope/x"))],
  ["events/list", plain(rpc(4, "events/list", {}))],
  ["resources/list", plain(rpc(5, "resources/list"))],
  ["prompts/list", plain(rpc(5, "prompts/list"))],
  ["templates/list", plain(rpc(5, "resources/templates/list"))],
  ["resources/read", plain(rpc(5, "resources/read", { uri: "x://y" }))],
  ["prompts/get", plain(rpc(5, "prompts/get", { name: "zz" }))],
  ["completion", plain(rpc(5, "completion/complete", { ref: { type: "ref/prompt", name: "x" }, argument: { name: "a", value: "" } }))],
  ["setLevel", plain(rpc(5, "logging/setLevel", { level: "debug" }))],
  ["unknown tool", plain(rpc(7, "tools/call", { name: "nope", arguments: {} }))],
  ["no tool name", plain(rpc(7, "tools/call", {}))],
  ["array arguments", plain(rpc(7, "tools/call", { name: "delegate_task", arguments: [1] }))],
  ["null arguments", plain(rpc(7, "tools/call", { name: "delegate_task", arguments: null }))],
  ["list cursor", plain(rpc(2, "tools/list", { cursor: "zzz" }))],
  ["cancelled", plain({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } })],
  ["unknown notification", plain({ jsonrpc: "2.0", method: "notifications/zzz" })],
  ["response", plain({ jsonrpc: "2.0", id: 1, result: {} })],
  ["no version header", without("mcp-protocol-version")(rpc(1, "ping"))],
  ["old version", plain(rpc(1, "ping"), { "mcp-protocol-version": "2024-11-05" })],
  ["no session", bare(rpc(6, "tools/list"), { authorization: bearer })],
  ["notification without session", bare({ jsonrpc: "2.0", method: "notifications/initialized" }, { authorization: bearer })],
  ["bad session", bare(rpc(6, "tools/list"), { authorization: bearer, "mcp-session-id": "zzz" })],
  ["init missing fields", bare(rpc(1, "initialize", { protocolVersion: "2025-06-18" }), { authorization: bearer })],
  ["init unknown version", bare(rpc(1, "initialize", { ...INIT, protocolVersion: "1999-01-01" }), { authorization: bearer })],
  ["no auth", bare(rpc(6, "tools/list"), {})],
  ["basic auth", bare(rpc(6, "tools/list"), { authorization: "Basic xyz" })],
  ["signed bad token", bare(rpc(6, "tools/list"), { authorization: "Bearer x.y" })],
  ["opaque bad token", bare(rpc(6, "tools/list"), { authorization: "Bearer xyz" })],
  ["browser origin", plain(rpc(1, "ping"), { origin: "http://x" })],
  ["accept", plain(rpc(1, "ping"), { accept: "application/json" })],
  ["content type", plain(rpc(1, "ping"), { "content-type": "text/plain" })],
  ["mode limit thread", plain(rpc(1, "ping"), { "t3-mode-limit": "zz" })],
  ["mode limit client", bare(rpc(1, "initialize", INIT), { authorization: `Bearer ${token({ client: {} })}`, "t3-mode-limit": "zz" })],
  ["linked while off", bare(rpc(1, "initialize", INIT), { authorization: `Bearer ${token({ client: { linked: true } })}` })],
  ["GET", (h) => ({ method: "GET", headers: h })],
  ["PUT", (h) => ({ method: "PUT", headers: h })],
  ["GET no auth", () => ({ method: "GET", headers: {} })],
  ["DELETE no auth", () => ({ method: "DELETE", headers: {} })],
  ["DELETE no session", () => ({ method: "DELETE", headers: { authorization: bearer } })],
  ["DELETE", (h) => ({ method: "DELETE", headers: h })],
  ["after delete", plain(rpc(2, "tools/list"))],
];
for (const [name, make] of protocol) await both("protocol", name, s, make);

const meta = (version = "2026-07-28") => ({ _meta: { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientInfo": INIT.clientInfo, "io.modelcontextprotocol/clientCapabilities": {} } });
const modern = (method, params, { name, spec = {}, version = "2026-07-28", noMeta, methodHeader = method } = {}) =>
  () => ({
    body: rpc(1, method, noMeta ? params : { ...params, ...meta(version) }),
    headers: { authorization: `Bearer ${token(spec)}`, "mcp-protocol-version": version, ...(methodHeader ? { "mcp-method": methodHeader } : {}), ...(name ? { "mcp-name": name } : {}) },
  });
for (const [name, make] of [
  ["discover", modern("server/discover", {})],
  ["list", modern("tools/list", {})],
  ["list client", modern("tools/list", {}, { spec: fullClient })],
  ["call unknown", modern("tools/call", { name: "nope" }, { name: "nope" })],
  ["call failure", modern("tools/call", { name: "preview_status", arguments: {} }, { name: "preview_status", spec: { capabilities: [] } })],
  ["call internal", modern("tools/call", { name: "orchestrator_capabilities", arguments: {} }, { name: "orchestrator_capabilities" })],
  ["call invalid", modern("tools/call", { name: "delegate_task", arguments: {} }, { name: "delegate_task" })],
  ["call without name header", modern("tools/call", { name: "preview_status" })],
  ["resources", modern("resources/list", {})],
  ["templates", modern("resources/templates/list", {})],
  ["prompts", modern("prompts/list", {})],
  ["ping", modern("ping", {})],
  ["no meta", modern("tools/list", {}, { noMeta: true })],
  ["no method header", modern("tools/list", {}, { methodHeader: null })],
  ["method mismatch", modern("tools/list", {}, { methodHeader: "ping" })],
  ["future version", modern("tools/list", {}, { version: "2030-01-01" })],
]) await both("protocol 2026-07-28", name, undefined, make);

if (process.env.OUT) (await import("node:fs")).writeFileSync(process.env.OUT, JSON.stringify(failures));
let same = 0;
let differ = 0;
for (const [group, g] of groups) {
  same += g.same;
  differ += g.differ;
  console.log(`${g.differ === 0 ? "pass  " : "DIFFER"} ${group}: ${g.same}/${g.same + g.differ}${g.handler ? ` (+${g.handler} decided by handlers)` : ""}`);
}
console.log(`total: ${same} same, ${differ} differ`);
if (handlerOwned.size) console.log(`answers owed by handlers, ${handlerOwned.size} tools: ${[...handlerOwned.keys()].join(", ")}`);
const shown = Number(process.env.SHOW ?? 12);
const seen = new Set();
for (const f of failures) {
  if (seen.has(f.group) && seen.size > 1) continue;
  seen.add(f.group);
  let at = 0;
  while (f.a[at] === f.b[at]) at++;
  console.log(`--- ${f.group} / ${f.name} (first difference at ${at})\n  ts:    ${JSON.stringify(f.a.slice(Math.max(0, at - 80), at + 220))}\n  blood: ${JSON.stringify(f.b.slice(Math.max(0, at - 80), at + 220))}`);
  if (seen.size >= shown) break;
}
process.exit(differ === 0 ? 0 : 1);
