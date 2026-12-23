// The features behind capability flags, run to success on both servers: issue tracker accounts against
// a fake Linear and a fake Jira, and pull request stack actions against the fake GitHub of mcp-forge.
// Prints what differs, and the flags both servers advertise.
//   harness/run.sh <vm> 'T3_BLOOD=~/t3-blood node capabilities.ts [--only trackers|stack] [--verbose]'
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import * as https from "node:https";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import * as readline from "node:readline";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import { createProject } from "./lib/client.ts";
import { exchange, http as request, Rpc } from "./lib/rpc.ts";
import { git, removeRoot, start, target } from "./lib/server.ts";

const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1]! : "";
const verbose = process.argv.includes("--verbose");

// ---- Linear: one workspace, one team, one issue, answered by operation name. ----

const linearUser = { id: "u1", name: "ana", displayName: "Ana", email: "ana@example.test", avatarUrl: null };
const state = { id: "s1", name: "Todo", type: "unstarted", position: 1 };
const linearIssue = {
  id: "i1", identifier: "ENG-1", number: 1, title: "A Linear issue", url: "https://linear.app/acme/issue/ENG-1/a",
  createdAt: "2026-01-02T00:00:00.000Z", updatedAt: "2026-01-03T00:00:00.000Z", completedAt: null, canceledAt: null,
  state, team: { key: "ENG" }, creator: linearUser, botActor: null, assignee: linearUser, labels: { nodes: [{ id: "l1", name: "bug", color: "#f00" }] },
};
const lastPage = { hasNextPage: false, endCursor: null };
const comment = { id: "c1", body: "A comment.", createdAt: "2026-01-02T00:00:00.000Z", url: "https://linear.app/acme/issue/ENG-1/a#c1", user: linearUser, botActor: null, reactions: [] };
const linearData: Record<string, unknown> = {
  T3Viewer: { viewer: linearUser, organization: { urlKey: "acme" }, teams: { nodes: [{ id: "t1", key: "ENG", name: "Engineering" }] } },
  T3Issues: { issues: { nodes: [linearIssue], pageInfo: lastPage } },
  T3Issue: { issue: { ...linearIssue, description: "Broken.", team: { key: "ENG", states: { nodes: [state] } }, comments: { nodes: [comment], pageInfo: lastPage }, reactions: [], attachments: { nodes: [] }, history: { nodes: [] }, parent: null, children: { nodes: [] } } },
  T3Comments: { issue: { comments: { nodes: [comment], pageInfo: lastPage } } },
  T3CommentCreate: { commentCreate: { success: true } },
  T3IssueUpdate: { issueUpdate: { success: true } },
  T3IssueCreate: { issueCreate: { success: true, issue: { identifier: "ENG-2", url: "https://linear.app/acme/issue/ENG-2/b" } } },
  T3Team: {
    teams: { nodes: [{ id: "t1", key: "ENG", name: "Engineering", states: { nodes: [state], pageInfo: lastPage }, labels: { nodes: [], pageInfo: lastPage }, members: { nodes: [linearUser], pageInfo: lastPage }, templates: { nodes: [] } }] },
    issueLabels: { nodes: [], pageInfo: lastPage },
  },
};

// ---- Jira: one site, one project, one issue, over TLS behind a CONNECT proxy. ----

