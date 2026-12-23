// The model API drivers: a fake of both API styles, the cases, and the comparison.
import http from "node:http";
import fs from "node:fs";

const [mode, dir, blood] = process.argv.slice(2);
const long = "é😀 ".repeat(200);
export const cases = [
  ["openai-ok", "openaiCompatible", "generate", "sk-1", { choices: [{ finish_reason: "stop", message: { content: '  Sure: {"title":"x"}  ' } }] }],
  ["openai-nokey", "openaiCompatible", "generate", "", { choices: [{ message: { content: "OK" } }] }],
  ["openai-cut", "openaiCompatible", "generate", "k", { choices: [{ finish_reason: "length", message: { content: "a" } }] }],
  ["openai-empty", "openaiCompatible", "generate", "k", { choices: [] }],
  ["openai-null", "openaiCompatible", "generate", "k", { choices: [{ message: { content: null } }] }],
  ["openai-odd", "openaiCompatible", "generate", "k", { nothing: 1 }],
  ["openai-401", "openaiCompatible", "generate", "k", { status: 401, error: { message: long } }],
  ["openai-404", "openaiCompatible", "generate", "k", { status: 404 }],
  ["openai-429", "openaiCompatible", "generate", "k", { status: 429, error: { message: " slow down " } }],
  ["openai-500", "openaiCompatible", "generate", "k", { status: 500, error: "x" }],
  ["openai-redirect", "openaiCompatible", "generate", "k", { status: 302 }],
  ["openai-models", "openaiCompatible", "models", "k", { data: [{ id: "gpt-b" }, { id: "Gpt-a", name: " A " }, { id: "gpt_a" }, { id: "gpt-10" }, { id: "gpt-2" }, { id: "gpt.a" }, { id: "  " }, { id: "vendor/m:free" }] }],
  ["anthropic-ok", "anthropic", "generate", "k", { stop_reason: "end_turn", content: [{ type: "thinking" }, { type: "text", text: "a" }, { type: "text", text: "b " }] }],
  ["anthropic-cut", "anthropic", "generate", "k", { stop_reason: "max_tokens", content: [] }],
  ["anthropic-nokey", "anthropic", "generate", "", { content: [] }],
  ["anthropic-models", "anthropic", "models", "k", [
    { data: [{ id: "claude-b", display_name: "B" }, { id: "claude-a" }], has_more: true, last_id: "claude a&b" },
    { data: [{ id: "claude-a", display_name: "A" }], has_more: false },
  ]],
];

if (mode === "serve") {
  const seen = new Map();
  http
    .createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const [, name, ...rest] = req.url.split("/");
        const c = cases.find((x) => x[0] === name);
        const n = seen.get(name) ?? 0;
        seen.set(name, n + 1);
        const h = (k) => req.headers[k] ?? null;
        fs.appendFileSync(
          `${dir}/requests.jsonl`,
          JSON.stringify({ case: name, method: req.method, url: rest.join("/"), authorization: h("authorization"), key: h("x-api-key"), version: h("anthropic-version"), type: h("content-type")?.split(";")[0] ?? null, body }) + "\n",
        );
        const reply = Array.isArray(c[4]) ? c[4][n % c[4].length] : c[4];
        const { status = 200, ...json } = reply;
        res.writeHead(status, status === 302 ? { location: "/elsewhere" } : { "content-type": "application/json" });
        res.end(JSON.stringify(json));
      });
    })
    .listen(0, "127.0.0.1", function () {
      fs.writeFileSync(`${dir}/port`, String(this.address().port));
    });
} else if (mode === "write") {
  const port = fs.readFileSync(`${dir}/port`, "utf8");
  fs.writeFileSync(
    `${dir}/api-cases.json`,
    JSON.stringify(cases.map(([name, kind, op, apiKey]) => ({ name, kind, op, apiKey, baseUrl: `http://127.0.0.1:${port}/${name}/v1/?#`, label: "Fake", model: "m-1", prompt: 'Say "x"\n é 😀 \u2028 \u0001' }))),
  );
} else if (mode === "compare") {
  const lines = (p) => fs.readFileSync(p, "utf8").split("\n").filter(Boolean);
  const results = (p) => JSON.parse(fs.readFileSync(`${p}/api-results.json`, "utf8")).map((r) => JSON.stringify(r));
  let differ = 0;
  const same = (what, a, b) => {
    for (let i = 0; i < Math.max(a.length, b.length); i++)
      if (a[i] !== b[i]) {
        differ++;
        console.log(`DIFFER ${what} ${i}\n  ts    ${a[i]?.slice(0, 300)}\n  blood ${b[i]?.slice(0, 300)}`);
      }
    return a.length;
  };
  const answers = same("answer", results(dir), results(blood));
  const requests = same("request", lines(`${dir}/requests.jsonl`), lines(`${blood}/requests.jsonl`));
  console.log(JSON.stringify({ modelApi: { answers, requests, differ } }));
  process.exit(differ ? 1 : 0);
}
