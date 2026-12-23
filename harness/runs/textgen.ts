// Text generation through a running server and the real claude CLI: a thread title, the branch of a
// worktree thread, a commit message and a pull request's text. Both servers must send the model the
// same requests and use its answers the same way. Around the pull request: the status badge, the link
// to the asking thread, the refresh after the push and the setup script of a pull request thread.
//   node runs/textgen.ts [servers...]   default: ts-src blood
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";

import { createProject, launchThread, reportActivity, session, watchThread } from "../lib/client.ts";
import { sleep } from "../lib/clock.ts";
import { git, removeRoot, start, target } from "../lib/server.ts";
import { startForge } from "../parity/forgeClient.ts";

const answers: Record<string, unknown> = {
  title: "Sign-in page",
  needsRefinement: false,
  branch: "add-sign-in-page",
  subject: "add the sign-in page.",
  body: "A generated body.",
  stops: [{ title: "The change", summary: "What it does.", attention: null, excerpts: [], files: [{ path: "src/module0.ts" }], notes: [], questions: [] }],
  transcription: "Add a sign-in page.",
};

/** A Messages API that fills in whatever structured output is asked for and keeps those requests. */
const fakeApi = async () => {
  const asked: any[] = [];
  /** What the agent's tool calls were answered with. */
  const answered: string[] = [];
  const server = http.createServer((request, response) => {
    let raw = "";
    request.on("data", (chunk) => (raw += chunk));
    request.on("end", () => {
      const json = (body: unknown) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(body));
      };
      if (!request.url!.startsWith("/v1/messages") || request.url!.includes("count_tokens")) return json({ input_tokens: 10, data: [] });
      const body = JSON.parse(raw);
      const tool = body.tools?.find((t: any) => t.name === "StructuredOutput");
      const last = body.messages.at(-1).content;
      const done = Array.isArray(last) && last.some((b: any) => b.type === "tool_result");
      if (tool && !done) asked.push(body);
      // An agent's turn calls the tool its prompt names, as `[[tool:NAME:base64url input]]`.
      const spoke = body.messages.map((m: any) => m.role).lastIndexOf("assistant");
      const named = !tool && !done ? /\[\[tool:([\w-]+):([\w-]+)\]\]/.exec(JSON.stringify(body.messages.slice(spoke + 1))) : null;
      if (done && !tool) {
        for (const block of last) if (block.type === "tool_result") answered.push(JSON.stringify(block.content));
      }
      const wanted = named !== null || (tool && !done);
      const input = named
        ? JSON.parse(Buffer.from(named[2]!, "base64url").toString())
        : Object.fromEntries(Object.keys(tool?.input_schema.properties ?? {}).map((k) => [k, answers[k] ?? k]));
      const usage = { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
      const block = wanted ? { type: "tool_use", id: `toolu_${asked.length}_${answered.length}`, name: named ? named[1] : "StructuredOutput", input: {} } : { type: "text", text: "" };
      const delta = wanted ? { type: "input_json_delta", partial_json: JSON.stringify(input) } : { type: "text_delta", text: "Done." };
      const stop = wanted ? "tool_use" : "end_turn";
      const message = { id: "msg_1", type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, stop_sequence: null, usage };
      if (!body.stream) return json({ ...message, stop_reason: stop, content: [wanted ? { ...block, input } : { type: "text", text: "Done." }] });
      response.writeHead(200, { "content-type": "text/event-stream" });
      const send = (type: string, data: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      send("message_start", { message });
      send("content_block_start", { index: 0, content_block: block });
      send("content_block_delta", { index: 0, delta });
      send("content_block_stop", { index: 0 });
      send("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage });
      send("message_stop", {});
      response.end();
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return { port: (server.address() as { port: number }).port, asked, answered, stop: () => server.close() };
};

const until = async <A>(what: string, look: () => A | undefined | Promise<A | undefined>, ms = 60_000): Promise<A> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const found = await look();
    if (found !== undefined) return found;
    await sleep(100);
  }
  throw new Error(`never happened: ${what}`);
};

const record = async (name: string) => {
  const api = await fakeApi();
  // github.com, so the new pull request's URL names a repository a thread can be linked to.
  const forge = await startForge("github.com");
  // Antigravity runs the stand-in `agy` of $AGY and the ACP agent is the scripted one.
  const agent = path.join(import.meta.dirname, "../acp/agent.mjs");
  fs.chmodSync(agent, 0o755);
  const titled: Record<string, { driver: string; model: string; environment: object[]; config: object }> = {
    acpRegistry: { driver: "acpRegistry", model: "default", environment: [], config: { source: "local", commandPath: agent } },
    ...(process.env.AGY
      ? { antigravity: { driver: "antigravity", model: "antigravity-default", environment: [{ name: "AGY_LOG", value: `/tmp/agy-${randomUUID()}.log`, sensitive: false }], config: { authMethod: "gemini-api-key", apiKey: "test-key", binaryPath: process.env.AGY } } }
      : {}),
  };
  const providerInstances = Object.fromEntries(Object.entries(titled).map(([id, t]) => [id, { driver: t.driver, enabled: true, environment: t.environment, config: t.config }]));
  const server = await start(target(name), api.port, {
    env: forge.env,
    settings: { textGenerationModelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" }, reviewGuidesEnabled: true, providerInstances },
  });
  const outcome: Record<string, unknown> = {};
  try {
    const { rpc, token } = await session(server);
    await reportActivity(rpc, server.project);
    const projectId = await createProject(rpc, server.project);
    const threadOf = async (threadId: string) => {
      const items = await new Promise<any>((resolve) => {
        void rpc.subscribe("orchestration.subscribeThread", { threadId }, () => true, (item: any) => {
          if (item.kind === "snapshot") resolve(item.snapshot?.projection ?? item.projection);
        }).then((s: any) => s.interrupt?.());
      });
      return items.thread;
    };

    const first = await launchThread(rpc, projectId, "Please add a sign-in page", { type: "worktree", baseRef: "main" });
    const watch = await watchThread(rpc, first.threadId);
    await watch.runDone(first.messageId, 60_000);
    watch.interrupt();
    outcome.launchedBranch = await until("a generated branch", async () => {
      const branch = (await threadOf(first.threadId)).branch;
      return branch?.includes("sign-in") ? branch : undefined;
    });

    const threadId = randomUUID();
    await rpc.call("orchestration.dispatchCommand", {
      type: "thread.create", commandId: randomUUID(), threadId, projectId, title: "New thread",
      modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" },
      runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null, createdBy: "user", creationSource: "web",
    });
    await rpc.call("orchestration.dispatchCommand", {
      type: "message.dispatch", commandId: randomUUID(), threadId, messageId: randomUUID(), text: "Please add a sign-in page", titleSeed: "Please add a sign-in page",
      attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" },
    });
    outcome.title = await until("a generated title", async () => {
      const title = (await threadOf(threadId)).title;
      return title === answers.title ? title : undefined;
    });

    const dir = path.join(server.root, "forge-project");
    fs.mkdirSync(dir);
    git(dir, "-c", "init.defaultRefFormat=files", "init", "-q", "-b", "main");
    fs.writeFileSync(path.join(dir, "README.md"), "# bench\n");
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "init");
    await forge.setup(dir);
    git(dir, "config", "user.name", "bench");
    git(dir, "config", "user.email", "bench@t3.codes");
    // The fake serves no pushes: they land in a bare repository while the remote keeps its URL.
    const pushed = path.join(server.root, "pushed.git");
    git(server.root, "init", "-q", "--bare", "-b", "main", pushed);
    git(dir, "config", "remote.origin.pushurl", pushed);
    const forgeProjectId = await createProject(rpc, dir);
    await rpc.call("projects.mutate", {
      type: "project.update", commandId: randomUUID(), projectId: forgeProjectId,
      scripts: [{ id: "setup", name: "setup", command: `pwd > ${server.root}/setup-ran`, icon: "play", runOnWorktreeCreate: true }],
    });
    let refreshes = 0;
    // Nothing is sent until there is a revision, so this must not wait for a first item.
    const refreshing = rpc.request("pullRequests.subscribeRefreshes", {}, () => refreshes++);
    git(dir, "checkout", "-qb", "sign-in");
    fs.writeFileSync(path.join(dir, "sign-in.txt"), "sign in\n");
    const stacked = async (action: string, commitMessage?: string) => {
      const items: any[] = [];
      await rpc.request("git.runStackedAction", { actionId: randomUUID(), cwd: dir, action, threadId: asking, ...(commitMessage ? { commitMessage } : {}) }, (item: any) => items.push(item)).done;
      return items.at(-1);
    };
    const asking = randomUUID();
    await rpc.call("orchestration.dispatchCommand", {
      type: "thread.create", commandId: randomUUID(), threadId: asking, projectId: forgeProjectId, title: "asks for the pull request",
      modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" },
      runtimeMode: "full-access", interactionMode: "default", branch: "sign-in", worktreePath: null, createdBy: "user", creationSource: "web",
    });
    await sleep(1000);
    const before = refreshes;
    const finished = await stacked("commit_push_pr");
    outcome.finished = finished?.kind === "action_failed" ? finished.message : finished?.kind;
    outcome.commit = git(dir, "log", "-1", "--format=%s%n%b").trim();
    outcome.pr = finished?.result?.pr && { status: finished.result.pr.status, title: finished.result.pr.title };
    // The fake does not list a pull request just made, so the link is proved on the open one.
    git(dir, "checkout", "-q", "bench/feature");
    fs.writeFileSync(path.join(dir, "more.txt"), "more\n");
    const again = await stacked("commit_push_pr", "add more");
    outcome.existing = again?.result?.pr && `${again.result.pr.status} #${again.result.pr.number}`;
    outcome.linked = await until("the new pull request linked to the thread", async () => {
      const links = (await threadOf(asking)).pullRequests ?? [];
      return links.length > 0 ? links.map((l: any) => `${l.repository}#${l.number} ${l.source}`) : undefined;
    }, 20_000).catch((e) => e.message);
    outcome.refreshedAfterPush = await until("a pull request refresh", () => (refreshes > before ? true : undefined), 20_000).catch(() => false);
    refreshing.interrupt();
    const status = await rpc.call("vcs.refreshStatus", { cwd: dir });
    outcome.badge = status.pr && `#${status.pr.number} ${status.pr.state} ${status.pr.headRef}`;
    const ref = { projectId: forgeProjectId, host: "github.com", repository: "bench/project", number: 1 };
    const guide = await rpc.call("pullRequests.generateReviewGuide", ref).then(
      () => until("the review guide", async () => {
        const at = await rpc.call("pullRequests.reviewGuide", ref);
        return at.guide || (at.run && at.run._tag !== "Running") ? at : undefined;
      }, 60_000),
    ).catch((e: Error) => ({ error: e.message.slice(0, 300) }));
    outcome.reviewGuide = JSON.parse(JSON.stringify(guide, (key, value) => (/At$|Sha$|^id$|Id$/.test(key) ? undefined : value)));
    const cleaned = await fetch(`${server.origin}/api/voice/post-process`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        transcript: "um add a sign in page",
        draft: { text: "", selection: { start: 0, end: 0 } },
        options: { speechPostProcessingPrompt: { mode: "default", customInstructions: "" }, speechCorrectionWord: "", speechCustomWords: [] },
      }),
    });
    outcome.cleanup = `${cleaned.status} ${(await cleaned.text()).replace(/"traceId":"[^"]*"/, "").slice(0, 300)}`;
    // The agent's own tool: a draft with a label on a branch nothing pushed yet, then a private one,
    // which GitHub does not have.
    const create = async (input: object) => {
      const marker = `[[tool:mcp__t3-code__pull_request_create:${Buffer.from(JSON.stringify(input)).toString("base64url")}]]`;
      const before = api.answered.length;
      const turn = await launchThread(rpc, forgeProjectId, `Open the pull request. ${marker}`);
      const watching = await watchThread(rpc, turn.threadId);
      await watching.runDone(turn.messageId, 60_000);
      watching.interrupt();
      return api.answered.slice(before).join(" ").replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "<uuid>").slice(0, 600);
    };
    git(dir, "checkout", "-q", "-b", "from-agent", "main");
    fs.writeFileSync(path.join(dir, "agent.txt"), "agent\n");
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "agent work");
    outcome.agentDraft = await create({ title: "From the agent", body: "A body.", draft: true, labels: ["bug"] });
    outcome.agentPrivate = await create({ title: "Private", body: "A body.", private: true });
    git(dir, "checkout", "-q", "main");
    const prepared = await rpc.call("git.preparePullRequestThread", { cwd: dir, reference: "1", mode: "worktree", threadId: asking }).catch((e: Error) => e);
    outcome.prepared = prepared instanceof Error ? prepared.message.replaceAll(server.root, "<root>").slice(0, 300) : { branch: prepared.branch, worktree: Boolean(prepared.worktreePath) };
    outcome.setupScript = await until("the setup script's file", () => (fs.existsSync(path.join(server.root, "setup-ran")) ? fs.readFileSync(path.join(server.root, "setup-ran"), "utf8").trim().replace(server.root, "<root>").replace(/-[0-9a-f]{16}$/, "-<id>") || undefined : undefined), 20_000).catch(() => "did not run");
    for (const [instanceId, t] of Object.entries(titled)) {
      await rpc.call("server.updateSettings", { patch: { textGenerationModelSelection: { instanceId, model: t.model } } });
      const id = randomUUID();
      await rpc.call("orchestration.dispatchCommand", {
        type: "thread.create", commandId: randomUUID(), threadId: id, projectId, title: "New thread",
        modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" },
        runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null, createdBy: "user", creationSource: "web",
      });
      await rpc.call("orchestration.dispatchCommand", {
        type: "message.dispatch", commandId: randomUUID(), threadId: id, messageId: randomUUID(), text: "Please add a sign-in page", titleSeed: "Please add a sign-in page",
        attachments: [], createdBy: "user", creationSource: "web", dispatchMode: { type: "start_immediately" },
      });
      outcome[`title by ${instanceId}`] = await until(`a title from ${instanceId}`, async () => {
        const thread = await threadOf(id);
        return thread.titleRegeneration ? undefined : thread.title;
      }, 40_000).catch((e) => e.message);
    }
  } catch (error) {
    outcome.error = String((error as Error).message ?? error).slice(0, 600);
    console.error(server.output().slice(-2000));
  } finally {
    await server.stop();
    removeRoot(server);
    forge.stop();
    api.stop();
  }
  // Ids, temporary folders, commit ids and the CLI's own hashes differ by run.
  const requests = api.asked.map((body) =>
    JSON.stringify({ ...body, metadata: undefined })
      .replaceAll(server.root, "<root>")
      .replace(/t3h-[A-Za-z0-9]{6}/g, "<root>")
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<uuid>")
      .replace(/\bcch=[0-9a-f]+/g, "cch=<hash>")
      .replace(/cc_version=[^;]+/g, "cc_version=<v>")
      .replace(/(t3-voice-cleanup|review-guide)-(<hex>|[A-Za-z0-9]+)/g, "$1-<id>")
      .replace(/(\\n|\b)[0-9a-f]{7,64}\b/g, "$1<hex>"),
  );
  return { outcome, requests: requests.sort() };
};