const jiraUser = { accountId: "a1", displayName: "Ana", emailAddress: "ana@example.test", accountType: "atlassian", avatarUrls: {} };
const jiraIssue = {
  id: "10001", key: "OPS-1",
  fields: {
    summary: "A Jira issue", status: { name: "To Do", statusCategory: { key: "new" } }, project: { key: "OPS", projectTypeKey: "software" },
    reporter: jiraUser, assignee: jiraUser, labels: ["bug"], created: "2026-01-02T00:00:00.000+0000", updated: "2026-01-03T00:00:00.000+0000",
    resolutiondate: null, description: { type: "doc", version: 1, content: [{ type: "paragraph", content: [{ type: "text", text: "Broken." }] }] },
  },
  transitions: [{ id: "31", name: "Done", to: { name: "Done", statusCategory: { key: "done" } } }],
  changelog: { histories: [] },
};
const jiraAnswer = (method: string, at: string): [number, unknown] => {
  if (at === "/rest/api/3/myself") return [200, jiraUser];
  if (at === "/rest/api/3/project/search") return [200, { values: [{ key: "OPS", name: "Operations" }], isLast: true, startAt: 0, maxResults: 50, total: 1 }];
  if (at === "/rest/api/3/search/jql") return [200, { issues: [jiraIssue], nextPageToken: null }];
  if (at === "/rest/api/3/issue/OPS-1") return method === "GET" ? [200, jiraIssue] : [204, null];
  if (at === "/rest/api/3/issue/OPS-1/comment") return method === "GET" ? [200, { comments: [], total: 0, startAt: 0, maxResults: 50 }] : [201, { id: "1", created: "2026-01-03T00:00:00.000+0000" }];
  if (at === "/rest/api/3/mypermissions") return [200, { permissions: { BROWSE_PROJECTS: { havePermission: true }, CREATE_ISSUES: { havePermission: true }, ADD_COMMENTS: { havePermission: true }, EDIT_ISSUES: { havePermission: true }, TRANSITION_ISSUES: { havePermission: true } } }];
  if (at === "/rest/api/3/issue/OPS-1/transitions") return method === "GET" ? [200, { transitions: jiraIssue.transitions }] : [204, null];
  return [404, { errorMessages: ["no such thing"], errors: {} }];
};

const readBody = (incoming: http.IncomingMessage) =>
  new Promise<string>((resolve) => {
    let text = "";
    incoming.on("data", (chunk) => (text += chunk));
    incoming.on("end", () => resolve(text));
  });

const listen = (server: net.Server) =>
  new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as net.AddressInfo).port)));

