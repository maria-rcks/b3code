// The watch rules and the shell command rules, given the same random inputs in both languages.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { evaluatePullRequestWatch, pullRequestWatchEndMessage, pullRequestWatchMessage } from "../pullRequestWatch.ts";
import { changeRequestsCreatedBy, isPushCommand } from "../zz_reactorproof_sync.ts";

const [binary, count] = process.argv.slice(2) as [string, string];

let seed = 1;
const random = (n: number) => ((seed = (seed * 48271) % 2147483647), seed % n);
const pick = <T>(values: ReadonlyArray<T>): T => values[random(values.length)]!;
const some = <T>(max: number, make: (i: number) => T): T[] => Array.from({ length: random(max + 1) }, (_, i) => make(i));
const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();

const NAMES = ["build", "lint", "test", "deploy"];
const URLS = [null, "https://github.com/acme/app/actions/runs/1/job/2", "https://github.com/acme/app/actions/runs/3", "https://ci.example/9"];
const check = () => ({
  name: pick(NAMES), status: pick(["success", "failure", "pending", "cancelled", "skipped", "neutral", "action-required"] as const),
  description: null, url: pick(URLS), ...pick([{}, { required: true }, { required: false }, {}, { placeholder: true }]),
});
const BODIES = [
  "A remark.", "  spaced\n\n out  ", "<p>Hello <!-- hidden --> `<b>` Vec<code> world</code></p>", "```\n<div>kept</div>\n```\n<em>gone</em>",
  "text\n    <b>continuation</b>\n\n    <i>code</i>", "x".repeat(196) + "\u{1F600}tail", "", "<!-- only -->", "a <br/> b <img src=\"a>b\"> c",
  "<!-- This is an auto-generated reply by CodeRabbit -->\n<details><summary>\u2705 Actions performed</summary>\n\nReview triggered.",
  "<!-- This is an auto-generated reply by CodeRabbit -->\n<summary>Actions performed</summary>\n<dl><dd><br>Full review triggered.</dd></dl>",
  "``a ` <b> ``<s>x</s>", "~~~~\n<hr>\n~~~\n<hr>\n~~~~\n<hr>", "\u00a0uni\u2003code\u3000",
];
const actor = () => pick(["octo", "Octo", "coderabbitai[bot]", "me", "ana"]);
const who = (login: string) => ({ login, name: null, avatarUrl: null });
const remark = () => {
  const login = actor();
  return {
    id: `c${random(8)}`, kind: pick(["issue-comment", "review-comment", "review"]), author: pick([who(login), null]), body: pick(BODIES),
    createdAt: at(random(30)), ...pick([{}, { editedAt: at(random(30)) }, { editedAt: null }]),
    url: pick([null, "https://github.com/acme/app/pull/7#c1"]), path: pick([null, "src/a.ts"]), reviewState: pick([null, "APPROVED"]),
  };
};
const watchOf = () => ({
  startedAt: at(random(10)), headSha: pick([null, "a".repeat(40), "b".repeat(40)]), failedChecks: some(2, () => pick(NAMES)), passed: random(2) === 0,
  passedChecks: some(2, () => pick(NAMES)), ...pick([{}, { owedChecks: some(2, () => pick(NAMES)) }]),
  ...pick([{}, { awaitingApproval: some(2, () => pick([...NAMES, "https://github.com/acme/app/actions/runs/1"])) }]),
  ...pick([{}, { approvalAnnounced: random(2) === 0 }]), remarksThrough: at(random(30)), remarkIds: some(2, () => `c${random(8)}`),
  conflicting: random(2) === 0, ...pick([{}, { rebaseRequired: random(2) === 0 }]), ...pick([{}, { mergeQueueRemovalId: pick([null, "r1"]) }]),
  wakes: random(11), ...pick([{}, { awaitingBaseline: pick(["all", "checks"]) }]), ...pick([{}, { checksAwaitedSince: pick([null, at(random(30))]) }]),
  ...pick([{}, { checksPending: random(2) === 0 }]), ...pick([{}, {}, { until: "merged" }]),
});
const capabilities = (always: boolean) => ({
  diff: true, comment: true, actions: [], mergeMethods: [], search: true, review: { inlineComment: true, reply: true, resolve: true, verdicts: [] },
  reviewers: { request: false, listCandidates: false }, ...(always ? { checksAlwaysReport: true } : {}),
});
const detailOf = () => ({
  provider: "github", capabilities: capabilities(random(2) === 0), viewerPermissions: { actions: [], comment: true, resolve: true, verdicts: [], requestReviewers: false },
  projectId: "p", projectTitle: "P", workspaceRoot: "/p", repository: "acme/app", number: 7, title: "T", body: "", url: "https://github.com/acme/app/pull/7",
  author: pick([null, who(actor())]), state: pick(["open", "merged", "closed"]), isDraft: false, mergeability: pick(["mergeable", "conflicting", "unknown"]),
  ...pick([{}, { rebaseRequired: random(2) === 0 }]), additions: 1, deletions: 0, changedFiles: 1, headBranch: "feature",
  ...pick([{}, { headSha: "a".repeat(40) }, { headSha: "b".repeat(40) }]), baseBranch: "main", createdAt: at(0), updatedAt: at(1), mergedAt: null,
  ...pick([{}, { mergeCommitSha: "c".repeat(40) }]), ...pick([{}, { mergedBy: who("ana") }]), closedAt: null, reviewers: [], labels: [],
  checks: pick([[], some(5, check), some(5, check), some(14, check)]), mergeCapabilities: { merge: true, squash: true, rebase: true }, ...pick([{}, { viewer: actor() }]),
  ...pick([{}, {}, { mergeQueueRemoval: { id: pick(["r1", "r2"]), removedAt: at(random(30)), reason: pick([null, "merged", "failed_checks"]) } }]),
});

