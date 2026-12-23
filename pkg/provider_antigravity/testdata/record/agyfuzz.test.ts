// Seeded inputs beyond the TypeScript tests' own, recorded through the same wrappers.
import { it } from "vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as P from "./provider/acp/AntigravityProtocol.ts";
import * as E from "./provider/acp/AntigravityEditLocation.ts";
import * as C from "./provider/acp/AntigravityChildWork.ts";
import * as O from "./provider/acp/AntigravityTurnOutcome.ts";
import * as S from "./provider/acp/AntigravityAcpSupport.ts";
import * as A from "./provider/antigravityAuthSupport.ts";
import * as B from "./provider/antigravityCallback.ts";
import * as U from "./provider/antigravityUsageLimits.ts";
import * as V from "./provider/AntigravityProvider.ts";
import * as D from "./orchestration-v2/Adapters/AntigravityAdapterV2.ts";

let seed = 7;
const rnd = () => {
  seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
};
const int = (n: number) => Math.floor(rnd() * n);
const pick = <T,>(xs: ReadonlyArray<T>): T => xs[int(xs.length)]!;
const maybe = <T,>(p: number, v: () => T) => (rnd() < p ? v() : undefined);
const clean = (o: any): any => JSON.parse(JSON.stringify(o));
const long = (n: number) => "line of text \u{1F600} é\n".repeat(Math.ceil(n / 18)).slice(0, n);

it("edit patches", () => {
  const words = ["alpha", "beta", "", "  gamma", "}", "return x", "é", "// c"];
  for (let i = 0; i < 260; i++) {
    const file = Array.from({ length: 3 + int(30) }, () => pick(words));
    const chunk = () => {
      const from = int(file.length);
      const to = Math.min(file.length, from + 1 + int(12));
      const old = file.slice(from, to);
      const next = old.flatMap((l) => (rnd() < 0.3 ? [] : rnd() < 0.3 ? [pick(words), l] : [rnd() < 0.2 ? l + "!" : l]));
      const eol = rnd() < 0.5 ? "\n" : "";
      const nl = rnd() < 0.1 ? "\r\n" : "\n";
      return clean({
        TargetContent: rnd() < 0.1 ? "missing" : old.join(nl) + eol,
        ReplacementContent: rnd() < 0.05 ? "" : next.join("\n") + (rnd() < 0.05 ? "\n" : eol),
        StartLine: maybe(0.6, () => pick([from + 1, 1, 0, -1, "3", from + 2])),
        EndLine: maybe(0.5, () => to + int(3)),
      });
    };
    const rawInput: any = rnd() < 0.4 ? { ReplacementChunks: Array.from({ length: int(4) }, chunk) } : chunk();
    const input = rnd() < 0.2 ? JSON.parse(JSON.stringify(rawInput).replaceAll("TargetContent", "target_content").replaceAll("ReplacementContent", "replacement_content").replaceAll("StartLine", "start_line").replaceAll("ReplacementChunks", "replacement_chunks")) : rawInput;
    const text = file.join(rnd() < 0.1 ? "\r\n" : "\n") + (rnd() < 0.7 ? "\n" : "");
    const patch = E.antigravityEditPatch({
      path: pick(["/w/a.ts", "/w/with space.ts", "rel/ü.ts"]),
      rawInput: input,
      locations: maybe(0.3, () => [{ path: "/w/a.ts", line: 1 + int(5) }]),
      ...(rnd() < 0.8 ? { readPreEditFile: () => text } : {}),
    });
    if (typeof patch === "string") E.isAntigravitySnippetPatch(patch);
  }
  // Distance limit, and changes far apart.
  const big = Array.from({ length: 1200 }, (_, i) => `row ${i}`).join("\n") + "\n";
  E.antigravityEditPatch({ path: "/w/a", rawInput: { TargetContent: big, ReplacementContent: big.replaceAll("row", "col") } });
  E.antigravityEditPatch({ path: "/w/a", rawInput: { TargetContent: big, ReplacementContent: big.replace("row 5\n", "").replace("row 700", "x").replace("row 703", "y") } });
  E.antigravityEditPatch({ path: "/w/a", rawInput: { TargetContent: "x".repeat(200_000), ReplacementContent: "y".repeat(100_000) } });
});