const startTrackers = async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t3-trackers-"));
  const openssl = (...args: string[]) => {
    const done = spawnSync("openssl", args, { cwd: dir });
    if (done.status !== 0) throw new Error(String(done.stderr));
  };
  const ec = ["-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1", "-nodes"];
  openssl("req", "-x509", ...ec, "-days", "2", "-subj", "/CN=fake root", "-addext", "keyUsage=critical,keyCertSign", "-keyout", "ca-key.pem", "-out", "ca.pem");
  fs.writeFileSync(path.join(dir, "leaf.cnf"), "subjectAltName=DNS:acme.atlassian.net\nbasicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\n");
  openssl("req", ...ec, "-subj", "/CN=acme.atlassian.net", "-keyout", "key.pem", "-out", "leaf.csr");
  openssl("x509", "-req", "-in", "leaf.csr", "-CA", "ca.pem", "-CAkey", "ca-key.pem", "-CAcreateserial", "-days", "2", "-extfile", "leaf.cnf", "-out", "cert.pem");

  const seen: string[] = [];
  const linear = http.createServer(async (incoming, response) => {
    const body = JSON.parse((await readBody(incoming)) || "{}");
    const operation = body.operationName ?? /(?:query|mutation)\s+(\w+)/.exec(body.query ?? "")?.[1] ?? "";
    const token = String(incoming.headers.authorization ?? "");
    seen.push(`linear ${operation} ${token} ${JSON.stringify(body.variables ?? {})}`);
    const ok = token.startsWith("lin_good");
    const data = linearData[operation];
    response.writeHead(ok ? (data === undefined ? 400 : 200) : 401, { "content-type": "application/json" });
    response.end(JSON.stringify(!ok ? { errors: [{ message: "Authentication required", extensions: { code: "AUTHENTICATION_ERROR" } }] } : data === undefined ? { errors: [{ message: `unknown ${operation}` }] } : { data }));
  });
  const jira = https.createServer({ key: fs.readFileSync(path.join(dir, "key.pem")), cert: fs.readFileSync(path.join(dir, "cert.pem")) }, async (incoming, response) => {
    const text = await readBody(incoming);
    const url = new URL(incoming.url!, "https://acme.atlassian.net");
    const given = String(incoming.headers.authorization ?? "");
    const ok = given === `Basic ${Buffer.from("ana@example.test:jira_good").toString("base64")}`;
    seen.push(`jira ${incoming.method} ${url.pathname}${url.search} ${ok ? "signed-in" : "refused"} ${text}`);
    const [status, body] = ok ? jiraAnswer(incoming.method!, url.pathname) : [401, { errorMessages: ["Unauthorized"], errors: {} }];
    response.writeHead(status, { "content-type": "application/json" });
    response.end(body === null ? "" : JSON.stringify(body));
  });
  const linearPort = await listen(linear);
  const jiraPort = await listen(jira);
  const proxy = http.createServer();
  proxy.on("connect", (incoming, socket, head) => {
    if (incoming.url !== "acme.atlassian.net:443") return void socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    const upstream = net.connect(jiraPort, "127.0.0.1", () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    upstream.on("error", () => socket.destroy());
    socket.on("error", () => upstream.destroy());
  });
  const proxyPort = await listen(proxy);
  return {
    seen,
    env: {
      T3CODE_LINEAR_API_URL: `http://127.0.0.1:${linearPort}/graphql`,
      HTTPS_PROXY: `http://127.0.0.1:${proxyPort}`,
      NO_PROXY: "127.0.0.1,localhost",
      NODE_USE_ENV_PROXY: "1",
      NODE_EXTRA_CA_CERTS: path.join(dir, "ca.pem"),
    },
    stop: () => {
      for (const server of [linear, jira, proxy]) {
        server.closeAllConnections();
        server.close();
      }
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
};

// ---- A client. ----

const settle = (value: unknown, root: string) =>
  JSON.parse(
    JSON.stringify(value ?? null)
      .replaceAll(root, "<root>")
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<uuid>")
      .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z/g, "<time>")
      .replace(/127\.0\.0\.1:\d+/g, "<origin>")
      .replace(/"traceId":"\w+",?/g, ""),
  );

type Step = [label: string, answer: unknown];
type Say = (label: string, method: string, payload: object) => Promise<any>;

const client = async (name: string, env: Record<string, string>, body: (say: Say, rpc: Rpc, project: string, steps: Step[]) => Promise<void>) => {
  const server = await start(target(name), 9, { env, settings: { enableProviderUpdateChecks: false } });
  const steps: Step[] = [];
  try {
    const rpc = await Rpc.connect(server.origin, await exchange(server.origin, server.credential));
    const say: Say = async (label, method, payload) => {
      try {
        const value = await rpc.call(method, payload);
        steps.push([label, { ok: settle(value, server.root) }]);
        return value;
      } catch (error: any) {
        const cause = error.exit?.cause?.[0];
        const said = cause?.error ?? { defect: String(cause?.defect ?? error.message).slice(0, 200) };
        delete said.cause;
        steps.push([label, { error: settle(said, server.root) }]);
        return undefined;
      }
    };
    const environment = (await request(server.origin, "GET", "/.well-known/t3/environment")).body;
    await body(say, rpc, server.project, steps);
    rpc.close();
    return { steps, capabilities: environment.capabilities as Record<string, unknown> };
  } finally {
    await server.stop();
    removeRoot(server);
  }
};

const trackers = async (name: string) => {
  const fake = await startTrackers();
  try {
    return await client(name, fake.env, async (say, rpc, project, steps) => {
      const projectId = await createProject(rpc, project);
      const linear = { tracker: "linear" };
      const jiraFields = { site: "acme.atlassian.net", email: "ana@example.test" };
      await say("list", "issueTrackers.list", {});
      await say("linear refused key", "issueTrackers.connect", { ...linear, token: "lin_bad" });
      await say("linear connect", "issueTrackers.connect", { ...linear, token: "lin_good_1" });
      await say("linear list", "issueTrackers.list", {});
      await say("linear second account", "issueTrackers.connect", { ...linear, token: "lin_good_2", addAccount: true });
      await say("linear same credential again", "issueTrackers.connect", { ...linear, token: "lin_good_1", addAccount: true });
      await say("linear bind", "issueTrackers.bindProject", { projectId, binding: { tracker: "linear", scope: "ENG" } });
      const listed = await say("linear issues", "issues.list", { state: "open", projectId });
      const row = listed?.entries?.[0] ?? {};
      const at = { projectId, tracker: "linear", host: row.host ?? "linear.app", scope: row.scope ?? "acme/ENG" };
      await say("linear detail", "issues.detail", { ...at, key: "ENG-1" });
      await say("linear comment", "issues.comment", { ...at, key: "ENG-1", body: "hello" });
      await say("linear create", "issues.create", { ...at, title: "New", body: "b", labels: [], assignees: [] });
      await say("linear unbind", "issueTrackers.bindProject", { projectId, binding: null });
      await say("linear disconnect", "issueTrackers.connect", { ...linear, token: null });
      await say("jira without its fields", "issueTrackers.connect", { tracker: "jira", token: "jira_good" });
      await say("jira refused token", "issueTrackers.connect", { tracker: "jira", token: "jira_bad", fields: jiraFields });
      await say("jira connect", "issueTrackers.connect", { tracker: "jira", token: "jira_good", fields: jiraFields });
      await say("jira list", "issueTrackers.list", {});
      await say("jira bind", "issueTrackers.bindProject", { projectId, binding: { tracker: "jira", scope: "OPS" } });
      const found = await say("jira issues", "issues.list", { state: "open", projectId });
      const first = found?.entries?.[0] ?? {};
      const jiraAt = { projectId, tracker: "jira", host: first.host ?? "atlassian.net", scope: first.scope ?? "OPS" };
      await say("jira detail", "issues.detail", { ...jiraAt, key: "OPS-1" });
      await say("jira comment", "issues.comment", { ...jiraAt, key: "OPS-1", body: "hello" });
      await say("jira disconnect", "issueTrackers.connect", { tracker: "jira", token: null });
      await say("list at the end", "issueTrackers.list", {});
      steps.push(["what the trackers were asked", fake.seen.map((line) => settle(line, "<none>")).sort()]);
    });
  } finally {
    fake.stop();
  }
};

// ---- Stack actions, against the fake GitHub where pull requests 4 and 5 are a stack. ----

const startForge = async () => {
  const child = spawn(process.execPath, [fileURLToPath(new URL("./mcp-forge/forge.ts", import.meta.url))], {
    stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, FAKE_HOST: "bench.test" },
  });
  const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => {
    const line = await lines.next();
    if (line.done) throw new Error("the fake GitHub exited");
    return line.value;
  };
  const info = JSON.parse(await next()) as { env: Record<string, string>; host: string; dir: string };
  const ask = async (line: string) => {
    child.stdin.write(`${line}\n`);
    return next();
  };
  return { ...info, setup: ask, log: async () => JSON.parse(await ask("log")) as string[], stop: () => child.kill("SIGKILL") };
};

