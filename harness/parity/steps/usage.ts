// Usage summaries over transcripts written here, and a quota hub faked here. The bulk comparison,
// with every reader and prices fetched from a local fake, is harness/usage.
import * as fs from "node:fs";
import * as http from "node:http";
import type { AddressInfo } from "node:net";

import type { Side } from "../core.ts";
import type { Group } from "./index.ts";

const august = { sinceDay: "2026-08-01", untilDay: "2026-08-31", timeZone: "UTC" };
// Ids of the machine and the folder's inode.
const ignore = ["hostId", "volumeId", "physicalSourceId", "scanDurationMs"];

const claude = (id: number, output: number, at: string, more: object = {}) => ({
  type: "assistant",
  timestamp: at,
  requestId: `req_${id}`,
  sessionId: `session-${id % 3}`,
  message: { id: `msg_${id}`, model: "claude-opus-5-5", usage: { input_tokens: 10 * id, output_tokens: output, cache_read_input_tokens: 1000, cache_creation_input_tokens: 40, ...more } },
});
const codex = [
  { type: "session_meta", timestamp: "2026-08-02T10:00:00Z", payload: { id: "codex-1", model_provider: "openai" } },
  { type: "turn_context", timestamp: "2026-08-02T10:00:01Z", payload: { model: "gpt-6-astra", turn_id: "t1" } },
  ...[9, 9, 21].map((output, i) => ({
    type: "event_msg",
    timestamp: `2026-08-02T10:00:0${i + 2}Z`,
    payload: { type: "token_count", info: { last_token_usage: { input_tokens: 100, cached_input_tokens: 20, output_tokens: output, reasoning_output_tokens: 3, total_tokens: 100 + output } } },
  })),
];
const lines = (rows: readonly unknown[]) => rows.map((row) => (typeof row === "string" ? row : JSON.stringify(row))).join("\n") + "\n";

/** A fresh price list on disk, so no server under test asks GitHub for one. */
const savePrices = (t: Side) =>
  t.write(
    t.path("base/userdata/usage-model-rates.json"),
    JSON.stringify({
      fetchedAtMs: Date.now(),
      document: {
        "claude-opus-5-5": { input_cost_per_token: 4e-6, output_cost_per_token: 2e-5, cache_read_input_token_cost: 4e-7, cache_creation_input_token_cost: 5e-6, provider_specific_entry: { fast: 2 } },
        "gpt-6-astra": { input_cost_per_token: 1e-5, output_cost_per_token: 5e-5, cache_read_input_token_cost: 1e-6 },
      },
    }),
  );

const summaries: Group = {
  name: "usage",
  async run(t) {
    savePrices(t);
    t.write(
      t.path("home/.claude/projects/p/one.jsonl"),
      lines([claude(1, 5, "2026-08-01T10:00:00Z"), "{cut off", claude(2, 7, "2026-08-01T23:30:00Z", { speed: "fast" }), claude(1, 9, "2026-08-01T10:00:00Z")]),
    );
    t.write(t.path("home/.claude/projects/q/two.jsonl"), lines([claude(2, 7, "2026-08-01T23:30:00Z"), claude(4, 11, "2026-08-03T04:00:00Z")]));
    t.write(t.path("home/.codex/sessions/2026/08/02/rollout-1.jsonl"), lines(codex));
    await t.call("server.getUsageSummary", august, { label: "not allowed yet", ignore });
    for (const driver of ["claudeAgent", "codex"])
      await t.call("server.updateSettings", { patch: {}, providerInstanceMutation: { operation: "create", instanceId: driver, instance: { driver, usageAccess: "allowed" } } }, { shape: true, label: `allow ${driver}` });
    await t.call("server.getUsageSummary", august, { label: "days", ignore });
    await t.call("server.getUsageSummary", { ...august, timeZone: "Asia/Tokyo", maxStaleMs: 60_000 }, { label: "another zone", ignore });
    await t.call("server.getUsageSummary", { ...august, modelFilter: { exclude: [{ model: "gpt-6-astra" }] } }, { label: "filtered", ignore });
    await t.call("server.getUsageSummary", { ...august, resolution: "hour", sinceTime: "2026-08-01T09:37:00Z", untilTime: "2026-08-02T09:37:00Z" }, { label: "hours", ignore });
    fs.rmSync(t.path("home/.claude/projects/q"), { recursive: true });
    await t.call("server.getUsageSummary", august, { label: "after a deletion", ignore });
    await t.call("server.getUsageSummary", { ...august, sinceDay: "2026-09-01" }, { label: "backwards", ignore });
    await t.call("server.getUsageSummary", { ...august, resolution: "hour" }, { label: "hours without times", ignore });
    for (const driver of ["claudeAgent", "codex"])
      await t.call("server.updateSettings", { patch: {}, providerInstanceMutation: { operation: "remove", instanceId: driver } }, { shape: true, label: `forget ${driver}` });
    // Fetching needs the network, so harness/usage compares it against a local fake.
    await t.denied("server.refreshUsageRates", {});
  },
};

