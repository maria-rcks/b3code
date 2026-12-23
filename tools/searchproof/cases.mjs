// node cases.mjs <count> <seed> > cases.jsonl, from apps/server of a T3 Code checkout: random and fixed
// cases for `searchproof`, answered by the TypeScript functions.
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
const shared = (name) => import(pathToFileURL(path.resolve(`../../packages/shared/src/${name}.ts`)).href);
const { threadSearchPullRequests } = await shared("threadPullRequests");
const own = (name) => import(pathToFileURL(path.resolve(`src/${name}.ts`)).href);
const P = await shared("paletteSearch");
const { buildSearchSnippet } = await own("orchestration-v2/ThreadSearch");
const { MARKDOWN_LINK } = await own("orchestration-v2/messageSearchIndex");
const { withoutWebhookUrlToken } = await own("scheduledTasks/webhookUrlToken");
// `buildMessageSearch` is private, so its source runs here with its imports.
const source = fs.readFileSync("src/orchestration-v2/ThreadSearch.ts", "utf8");
const from = source.indexOf("const NON_ASCII ="), to = source.indexOf("// Result rows show one line");
const { stripTypeScriptTypes } = await import("node:module");
const request = new Function("P", `const { messageSearchTokens, foldSearchQuery, EXACT_PHRASE_GAP, PHRASE_WORD_ACCENTS } = P;
const MESSAGE_CANDIDATE_LIMIT = 10000, MESSAGE_HIT_LIMIT = 2000;
${stripTypeScriptTypes(source.slice(from, to))}; return buildMessageSearch;`)(P);

let seed = Number(process.argv[3] ?? 1);
const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
const pick = (list) => list[random(list.length)];
const WORDS = `the a fix sidebar Sidebar crash JSONSchema t3code VS Code vscode GitHub githbu résumé re\u0301sume\u0301 Café cafe\u0301 caféteria
 naïve Ünïcode ΟΔΟΣ οδός ὀδυσσεύς και κα Straße STRASSE İstanbul istanbul ıssız łódź Đà Nẵng nẵng ệ e\u0323\u0302 किताब किताबें शक्\u200dति ไทย ภาษา
 ข้อมูล 日本語 検索 検索する カタカナ 한국어 검색 한 中文 線性代數 ОШИБКА ошибка е́ 👩‍👩‍👧 🇺🇸🇫🇷 ⚠️ 🦀 rust Rust trust drafts fts .ts index.ts parser.tsx #12 #22889
 7cafe52bb8 cafe 0000 deadbeef1 don't don’t Julius’s 'quoted' ﬁnd ½ ² Ⅷ 𝐁old 𐐀𐐨 a1b2 camelCase HTTPServer x.y foo_bar foo-bar t3/fix-it t3-abcd1234 pr 12 pull request
 ﾊﾝｶｸ ｆｕｌｌ ᾳ ͅ ι ΐ \u0345 ſ K å Å ǆ ǅ ŉ ẞ ß ﷺ ﹢ ⓐ Ⓐ`.split(/\s+/);
