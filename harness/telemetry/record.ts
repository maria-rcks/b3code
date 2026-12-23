// Runs one workload against a server whose OTLP and analytics endpoints are a local fake, and keeps
// everything it sent and wrote.
import * as fs from "node:fs";
import * as path from "node:path";

import { sleep } from "../lib/clock.ts";
import { exchange, http, Rpc } from "../lib/rpc.ts";
import { removeRoot, start, target } from "../lib/server.ts";
import { collector, type Received } from "./collector.ts";

export const DEVICE = "a".repeat(64);
const CLIENT = `&clientSurface=web&clientAppVersion=1.2.3&clientDeviceType=desktop&clientOs=Linux&clientBrowser=Chrome&clientWebDeployment=local&connectionMethod=direct&clientDevice=${DEVICE}&clientOwner=not-a-hash`;

/** What a browser's OTLP exporter posts, with every attribute kind. */
export const BROWSER_SPANS = {
  resourceSpans: [
    {
      resource: { attributes: [{ key: "service.name", value: { stringValue: "t3code-web" } }] },
      scopeSpans: [
        {
          scope: { name: "browser", version: "1.0.0" },
          spans: [
            {
              traceId: "11111111111111111111111111111111",
              spanId: "2222222222222222",
              parentSpanId: "3333333333333333",
              name: "web.paint",
              kind: 3,
              startTimeUnixNano: "1700000000000000000",
              endTimeUnixNano: "1700000000012345678",
              attributes: [
                { key: "text", value: { stringValue: "é\u2028\"quoted\"" } },
                { key: "long", value: { stringValue: "x".repeat(600) } },
                { key: "flag", value: { boolValue: true } },
                { key: "count", value: { intValue: 7 } },
                { key: "ratio", value: { doubleValue: 0.25 } },
                { key: "list", value: { arrayValue: { values: [{ stringValue: "a" }, { intValue: "2" }] } } },
                { key: "map", value: { kvlistValue: { values: [{ key: "k", value: { boolValue: false } }] } } },
              ],
              events: [{ name: "mark", timeUnixNano: "1700000000000000001", attributes: [] }],
              links: [{ traceId: "44444444444444444444444444444444", spanId: "5555555555555555", attributes: [] }],
              status: { code: 2, message: "it failed" },
            },
            { traceId: "66666666666666666666666666666666", spanId: "7777777777777777", name: "bare", startTimeUnixNano: "5", endTimeUnixNano: "6" },
          ],
        },
      ],
    },
  ],
};

/** The TypeScript encoder needs every list to be there, so this batch has no bare span. */
const WHOLE_SPAN = structuredClone(BROWSER_SPANS);
WHOLE_SPAN.resourceSpans[0]!.scopeSpans[0]!.spans.length = 1;

export interface Recording {
  name: string;
  received: Received[];
  traces: any[];
  /** The raw trace file. */
  traceText: string;
  output: string;
  answers: Record<string, any>;
  stoppedMs: number;
}