const value = (depth: number): any => {
  switch (int(depth > 3 ? 5 : 8)) {
    case 0: return pick(["", "plain", "data:image/png;base64,AAAA", "Data:Image/x", "é\u{1F600}"]);
    case 1: return int(1000);
    case 2: return rnd() < 0.5;
    case 3: return null;
    case 4: return long(pick([10, 7_999, 8_000, 8_001, 8_030, 9_000]));
    case 5: return Array.from({ length: int(5) }, () => value(depth + 1));
    case 6: return { type: "image", data: pick(["AAAA", "AAA", "AA==", "not base64!", ""]), mimeType: "image/png", ...(rnd() < 0.3 ? { blob: "x" } : {}) };
    default: {
      const o: any = {};
      for (let i = int(6); i > 0; i--) o[pick(["CommandLine", "combinedOutput", "output", "text", "blob", "mimeType", "formatted_output", "other", "toolSummary", "1", "0", "a"])] = value(depth + 1);
      return o;
    }
  }
};
it("payloads", () => {
  for (let i = 0; i < 80; i++) P.sanitizeAntigravityToolPayload(value(0));
  P.sanitizeAntigravityToolPayload(Array.from({ length: 700 }, (_, i) => i));
  P.sanitizeAntigravityToolPayload({ images: Array.from({ length: 10 }, () => ({ type: "image", data: "AAAA" })) });
  P.sanitizeAntigravityToolPayload({ a: long(8000), b: long(8000), c: long(8000), d: long(8000), e: long(8000), f: long(8000), g: long(8000), h: long(8000), i: "late" });
});