/** A CLIProxyAPI with two Codex accounts, one Claude account that fails and one nobody can read. */
const startHub = async () => {
  const files = [
    { id: "first.json", auth_index: "a", provider: "codex", email: "first@example.com", id_token: { chatgpt_account_id: "account-a" } },
    { id: "second.json", auth_index: "b", provider: "codex", email: "second@example.com", id_token: { chatgpt_account_id: "account-b" } },
    { id: "claude.json", auth_index: "c", provider: "claude", email: "third@example.com" },
    { id: "kimi.json", auth_index: "k", provider: "kimi-ai" },
  ];
  const redeemed: unknown[] = [];
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += chunk));
    request.on("end", () => {
      const send = (value: unknown, status = 200) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
      const url = request.url ?? "";
      if (request.headers.authorization !== "Bearer management-secret") return send({}, 401);
      if (url.includes("/auth-files/models")) return url.endsWith("first.json") ? send({ models: [{ id: "gpt-6-astra" }] }) : send({}, 404);
      if (url.endsWith("/auth-files")) return send({ files });
      if (url.endsWith("/reset-quota")) return send({});
      const call = JSON.parse(body) as { url: string; data?: string };
      const upstream = (value: unknown, status = 200) => send({ status_code: status, body: JSON.stringify(value) });
      if (call.url.endsWith("/consume")) {
        redeemed.push(JSON.parse(call.data ?? "null"));
        return upstream({ code: "reset" });
      }
      if (call.url.includes("rate-limit-reset-credits"))
        return upstream({ credits: [{ id: "later", expires_at: "2099-02-01T00:00:00Z", status: "available", reset_type: "codex_rate_limits" }, { id: "first", expires_at: "2099-01-01T00:00:00Z", status: "available", reset_type: "codex_rate_limits" }] });
      if (call.url.includes("wham/usage"))
        return upstream({ plan_type: "pro", rate_limit: { primary_window: { used_percent: 12, reset_at: 4070908800, limit_window_seconds: 18000 }, secondary_window: { used_percent: 78, reset_at: 4070908800, limit_window_seconds: 604800 } } });
      return upstream({ token: "do-not-publish" }, 401);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, redeemed, stop: () => server.close() };
};

const hubs: Group = {
  name: "usage-hubs",
  async run(t) {
    const hub = await startHub();
    try {
      const sources = { hub: { kind: "cliproxy", url: `${hub.url}/management.html`, label: "Team hub", managementKey: "management-secret", enabled: true }, keyless: { kind: "cliproxy", url: "localhost:8317", managementKey: "", enabled: true } };
      await t.call("server.updateSettings", { patch: { usageLimitSources: sources } }, { shape: true, label: "add hubs" });
      await t.call("server.refreshProviders", { limitsOnly: true }, { label: "limits only" });
      // Which event carries the sources first is not part of the contract: the snapshot or one after it.
      const carried = (item: any) => item.payload?.sources ?? item.config?.usageLimitSources;
      const seen = await t.stream("subscribeServerConfig", { usageLimitSources: true }, { as: "subscribeServerConfig", label: "with hubs", shape: true, ignore: [], until: (item) => carried(item) !== undefined });
      t.steps.pop();
      t.check("subscribeServerConfig", "hub sources", true, { sources: seen.map(carried).findLast((s) => s !== undefined) });
      const credit = { sourceId: "hub", accountId: "second.json", creditId: "first" };
      await t.call("provider.consumeResetCredit", credit, { label: "of a hub" });
      t.check("provider.consumeResetCredit", "what the hub was asked", true, { redeemed: hub.redeemed });
      await t.call("provider.consumeResetCredit", { ...credit, sourceId: "gone" }, { label: "of no hub" });
      await t.call("provider.consumeResetCredit", { ...credit, accountId: "claude.json" }, { label: "of an account without credits" });
      await t.call("server.updateSettings", { patch: { usageLimitSources: {} } }, { shape: true, label: "remove hubs" });
    } finally {
      hub.stop();
    }
  },
};

export const usageGroups: Group[] = [summaries, hubs];