export const record = async (
  name: string,
  options: { protocol?: string; env?: Record<string, string>; traceFiles?: Record<string, string> } = {},
): Promise<Recording> => {
  const fake = await collector();
  const server = await start(target(name), 1, {
    env: {
      OTEL_SDK_DISABLED: "false",
      T3CODE_TELEMETRY_ENABLED: "true",
      T3CODE_TELEMETRY_HOST: fake.url,
      T3CODE_TELEMETRY_KEY: "phc_harness",
      T3CODE_OTLP_TRACES_URL: `${fake.url}/v1/traces?key=secret`,
      T3CODE_OTLP_METRICS_URL: `${fake.url}/v1/metrics`,
      T3CODE_OTLP_LOGS_URL: `${fake.url}/v1/logs`,
      T3CODE_OTLP_HEADERS: "x-scope=harness%20run",
      T3CODE_OTLP_EXPORT_INTERVAL_MS: "1000",
      T3CODE_TRACE_BATCH_WINDOW_MS: "200",
      OTEL_RESOURCE_ATTRIBUTES: "deployment.environment=lab,host.name=harness-host",
      ...(options.protocol ? { T3CODE_OTLP_PROTOCOL: options.protocol } : {}),
      ...options.env,
    },
  });
  const answers: Record<string, any> = {};
  const attempt = async (label: string, run: () => Promise<any>) => {
    answers[label] = await run().catch((error) => ({ failed: error?.exit ?? String(error) }));
  };
  const logs = path.join(server.baseDir, "userdata/logs");
  let stoppedMs = -1;
  try {
    const token = await exchange(server.origin, server.credential);
    const rpc = await Rpc.connect(server.origin, token, server.origin, CLIENT);
    for (let i = 0; i < 3; i++) await rpc.call("server.probe");
    await attempt("config", () => rpc.call("server.getConfig"));
    await attempt("a feature", () => rpc.call("server.upsertKeybinding", { key: "mod+shift+9", command: "terminal.toggle" }).then(() => ({})));
    const stream = await rpc.subscribe("subscribeServerLifecycle", {}, () => true);
    await attempt("browser traces", () => http(server.origin, "POST", "/api/observability/v1/traces", { token, json: BROWSER_SPANS }));
    await attempt("browser traces, whole span", () => http(server.origin, "POST", "/api/observability/v1/traces", { token, json: WHOLE_SPAN }));
    await attempt("browser traces without a session", () => http(server.origin, "POST", "/api/observability/v1/traces", { json: BROWSER_SPANS }));
    await attempt("browser traces, not JSON", () => http(server.origin, "POST", "/api/observability/v1/traces", { token, body: "{", headers: { "content-type": "application/json" } }));
    await attempt("browser traces, wrong shape", () => http(server.origin, "POST", "/api/observability/v1/traces", { token, json: { resourceSpans: 5 } }));
    await attempt("check accepted", () => rpc.call("server.checkOtlpEndpoint", { signal: "traces", url: `${fake.url}/v1/traces?key=REDACTED` }));
    await attempt("check other", () => rpc.call("server.checkOtlpEndpoint", { signal: "logs", url: `${fake.url}/other` }));
    await attempt("check refused", () => rpc.call("server.checkOtlpEndpoint", { signal: "metrics", url: "http://127.0.0.1:1/" }));
    await http(server.origin, "GET", "/api/auth/session?token=hush", { token, headers: { traceparent: "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01" } });
    stream.interrupt();
    await sleep(2500);
    await attempt("diagnostics", () => rpc.call("server.getTraceDiagnostics"));
    for (const [file, text] of Object.entries(options.traceFiles ?? {})) fs.writeFileSync(path.join(logs, file), text);
    if (options.traceFiles) await attempt("diagnostics of the other server's files", () => rpc.call("server.getTraceDiagnostics"));
    rpc.close();
    await sleep(500);
  } finally {
    const from = Date.now();
    await server.stop();
    stoppedMs = Date.now() - from;
  }
  const file = path.join(logs, "server.trace.ndjson");
  const traceText = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const result = {
    name,
    received: fake.received,
    traces: traceText.split("\n").filter(Boolean).map((line) => JSON.parse(line)),
    traceText,
    output: server.output(),
    answers,
    stoppedMs,
  };
  fake.close();
  removeRoot(server);
  return result;
};

if (process.argv[1]?.endsWith("record.ts")) {
  const [name, out, protocol] = process.argv.slice(2);
  const result = await record(name!, { protocol });
  fs.mkdirSync(out!, { recursive: true });
  fs.writeFileSync(path.join(out!, "received.json"), JSON.stringify(result.received.map((r) => ({ ...r, body: r.json ? undefined : r.body.toString("base64") })), null, 1));
  fs.writeFileSync(path.join(out!, "trace.ndjson"), result.traceText);
  fs.writeFileSync(path.join(out!, "output.txt"), result.output);
  fs.writeFileSync(path.join(out!, "answers.json"), JSON.stringify(result.answers, null, 1));
  console.log(`${name}: ${result.received.length} requests, ${result.traces.length} spans, stopped in ${result.stoppedMs} ms`);
  process.exit(0);
}