const [reference = "ts-src", candidate = "blood"] = process.argv.slice(2);
const [a, b] = await Promise.all([record(reference), record(candidate)]);
let differ = 0;
for (const key of new Set([...Object.keys(a.outcome), ...Object.keys(b.outcome)])) {
  const [x, y] = [JSON.stringify(a.outcome[key]), JSON.stringify(b.outcome[key])];
  if (x !== y) differ++;
  console.log(`${x === y ? "same  " : "DIFFER"} ${key}: ${x}${x === y ? "" : ` | ${y}`}`);
}
for (let i = 0; i < Math.max(a.requests.length, b.requests.length); i++) {
  const [x = "", y = ""] = [a.requests[i], b.requests[i]];
  const what = /You [^.\\]{0,60}/.exec(x || y)?.[0] ?? "request";
  if (x === y) {
    console.log(`same   request ${i + 1} (${x.length} bytes): ${what}`);
    continue;
  }
  differ++;
  let at = 0;
  while (x[at] === y[at]) at++;
  console.log(`DIFFER request ${i + 1} at ${at}\n  ${reference}: ${x.slice(Math.max(0, at - 100), at + 200)}\n  ${candidate}: ${y.slice(Math.max(0, at - 100), at + 200)}`);
}
console.log(JSON.stringify({ requests: [a.requests.length, b.requests.length], differ }));
process.exit(differ ? 1 : 0);
