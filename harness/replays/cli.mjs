// An agent CLI that plays one recorded transcript of the TypeScript repo's replay fixtures. The server under
// test starts it as it would start the real program, any number of times: probes get stock answers, and the
// process that is asked for a session carries the recording on from where the last one left it.
//   cli.mjs <protocol> <folder with plan.json> <the program's own arguments...>
import * as fs from "node:fs";
import * as path from "node:path";
import { createInterface } from "node:readline";

const [protocol, dir, ...args] = process.argv.slice(2);
const plan = JSON.parse(fs.readFileSync(path.join(dir, "plan.json"), "utf8"));
const entries = plan.entries;
const log = (...parts) => fs.appendFileSync(path.join(dir, "cli.log"), `${process.pid} ${parts.join(" ")}\n`);
log("start", JSON.stringify(args));

const VERSIONS = { codex: "codex-cli ", claude: "", acp: "", pi: "", muse: "muse " };
if (args.some((a) => ["--version", "-V", "-v", "version"].includes(a))) {
  console.log(protocol === "claude" ? `${plan.cliVersion} (Claude Code)` : `${VERSIONS[protocol] ?? ""}${plan.cliVersion}`);
  process.exit(0);
}

// fx is asked about its account and models beside the session: it says nothing, as when it cannot tell.
if (protocol === "acp" && args.includes("--json")) process.exit(1);

// ---- the recording ------------------------------------------------------------------------------

const statePath = path.join(dir, "state.json");
const state = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, "utf8")) : { used: [], names: [] };
const used = new Set(state.used);
/** Recorded names (session ids, prompt ids) and what this run calls them. */
const names = new Map(state.names);
const save = () => fs.writeFileSync(statePath, JSON.stringify({ used: [...used], names: [...names] }));
const next = () => {
  let i = 0;
  while (used.has(i)) i++;
  return i;
};
const renamed = (frame) => {
  let text = JSON.stringify(frame);
  for (const [from, to] of names) text = text.replaceAll(from, to);
  return JSON.parse(text.replaceAll("<workspace>", plan.workspace));
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const passGate = async (label) => {
  if (!plan.gates.includes(label)) return;
  const key = Buffer.from(label).toString("base64url");
  fs.writeFileSync(path.join(dir, `reached-${key}`), "");
  while (!fs.existsSync(path.join(dir, `open-${key}`))) await sleep(10);
};

let emit = (_frame, _entry) => {};
let playing = false;
let again = false;
/** Sends what follows up to the next thing the server has to say. */
const play = async () => {
  if (playing) return void (again = true);
  playing = true;
  do {
    again = false;
    for (;;) {
      const i = next();
      const entry = entries[i];
      if (entry === undefined || entry.type === "expect_outbound") break;
      if (entry.type === "runtime_exit") {
        // The recorder closed the process there. The server does that itself, unless it had failed.
        const more = entries.slice(i + 1).some((e) => e.type === "expect_outbound" && e.frame.type === "query.open");
        if (entry.status === "success" && !more) break;
        used.add(i);
        save();
        log("exit", entry.status);
        process.exit(entry.status === "success" ? 0 : 1);
      }
      if (entry.afterMs) await sleep(Math.min(entry.afterMs, 50));
      await passGate(entry.label);
      if (used.has(i)) continue;
      used.add(i);
      save();
      // `run.ts --fuzz` breaks frames: some no longer have what this player looks at.
      if (entry.raw !== undefined) process.stdout.write(`${entry.raw}\n`);
      else
        try {
          emit(renamed(entry.frame), entry);
        } catch (error) {
          log("cannot play", String(error));
          write(entry.frame);
        }
    }
  } while (again);
  playing = false;
};
/** The first unplayed request `is` accepts. */
const awaited = (is) => entries.findIndex((entry, i) => !used.has(i) && entry.type === "expect_outbound" && is(entry.frame, entry));
const take = (i) => {
  used.add(i);
  save();
};
/** A process that takes over: what a killed one still had to say is lost, and so is its end. */
const skipTo = (i, keep = () => false) => {
  for (let k = 0; k < i; k++) if (!used.has(k) && !keep(entries[k])) used.add(k);
  save();
};

const write = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const lines = (each) => {
  const reader = createInterface({ input: process.stdin });
  reader.on("line", (line) => {
    if (line.trim() === "") return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return log("not JSON", line.slice(0, 200));
    }
    log("in", line.slice(0, 400));
    each(message);
  });
  reader.on("close", () => {
    // The end of input is how a server ends a session it no longer needs.
    const i = next();
    if (entries[i]?.type === "runtime_exit") take(i);
    log("input closed");
    process.exit(0);
  });
};
for (const signal of ["SIGTERM", "SIGINT"])
  process.on(signal, () => {
    const i = next();
    if (entries[i]?.type === "runtime_exit") take(i);
    log(signal);
    process.exit(0);
  });