const SCRIPTS = [
  "gh pr create --fill", "gh pr new", "glab mr create", "src pr create", "echo gh pr create", "echo \"gh pr create\"", "gh pr view 7", "gh pr list", "gh api repos", "git push",
  "git -c a=b push origin", "git -C /x stash", "gh stack submit", "cafe stack submit", "jj git push", "FOO=1 timeout 60 gh pr create", "do gh pr create", "cd x && gh pr create",
  "cat <<'EOF'\ngh pr create\ngit push\nEOF", "cat <<-EOF > f\n x\nEOF\ngh pr create", "git commit -m \"$(cat <<'EOF'\nfix: git push #7\nEOF\n)\"", "# gh pr create", "a#b; gh pr create",
  "printf '%s' https://github.com/acme/app/pull/7", "gh pr create#x", "true", "x=$'a\\'b'; gh pr create", "echo \\\"; gh pr create", "'unclosed gh pr create",
];
const WRAPS = [(s: string) => s, (s: string) => `/bin/zsh -lc ${JSON.stringify(s)}`, (s: string) => `bash -c '${s.replaceAll("'", "'\\''")}'`, (s: string) => `sh -l -c "${s}"`];
const SEPARATORS = [" && ", " || ", "; ", " | ", "\n", " "];
const OUTPUT = [
  "https://github.com/acme/app/pull/7", "  https://github.com/acme/app/pull/8  ", "https://gitlab.com/acme/app/-/merge_requests/9", "see https://github.com/acme/app/pull/7",
  "https://github.com/acme/app/pull/7\r", "Creating pull request", "", "https://github.com/Acme/App/pull/7", "http://github.com/acme/app/pull/10", "https://github.com/acme/app/issues/3",
];
const commandCase = () => {
  const parts = Array.from({ length: 1 + random(3) }, () => pick(SCRIPTS));
  const script = parts.reduce((all, part) => `${all}${pick(SEPARATORS)}${part}`);
  return { kind: "command", input: pick(WRAPS)(script), output: some(3, () => pick(OUTPUT)).join("\n") };
};

const cases = Array.from({ length: Number(count) }, (_, i) =>
  i % 2 === 0 ? commandCase() : { kind: "watch", watch: watchOf(), detail: detailOf(), remarks: pick([null, some(4, remark), some(13, remark)]), now: at(random(60)) },
);
const expected = cases.map((c: any) => {
  if (c.kind === "command") return { created: changeRequestsCreatedBy(c.input, c.output), push: isPushCommand(c.input) };
  const report = evaluatePullRequestWatch(c.watch, c.detail, c.remarks, Date.parse(c.now));
  const url = "https://github.com/acme/app/pull/7";
  return {
    next: report.next, exhausted: report.exhausted,
    wake: report.changes.length > 0 ? (({ text, notification }) => ({ text, notification }))(pullRequestWatchMessage({ number: 7, url, baseBranch: c.detail.baseBranch, headSha: report.next.headSha, report })) : null,
    end: pullRequestWatchEndMessage({ number: 7, url, detail: c.detail }),
  };
});

const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "reactorproof-")), "cases.jsonl");
fs.writeFileSync(file, cases.map((c) => JSON.stringify(c)).join("\n") + "\n");
const answers = execFileSync(binary, [file], { encoding: "utf8", maxBuffer: 1 << 29 }).trim().split("\n");
fs.rmSync(path.dirname(file), { recursive: true, force: true });

// Member order and absent-or-null are the encoder's business, not the rules'.
const plain = (v: any): any =>
  Array.isArray(v) ? v.map(plain) : v && typeof v === "object"
    ? Object.fromEntries(Object.keys(v).sort().filter((k) => v[k] !== undefined && !(k === "until" && v[k] === "checks")).map((k) => [k, plain(v[k])]))
    : v;
let differ = 0;
const seen = { created: 0, push: 0, wake: 0 };
for (let i = 0; i < cases.length; i++) {
  const ours = JSON.stringify(plain(JSON.parse(answers[i] ?? "null")));
  const theirs = JSON.stringify(plain(expected[i]));
  const e = expected[i] as any;
  if (e.created?.length) seen.created++;
  if (e.push) seen.push++;
  if (e.wake) seen.wake++;
  if (ours === theirs) continue;
  if (differ++ < 5) console.log(`case ${i}\n  in    ${JSON.stringify(cases[i]).slice(0, 1500)}\n  ts    ${theirs.slice(0, 900)}\n  blood ${ours.slice(0, 900)}`);
}
console.log(`${cases.length} cases, ${differ} differences (with a created request ${seen.created}, a push ${seen.push}, a wake ${seen.wake})`);
process.exit(differ ? 1 : 0);