const kinds = ["execute", "edit", "read", "other", "think", "search", undefined];
const statuses = ["pending", "inProgress", "completed", "failed", undefined];
const titles = ["Run schedule", "Run swarm", "Running swarm", "Run post_message", "Running read_board", "Run swarm_wait?", "Run invoke_subagent", "Run send_message", " Run swarm ", "Edit file", "Running manage_subagents", undefined];
it("tool calls", () => {
  for (let i = 0; i < 420; i++) {
    const meta = maybe(0.3, () => pick<any>([{ is_mcp_tool_call: true }, { antigravity: { swarm: { tool: pick(["swarm", "post_message", "x"]), action: pick(["add", "ADD ", "kill"]) } } }, { other: 1 }]));
    const swarmInput = { action: pick(["add", "kill", "status", "models", "model", "title", "channel", "join", "zzz", " Add "]), name: maybe(0.6, () => pick(["@bob", "bob", " "])), n: maybe(0.4, () => pick([0, 2, 3.7, -1])), tasks: maybe(0.3, () => ["a", "b"]), model: maybe(0.4, () => "gemini"), title: maybe(0.4, () => " T "), op: maybe(0.4, () => "create"), channel: maybe(0.5, () => pick(["#general", "main", "*", "x"])), swarm: maybe(0.4, () => "s1"), status: maybe(0.2, () => true) };
    const editInput = { TargetFile: "/w/a", TargetContent: "a\nb", ReplacementContent: "a\nc" };
    const cmdInput = pick<any>([{ CommandLine: " ls -la " }, { command: long(8100) }, { command_line: "x", Cwd: "/w" }, { commandLine: "", working_dir: " /z " }, { command: 5 }, { IsDaemon: true, command: "d" }]);
    const kind = pick(kinds);
    const title = pick(titles);
    const call = clean({
      toolCallId: `call-${i}`,
      kind, title, status: pick(statuses),
      command: maybe(0.2, () => "from-state"),
      detail: maybe(0.3, () => pick(["detail", long(8100)])),
      data: {
        title: maybe(0.2, () => "t"),
        rawInput: maybe(0.85, () => (title?.includes("swarm") || title?.includes("board") || title?.includes("message") ? swarmInput : kind === "edit" ? editInput : cmdInput)),
        rawOutput: maybe(0.6, () => pick<any>(["out", " ", { combinedOutput: "text\n", exitCode: int(2) }, { combined_output: long(8200), exit_code: 0 }, { imagePath: pick(["/a/b.PNG", "file:///a/b%20c.png", "file://host/a.png", "http://x/a.png", "C:\\a.jpg", "/a.txt", "file:///c:/x.gif"]) }, { conversation_id: " c1 ", model: " m " }, { exitCode: 1.5 }])),
        meta,
        item: maybe(0.1, () => ({ keep: true })),
        locations: maybe(0.3, () => [{ path: "/w/a", line: 4 }]),
        content: maybe(0.5, () => pick<any>([
          [{ type: "diff", path: "/w/a", oldText: "a\nb", newText: "a\nc" }],
          [{ type: "diff", path: "/w/a", oldText: "a\nb", newText: "a\nc", patch: { format: "omitted" } }, { type: "content", content: { type: "text", text: "err" } }],
          [{ type: "diff", path: "/w/a", newText: "x", patch: { text: "[Earlier output truncated]\n\nzz" } }],
          [{ type: "diff", path: "/w/a", newText: "x", patch: { text: "ok" } }],
          [{ type: "content", content: { type: "text", text: "hello" } }],
        ])),
      },
    });
    P.normalizeAntigravityToolCall(call, () => pick(["a\nb\n", "z\na\nb\nc\n", undefined]));
    P.classifyAntigravitySubagentToolCall(call);
    P.antigravityToolMayChangeOutlivingSubagents(call);
    P.antigravitySwarmAddModel(call);
    P.antigravitySwarmAddChildSessionId(call);
    P.antigravitySubagentOutput(call);
    P.antigravityToolOutlivesPrompt(call);
    P.antigravityCommandOutlivesPrompt(call);
  }
});
it("session updates", () => {
  for (let i = 0; i < 200; i++) {
    P.normalizeAntigravitySessionUpdate(clean({
      sessionId: "s",
      update: {
        sessionUpdate: pick(["tool_call", "tool_call_update", "tool_call_update", "agent_message_chunk"]),
        toolCallId: `c${i}`,
        title: maybe(0.7, () => pick(["Run mcp_t3-code_delegate_task", "MCP Tool delegate_task", "Running delegate_task", "Run mcp_other_delegate_task", "Edit", long(8_050), "MCP Tool other"])),
        status: maybe(0.5, () => pick(["pending", "completed"])),
        rawInput: maybe(0.8, () => pick<any>([
          { toolSummary: "s", prompt: "p" },
          { ServerName: "t3-code", ToolName: "delegate_task", Arguments: { toolSummary: "x", a: 1 } },
          { ServerName: "other", ToolName: "delegate_task", Arguments: { toolSummary: "x", a: 1 } },
          { name: "delegate_task", arguments: { toolSummary: "y", b: 2 }, toolSummary: "z" },
          { path: long(8_100), filePath: "/w/b", file_path: 5 }, { path: long(7_000), x: long(8_000), y: long(8000), z: long(8000), q: long(8000), r: long(8000), s: long(8000), t: long(8000), filePath: "/late" },
          "text", [1, 2],
        ])),
        rawOutput: maybe(0.4, () => value(0)),
        content: maybe(0.5, () => Array.from({ length: int(4) }, () => pick<any>([
          { type: "content", content: { type: "text", text: pick(["hi", long(9_000), long(33_000)]) } },
          { type: "diff", path: pick(["/w/a", long(8_100), ""]), oldText: "a", newText: "b" },
          { type: "diff", path: "/w/a", newText: long(20_000) },
          { type: "terminal", terminalId: "t1" },
          { type: "content", content: { type: "image", data: "AAAA", mimeType: "image/png" } },
          { type: "content", content: { type: "image", data: "bad", mimeType: "image/png" } },
          { type: "session", sessionId: "x" }, { type: "weird" }, { type: "diff", path: "/w/a" },
        ]))),
        _meta: maybe(0.3, () => pick<any>([{ a: 1, is_mcp_tool_call: true }, { server: { x: long(9_000) } }, "nope", null])),
      },
    }) as any);
  }
});