// ---- JSON-RPC: Codex, ACP agents and Muse -------------------------------------------------------

const jsonRpc = ({ opens, handshake, stock, sessionIdOf, version }) => {
  let live = false;
  /** What the client calls itself: T3's probes have names of their own. */
  let client = "";
  const ids = new Map();
  const asked = new Map();
  const answered = new Set();
  let counter = 0;
  const tag = version ? { jsonrpc: "2.0" } : {};
  const kindOf = (frame) => frame.kind ?? (frame.method === undefined ? "response" : frame.id === undefined ? "notification" : "request");
  emit = (frame, entry) => {
    const kind = kindOf(frame);
    if (kind === "response") {
      const key = frame.id ?? frame.method;
      const queue = ids.get(key);
      const id = queue?.shift();
      if (id === undefined) return log("no request to answer", String(key), entry.label);
      return write({ ...tag, id, ...(frame.error === undefined ? { result: frame.result ?? null } : { error: frame.error }) });
    }
    const { kind: _kind, id, ...rest } = frame;
    if (kind === "notification") return write({ ...tag, ...rest });
    // Our own requests: ACP recordings leave the id out.
    const own = id ?? `replay-${++counter}`;
    asked.set(String(own), frame.id === undefined ? { method: frame.method } : { id: frame.id });
    write({ ...tag, ...rest, id: own });
  };
  const expects = (frame, i) => {
    const key = frame.id ?? frame.method;
    return { key, i };
  };
  const accept = (message, i) => {
    const frame = entries[i].frame;
    // An id the server made names what follows, as the recorded one did.
    if (frame.params?.commandId && message.params?.commandId) names.set(frame.params.commandId, message.params.commandId);
    if (message.id !== undefined && kindOf(frame) === "request") {
      const { key } = expects(frame, i);
      ids.set(key, [...(ids.get(key) ?? []), message.id]);
    }
    take(i);
    void play();
  };
  lines((message) => {
    if (message.method === undefined) {
      const mine = asked.get(String(message.id));
      const i = awaited((frame) => kindOf(frame) === "response" && (mine?.id !== undefined ? frame.id === mine.id : frame.method === mine?.method));
      if (i >= 0) accept(message, i);
      else log("unexpected answer", JSON.stringify(message).slice(0, 200));
      return;
    }
    if (message.method === "initialize") client = (message.params?.info ?? message.params?.clientInfo)?.name ?? "";
    if (!live) {
      if (opens(message, client)) {
        const i = awaited((frame) => frame.method === message.method);
        if (i >= 0) {
          live = true;
          log("takes the recording at", i);
          const first = entries[i].frame;
          sessionIdOf?.(first, message, names);
          // The handshake went by with stock answers; what else the recording said meanwhile still counts.
          for (let k = 0; k < i; k++) {
            const entry = entries[k];
            if (used.has(k)) continue;
            if (entry.type === "emit_inbound" && kindOf(entry.frame) !== "response" && k > entries.findLastIndex((e, n) => n < i && e.type === "expect_outbound" && handshake.includes(e.frame.method))) continue;
            used.add(k);
          }
          save();
          return accept(message, i);
        }
      }
      if (message.id === undefined) return;
      const known = entries.find((entry, i) => entry.type === "emit_inbound" && kindOf(entry.frame) === "response" && answersMethod(entry.frame, i) === message.method);
      const result = stock(message, known === undefined ? undefined : renamed(known.frame).result);
      return write({ ...tag, id: message.id, ...(result === undefined ? { error: { code: -32601, message: "Method not found" } } : { result }) });
    }
    const i = awaited((frame) => frame.method === message.method && kindOf(frame) !== "response");
    if (i >= 0) {
      // An option the recorder had to set and this server did not: its agent already had it.
      if (message.method === "session/prompt")
        for (let k = 0; k < i; k++)
          if (!used.has(k) && entries.slice(0, k + 1).some((e, n) => !used.has(n) && e.type === "expect_outbound" && e.frame.method === "session/set_config_option")) used.add(k);
      return accept(message, i);
    }
    if (message.id === undefined) return log("ignored", message.method);
    const known = entries.findLast((entry, n) => entry.type === "emit_inbound" && kindOf(entry.frame) === "response" && answersMethod(entry.frame, n) === message.method);
    const result = stock(message, known === undefined ? undefined : renamed(known.frame).result);
    log("not recorded", message.method);
    write({ ...tag, id: message.id, ...(result === undefined ? { error: { code: -32601, message: "Method not found" } } : { result }) });
  });
  /** The method a recorded response answers. */
  const answersMethod = (frame, at) =>
    frame.method ?? entries.findLast((entry, i) => i < at && entry.type === "expect_outbound" && entry.frame.id === frame.id && entry.frame.method !== undefined)?.frame.method;
};

