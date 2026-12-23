// What the checkout's fake GitHub does not answer: writes, issues, reviews, logs and re-runs. GraphQL
// answers are filled in from the result shapes in pkg/forge_github/queries.blood (its grammar is in
// shape.blood), with fixed values by member name, so both servers read the same thing every time.
import * as fs from "node:fs";
import * as path from "node:path";
import * as os from "node:os";

const REPO = process.env.BLOOD_REPO ?? path.join(os.homedir(), "w/mcp-forge");
const beside = new URL("./queries.blood", import.meta.url);
const source = fs.readFileSync(fs.existsSync(beside) ? beside : path.join(REPO, "pkg/forge_github/queries.blood"), "utf8");
const shapes = new Map(
  [...source.matchAll(/name: "(\w+)",[\s\S]*?shape: r#"([\s\S]*?)"#/g)].map((m) => [m[1]!, m[2]!]),
);

const URL_OF = `https://${process.env.FAKE_HOST ?? "github.com"}/bench/project`;
const TEXT: Record<string, string> = {
  login: "octo", name: "Octo", body: "A remark.", title: "A bench issue", state: "OPEN", url: `${URL_OF}/issues/7`,
  createdAt: "2026-01-02T00:00:00Z", updatedAt: "2026-01-03T00:00:00Z", committedDate: "2026-01-02T00:00:00Z",
  submittedAt: "2026-01-02T00:00:00Z", publishedAt: "2026-01-02T00:00:00Z", nameWithOwner: "bench/project",
  headRefName: "bench/feature", baseRefName: "main", color: "ff0000", path: "src/module0.ts", viewerPermission: "ADMIN",
  mergeStateStatus: "CLEAN", slug: "team", combinedSlug: "bench/team", avatarUrl: "", content: "HEART", stateReason: "COMPLETED",
  diffHunk: "@@ -1 +1 @@\n-a\n+b", description: "Something is broken", minimizedReason: "",
};
const NUMBER: Record<string, number> = { number: 7, databaseId: 9, line: 1, originalLine: 1, behindBy: 0, totalCount: 1 };
const FALSE = new Set(["hasNextPage", "hasPreviousPage", "isMergeQueueEnabled", "isMinimized", "isDraft", "isResolved", "isOutdated", "viewerDidAuthor"]);
const NULL = new Set(["endCursor", "startCursor", "mergedAt", "closedAt", "autoMergeRequest", "lastEditedAt", "stack", "parent", "replyTo"]);

/** Reads one shape at `at.i` and answers a value of it; `key` and `parent` pick the values. */
const fill = (s: string, at: { i: number }, key: string, parent: string): unknown => {
  const c = s[at.i++]!;
  switch (c) {
    case "s":
      if (key === "id") return /pullRequest/i.test(parent) ? "PR_bench_1" : `ID_${parent || "node"}`;
      if (key === "headRefOid" || key === "oid") return "0".repeat(40);
      return TEXT[key] ?? key;
    case "i":
    case "n":
      if (key === "number" && /pullRequest/i.test(parent)) return 1;
      return NUMBER[key] ?? 1;
    case "b": return !FALSE.has(key);
    case "z": return null;
    case "*": return null;
    case "?": {
      const value = fill(s, at, key, parent);
      return NULL.has(key) ? null : value;
    }
    case "[": return [fill(s, at, key, parent)];
    case "{": {
      const out: Record<string, unknown> = {};
      while (s[at.i] !== "}") {
        const end = s.indexOf(":", at.i);
        const name = s.slice(at.i, end).replace(/~$/, "");
        at.i = end + 1;
        out[name] = fill(s, at, name, name === "id" || name === "number" ? (key === "nodes" || key === "" ? parent : key) : key === "nodes" ? parent : key);
        if (s[at.i] === ",") at.i++;
      }
      at.i++;
      return out;
    }
    case "(": {
      const first = fill(s, at, key, parent);
      while (s[at.i] === "|") {
        at.i++;
        fill(s, at, key, parent);
      }
      at.i++;
      return first;
    }
    case '"': {
      const end = s.indexOf('"', at.i);
      const words = s.slice(at.i, end).split(",");
      at.i = end + 1;
      return words.includes(TEXT[key] ?? "") ? TEXT[key] : words[0];
    }
    default: throw new Error(`shape ${s.slice(at.i - 1, at.i + 20)}`);
  }
};

/** The `data` of an operation the fake does not know, without slice prefixes. */
export const extraAnswer = (operation: string, variable: (name: string) => unknown): Record<string, any> | undefined => {
  const shape = shapes.get(operation);
  if (shape === undefined) return undefined;
  const data = fill(shape, { i: 0 }, "", "") as Record<string, any>;
  // One subject that is another pull request's, for refusals.
  if (operation === "PullRequestSubject" && variable("subjectId") === "PRRT_other") data.repository.pullRequest.id = "PR_bench_2";
  const issue = data.repository?.issue;
  if (issue && variable("number") === 404) data.repository.issue = null;
  return data;
};

const checkRun = { id: 11, name: "broken", status: "completed", conclusion: "failure", html_url: `${URL_OF}/actions/runs/77/job/11`, details_url: `${URL_OF}/actions/runs/77/job/11` };

/** REST: a body, a text, or nothing for a 404. */
export const extraRest = (method: string, at: string, search: URLSearchParams, pulls: Array<{ number: number; head: string; oid: string }>, sent?: any): unknown => {
  const root = "repos/bench/project";
  const host = process.env.FAKE_HOST ?? "github.com";
  if (method === "POST" && at === "user/repos") return { id: 2, full_name: "bench/new", html_url: `https://${host}/bench/new`, ssh_url: `git@${host}:bench/new.git`, clone_url: `https://${host}/bench/new.git`, default_branch: "main" };
  if (!at.startsWith(root)) return undefined;
  const rest = at.slice(root.length + 1);
  if (rest === "actions/jobs/11/logs") return { text: Array.from({ length: 300 }, (_, i) => `2026-01-01T00:00:00.0000000Z line ${i + 1}`).join("\n") };
  if (rest === "actions/jobs/11") return checkRun;
  if (/^actions\/runs\/77\/jobs/.test(rest)) return { total_count: 1, jobs: [checkRun] };
  if (/^actions\/runs\/77$/.test(rest)) return { id: 77, status: "completed", conclusion: "failure" };
  // 4 and 5 are a stack.
  const layer = (n: number) => { const pr = pulls.find((p) => p.number === n)!; return { number: n, title: `Layer ${n}`, draft: false, state: "open", merged_at: null, head: { ref: pr.head, sha: (globalThis as any).t3Oids?.[n] ?? pr.oid } }; };
  const stack = () => ({ id: 5, number: 4, html_url: `${URL_OF}/stacks/4`, url: `${URL_OF}/stacks/4`, base: { ref: "main" }, pull_requests: [layer(4), layer(5)] });
  if (rest === "stacks") return ["4", "5"].includes(search.get("pull_request") ?? "") ? [stack()] : [];
  if (rest === "stacks/4") return stack();
  if (/^pulls\/\d+\/merge-async/.test(rest)) return { status: "merged", details: { uuid: "u1" } };
  if (method === "GET") return undefined;
  if (rest === "pulls" && method === "POST") {
    const number = Math.max(...pulls.map((p) => p.number)) + 1;
    pulls.push({ number, head: String(sent?.head ?? "").replace(/^[^:]*:/, ""), oid: pulls[0]!.oid });
    return { id: number, number, html_url: `${URL_OF}/pull/${number}`, state: "open" };
  }
  if (rest === "issues") return { number: 8, node_id: "I_8", html_url: `${URL_OF}/issues/8`, url: `${URL_OF}/issues/8`, title: "Filed", state: "open" };
  if (/^issues\/404/.test(rest)) return undefined;
  if (/labels/.test(rest)) return [{ id: 1, name: "bug", color: "ff0000" }];
  if (/^issues\/\d+\/comments$/.test(rest)) return { id: 5, node_id: "IC_5", html_url: `${URL_OF}/issues/7#issuecomment-5`, body: "x" };
  return { id: 1, number: 1, html_url: `${URL_OF}/pull/1`, state: "open" };
};