it("read repair, plans and steering", () => {
  for (let i = 0; i < 24; i++) {
    const r = P.makeAntigravityReadRepair();
    const plans = P.makeAntigravityUpdateStepsPlans();
    const steer = P.createAntigravityPromptSteerBoundary();
    for (let k = 0; k < 14; k++) {
      const n: any = clean({
        sessionId: "s",
        update: {
          sessionUpdate: pick(["tool_call", "tool_call_update", "tool_call_update", "usage_update", "agent_message_chunk"]),
          toolCallId: `c${int(3)}`,
          title: maybe(0.6, () => pick(["Running client_view_file", "Run update_steps"])),
          kind: maybe(0.3, () => pick(["other", "read", null])),
          status: maybe(0.7, () => pick(["pending", "in_progress", "completed", "failed"])),
          locations: maybe(0.5, () => [{ path: pick(["/a", "/b"]) }]),
          rawInput: maybe(0.6, () => pick<any>([{ absolute_path: "/a" }, { steps: [{ title: "x", status: "done" }, { title: "y" }, { status: "z" }, { title: "w", status: "in_progress" }] }])),
          rawOutput: maybe(0.3, () => "err"),
        },
      });
      const flags = { hasPendingSteers: rnd() < 0.5, hasCompletedPreSteerReply: rnd() < 0.5, isKnownToolCall: rnd() < 0.5, ingestsOutput: rnd() < 0.8, previousPromptSettled: rnd() < 0.5, hasAssistantReply: rnd() < 0.5 };
      if (rnd() < 0.3) r.attempted(pick(["/a", "/b"]), rnd() < 0.7);
      if (rnd() < 0.05) r.reset();
      plans(r.repair(n));
      switch (int(5)) {
        case 0: steer.onSteerQueued(flags as any); break;
        case 1: steer.onPermissionRequest(flags as any); break;
        case 2: steer.onUserInputRequest(flags as any); break;
        case 3: steer.onReplyResumed?.(); break;
        default: steer.onSessionUpdate({ notification: n, ...flags } as any);
      }
    }
  }
});

it("launches and transcripts", () => {
  for (let i = 0; i < 80; i++)
    C.antigravitySubagentLaunches(clean(pick<any>([
      { Role: "r", Prompt: "p" }, { Subagents: [{ Role: "a", Prompt: "b" }, { Role: "c", Prompt: "d" }] }, { Subagents: [] },
      { action: pick(["add", " ADD ", "kill"]), name: maybe(0.6, () => pick(["@w", " w "])), role: maybe(0.5, () => pick(["worker", " reviewer "])), brief: maybe(0.5, () => " brief "), n: maybe(0.5, () => pick([0, 3, 2.9, 100, -2])), tasks: maybe(0.5, () => ["t1", " t2 ", ""].slice(0, int(4))) },
      "text", null,
    ])));
  const tools = ["read_file", "View_File", "write_to_file", "replace_file_content", "run_command", "grep_search", "search_web", "read_url_content", "mcp_x_y", "custom"];
  for (let i = 0; i < 120; i++) {
    const lines = Array.from({ length: 2 + int(9) }, (_, k) => {
      if (rnd() < 0.05) return pick(["", "not json", '{"step_index":-1,"type":"X"}', '{"step_index":1.5,"type":"X"}']);
      return JSON.stringify({
        step_index: k,
        type: pick(["SYSTEM_MESSAGE", "USER_INPUT", "PLANNER_RESPONSE", "PLANNER_RESPONSE", "GENERIC", "CHECKPOINT", "ERROR_MESSAGE", "RUN_COMMAND"]),
        status: maybe(0.7, () => pick(["DONE", "ERROR", "running", " Pending ", "CANCELED", "IN_PROGRESS"])),
        created_at: maybe(0.6, () => pick(["2026-10-31T18:00:00Z", "2026-10-31T18:00:01.25Z", "2026-10-31T18:00:00+02:00", "nope"])),
        thinking: maybe(0.3, () => pick([" hm ", long(16_100)])),
        content: maybe(0.7, () => pick(["the launch prompt here", "Created At: now\r\nCompleted At:  x\nresult", long(8_200), " ", "<SYSTEM_MESSAGE>\n [Message] from=x content= delivered </SYSTEM_MESSAGE>", "[Message] a content=b", "<SYSTEM_MESSAGE>[Message] content=no</SYSTEM_MESSAGE>"])),
        error: maybe(0.2, () => " boom "),
        model: maybe(0.3, () => "gemini-x"),
        tool_calls: maybe(0.6, () => Array.from({ length: int(4) }, () => clean({
          name: pick(tools),
          args: maybe(0.9, () => pick<any>([
            { AbsolutePath: '"/p/a"', toolSummary: '"Look"' }, { TargetFile: '"/p/a"', TargetContent: '"old"', ReplacementContent: '"new"' }, { TargetFile: "/p/b", CodeContent: "body" },
            { CommandLine: '"ls"', Cwd: '"/p"' }, { Query: '"q"', SearchPath: '"/p"' }, { query: "find it", n: "5" }, { Url: '"https://x.y"' }, "raw", [1], {},
          ])),
        }))),
      });
    });
    C.transcriptToSubagentEntries(lines.join("\n"), { prompt: pick(["launch prompt", "", "other"]), childPrefix: maybe(0.5, () => "c:"), childLabel: maybe(0.3, () => pick(["Lab", " "])), finalize: rnd() < 0.5 });
    (C as any).transcriptSteps(lines.join("\n"), pick(["launch prompt", ""]));
  }
});