// ---- Claude Code ---------------------------------------------------------------------------------

const claude = () => {
  const value = (flag) => args.find((a) => a.startsWith(`${flag}=`))?.slice(flag.length + 1) ?? (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
  if (value("--input-format") === undefined) {
    console.log(args.includes("status") ? JSON.stringify({ loggedIn: true, authMethod: "api_key", apiProvider: "firstParty" }) : "");
    process.exit(0);
  }
  const session = value("--session-id") ?? value("--resume") ?? "none";
  let live = false;
  let counter = 0;
  const permissions = new Map();
  const reply = (id, response = {}) => write({ type: "control_response", response: { subtype: "success", request_id: id, response } });
  emit = (frame) => {
    if (frame.type === "permission.request") {
      const id = `replay-permission-${++counter}`;
      const { toolUseID, suggestions, displayName, description, ...rest } = frame.options ?? {};
      permissions.set(id, frame.toolName);
      return write({
        type: "control_request",
        request_id: id,
        request: { subtype: "can_use_tool", tool_name: frame.toolName, input: frame.input, tool_use_id: toolUseID, permission_suggestions: suggestions, display_name: displayName, description, ...rest },
      });
    }
    write(frame);
  };
  const offer = (message) => {
    if (!live) {
      const i = awaited((frame) => frame.type === "prompt.offer");
      const open = awaited((frame) => frame.type === "query.open");
      live = true;
      // This process stands for the next query of the recording.
      const from = open >= 0 && (i < 0 || open < i) ? open : i;
      log("takes the recording at", from);
      if (from >= 0) {
        skipTo(from);
        if (open === from) {
          const recorded = entries[open].frame.options ?? {};
          const own = recorded.sessionId ?? recorded.resume;
          if (own !== undefined) names.set(own, session);
          take(open);
        }
      }
    }
    const i = awaited((frame) => frame.type === "prompt.offer");
    if (i < 0) return log("unexpected prompt", JSON.stringify(message).slice(0, 300));
    const recorded = entries[i].frame.message?.uuid;
    if (recorded !== undefined && message.uuid !== undefined) names.set(recorded, message.uuid);
    take(i);
    void play();
  };
  lines((message) => {
    if (message.type === "user") return offer(message);
    if (message.type === "control_response") {
      const id = message.response?.request_id;
      if (!permissions.has(id)) return;
      const i = awaited((frame) => frame.type === "permission.response");
      if (i >= 0) take(i);
      return void play();
    }
    if (message.type !== "control_request") return;
    const { subtype } = message.request;
    if (subtype === "initialize")
      return reply(message.request_id, { commands: [], agents: [], output_style: "default", available_output_styles: ["default"], models: [], account: { email: "replay@example.com", subscriptionType: "Claude Max" }, pid: process.pid });
    if (subtype === "mcp_set_servers") return reply(message.request_id, { added: [], removed: [], errors: {} });
    if (subtype === "mcp_status") return reply(message.request_id, { mcpServers: [] });
    if (subtype === "interrupt") {
      reply(message.request_id, {});
      const i = awaited((frame) => frame.type === "query.interrupt");
      if (i >= 0) take(i);
      return void play();
    }
    const i = awaited((frame) => frame.type === `query.${subtype}` || (subtype === "set_model" && frame.type === "query.set_model"));
    if (i >= 0) take(i);
    reply(message.request_id, {});
    void play();
  });
};

// ---- Pi --------------------------------------------------------------------------------------------

const pi = () => {
  if (!args.includes("rpc")) {
    console.log("");
    process.exit(0);
  }
  let live = false;
  const ids = new Map();
  emit = (frame) => {
    if (frame.type !== "response") return write(frame);
    const queue = ids.get(frame.id ?? frame.command);
    const own = queue?.shift();
    const { id: _id, ...rest } = frame;
    write({ ...(own === undefined ? {} : { id: own }), ...rest });
  };
  lines((message) => {
    if (!live) {
      const start = awaited((frame) => frame.type === "process_start");
      const i = awaited((frame) => frame.type === message.type);
      if (process.cwd() !== fs.realpathSync(plan.workspace) || (start < 0 && i < 0)) {
        return write({ id: message.id, type: "response", command: message.type, success: true, data: message.type === "get_available_models" ? { models: [] } : {} });
      }
      live = true;
      if (start >= 0) {
        log("takes the recording at", start);
        skipTo(start);
        take(start);
      }
    }
    const i = awaited((frame) => frame.type === message.type);
    if (i < 0) {
      if (message.type === "extension_ui_response") return;
      log("not recorded", message.type);
      const known = entries.findLast((entry) => entry.type === "emit_inbound" && entry.frame.type === "response" && entry.frame.command === message.type);
      return write({ ...(known === undefined ? { type: "response", command: message.type, success: true } : renamed(known.frame)), id: message.id });
    }
    const key = entries[i].frame.id ?? message.type;
    ids.set(key, [...(ids.get(key) ?? []), message.id]);
    take(i);
    void play();
  });
};

// ---- which one ------------------------------------------------------------------------------------

if (protocol === "claude") claude();
else if (protocol === "pi") pi();
else if (protocol === "codex")
  jsonRpc({
    opens: (m) => ["thread/start", "thread/resume", "thread/fork"].includes(m.method),
    handshake: ["initialize", "initialized", "config/read", "account/read", "skills/list"],
    stock: (m, recorded) =>
      recorded ??
      {
        "account/read": { account: { type: "chatgpt", email: "replay@example.com", planType: "pro" }, requiresOpenaiAuth: false },
        "model/list": { data: [{ id: plan.model, model: plan.model, displayName: plan.model, description: "", hidden: false, supportedReasoningEfforts: [], defaultReasoningEffort: "medium", inputModalities: ["text", "image"], supportsPersonality: false, isDefault: true }], nextCursor: null },
        "skills/list": { data: [] },
        "config/read": { config: {}, origins: {} },
        "account/rateLimits/read": { rateLimits: { primary: null, secondary: null } },
        "mcpServerStatus/list": { data: [], nextCursor: null },
      }[m.method],
  });
else if (protocol === "muse") {
  if (args[0] !== "serve") {
    console.log("");
    process.exit(0);
  }
  jsonRpc({
    version: true,
    opens: (m) => ["session/start", "session/resume", "session/fork"].includes(m.method),
    handshake: ["initialize", "initialized", "host_start"],
    stock: (_m, recorded) => recorded,
    sessionIdOf: (frame, message, map) => {
      if (frame.params?.sessionId && message.params?.sessionId) map.set(frame.params.sessionId, message.params.sessionId);
    },
  });
} else
  jsonRpc({
    version: true,
    opens: (m, client) => ["session/new", "session/load", "session/resume"].includes(m.method) && m.params?.cwd === plan.workspace && !/provider-(auth|test)|probe/.test(client),
    handshake: ["initialize", "authenticate"],
    stock: (m, recorded) => (m.method === "session/new" ? { ...recorded, sessionId: `probe-${process.pid}` } : recorded),
  });
