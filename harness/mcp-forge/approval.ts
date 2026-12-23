// T3's own approval requests: `pull_request_create` in a repository with a pre-push hook, below full
// access, on the TypeScript server and on Blood, each with a fake GitHub. A real Claude CLI (fake API)
// calls the tool and the harness answers its card as the web client does; a second client with the
// thread's own credential speaks both protocol revisions by hand, forging and replaying answers.
// Every scenario says whether the hook ran and the branch reached the remote.
//   harness/run.sh <vm> 'T3_BLOOD=~/t3-blood node mcp-forge/approval.ts [ts-src] [blood] [--only text]'
import { spawn, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { CODEX, createProject, dispatch, modelSelection, reportActivity, session, TERMINAL_RUN } from "../lib/client.ts";
import { sleep } from "../lib/clock.ts";
import { startFakeApi } from "../lib/fakeApi.ts";
import { startFakeResponses } from "../lib/fakeResponses.mjs";
import { git, removeRoot, start, target } from "../lib/server.ts";

const argv = process.argv.slice(2);
const only = argv.includes("--only") ? argv.splice(argv.indexOf("--only"), 2)[1]! : "";
const names = argv.length ? argv : ["ts-src", "blood"];

const startForge = async () => {
  const child = spawn(process.execPath, [fileURLToPath(new URL("./forge.ts", import.meta.url))], { stdio: ["pipe", "pipe", "inherit"] });
  const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => {
    const line = await lines.next();
    if (line.done) throw new Error("the fake GitHub exited");
    return line.value;
  };
  const info = JSON.parse(await next()) as { env: Record<string, string> };
  const ask = async (line: string) => {
    child.stdin.write(`${line}\n`);
    return next();
  };
  return { ...info, setup: ask, log: async () => JSON.parse(await ask("log")) as string[], stop: () => child.kill("SIGKILL") };
};

const settle = (text: string) =>
  text
    // The hook names this run's own folder, and each server numbers its own requests.
    .replace(/contents [0-9a-f]{8}/g, "contents <hash>")
    .replace(/"requestId":\d+/g, '"requestId":<id>')
    .replace(/(\/tmp\/|-tmp-)(t3h|approval)-[A-Za-z0-9]+/g, "<root>")
    .replace(/127\.0\.0\.1:\d+/g, "<origin>")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<uuid>")
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>");

const observe = async (name: string) => {
  const seen: Record<string, unknown> = {};
  const api = await startFakeApi();
  const forge = await startForge();
  const scratch = fs.mkdtempSync("/tmp/approval-");
  fs.mkdirSync(path.join(scratch, "bin"));
  const claude = execFileSync("bash", ["-c", "command -v claude"], { encoding: "utf8" }).trim();
  // The server hands each session its MCP servers over stdin, credential included.
  fs.writeFileSync(path.join(scratch, "bin/claude"), `#!/bin/bash\ntee -a "${scratch}/claude.$$" | "${claude}" "$@"\n`, { mode: 0o755 });
  const codexHome = path.join(scratch, "codex");
  const responses = CODEX ? await startFakeResponses(codexHome) : undefined;
  const server = await start(target(name), api.port, {
    env: { ...forge.env, PATH: `${path.join(scratch, "bin")}:${process.env.PATH}`, ...(CODEX ? { CODEX_HOME: codexHome } : {}) },
    settings: { textGenerationModelSelection: modelSelection, enableProviderUpdateChecks: false },
  });
  const hooked = path.join(scratch, "hooked");
  try {
    const { rpc } = await session(server);
    await reportActivity(rpc, server.project);
    const dir = server.project;
    await forge.setup(dir);
    const bare = path.join(scratch, "push.git");
    git(scratch, "clone", "-q", "--bare", dir, bare);
    git(dir, "remote", "set-url", "--push", "origin", bare);
    const projectId = await createProject(rpc, dir);
    const hook = path.join(dir, ".git/hooks/pre-push");
    const writeHook = (word: string) => fs.writeFileSync(hook, `#!/bin/sh\necho ${word} >> "${hooked}"\n`, { mode: 0o755 });

    const rows = (table: string, threadId: string): any[] => {
      const db = new DatabaseSync(path.join(server.baseDir, "userdata/statev2.sqlite"), { readOnly: true });
      try {
        db.exec("PRAGMA busy_timeout = 5000");
        return db.prepare(`SELECT payload_json p FROM orchestration_v2_projection_${table} WHERE thread_id = ?`).all(threadId).map((r: any) => JSON.parse(r.p));
      } finally {
        db.close();
      }
    };
    const command = (type: string, fields: object) => rpc.call("orchestration.dispatchCommand", { type, commandId: randomUUID(), ...fields });
    const newThread = async (runtimeMode: string) => {
      const threadId = randomUUID();
      await command("thread.create", {
        threadId, projectId, title: "approval", modelSelection, runtimeMode, interactionMode: "default",
        branch: null, worktreePath: null, createdBy: "user", creationSource: "web",
      });
      return threadId;
    };
    /** A branch from main with one commit, checked out, so that a push has something to send. */
    const branch = (word: string) => {
      fs.rmSync(hooked, { force: true });
      git(dir, "switch", "-q", "-c", `feat-${word}`, "main");
      fs.writeFileSync(path.join(dir, `${word}.md`), `${word}\n`);
      git(dir, "add", `${word}.md`);
      git(dir, "commit", "-qm", word);
    };
    const effects = (word: string) => ({
      hook: fs.existsSync(hooked) ? fs.readFileSync(hooked, "utf8").trim().split("\n") : [],
      pushed: execFileSync("git", ["--git-dir", bare, "for-each-ref", "--format=%(refname:short)", `refs/heads/feat-${word}`], { encoding: "utf8" }).trim() !== "",
    });

    const pendingCards = (threadId: string) =>
      rows("runtime_requests", threadId).filter((r) => r.status === "pending" && r.kind !== "user-input");
    const cardOf = (threadId: string, requestId: string) =>
      rows("turn_items", threadId).find((i) => i.type === "approval_request" && i.requestId === requestId);

    /**
     * One turn that calls the tool. `answer` gets each card T3 raised itself and says what to do with
     * it; the CLI's own permission cards are accepted.
     */
    const turn = async (threadId: string, word: string, answer: (card: any, request: any, index: number) => Promise<void>, more: object = {}) => {
      const before = rows("runs", threadId).length;
      const input = { title: `Change ${word}`, body: "A body.", ...more };
      const args = Buffer.from(JSON.stringify(input)).toString("base64url");
      await dispatch(rpc, threadId, randomUUID(), CODEX ? `MCP[pull_request_create:${args}]` : `[[tool:mcp__t3-code__pull_request_create:${args}]]`);
      const cards: unknown[] = [];
      const answered = new Set<string>();
      for (let i = 0; i < 600; i++) {
        for (const request of pendingCards(threadId)) {
          if (answered.has(request.id)) continue;
          const card = cardOf(threadId, request.id);
          if (card === undefined) continue;
          answered.add(request.id);
          // T3's own card is the push question; a provider may also ask before it runs the tool.
          if (card.requestKind === "mcp-elicitation" && card.prompt.startsWith("Push ")) {
            cards.push({ prompt: card.prompt, appName: card.appName ?? null, pushHooks: card.pushHooks ?? null, options: (card.options ?? []).map((o: any) => o.decision) });
            await answer(card, request, cards.length - 1);
          } else {
            await command("runtime-request.respond", { threadId, requestId: request.id, decision: "accept" });
          }
        }
        const runs = rows("runs", threadId);
        if (runs.length > before && runs.every((run) => TERMINAL_RUN.has(run.status))) break;
        await sleep(100);
      }
      await sleep(300);
      const item = rows("turn_items", threadId).filter((i) => i.type === "dynamic_tool").sort((a, b) => a.ordinal - b.ordinal).at(-1);
      const output = item?.output === undefined ? null : item.output;
      return {
        cards,
        statuses: rows("turn_items", threadId).filter((i) => i.type === "approval_request" && i.requestKind === "mcp-elicitation").map((i) => i.status).slice(-cards.length || rows("turn_items", threadId).length),
        output,
        run: rows("runs", threadId).sort((a, b) => a.ordinal - b.ordinal).at(-1)?.status,
        ...effects(word),
      };
    };
    const decide = (threadId: string, decision: string) => async (_: any, request: any) => {
      await command("runtime-request.respond", { threadId, requestId: request.id, decision });
    };
    const wants = (label: string) => !only || label.includes(only);
    const scenario = async (label: string, run: () => Promise<unknown>) => {
      if (!wants(label)) return;
      try {
        seen[label] = await run();
      } catch (error: any) {
        seen[label] = { failed: String(error?.stack ?? error).slice(0, 600) };
      }
    };

    const limited = await newThread("auto-accept-edits");
    writeHook("ran");
    await scenario("approve", async () => {
      branch("approve");
      return turn(limited, "approve", decide(limited, "accept"));
    });
    await scenario("asks again after an approval", async () => {
      branch("again");
      return turn(limited, "again", decide(limited, "decline"));
    });
    await scenario("decline", async () => {
      branch("decline");
      return turn(limited, "decline", decide(limited, "decline"));
    });
    await scenario("cancel", async () => {
      branch("cancel");
      return turn(limited, "cancel", decide(limited, "cancel"));
    });
    await scenario("accept for session is not offered and not remembered", async () => {
      branch("session");
      const first = await turn(limited, "session", decide(limited, "acceptForSession"));
      branch("session-two");
      const second = await turn(limited, "session-two", decide(limited, "decline"));
      return { first, second };
    });
    await scenario("the hook changes while the person reads", async () => {
      branch("edited");
      const out = await turn(limited, "edited", async (card, request, index) => {
        if (index === 0) writeHook("edited-hook");
        await decide(limited, index < 2 ? "accept" : "decline")(card, request);
      });
      writeHook("ran");
      return out;
    });
    await scenario("the turn is stopped with the card open", async () => {
      branch("stopped");
      return turn(limited, "stopped", async () => {
        const run = rows("runs", limited).find((r) => !TERMINAL_RUN.has(r.status));
        await command("run.interrupt", { threadId: limited, runId: run.id });
      });
    });
    await scenario("full access asks nothing", async () => {
      const full = await newThread("full-access");
      branch("full");
      return turn(full, "full", decide(full, "decline"));
    });

    // Against Codex only the cards: what follows drives Claude's credential and protocol by hand.
    if (CODEX) return seen;

    // What else a new pull request takes. `writes` is what the fake GitHub was asked to change.
    for (const [label, more] of [
      ["new: labels", { labels: ["bug"] }],
      ["new: draft", { draft: true }],
      ["new: private", { private: true }],
      ["new: base and head", { base: "main", head: "feat-new-base-and-head" }],
    ] as const) {
      await scenario(label, async () => {
        const full = await newThread("full-access");
        const word = label.replace(/[^a-z]+/g, "-");
        branch(word);
        await forge.log();
        const out = await turn(full, word, decide(full, "decline"), more);
        const writes = (await forge.log()).filter((line) => /^(POST|PUT|PATCH|DELETE) (?!.*git-)|Label|Draft|Create/.test(line));
        return { ...out, writes };
      });
    }

    // ---- the thread's own credential, by hand --------------------------------------------------
    const tokenOf = () => {
      for (const file of fs.readdirSync(scratch).filter((f) => f.startsWith("claude.")).sort((a, b) => fs.statSync(path.join(scratch, b)).mtimeMs - fs.statSync(path.join(scratch, a)).mtimeMs)) {
        const found = /"Authorization":"Bearer ([^"\\]+)"/i.exec(fs.readFileSync(path.join(scratch, file), "utf8"));
        if (found) return found[1]!;
      }
      throw new Error("no session was given a credential");
    };
    const manual = await newThread("auto-accept-edits");
    for (const f of fs.readdirSync(scratch)) if (f.startsWith("claude.")) fs.rmSync(path.join(scratch, f));
    // The hand calls count only while the thread's own run is live.
    await dispatch(rpc, manual, randomUUID(), "Wait. [[slow:600:1000]]");
    let token = "";
    for (let i = 0; i < 300 && !token; i++) {
      await sleep(100);
      try {
        token = tokenOf();
      } catch {}
    }
    await sleep(500);

    const headers = (more: Record<string, string>) => ({ authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream", ...more });
    const post = (body: object, more: Record<string, string>, signal?: AbortSignal) =>
      fetch(`${server.origin}/mcp`, { method: "POST", headers: headers(more), body: JSON.stringify(body), signal });
    const bodyOf = (text: string) => {
      const data = text.split("\n").filter((l) => l.startsWith("data: ")).map((l) => JSON.parse(l.slice(6)));
      return data.length ? data.at(-1) : JSON.parse(text);
    };
    const meta = (elicitation: object | undefined) => ({
      "io.modelcontextprotocol/protocolVersion": "2026-07-28",
      "io.modelcontextprotocol/clientCapabilities": elicitation === null ? {} : { elicitation },
      "io.modelcontextprotocol/clientInfo": { name: "hand", version: "1" },
    });
    let id = 100;
    const modern = async (word: string, more: object = {}, elicitation: object | null = {}) => {
      const response = await post(
        { jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name: "pull_request_create", arguments: { title: `Change ${word}`, body: "A body." }, _meta: meta(elicitation), ...more } },
        { "mcp-protocol-version": "2026-07-28", "mcp-method": "tools/call", "mcp-name": "pull_request_create" },
      );
      const body = bodyOf(await response.text());
      return { status: response.status, result: body.result ?? body.error };
    };
    const hide = (state: string) => state.replace(/[0-9a-f]{64}/, "<digest>");
    const shown = (x: any) => {
      const result = { ...x.result };
      delete result._meta;
      if (typeof result.requestState === "string") result.requestState = hide(result.requestState);
      return { ...x, result };
    };
    const reply = (action: string) => ({ "push-hooks": { action } });

    await scenario("sessionless: an accept the person never gave", async () => {
      branch("forged");
      const asked = await modern("forged");
      const answered = await modern("forged", { inputResponses: reply("accept"), requestState: asked.result.requestState });
      const replayed = await modern("forged", { inputResponses: reply("accept"), requestState: asked.result.requestState });
      return { asked: shown(asked), answered: shown(answered), replayed: shown(replayed), ...effects("forged") };
    });
    await scenario("sessionless: a made-up state", async () => {
      branch("madeup");
      const asked = await modern("madeup");
      const digest = /^([0-9a-f]{64})/.exec(asked.result.requestState)![1]!;
      const out = [];
      for (const requestState of [`${digest} 1`, `${digest} 1 request=${randomUUID()}`, "nonsense", `${"0".repeat(64)} 1`])
        out.push(shown(await modern("madeup", { inputResponses: reply("accept"), requestState })));
      return { out, ...effects("madeup") };
    });
    await scenario("sessionless: decline, then the same state accepted", async () => {
      branch("declined");
      const asked = await modern("declined");
      const declined = await modern("declined", { inputResponses: reply("decline"), requestState: asked.result.requestState });
      const then = await modern("declined", { inputResponses: reply("accept"), requestState: asked.result.requestState });
      const cancelled = await modern("declined", { inputResponses: reply("cancel"), requestState: asked.result.requestState });
      return { declined: shown(declined), then: shown(then), cancelled: shown(cancelled), ...effects("declined") };
    });
    await scenario("sessionless: a client that cannot ask", async () => {
      branch("urlonly");
      const urlOnly = await modern("urlonly", {}, { url: {} });
      const first = effects("urlonly");
      branch("noask");
      const none = await modern("noask", {}, null as any);
      return { urlOnly: shown(urlOnly), first, none: shown(none), second: effects("noask") };
    });

    /** A 2025-06-18 session whose client answers `elicitation/create` with `answer`. */
    const stateful = async (word: string, answer: "accept" | "decline" | "silent" | "cancelled" | "closed" | "stranger") => {
      branch(word);
      const opened = await post({ jsonrpc: "2.0", id: ++id, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: { elicitation: {} }, clientInfo: { name: "hand", version: "1" } } }, {});
      await opened.text();
      const sid = opened.headers.get("mcp-session-id")!;
      const mine = { "mcp-session-id": sid, "mcp-protocol-version": "2025-06-18" };
      const abort = new AbortController();
      const callId = ++id;
      const response = await post({ jsonrpc: "2.0", id: callId, method: "tools/call", params: { name: "pull_request_create", arguments: { title: `Change ${word}`, body: "A body." } } }, mine, abort.signal);
      const messages: any[] = [];
      const reader = response.body!.getReader();
      const decoder = new TextDecoder();
      let pending = "";
      const sent: number[] = [];
      const deadline = setTimeout(() => abort.abort(), 20_000);
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          pending += decoder.decode(value, { stream: true });
          const lines = pending.split("\n");
          pending = lines.pop()!;
          for (const line of lines.map((l) => l.replace(/^data: /, "")).filter((l) => l.startsWith("{"))) {
            const message = JSON.parse(line);
            messages.push(message);
            if (message.method !== "elicitation/create") continue;
            const respond = async (to: unknown, who: Record<string, string>, action: string) => {
              const r = await post({ jsonrpc: "2.0", id: to as number, result: { action, content: {} } }, who);
              await r.text();
              sent.push(r.status);
            };
            if (answer === "accept" || answer === "decline") await respond(message.id, mine, answer);
            // An answer from another session, and one to a request that was never made, count for nothing.
            if (answer === "stranger") {
              const other = await post({ jsonrpc: "2.0", id: ++id, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } } }, {});
              await other.text();
              await respond(message.id, { "mcp-session-id": other.headers.get("mcp-session-id")!, "mcp-protocol-version": "2025-06-18" }, "accept");
              await respond(9999, mine, "accept");
              await sleep(1500);
              sent.push(effects(word).pushed ? 1 : 0);
              await respond(message.id, mine, "decline");
            }
            if (answer === "cancelled") {
              await (await post({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: callId, reason: "timed out" } }, mine)).text();
              setTimeout(() => abort.abort(), 1500);
            }
            if (answer === "closed") abort.abort();
            if (answer === "silent") setTimeout(() => abort.abort(), 4000);
          }
        }
      } catch (error: any) {
        if (error.name !== "AbortError") throw error;
      }
      clearTimeout(deadline);
      await sleep(1500);
      const strip = (m: any) => {
        const out = { ...m };
        delete out.id;
        if (out.result) delete out.result._meta;
        return out;
      };
      return { type: response.headers.get("content-type"), messages: messages.map(strip), sent, ...effects(word) };
    };
    for (const answer of ["accept", "decline", "stranger", "cancelled", "closed", "silent"] as const)
      await scenario(`session: ${answer}`, () => stateful(`s-${answer}`, answer));
  } finally {
    await server.stop();
    if (process.env.KEEP) fs.writeFileSync(`/tmp/approval-${name}.log`, server.output());
    removeRoot(server);
    forge.stop();
    api.stop();
    responses?.stop();
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  return seen;
};

const results: Record<string, unknown>[] = [];
for (const name of names) results.push(await observe(name));
let differ = 0;
for (const label of Object.keys(results[0]!)) {
  const texts = results.map((r) => settle(JSON.stringify(r[label] ?? null)));
  const same = texts.every((t) => t === texts[0]);
  if (!same) differ++;
  console.log(`\n${names.length < 2 ? "seen  " : same ? "same  " : "DIFFER"} ${label}`);
  if (same) console.log(`  ${texts[0]!.slice(0, Number(process.env.CUT ?? 900))}`);
  else texts.forEach((t, i) => console.log(`  ${names[i]!.padEnd(7)} ${t.slice(0, Number(process.env.CUT ?? 2500))}`));
}
console.log(`\n${differ} of ${Object.keys(results[0]!).length} differ`);
process.exit(differ ? 1 : 0);