it("turn failures", () => {
  const at = DateTime.makeUnsafe("2026-12-01T00:00:00.000Z");
  const texts = [
    "", "stack only",
    "Error 429, Message: slow down, Status: RESOURCE_EXHAUSTED, Details: retryDelay:1.5s]",
    "Error 429, Message: You are out, Status: 429 Too Many Requests, Details: [map[reason:QUOTA_EXHAUSTED quotaResetDelay:1h2m3.5s quotaResetTimeStamp:2026-12-02T00:00:00Z]]",
    '{"error": {"code": 403, "status": "PERMISSION_DENIED", "details": [{"@type":"type.googleapis.com/google.rpc.ErrorInfo","domain":"cloudcode-pa.googleapis.com","reason":"VALIDATION_REQUIRED","metadata":{"validation_url":"https://accounts.google.com/signin/continue?x=1"}}]}}',
    '{"error": {"code": 403, "status": "PERMISSION_DENIED", "details": [{"@type":"type.googleapis.com/google.rpc.ErrorInfo","domain":"cloudcode-pa.googleapis.com","reason":"VALIDATION_REQUIRED","metadata":{"validation_url":"https://evil.example/"}}]}}',
    '{"error": {"code": 403, "status": "PERMISSION_DENIED", "details": [{"@type":"type.googleapis.com/google.rpc.ErrorInfo","domain":"cloudcode-pa.googleapis.com","reason":"VALIDATION_REQUIRED"}]}}',
    "UNAVAILABLE (code 503): try later", "XUNAVAILABLE_Y (code 503): a\nb", "NOT_FOUND (code 404): gone. Resets in 4m42s.",
    "Error 404, Message: no model, Status: NOT_FOUND", "Error 500, Message: a, Message: b, Status: 502 Bad Gateway, x",
    "Error 123, Message: x Error 503, Message: real one, Status: UNAVAILABLE", "messages.3.content.0: Invalid `signature` in `thinking` block", "messages.3.content.0.thinking.signature: Field required",
    "RESOURCE_EXHAUSTED (code 429): You have exhausted your capacity on this model. Resets in 1h0m.5", "RESOURCE_EXHAUSTED (code 429): quota. Resets in 90s", "reason: QUOTA_EXHAUSTED", "Error 401, Message: token=abc123secret https://user:pw@x.y/z?q=1 Bearer abc, Status: UNAUTHENTICATED",
    "Error 400, Message: api_key: 'zzz' and \"token\": \"t\" sk-abcdefghijklmnopqrst, Status: INVALID_ARGUMENT", `Error 400, Message: ${"m".repeat(5000)}, Status: INVALID_ARGUMENT`, "INVALID_ARGUMENT (code 400): password = x\u007Fy", "Error 400, Message: 413 Request Entity Too Large, Status: INVALID_ARGUMENT",
  ];
  for (const text of texts)
    for (const reached of [true, false])
      for (const now of [at, undefined])
        for (const stop of ["end_turn", "refusal"] as const)
          (O as any).turnFailure(stop, { type: 17, status: 3, payload: new TextEncoder().encode(text), reachedModel: reached }, now);
  (O as any).turnFailure("refusal", undefined, at);
  (O as any).turnFailure("end_turn", { type: 15, status: 3, payload: null, reachedModel: true }, at);
});

