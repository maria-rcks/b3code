// node telemetry/compare.ts [--candidate blood]
// Records the TypeScript server and the candidate over the same workload and compares what each sent to
// a local fake collector and wrote to its trace file. Nothing leaves the machine: every endpoint both
// servers know is the fake's.
import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as path from "node:path";

import { exchange, Rpc } from "../lib/rpc.ts";
import { removeRoot, start, target } from "../lib/server.ts";
import type { Received } from "./collector.ts";
import { record, type Recording } from "./record.ts";

const at = process.argv.indexOf("--candidate");
const candidate = at === -1 ? "blood" : process.argv[at + 1]!;
let failures = 0;
const check = (name: string, run: () => void) => {
  try {
    run();
    console.log(`ok   ${name}`);
  } catch (error) {
    failures++;
    console.log(`FAIL ${name}\n${String((error as Error).message).slice(0, 1500)}`);
  }
};

/** Keys in order and the type of every value. */
const shape = (value: any): any =>
  Array.isArray(value)
    ? value.map(shape)
    : value !== null && typeof value === "object"
      ? Object.entries(value).map(([key, item]) => [key, shape(item)])
      : typeof value;

/** Sent for a browser, rather than about the server itself. */
const isBrowser = (x: Received) => !x.body.includes("t3code-server");
const spans = (r: Recording) =>
  r.received
    .filter((x) => x.path.startsWith("/v1/traces") && x.json && !isBrowser(x))
    .flatMap((x) => x.json.resourceSpans.flatMap((s: any) => s.scopeSpans.flatMap((y: any) => y.spans)));
const last = (r: Recording, to: string) => r.received.filter((x) => x.path.startsWith(to) && x.json).at(-1)!.json;
const metric = (r: Recording, name: string) =>
  last(r, "/v1/metrics").resourceMetrics[0].scopeMetrics[0].metrics.find((m: any) => m.name === name);
const keys = (list: any[]) => list.map((x) => x.key);

const [ts, own] = await Promise.all([record("ts-src"), record(candidate)]);
// Node adds its own heap growth to whatever span was open when it grew.
const HEAP = "memory.heap_growth_bytes";
for (const line of ts.traces) delete line.attributes[HEAP];
for (const request of ts.received)
  for (const resource of request.json?.resourceSpans?.length ? request.json.resourceSpans : [])
    for (const scope of resource.scopeSpans)
      for (const span of scope.spans) if (span.attributes) span.attributes = span.attributes.filter((x: any) => x.key !== HEAP);
const both = [ts, own] as const;
const same = (name: string, of: (r: Recording) => unknown) => check(name, () => assert.deepEqual(of(own), of(ts)));

