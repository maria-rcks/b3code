// The checkout's fake GitHub (scripts/metrics/core/forge.ts) with fixed times, a failing check and the
// answers of fakeExtra.ts, in its own process. Speaks as ../parity/forge.ts does; `log` prints the
// writes it saw since the last time, `set {"2": {...}}` changes what pull request 2 reads as.
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import * as readline from "node:readline";
import { fileURLToPath } from "node:url";

import { pullRequestDetail } from "../../metrics/core/fixture.ts";

const original = fs.readFileSync(fileURLToPath(new URL("../../metrics/core/forge.ts", import.meta.url)), "utf8");
const swap = (text: string, from: string, to: string) => {
  if (!text.includes(from)) throw new Error(`the fake GitHub changed: ${from}`);
  return text.replaceAll(from, to);
};
let text = swap(original, "Math.floor(now / 60_000)", "29_400_001");
text = swap(text, "DateTime.makeUnsafe(now - offsetMinutes * 60_000)", "DateTime.makeUnsafe((29_400_001 - offsetMinutes) * 60_000)");
text = swap(text, `                    {\n                      __typename: "StatusContext",`, `                    {
                      __typename: "CheckRun", name: "broken", status: "COMPLETED", conclusion: "FAILURE", startedAt: at(2), completedAt: at(1),
                      detailsUrl: \`https://\${host}/\${OWNER}/\${REPO}/actions/runs/77/job/11\`,
                      checkSuite: { workflowRun: { event: "pull_request", runNumber: 77, workflow: { id: "W_broken", name: "Broken" } } },
                    },
                    {
                      __typename: "StatusContext",`);
text = swap(text, `        default:\n          return undefined;`, `        default: {
          const extra = extraAnswer(operation, variable);
          if (extra === undefined) return undefined;
          for (const [key, value] of Object.entries(extra)) data[\`\${prefix}\${key}\`] = value;
          break;
        }`);
text = swap(text, `      if (body === undefined) {`, `      const more: any = body === undefined ? extraRest(request.method, url.pathname.slice("/api/v3/".length), url.searchParams, pullRequests, request.method === "POST" ? yield* request.json.pipe(Effect.orElseSucceed(() => undefined)) : undefined) : undefined;
      if (more !== undefined) {
        response = typeof more.text === "string" ? HttpServerResponse.text(more.text) : HttpServerResponse.jsonUnsafe(more, { status: request.method === "POST" ? 201 : 200 });
      } else if (body === undefined) {`);
text = swap(text, `import { run, ScenarioError }`, `import { extraAnswer, extraRest } from "./fakeExtra.ts";\nimport { run, ScenarioError }`);
// github.com itself, whose API lives on a host of its own, so nothing has to recognize an unknown forge.
// FAKE_HOST=bench.test keeps the checkout's enterprise host, as the parity tool uses it.
const host = process.env.FAKE_HOST ?? "github.com";
text = swap(text, `const HOST = "bench.test";`, `const HOST = ${JSON.stringify(host)};`);
// A CA and a certificate it signed: the Blood server refuses one self-signed certificate used as both.
const certificate = /  yield\* run\("openssl", \[[\s\S]*?\]\);\n/.exec(text);
if (certificate === null) throw new Error("the fake GitHub makes its certificate another way");
text = text.replace(certificate[0], `  const caFile = path.join(dir, "ca.pem");
  yield* run("bash", ["-c", \`set -e
    openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 2 -subj /CN=harness -keyout "\${dir}/ca.key" -out "\${caFile}"
    openssl req -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -subj /CN=\${HOST} -keyout "\${keyFile}" -out "\${dir}/leaf.csr"
    printf 'subjectAltName=DNS:\${HOST},DNS:api.\${HOST}\\nbasicConstraints=critical,CA:FALSE\\n' > "\${dir}/leaf.ext"
    openssl x509 -req -in "\${dir}/leaf.csr" -CA "\${caFile}" -CAkey "\${dir}/ca.key" -CAcreateserial -days 2 -extfile "\${dir}/leaf.ext" -out "\${certFile}"\`]);
`);
for (const use of ["NODE_EXTRA_CA_CERTS: certFile", "GIT_SSL_CAINFO: certFile", `"http.sslCAInfo", certFile`]) text = swap(text, use, use.replace("certFile", "caFile"));
text = swap(text, "if (request.url !== `${HOST}:443`)", "if (request.url !== `${HOST}:443` && request.url !== `api.${HOST}:443`)");
text = swap(text, `const url = new URL(request.url, "https://127.0.0.1");`, `const url = new URL(request.url, "https://127.0.0.1");
    if ((request.headers.host ?? (request.headers as any)[":authority"] ?? "").startsWith("api.")) url.pathname = url.pathname === "/graphql" ? "/api/graphql" : \`/api/v3\${url.pathname}\`;`);
if (host === "github.com") text = swap(text, `      GH_TOKEN: "",`, `      GH_TOKEN: TOKEN,`);
// A repository lookup needs the SSH address too.
text = swap(text, "        private: false,\n        default_branch: \"main\",\n", "        private: false,\n        default_branch: \"main\",\n        ssh_url: `git@${host}:${OWNER}/${REPO}.git`,\n");
text = swap(text, "  const pullRequestNode = (pr: FakePullRequest, now: number) => {", `  const pullRequestNode = (pr: FakePullRequest, now: number): any => ((globalThis as any).t3Override ?? ((_: number, node: unknown) => node))(pr.number, pullRequestBase(pr, now));
  const pullRequestBase = (pr: FakePullRequest, now: number) => {`);