it("support", () => {
  for (const v of ["1.5.0", "1.4.9", "v1.5.1", "agy_acp_server_1.3.0", "2.0", "", " 1.10.0-beta", "x1.5.1"]) {
    S.antigravityServesT3Code(v);
    S.antigravitySteersWithPrompt({ protocolVersion: 1, agentInfo: { name: "a", version: v } } as any);
  }
  const request = (title: string, rawInput: any) => ({ sessionId: "s", options: [], toolCall: { toolCallId: "t", title, rawInput } }) as any;
  for (const title of ["Run mcp_t3-code_delegate_task?", "Run mcp_t3-code_tool_call", "Run mcp_t3-code_tool_search", "Run mcp_t3-code_unknown", "MCP Tool delegate_task", "MCP Tool tool_call?", "Running delegate_task"])
    for (const raw of [{}, { CommandLine: "x" }, { name: "delegate_task" }, { name: "tool_call" }, { ServerName: "t3-code", ToolName: "delegate_task" }, { ServerName: "t3-code", ToolName: "tool_call", Arguments: { name: " task_status " } }, { ServerName: "other", ToolName: "delegate_task" }]) {
      (S as any).isAntigravityT3McpRequest(request(title, raw));
      for (const runtimeMode of ["auto", "auto-accept-edits", "approval-required", "full-access"] as const) S.antigravityPermissionDisposition({ runtimeMode, cwd: "/tmp" }, request(title, raw));
    }
});