for (const event of ["server.boot.heartbeat", "install.owner_observed", "feature.used"])
  same(`analytics: ${event}`, (r) => {
    const batch = r.received.filter((x) => x.path === "/batch/").flatMap((x) => x.json.batch);
    const { uuid, distinct_id, timestamp, properties, ...rest } = batch.find((x: any) => x.event === event);
    assert.match(uuid, /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.match(distinct_id, /^[0-9a-f]{64}$/);
    assert.equal(properties.installId, distinct_id);
    assert.equal(new Date(timestamp).toISOString(), timestamp);
    return { ...rest, order: Object.keys(batch.find((x: any) => x.event === event)), properties: { ...properties, installId: "" }, names: Object.keys(properties) };
  });
same("analytics: envelope", (r) => {
  const request = r.received.find((x) => x.path === "/batch/")!;
  return [Object.keys(request.json), request.json.api_key, request.headers["content-type"]];
});

for (const name of ["ws.rpc.server.probe", "ws.rpc.server.checkOtlpEndpoint", "ws.rpc.subscribeServerLifecycle"]) {
  same(`OTLP span: ${name}`, (r) => shape(spans(r).find((x) => x.name === name)));
  same(`OTLP span attributes: ${name}`, (r) => spans(r).find((x) => x.name === name).attributes);
  same(`trace line: ${name}`, (r) => {
    const line = r.traces.find((x) => x.name === name);
    return [shape(line), line.attributes, line.exit._tag, line.kind];
  });
}
// The TypeScript server also knows the peer's address.
const drop = (attributes: Record<string, any>) => {
  const { "client.address": _, ...rest } = attributes;
  return Object.fromEntries(
    Object.entries(rest).map(([key, value]) => [key, String(value).replace(/:\d{5}\b/, ":PORT").replace(/^\d{5}$/, "PORT").replace(/wsTicket=[^&]+/, "wsTicket=X")]),
  );
};
for (const [route, method] of [["/oauth/token", "POST"], ["/api/auth/session", "GET"], ["/ws", "GET"]])
  same(`trace line: ${method} ${route}`, (r) => {
    const line = r.traces.find((x) => x.attributes["http.route"] === route);
    if (route === "/ws") delete line.attributes["user_agent.original"]; // The candidate does not know it there.
    return [line.name, line.kind, drop(line.attributes), line.exit._tag, line.parentSpanId, Object.keys(line)];
  });
check("credentials stay out of files and exports", () => {
  for (const r of both) {
    const text = r.traceText + r.received.map((x) => x.body.toString()).join("");
    assert.doesNotMatch(text, /wsTicket=(?!<redacted>|REDACTED)[^&"]+/);
    assert.doesNotMatch(text, /token=hush/);
  }
});
same("browser spans in the trace file", (r) => r.traces.filter((x) => x.type === "otlp-span"));
same("browser spans forwarded", (r) =>
  r.received.filter((x) => x.path.startsWith("/v1/traces") && x.json && isBrowser(x)).map((x) => [x.body.toString(), x.headers["x-scope"], x.headers["content-type"]]));

same("OTLP resource keys", (r) => keys(last(r, "/v1/metrics").resourceMetrics[0].resource.attributes));
same("OTLP resource, operator values", (r) =>
  last(r, "/v1/metrics").resourceMetrics[0].resource.attributes.filter((x: any) => !/^(telemetry\.sdk|process\.runtime|service\.instance)/.test(x.key)));
const byMethod = (m: any, method: string) => m.dataPoints.filter((p: any) => p.attributes.some((a: any) => a.value.stringValue === method));
same("metric: t3_rpc_requests_total", (r) => {
  const { sum, ...rest } = metric(r, "t3_rpc_requests_total");
  return [rest, sum.aggregationTemporality, sum.isMonotonic, byMethod(sum, "server.probe").map((p: any) => ({ ...p, startTimeUnixNano: 0, timeUnixNano: 0 })), byMethod(sum, "subscribeServerLifecycle").map((p: any) => p.attributes)];
});
same("metric: t3_rpc_request_duration", (r) => {
  const { histogram, ...rest } = metric(r, "t3_rpc_request_duration");
  const [point] = byMethod(histogram, "server.probe");
  assert.equal(point.bucketCounts.reduce((a: number, b: number) => a + b), point.count);
  return [rest, histogram.aggregationTemporality, shape({ ...point, min: 0.5, max: 0.5, sum: 0.5 }), point.explicitBounds, point.count, point.attributes];
});
same("OTLP log records", (r) => {
  const logs = r.received.filter((x) => x.path === "/v1/logs" && x.json).flatMap((x) => x.json.resourceLogs[0].scopeLogs[0].logRecords);
  const { attributes, body, traceId, spanId, ...rest } = logs.find((x: any) => JSON.stringify(x.body).includes("Failed to decode browser OTLP traces"));
  return [shape(rest), rest.severityNumber, rest.severityText];
});
same("OTLP request headers", (r) => {
  const { headers } = r.received.find((x) => x.path.startsWith("/v1/metrics"))!;
  return [headers["x-scope"], headers["content-type"], `${headers["user-agent"]}`.replace(/-JavaScript-Effect-|-t3-blood-/, "-SDK-").replace(/\/.*/, "")];
});
for (const [label, answer] of Object.entries(ts.answers)) {
  if (label === "config" || label === "diagnostics") continue;
  const plain = (x: any) => JSON.parse(JSON.stringify(x.status ? { status: x.status, body: { ...x.body, traceId: 0 } } : { ...x, latencyMs: x.latencyMs === undefined ? undefined : 0 }));
  check(`answer: ${label}`, () => assert.deepEqual(plain(own.answers[label]), plain(answer)));
}
same("config: observability", (r) => JSON.parse(JSON.stringify(r.answers.config.observability).replace(/127\.0\.0\.1:\d+/g, "HOST").replace(/t3h-\w+/g, "DIR")));

/** What neither recording is sure to hold: log events, failures of both kinds, ties and damage. */
const written = () => {
  const line = (i: number, more: object) =>
    JSON.stringify({ type: "effect-span", name: `n${i % 13}`, traceId: `t${i}`, spanId: `s${i}`, startTimeUnixNano: `${1_700_000_000_000_000_000n + BigInt(i) * 7_000_001n}`, endTimeUnixNano: `${1_700_000_000_000_000_000n + BigInt(i % 40) * 9_000_001n}`, durationMs: (i * 37) % 1500 + 0.25, attributes: {}, events: [], ...more });
  const event = (level: unknown, at: string, name: unknown = `log ${level}`) => ({ name, timeUnixNano: at, attributes: { "effect.logLevel": level } });
  return [
    ...Array.from({ length: 120 }, (_, i) =>
      line(i, {
        exit: i % 5 === 0 ? { _tag: "Failure", cause: ` boom ${i % 3}\n` } : i % 7 === 0 ? { _tag: "Interrupted", cause: "x" } : { _tag: "Success" },
        events: i % 4 === 0 ? [event(["INFO", "WARN", "Error", "FATAL", "warning"][i % 5], `${1_700_000_000_000_000_000n + BigInt(i) * 1_000_000n}`), event("DEBUG", "x"), event("ERROR", "", ""), event(7, "1"), null, 5] : [],
        attributes: i % 7 === 0 ? { "rpc.method": i % 2 ? "orchestration.subscribeShell" : "server.probe" } : {},
      })),
    line(200, { type: "otlp-span", status: { code: "2", message: " bad " } }),
    line(201, { status: { code: "2" } }),
    line(202, { status: { code: "1", message: "Interrupted" } }),
    line(203, { attributes: { "effect.fiber.interrupted": true } }),
    line(204, { exit: { _tag: "Failure" } }),
    line(205, { durationMs: null }), line(206, { name: "  " }), line(207, { endTimeUnixNano: "soon" }), line(208, { startTimeUnixNano: "soon" }),
    "[]", "null", "{", "", "   ", '{"name":"\\ud800"}',
  ].join("\n") + "\r\n";
};

// Each server reads both servers' files, while writing none itself.
const readers = await Promise.all(
  ["ts-src", candidate].map(async (name) => {
    const server = await start(target(name), 1, { env: { T3CODE_TRACE_MIN_LEVEL: "None" } });
    const rpc = await Rpc.connect(server.origin, await exchange(server.origin, server.credential));
    const read = async (text: string) => {
      const logs = path.join(server.baseDir, "userdata/logs");
      fs.mkdirSync(logs, { recursive: true });
      const cut = Math.floor(text.length / 2);
      const middle = text.indexOf("\n", cut) + 1;
      fs.writeFileSync(path.join(logs, "server.trace.ndjson.1"), text.slice(0, middle));
      fs.writeFileSync(path.join(logs, "server.trace.ndjson"), `${text.slice(middle)}not json\n{"name":1}\n`);
      const answer = await rpc.call("server.getTraceDiagnostics");
      return JSON.parse(JSON.stringify({ ...answer, readAt: 0 }).replaceAll(server.root, "ROOT"));
    };
    const answers = { ts: await read(ts.traceText), own: await read(own.traceText), written: await read(written()) };
    rpc.close();
    await server.stop();
    removeRoot(server);
    return answers;
  }),
);
check("both read the TypeScript server's trace file the same", () => {
  assert.ok(readers[0]!.ts.recordCount > 100);
  assert.deepEqual(readers[1]!.ts, readers[0]!.ts);
});
check("both read the candidate's trace file the same", () => {
  assert.equal(readers[0]!.own.recordCount, own.traces.length);
  assert.equal(readers[0]!.own.parseErrorCount, 2);
  assert.deepEqual(readers[1]!.own, readers[0]!.own);
});

check("both read hand-written lines the same", () => {
  assert.ok(Object.keys(readers[0]!.written.logLevelCounts).length > 5);
  assert.deepEqual(readers[1]!.written, readers[0]!.written);
});

// Protobuf: the same browser batch must come out byte for byte, and the servers' own exports must use
// the same fields.
const [pts, pown] = await Promise.all([record("ts-src", { protocol: "http/protobuf" }), record(candidate, { protocol: "http/protobuf" })]);
const forwarded = (r: Recording) => r.received.filter((x) => x.path.startsWith("/v1/traces") && isBrowser(x)).map((x) => x.body.toString("hex"));
check("protobuf: a browser batch, byte for byte", () => {
  const [whole] = forwarded(pts);
  assert.ok(whole!.length > 1000);
  assert.ok(forwarded(pown).includes(whole!));
});

type Field = [number, number, Buffer | bigint];
const fields = (b: Buffer): Field[] => {
  const out: Field[] = [];
  let i = 0;
  const varint = () => {
    let value = 0n;
    for (let shift = 0n; ; shift += 7n) {
      const byte = b[i++]!;
      value |= BigInt(byte & 127) << shift;
      if (byte < 128) return value;
    }
  };
  while (i < b.length) {
    const tag = Number(varint());
    const wire = tag & 7;
    if (wire === 0) out.push([tag >> 3, wire, varint()]);
    else if (wire === 1) out.push([tag >> 3, wire, b.subarray(i, (i += 8))]);
    else if (wire === 5) out.push([tag >> 3, wire, b.subarray(i, (i += 4))]);
    else {
      const size = Number(varint());
      out.push([tag >> 3, wire, b.subarray(i, (i += size))]);
    }
  }
  assert.equal(i, b.length);
  return out;
};
const inside = (b: Buffer, ...path: number[]): Buffer[] =>
  path.reduce((all, field) => all.flatMap((x) => fields(x).filter((f) => f[0] === field).map((f) => f[2] as Buffer)), [b]);
const layout = (b: Buffer) => fields(b).map(([field, wire]) => `${field}:${wire}`).join(" ");
const named = (list: Buffer[], field: number, name: string) => list.find((x) => fields(x).some((f) => f[0] === field && `${f[2]}` === name))!;
for (const [what, to, of] of [
  ["span", "/v1/traces", (b: Buffer) => named(inside(b, 1, 2, 2), 5, "ws.rpc.server.probe")],
  ["metric", "/v1/metrics", (b: Buffer) => named(inside(b, 1, 2, 2), 1, "t3_rpc_request_duration")],
] as const)
  check(`protobuf: the fields of a ${what}`, () => {
    const pick = (r: Recording) =>
      r.received.filter((x) => x.path.startsWith(to) && x.headers["content-type"] === "application/x-protobuf" && !isBrowser(x)).map((x) => of(x.body)).find(Boolean)!;
    assert.equal(layout(pick(pown)), layout(pick(pts)));
    if (what === "metric") assert.equal(layout(inside(pick(pown), 9, 1)[0]!), layout(inside(pick(pts), 9, 1)[0]!));
  });

console.log(`${candidate} stopped in ${own.stoppedMs} ms, the TypeScript server in ${ts.stoppedMs} ms`);
console.log(failures === 0 ? "PASS" : `${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