const stack = async (name: string) => {
  const forge = await startForge();
  try {
    return await client(name, forge.env, async (say, rpc, project, steps) => {
      await forge.setup(project);
      const projectId = await createProject(rpc, project);
      await say("list", "pullRequests.list", { state: "open", projectId }).then(() => steps.pop());
      const ref = { projectId, host: forge.host, repository: "bench/project", number: 5 };
      const found = await say("stack", "pullRequests.stack", ref);
      const layers: any[] = found?.layers ?? found?.stack?.layers ?? [];
      const stackNumber = found?.number ?? found?.stack?.number ?? 4;
      const heads = layers.filter((layer) => layer.state !== "merged").map((layer) => ({ number: layer.number, headSha: layer.headSha }));
      await forge.log();
      const act = async (label: string, more: object) => {
        await say(label, "pullRequests.runAction", { ...ref, stackNumber, expectedStackHeads: heads, ...more });
        // Reads run at once and in any order; what each action wrote is what must match.
        const writes = (await forge.log()).filter((line) => /^(PUT|POST|PATCH|DELETE) |^(Merge|Enable|Disable|Update)/.test(line) && !line.startsWith("POST /api/graphql"));
        steps.push([`${label}: writes`, writes]);
      };
      await act("moved head", { action: "merge", expectedStackHeads: [{ number: 4, headSha: "abcdef1" }, { number: 5, headSha: "abcdef2" }] });
      await act("another stack", { action: "merge", stackNumber: 9 });
      await act("merge", { action: "merge", mergeMethod: "squash" });
      await act("enable auto-merge", { action: "enable-auto-merge", mergeMethod: "merge" });
      await act("disable auto-merge", { action: "disable-auto-merge" });
      // A rebase needs the layers as real branches: 4 on main, 5 on 4, and main moved past both.
      const bare = path.join(forge.dir, "project.git");
      const work = path.join(forge.dir, "layers");
      git(forge.dir, "clone", "-q", bare, work);
      const commit = (file: string) => {
        fs.writeFileSync(path.join(work, file), `${file}\n`);
        git(work, "add", file);
        git(work, "commit", "-qm", file);
        return git(work, "rev-parse", "HEAD").trim();
      };
      git(work, "switch", "-q", "-C", "bench/other-4", "origin/main");
      const four = commit("four.txt");
      git(work, "switch", "-q", "-c", "bench/other-5");
      const five = commit("five.txt");
      git(work, "switch", "-q", "-C", "main", "origin/main");
      commit("moved.txt");
      git(work, "push", "-q", "-f", "origin", "main", "bench/other-4", "bench/other-5");
      await forge.setup(`oid 4 ${four}`);
      await forge.setup(`oid 5 ${five}`);
      await act("update branches", { action: "update-branch", updateMethod: "rebase", expectedStackHeads: [{ number: 4, headSha: four }, { number: 5, headSha: five }] });
      const log = (ref: string) => git(forge.dir, "--git-dir", bare, "log", "--format=%s", ref).trim().split("\n").slice(0, 3);
      steps.push(["the rebased layers", { four: log("bench/other-4"), five: log("bench/other-5") }]);
    });
  } finally {
    forge.stop();
  }
};