it("auth", async () => {
  const good = "https://accounts.google.com/o/oauth2/v2/auth?client_id=x&response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%3A5123%2F&state=abc";
  const code = "https://accounts.google.com/o/oauth2/auth?client_id=x&response_type=code&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&state=abc";
  const variants = [good, code, good + "&state=2", good.replace("5123", "80"), good.replace("5123", "99999"), good.replace("abc", ""), good.replace("abc", "a%20b"), good.replace("accounts", "evil"), good.replace("https://", "https://u:p@"), good + "#x", good.replace("code", "token"), good.replace("v2/auth", "v2/../v2/auth"), good.replace(".com", ".com:443"), good.replace(".com", ".com:444"), "HTTPS://ACCOUNTS.google.com/o/oauth2/v2/auth?response_type=code&redirect_uri=http://127.0.0.1:5123/&state=a+b", "nope", good + " ", good.replace("abc", "a".repeat(513)), good.replace("127.0.0.1", "localhost"), good.replace("5123", "05123"), good + "&x=%zz", good.replace("state", "st%61te")];
  for (const url of variants) for (const kind of ["loopback", "code"] as const) await Effect.runPromiseExit(A.parseAntigravityAuthorizationUrl(url, kind));
  const pending = { authorizationUrl: code, redirectUri: "https://antigravity.google/oauth-callback", state: "abc" };
  for (const r of ["4/0Ab_c-d", " 4/0Ab ", "a b", "", "https://antigravity.google/oauth-callback?code=1&state=abc", "https://antigravity.google/oauth-callback?code=1&state=no", "https://antigravity.google/oauth-callback?code=&state=abc", "https://antigravity.google/oauth-callback?code=1&code=2&state=abc", "https://antigravity.google/oauth-callback?code=1&state=abc#frag", "https://ANTIGRAVITY.google:443/oauth-callback?code=1&state=abc", "x".repeat(2049), "a\nb"]) A.antigravityLoginResponse(pending, r);
  const loop = { redirectUri: "http://127.0.0.1:5123/", state: "abc" };
  const cb = "http://127.0.0.1:5123/?state=abc&code=4%2F0A";
  for (const u of [cb, cb + "&iss=https://accounts.google.com", cb + "&iss=x", cb + "&error=1", "http://127.0.0.1:5123/?state=abc&error=access_denied", "http://127.0.0.1:5123/?state=abc", "http://127.0.0.1:5123/?state=abc&code=", cb.replace("5123", "5124"), cb.replace("127.0.0.1", "localhost"), cb.replace("127.0.0.1", "127.1"), cb.replace("127.0.0.1", "2130706433"), cb.replace("127.0.0.1", "0x7f.0.0.1"), cb.replace("5123", "05123"), cb.replace("/?", "/x?"), cb.replace("/?", "?"), "http:127.0.0.1:5123/?state=abc&code=1", cb + "#h", cb.replace("http", "https"), "junk", cb.replace("//", "//u@"), " " + cb + " ", cb + "&state=abc", "x".repeat(16_385), cb.replace("/?", "/./?"), "http:\\\\127.0.0.1:5123\\?state=abc&code=1"]) await Effect.runPromiseExit(B.validateAntigravityCallbackUrl("antigravity" as any, loop, u));
  for (const u of ["", "{}", JSON.stringify({ status: "FAIL", command: { name: "usage", data: { groups: [] } } }), JSON.stringify({ status: "SUCCESS", command: { name: "usage", data: { groups: [{ name: " Gemini ", buckets: [{ id: "b", window: "weekly", remaining_fraction: 0.37, reset_time: "2026-12-24T01:02:03Z" }, { id: "a", window: "5h", remaining_fraction: 1.2, reset_time: "1970-01-01T00:00:00Z" }, { id: "c", name: " Day ", window: "day", remaining_fraction: 0 }, { id: "d" }] }, { buckets: [{ id: "B", remaining_fraction: 0.5, reset_time: "zz" }] }, {}] } } })]) (U as any).antigravityUsageOutputToLimits(u, "2026-12-23T00:00:00.000Z");
});

it("models", () => {
  const select = (id: string, category: string | undefined, currentValue: string, options: any[]) => clean({ id, name: id, category, type: "select", currentValue, options });
  const levels = (cur: string) => select("thinking", "thought_level", cur, [{ value: "low", name: "Low" }, { value: "high", name: "High", description: "d" }]);
  const models = [{ value: "m1", name: "Model" }, { value: "m2", name: "Model" }, { value: "m2", name: "dup" }, { value: " ", name: "blank" }, { value: "m3", name: " " }];
  for (const authoritative of [true, false, undefined])
    for (const defaultModel of ["m2", "gone", undefined])
      for (const setup of [
        { configOptions: [select("model", undefined, "m1", models), levels("low")] },
        { configOptions: [select("model", "model", "m1", [{ group: "g", name: "G", options: models }])] },
        { models: { currentModelId: "x", availableModels: [{ modelId: "x", name: "X" }, { modelId: "y", name: "Y" }] } },
        { configOptions: [{ id: "model", name: "b", type: "boolean", currentValue: true }] },
        {},
      ] as any[])
        V.buildAntigravityModelsFromSession(setup, new Map([["m2", levels("high")], ["m3", null]]) as any, clean({ defaultModel, authoritative }));
});

