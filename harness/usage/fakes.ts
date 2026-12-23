// The outside world of usage, on this machine: GitHub's price list and Cursor's dashboard over real
// HTTPS (see run.sh), and a Muse program that only knows how to say where its data is.
import * as fs from "node:fs";
import * as https from "node:https";
import * as path from "node:path";

/** LiteLLM's shape: speeds, context tiers, 1-hour writes, resellers that agree and that do not. */
export const rates = (extra = false) => {
  const base = (input: number, output: number, more: object = {}) => ({ input_cost_per_token: input, output_cost_per_token: output, litellm_provider: "x", mode: "chat", ...more });
  return {
    sample_spec: { input_cost_per_token: 0, output_cost_per_token: 0, max_tokens: "set to max" },
    "claude-opus-4-6": base(5e-6, 2.5e-5, { cache_read_input_token_cost: 5e-7, cache_creation_input_token_cost: 6.25e-6, cache_creation_input_token_cost_above_1hr: 1e-5, provider_specific_entry: { us: 1.1, fast: 6 }, input_cost_per_token_above_200k_tokens: 1e-5, output_cost_per_token_above_200k_tokens: 3.75e-5, cache_read_input_token_cost_above_200k_tokens: 1e-6 }),
    "anthropic/claude-opus-4-6": base(5e-6, 2.5e-5),
    "claude-sonnet-4-6": base(3e-6, 1.5e-5, { cache_read_input_token_cost: 3e-7, cache_creation_input_token_cost: 3.75e-6 }),
    "anthropic.claude-haiku-4-5-20251001": base(1e-6, 5e-6, { cache_read_input_token_cost: 1e-7 }),
    "us.anthropic.claude-haiku-4-5-20251001": base(1.1e-6, 5.5e-6),
    "claude-fable-5": base(1e-5, 5e-5, { cache_read_input_token_cost: 1e-6, cache_creation_input_token_cost: 1.25e-5 }),
    "openai/gpt-5.4": base(2.5e-6, 1.5e-5, { cache_read_input_token_cost: 2.5e-7, input_cost_per_token_priority: 5e-6, output_cost_per_token_priority: 3e-5, cache_read_input_token_cost_priority: 5e-7, input_cost_per_token_above_272k_tokens: 5e-6, output_cost_per_token_above_272k_tokens: 2.25e-5, input_cost_per_token_above_272k_tokens_priority: 1e-5, output_cost_per_token_above_272k_tokens_priority: 4.5e-5 }),
    "azure/gpt-5.4": base(9e-6, 9e-5),
    "gpt-6-astra": base(1.25e-6, 1e-5, { cache_read_input_token_cost: 1.25e-7, input_cost_per_token_ultrafast: 5e-6, output_cost_per_token_ultrafast: 4e-5 }),
    "openrouter/gpt-5.5-codex": base(1e-6, 8e-6),
    "together/gpt-5.5-codex": base(1e-6, 8e-6, { input_cost_per_token_priority: 2e-6, output_cost_per_token_priority: 1.6e-5 }),
    "a/kimi-k3": base(1e-6, 2e-6),
    "b/kimi-k3": base(2e-6, 2e-6),
    "opencode_go/kimi-k3": base(6e-7, 2.5e-6),
    "xai/grok-4.5": base(3e-6, 1.5e-5, { cache_read_input_token_cost: 7.5e-7, input_cost_per_token_above_128k_tokens: 6e-6, output_cost_per_token_above_128k_tokens: 3e-5 }),
    "gemini/gemini-4-argon": base(2e-6, 1.2e-5, { cache_read_input_token_cost: 2e-7 }),
    "gemini-3.8-flash": base(3e-7, 2.5e-6),
    "gemini-2.5-pro": base(1.25e-6, 1e-5),
    "gpt-oss-120b": base(1e-7, 5e-7),
    "no-output": { input_cost_per_token: 1 },
    "embed": { input_cost_per_token: 1e-8, output_cost_per_token: null },
    ...(extra ? { "claude-unlisted-9": base(7e-6, 7e-5) } : {}),
  };
};

export interface CursorEvent {
  timestamp: string;
  model: string;
  conversationId?: string;
  tokenUsage?: Record<string, number>;
}

export interface Fakes {
  requests: { host: string; path: string; at: number }[];
  /** Whether the price list has every model. */
  setRates: (extra: boolean) => void;
  cursor: { events: CursorEvent[]; team: CursorEvent[]; fail: boolean; user: string };
  close: () => void;
}

const jwt = (subject: string) => `h.${Buffer.from(JSON.stringify({ sub: subject, exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.s`;

export const startFakes = async (certDir: string): Promise<Fakes> => {
  let extra = false;
  const fakes: Fakes = { requests: [], setRates: (on) => (extra = on), cursor: { events: [], team: [], fail: false, user: "user-a" }, close: () => server.close() };
  const server = https.createServer({ key: fs.readFileSync(path.join(certDir, "key.pem")), cert: fs.readFileSync(path.join(certDir, "cert.pem")) }, (req, res) => {
    const host = req.headers.host ?? "";
    fakes.requests.push({ host, path: req.url ?? "", at: Date.now() });
    const json = (value: unknown, status = 200) => {
      const text = JSON.stringify(value);
      res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text) });
      res.end(text);
    };
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      if (host === "raw.githubusercontent.com" || host === "api.github.com") return json(rates(extra));
      if (host !== "api2.cursor.sh") return json({}, 404);
      const { cursor } = fakes;
      if (cursor.fail) return json({ error: "down" }, 500);
      if (req.url === "/auth/exchange_user_api_key") return json({ accessToken: jwt(cursor.user) });
      if (req.url?.endsWith("/GetTeams")) return json({ teams: [{ id: 7 }] });
      if (req.url?.endsWith("/GetMe")) return json({ userId: 42 });
      const ask = JSON.parse(body);
      const all = (ask.teamId === undefined ? cursor.events : cursor.team)
        .filter((e) => Number(e.timestamp) >= Number(ask.startDate) && Number(e.timestamp) <= Number(ask.endDate))
        .sort((a, b) => Number(b.timestamp) - Number(a.timestamp));
      const from = (ask.page - 1) * ask.pageSize;
      json({ totalUsageEventsCount: all.length, usageEventsDisplay: all.slice(from, from + ask.pageSize) });
    });
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(443, "127.0.0.1", () => done());
  });
  return fakes;
};

export const writeMuse = (dir: string, museHome: string) => {
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "muse");
  fs.writeFileSync(
    file,
    `#!/bin/bash\nwhile IFS= read -r line; do\n  case "$line" in\n    *'"initialize"'*) id=$(sed -E 's/.*"id":("[^"]*"|[0-9]+).*/\\1/' <<<"$line"); printf '{"jsonrpc":"2.0","id":%s,"result":{"schema":{"version":1,"fingerprint":"fake"},"grantedCapabilities":[],"museHome":"${museHome}"}}\\n' "$id" ;;\n  esac\ndone\n`,
    { mode: 0o755 },
  );
  return dir;
};