// ---- Both servers, side by side. ----

let differing = 0;
let total = 0;
let flags: [Record<string, unknown>, Record<string, unknown>] | undefined;
for (const [group, run] of [["trackers", trackers], ["stack", stack]] as const) {
  if (only && only !== group) continue;
  const ts = await run("ts-src");
  const blood = await run("blood");
  flags = [ts.capabilities, blood.capabilities];
  console.log(`\n== ${group}`);
  for (let i = 0; i < Math.max(ts.steps.length, blood.steps.length); i++) {
    total++;
    const same = isDeepStrictEqual(ts.steps[i], blood.steps[i]);
    if (!same) differing++;
    const label = ts.steps[i]?.[0] ?? blood.steps[i]?.[0];
    console.log(`${same ? "same  " : "DIFFER"} ${label}${!same || verbose ? `\n  ts    ${JSON.stringify(ts.steps[i]?.[1])?.slice(0, 1500)}\n  blood ${JSON.stringify(blood.steps[i]?.[1])?.slice(0, 1500)}` : ` ${JSON.stringify(ts.steps[i]?.[1])?.slice(0, 110)}`}`);
  }
}
if (flags) {
  const [ts, blood] = flags;
  const keys = [...new Set([...Object.keys(ts), ...Object.keys(blood)])].sort();
  console.log("\n== capabilities that differ");
  for (const key of keys) if (!isDeepStrictEqual(ts[key], blood[key])) console.log(`${key}: ts=${JSON.stringify(ts[key])} blood=${JSON.stringify(blood[key])}`);
}
console.log(`\n${total - differing} of ${total} steps the same, ${differing} differ`);
process.exit(0);