const GAPS = [" ", " ", " ", "  ", "\n", "\n    ", "\t", "\u00a0", "\u3000", " \u0301", "\u0301 ", "", "-", ".", ", ", "\u2028", "          \n        "];
const LETTERS = [..."aabcdefgxyzABCXYZ0123456789 .,-_'\"“”‘’`*[]()<>!/\\\n\r\t\u0301\u0323\u200d\ufe0f\u00e9\u00df\u0130\u03c3\u03c2\u03a3\u0e19\u0e49\u30ab\u65e5\uac00\u1112\u1161\u11ab", "👩", "🏽", "🇺", "🇸", "𝐀", "𐐀", "\u{e0100}"];
const words = (n) => Array.from({ length: 1 + random(n) }, () => pick(WORDS) + pick(GAPS)).join("");
const letters = (n) => Array.from({ length: random(n) }, () => pick(LETTERS)).join("");
const text = (n) => (random(4) === 0 ? letters(n * 4) : words(n));
const query = () => {
  const q = random(5) === 0 ? letters(8) : Array.from({ length: 1 + random(3) }, () => pick(WORDS)).join(pick([" ", " ", "  "]));
  const cut = random(4) === 0 ? q.slice(0, 1 + random(q.length)) : q;
  return random(4) === 0 ? `"${cut}"` : cut;
};
/** A text that likely holds the query. */
const holding = (q) => {
  const bare = q.replace(/["“”]/g, "");
  const form = pick([(s) => s, (s) => s.toUpperCase(), (s) => s.normalize("NFD"), (s) => s.normalize("NFC"), (s) => s.replace(/ /g, () => pick(GAPS)), (s) => s + pick(WORDS), (s) => pick(WORDS) + s, (s) => s + "\u0301"]);
  return text(6) + form(bare) + pick(GAPS) + text(6) + (random(2) ? bare : "");
};
const LINK = ["[", "]", "(", ")", "](", "<", ">", "!", "\\", "\"", "'", " ", "\n", "a", "é", "https://x/api/hooks/n/tok-1", "/v1/hooks/0123456789abcdef/id/Tok_2", "/v1/hooks/0123/x/y", "`"];
const names = () => (random(3) === 0 ? letters(12) : words(4)).trim();
const lone = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
const out = [];
const round = (x) => Math.floor(x * 1_000_000 + 0.5);
const emit = (name, args, value) => {
  if (args.some((a) => lone.test(a))) return;
  const line = JSON.stringify([name, args, value]);
  // Half an emoji is written as U+FFFD here and as an escape there.
  if (/\\u[dD][89a-fA-F]/.test(line)) return;
  out.push(line);
};
const decode = (s) => { try { return decodeURIComponent(s); } catch { return null; } };
const plain = (s) => {
  emit("lower", [s], s.toLowerCase()), emit("upper", [s], s.toUpperCase()), emit("nfc", [s], s.normalize("NFC"));
  emit("nfd", [s], s.normalize("NFD")), emit("trim", [s], s.trim()), emit("length", [s], s.length), emit("fold", [s], P.foldSearchQuery(s));
};
if (process.argv[4] !== "random") {
  for (let c = 1; c < 0x110000; c++) {
    if (c >= 0xd800 && c <= 0xdfff) continue;
    const s = String.fromCodePoint(c);
    if (c > 0x3400 && s.toLowerCase() === s && s.toUpperCase() === s && s.normalize("NFKD") === s && !/[\p{M}\p{L}\p{N}]/u.test(s) && c % 97) continue;
    if (/\p{Lo}/u.test(s) && c > 0x3400 && s.normalize("NFKD") === s && c % 97) continue;
    plain(`a${s}b\u0301`), emit("fold", [`x${s}`], P.foldSearchQuery(`x${s}`));
    // Blood's std has a newer Unicode, where some of Node's unassigned characters are marks.
    if (/\p{Cn}/u.test(s)) continue;
    emit("snippet", [`${"w ".repeat(30)}é${s}é${"é".repeat(300)}`, "85"], buildSearchSnippet(`${"w ".repeat(30)}é${s}é${"é".repeat(300)}`, 85));
    const near = `x a${s}b ab${s} c${s}d`, asked = pick(["ab", `ab${s}`, `"ab c"`, `ab c${s}d`]), m = P.messageMatcher(asked)(near);
    emit("match", [asked, near], m && [round(m.quality), m.offset]);
  }
}
for (let i = 0; i < Number(process.argv[2] ?? 1000); i++) {
  const q = query(), t = random(3) ? holding(q) : text(10);
  plain(text(4));
  emit("encodeURI", [t], lone.test(t) ? "" : encodeURI(t));
  const escaped = random(2) && !lone.test(t) ? encodeURIComponent(t).slice(random(2)) : t + "%C3%A9%" + letters(3);
  emit("decode", [escaped], decode(escaped));
  const m = P.messageMatcher(q)(t);
  emit("match", [q, t], m && [round(m.quality), m.offset]);
  const at = random(t.length + 1), long = t.repeat(1 + random(8));
  emit("snippet", [long, String(at)], buildSearchSnippet(long, at));
  const linked = Array.from({ length: random(24) }, () => pick(LINK)).join("");
  emit("shown", [linked], withoutWebhookUrlToken(linked.replace(MARKDOWN_LINK, "$2")));
  for (const index of [true, false]) {
    const r = request(q, index);
    emit("request", [q, String(index)], r && [r.match, r.substrings, r.shortSpellings, r.hitLimit]);
  }
  const branch = pick(["", names(), `t3/${names()}`, "t3-abcd1234", `t3code/${names()}`]), prs = Array.from({ length: random(3) }, () => [String(random(30000)), random(2) ? names() : "", `https://github.com/acme/app/pull/${random(30000)}`]);
  const title = random(2) ? holding(q).slice(0, 80) : names(), project = random(5) ? names() : "", environment = random(3) ? "" : names(), typos = random(2) === 1;
  const asked = random(8) === 0 ? pick(["pr 12", "pr#12", "#12", "# 12", "pull request 22889", "t3-abcd", "t3/fix", "thread-0123", "github.com/acme/app/pull/12", "in the", "the"]) : q;
  const match = P.scoreThreadSearch(P.foldSearchQuery(asked), {
    id: "thread-0123abcd", title, branch, projectTitle: project, environmentLabel: environment || null, activityAt: 0,
    pullRequests: prs.map(([number, name, url]) => ({ number: Number(number), title: name || null, references: [`acme/app#${number}`, url] })),
  }, 0, { typos, picks: false });
  emit("title", [asked, title, branch, project, environment, String(typos), ...prs.flat()], match && [round(match.quality), match.wholeWords, match.strong]);
}
const DAY = 864e5, NOW = 1.79e12;
const link = (number) => {
  const at = new Date(NOW - random(9) * DAY).toISOString(), host = pick(["github.com", "github.com", "git.acme.dev", "git.acme.dev:8443"]);
  return { host, repository: pick(["acme/app", "Acme/App", "acme/other"]), number, url: pick([`https://${host}/acme/app/pull/${number}`, `https://${host}/acme/app/pull/${number}/files`, "not a url"]), source: pick(["manual", "agent", "stack-dismissed"]), linkedAt: at, stack: null,
    snapshot: random(3) ? { state: "open", title: names() || "t", headBranch: "x", baseBranch: "main", isDraft: false, updatedAt: random(3) ? new Date(NOW - random(9) * DAY).toISOString() : null, syncedAt: at } : null };
};
for (let i = 0; i < Number(process.argv[2] ?? 1000); i++) {
  const q = random(3) ? pick(["fix", "sidebar", "side", "fix sidebar", "sidebra", "bar", "perf", '"fix sidebar"', "vscode"]) : query();
  const threads = Array.from({ length: 1 + random(12) }, () => ({
    title: pick(["Fix sidebar", "Sidebar", "sidebars", "Fix the sidebar crash", "VS Code", "toolbar", "perf", names()]), branch: pick([null, "t3/fix-sidebar", "perf"]), projectTitle: pick(["", "sidebar", "app"]),
    activityAt: NOW - random(60) * DAY, settled: random(3) === 0, pinned: random(5) === 0, untouchedAutomated: random(6) === 0,
    opens: random(2) ? { openedAt: NOW - random(40) * DAY, ...(random(2) ? { scoredAt: NOW - random(40) * DAY } : {}), score: random(90) / 7, picks: Array.from({ length: random(4) }, () => ({ query: pick(["fix", "sidebar", "side", "fix sidebar", P.pickedQuery(q)]), at: NOW - random(30) * DAY })) } : null,
  }));
  const picks = random(4) > 0;
  emit("rank", [q, String(NOW), String(picks), ...threads.map((t) => JSON.stringify(t))], P.rankSearchItems(threads.map((t, index) => ({ t, index })), ({ t }, options) => P.scoreThreadSearch(P.foldSearchQuery(q), t, NOW, { ...options, picks })).map(({ item }) => item.index));
  const many = Array.from({ length: random(6) }, () => link(1 + random(5))), [linked, branch] = [0, 0].map(() => random(2) ? { projectId: "p", ...(({ repository, number, url }) => ({ repository, number, url }))(link(1 + random(5))) } : null);
  emit("links", [JSON.stringify(linked), JSON.stringify(branch), ...many.map((l) => JSON.stringify(l))], threadSearchPullRequests({ pullRequests: many, linkedPullRequest: linked, branchPullRequest: branch }).map((p) => [p.number, p.title, p.references]));
}
process.stdout.write(out.join("\n") + "\n");