// Last, so the inputs above keep their seeds.
it("forms", () => {
  const values = ["1", "2", " 2 ", "", "yes", "yes ", "\"yes\"", "é", "q\n"];
  const titled = () => Array.from({ length: int(4) }, () => clean({ const: rnd() < 0.05 ? 3 : pick(values), title: maybe(0.8, () => pick(["One", "Two", " One ", "", "\"1\""])), description: maybe(0.3, () => pick(["about", " ", "One"])) }));
  const plain = () => Array.from({ length: int(4) }, () => (rnd() < 0.04 ? 7 : pick(values)));
  const field = (): any => clean(pick<any>([
    { type: "string", title: "Other", description: "Optional free-form answer" },
    { type: "string", title: "Other" },
    { type: "string", minLength: maybe(0.5, () => int(2)), title: maybe(0.5, () => " Name "), enum: maybe(0.2, () => null) },
    { type: "string", oneOf: titled(), title: "Which?" },
    { type: "string", oneOf: titled(), title: " ", description: maybe(0.5, () => pick(["why", " "])) },
    { type: "string", enum: plain(), title: "Pick", description: maybe(0.3, () => "of these") },
    { type: "array", items: { anyOf: titled() }, title: "Many?", minItems: maybe(0.4, () => int(3)), maxItems: maybe(0.3, () => int(3)) },
    { type: "array", items: { type: "string", enum: plain() }, title: "Many", minItems: maybe(0.4, () => int(3)) },
    { type: "boolean", title: "Sure?" },
    { type: "number", description: "How much" },
    { type: "integer", title: "Count" },
    ...(rnd() < 0.1 ? [{ type: "object" }, null, "x"] : []),
  ]));
  for (let i = 0; i < 500; i++) {
    const properties: any = {};
    for (let n = int(5); n >= 0; n--) {
      const id = pick(["q1", "q2", "q10", "q3", "q2", "10", "9", "name", rnd() < 0.1 ? " x" : "z"]);
      properties[id] = field();
      if (rnd() < 0.6) properties[`${id}${pick(["_other", "_other", "__other"])}`] = rnd() < 0.8 ? { type: "string", title: "Other" } : field();
    }
    const ids = Object.keys(properties);
    const request: any = clean({ sessionId: "s", mode: rnd() < 0.03 ? "url" : "form", message: "The agent asks.", requestedSchema: { type: "object", properties, required: maybe(0.4, () => ids.filter(() => rnd() < 0.3)) } });
    const form = P.extractAntigravityElicitationForm(request);
    if (form === undefined) continue;
    for (let k = 0; k < 3; k++) {
      const answers: any = {};
      for (const q of form.questions) {
        if (rnd() < 0.15) continue;
        const known = q.options.map((o) => o.value ?? o.label);
        answers[q.id] = pick<any>([
          known[0] ?? "typed", known.at(-1) ?? "", "typed text", "", " 12 ", "1.5", "0x1F", "1e3", ".5", "5.", "-0", "+7", "Infinity", "1_0", "true", "false", known, known.slice(1), [...known, "typed", "image ref"], ["typed"], [], [known[0] ?? "a", known[0] ?? "a"],
        ]);
      }
      form.respond(answers);
    }
  }
  for (let i = 0; i < 200; i++)
    (D as any).extractAntigravitySubagentUpdate(clean({
      toolCallId: `c${i}`, status: pick(statuses), title: pick(titles), detail: maybe(0.3, () => "detail"), kind: "other",
      data: {
        rawInput: maybe(0.8, () => pick<any>([{ Role: "r", Prompt: "p" }, { Subagents: [{ Role: "a", Prompt: "b" }, { Role: "c", Prompt: "d" }] }, { action: "add", name: "@w", brief: " b ", n: 2 }, { action: "add", tasks: ["t1", "t2"], role: "worker" }, { action: "status" }])),
        rawOutput: maybe(0.5, () => pick<any>(["out", { conversation_id: "c1", model: "m" }, { combinedOutput: "text" }])),
        meta: maybe(0.2, () => pick<any>([{ is_mcp_tool_call: true }, { antigravity: { swarm: { tool: "swarm", action: "add" } } }])),
        content: maybe(0.3, () => [{ type: "content", content: { type: "text", text: "hello" } }]),
      },
    }));
});