/** What `set` changed: node members to replace, and `checks` as "success", "failure" or "pending". */
const changed: Record<string, Record<string, any>> = {};
(globalThis as any).t3Override = (number: number, node: any) => {
  const { checks, ...members } = changed[number] ?? {};
  const out = { ...node, ...members };
  if (checks !== undefined) {
    const rollup = out.commits.nodes[0].commit.statusCheckRollup;
    const run = rollup.contexts.nodes[0];
    out.commits = { nodes: [{ commit: { statusCheckRollup: {
      state: checks.toUpperCase(),
      contexts: { ...rollup.contexts, nodes: [{ ...run, status: checks === "pending" ? "IN_PROGRESS" : "COMPLETED", conclusion: checks === "pending" ? null : checks.toUpperCase(), completedAt: checks === "pending" ? null : run.startedAt }, ...rollup.contexts.nodes.slice(1).filter((n: any) => n.name !== "broken" && n.__typename !== "CheckRun")] },
    } } }] };
  }
  return out;
};
// Smart HTTP, so a stack rebase can fetch the layers and push them.
text = swap(text, `      response = yield* serveGit(url.pathname.slice(gitPrefix.length));`, `      const sent = request.method === "POST" ? new Uint8Array(yield* request.arrayBuffer.pipe(Effect.orDie)) : undefined;
      const spoke = yield* Effect.promise(() => (globalThis as any).t3Git(bare, url, request.method, request.headers, sent)) as any;
      response = HttpServerResponse.uint8Array(spoke.body, { status: spoke.status, headers: spoke.headers });`);
(globalThis as any).t3Git = (bare: string, url: URL, method: string, headers: Record<string, string>, sent?: Uint8Array) =>
  new Promise((resolve) => {
    const backend = spawn("git", ["http-backend"], {
      env: {
        PATH: process.env.PATH, GIT_PROJECT_ROOT: path.dirname(bare), GIT_HTTP_EXPORT_ALL: "1", REMOTE_USER: "bench",
        PATH_INFO: `/${path.basename(bare)}${url.pathname.slice(url.pathname.indexOf(".git/") + 4)}`,
        QUERY_STRING: url.search.slice(1), REQUEST_METHOD: method, CONTENT_TYPE: headers["content-type"] ?? "",
        CONTENT_LENGTH: String(sent?.length ?? 0), HTTP_CONTENT_ENCODING: headers["content-encoding"] ?? "",
        GIT_PROTOCOL: headers["git-protocol"] ?? "",
      },
    });
    const out: Buffer[] = [];
    backend.stdout.on("data", (chunk) => out.push(chunk));
    backend.stdin.end(sent);
    backend.on("close", () => {
      const all = Buffer.concat(out);
      const end = all.indexOf("\r\n\r\n");
      const given = Object.fromEntries(all.subarray(0, end).toString().split("\r\n").map((line) => [line.slice(0, line.indexOf(":")).toLowerCase(), line.slice(line.indexOf(":") + 2)]));
      const { status, ...rest } = given;
      resolve({ status: Number(status?.split(" ")[0] ?? 200), headers: rest, body: new Uint8Array(all.subarray(end + 4)) });
    });
  });
const file = fileURLToPath(new URL("./patched.ts", import.meta.url));
fs.writeFileSync(file, text);
const { serveFakeGitHub } = (await import(file)) as typeof import("../../metrics/core/forge.ts");

Effect.gen(function* () {
  const forge = yield* serveFakeGitHub({ detail: pullRequestDetail() });
  const path = yield* Path.Path;
  process.stdout.write(`${JSON.stringify({ env: forge.env, host: forge.host, dir: path.dirname(forge.env.GH_CONFIG_DIR) })}\n`);
  const lines = readline.createInterface({ input: process.stdin })[Symbol.asyncIterator]();
  let seen = 0;
  while (true) {
    const next = yield* Effect.promise(() => lines.next());
    if (next.done) return;
    if (next.value === "log") {
      const all = (forge as any).requests as Array<{ method: string; path: string; operation?: string; status: number }>;
      process.stdout.write(`${JSON.stringify(all.slice(seen).map((r) => `${r.operation ?? `${r.method} ${r.path}`} ${r.status}`))}\n`);
      seen = all.length;
      continue;
    }
    if (next.value.startsWith("oid ")) {
      const [, number, oid] = next.value.split(" ");
      (globalThis as any).t3Oids = { ...(globalThis as any).t3Oids, [number!]: oid };
      process.stdout.write("done\n");
      continue;
    }
    if (next.value.startsWith("set ")) {
      for (const [number, members] of Object.entries(JSON.parse(next.value.slice(4)) as Record<string, Record<string, unknown>>))
        changed[number] = { ...changed[number], ...members };
      process.stdout.write("done\n");
      continue;
    }
    yield* forge.setupProject(next.value);
    process.stdout.write("done\n");
  }
}).pipe(Effect.scoped, Effect.provide(NodeServices.layer), NodeRuntime.runMain);
