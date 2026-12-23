// Device support against stand-in tools: the RPCs, the state subscription, an SSH device host and
// the hub proxy. Each group boots a server of its own on a fake machine (device/fixtures.ts).
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";

import { sleep } from "../../lib/clock.ts";
import { freePort } from "../../lib/server.ts";
import { http as request, PROTOCOL } from "../../lib/rpc.ts";
import { Side } from "../core.ts";
import { fakeMachine, type Machine } from "../device/fixtures.ts";
import type { Group } from "./index.ts";
import { handshake, mediaTicket, scoped } from "./preview.ts";

const ignore = ["revision", "openedAt", "readAt", "size", "date"];
const HUB = "HTTP * /api/device-hub";
const thread = "thread-device-1";

/** Runs `body` on a server of this side's kind with the fake machine, and keeps what it recorded. */
const onMachine = async (
  t: Side,
  body: (side: Side, machine: Machine) => Promise<void>,
  extra: (machine: Machine) => Promise<{ env?: Record<string, string>; settings?: object }> = async () => ({}),
) => {
  const machine = await fakeMachine();
  const side = new Side(t.target);
  side.api = t.api;
  side.forge = t.forge;
  fs.mkdirSync(path.join(machine.root, "home"), { recursive: true });
  try {
    const more = await extra(machine);
    await side.boot({ root: machine.root, env: { ...machine.env, ...more.env }, settings: { guestSharingEnabled: false, ...more.settings } });
    await body(side, machine);
  } finally {
    t.steps.push(...side.steps);
    for (const [method, payload] of side.sent) if (!t.sent.has(method)) t.sent.set(method, payload);
    side.client?.close();
    await side.server?.stop();
    machine.stop();
    fs.rmSync(machine.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
};

/** Follows `subscribeDeviceState` for the whole of `body`. */
const followed = async (t: Side, body: () => Promise<void>) => {
  const states: any[] = [];
  const subscription = (await t.rpc()).request("subscribeDeviceState", {}, (value: any) => states.push(value));
  if (!t.sent.has("subscribeDeviceState")) t.sent.set("subscribeDeviceState", {});
  await sleep(500);
  await body();
  await sleep(700);
  subscription.interrupt();
  return states;
};

// The device list is patched host by host as each answers, on both servers, so its order is a race.
const call = (t: Side, method: string, payload: unknown, label = "", extra: object = {}) =>
  t.call(method, payload, { label, ignore, timeoutMs: 60_000, sort: method.startsWith("device."), ...extra });

/** What a session without the hub's scopes, or none, is told. */
const refusals = async (t: Side) => {
  const reader = await scoped(t, ["orchestration:read"]);
  const none = await scoped(t, ["relay:read"]);
  const paths: Array<[string, string]> = [
    ["GET", "/api/devices"],
    ["GET", "/vendor/serve-emu/api"],
    ["GET", "/vendor/serve-sim/helper/x/stream.mjpeg"],
    ["POST", "/vendor/serve-emu/api/stream-mode"],
    ["POST", "/vendor/serve-emu/api/fold"],
    ["POST", "/vendor/serve-sim/api/screenshot"],
    ["POST", "/api/devices"],
    ["GET", "/vendor/serve-emu/webrtc/offer"],
    ["DELETE", "/vendor/serve-emu/api"],
    ["GET", "/api/devices/boot"],
    ["POST", "/api/devices/boot"],
    ["GET", "/vendor/serve-sim/exec"],
    ["GET", "/readyz"],
    ["GET", ""],
    ["GET", "/vendor/serve-emu/api/../exec"],
    ["GET", "/vendor/serve-sim/helper/a%2Fb/config"],
  ];
  for (const [who, token] of [["nobody", undefined], ["bad token", "nope"], ["no scope", none], ["read only", reader]] as const)
    for (const [method, url] of paths) {
      // Reads that reach the hub are recorded once, with the owner's token.
      if (who === "read only" && method === "GET" && (url === "/vendor/serve-emu/api" || url.endsWith("mjpeg"))) continue;
      await t.http(HUB, method, `/api/device-hub${url}`, { token, label: `${who} ${method} ${url}`, ignore: ["traceId", "date"] });
    }
  for (const url of ["/api/devices/ws", "/vendor/serve-emu/ws", "/vendor/serve-sim/helper/ws", "/vendor/serve-sim/api", "/api/devices"]) {
    const socket = `/api/device-hub${url}`;
    const answers = {
      nobody: await handshake(t.server.origin, socket),
      "no scope": await handshake(t.server.origin, socket, { authorization: `Bearer ${none}` }),
      "read only": await handshake(t.server.origin, socket, { authorization: `Bearer ${reader}` }),
    };
    for (const [who, answer] of Object.entries(answers))
      t.check("HTTP upgrade /api/device-hub", `${who} ${url}`, answer.status === 101, { status: answer.status });
    await t.http(HUB, "GET", socket, { token: t.token, label: `plain GET ${url}`, ignore: ["traceId", "headers"] });
  }
  await origins(t);
  return reader;
};

/** A request with the headers given as they are, `Host` included. */
const raw = (t: Side, url: string, headers: Record<string, string>) =>
  new Promise<number>((resolve) => {
    const req = http.request(new URL(url, t.server.origin), { headers, agent: false }, (res) => {
      res.resume();
      resolve(res.statusCode!);
    });
    req.on("upgrade", (res, socket) => {
      socket.destroy();
      resolve(res.statusCode!);
    });
    req.on("error", () => resolve(0));
    req.setTimeout(8_000, () => req.destroy());
    req.end();
  });

/** A browser's cookie counts only from the server's own origin. */
const origins = async (t: Side) => {
  const pairing = await request(t.server.origin, "POST", "/api/auth/pairing-token", { token: t.token, json: { scopes: ["orchestration:read", "orchestration:operate"] } });
  const session = await request(t.server.origin, "POST", "/api/auth/browser-session", { json: { credential: pairing.body.credential } });
  const cookie = String(session.headers["set-cookie"] ?? "").split(";")[0]!;
  const own = new URL(t.server.origin).host;
  const upgrade = { connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==" };
  const cases: Array<[string, Record<string, string>]> = [
    ["no origin", {}],
    ["own origin", { origin: t.server.origin }],
    ["another site", { origin: "http://evil.example" }],
    ["another local port", { origin: "http://127.0.0.1:1" }],
    ["opaque origin", { origin: "null" }],
    ["desktop app", { origin: "t3code://app" }],
    ["fetch says same origin", { origin: "http://evil.example", "sec-fetch-site": "same-origin" }],
    ["rebound host", { origin: "http://evil.example", host: "evil.example" }],
    ["forwarded host", { origin: "https://remote.example", "x-forwarded-host": "remote.example" }],
    ["foreign host, no origin", { host: "evil.example" }],
  ];
  for (const [label, headers] of cases) {
    const all = { cookie, host: own, ...headers };
    const read = await raw(t, "/api/device-hub/api/devices", all);
    const mutate = await raw(t, "/api/device-hub/vendor/serve-emu/api/stream-mode", all);
    const socket = await raw(t, "/api/device-hub/api/devices/ws", { ...all, ...upgrade });
    t.check(HUB, `cookie, ${label}`, read === 200, { read, mutate, socket });
  }
  const bearer = await raw(t, "/api/device-hub/api/devices", { authorization: `Bearer ${t.token}`, origin: "http://evil.example", host: "evil.example" });
  t.check(HUB, "bearer token from another origin", bearer === 200, { bearer });
  const forged = await raw(t, "/api/device-hub/api/devices", { host: own, cookie: `${cookie}x` });
  t.check(HUB, "forged cookie", forged === 200, { forged });
  const ticket = await raw(t, "/api/device-hub/api/devices?wsTicket=nope", {});
  t.check(HUB, "forged ticket", ticket === 200, { ticket });
};

/** A socket through the proxy: what the hub saw of the upgrade, what comes back and how it closes. */
const socket = async (t: Side, url: string, label: string) => {
  const ticket = await mediaTicket(t);
  const ws = new WebSocket(`${t.server.origin.replace("http", "ws")}/api/device-hub${url}${url.includes("?") ? "&" : "?"}wsTicket=${ticket}`);
  ws.binaryType = "arraybuffer";
  const got: unknown[] = [];
  let closed: number | undefined;
  ws.onmessage = (event) => {
    if (typeof event.data === "string") {
      try {
        got.push(JSON.parse(event.data));
      } catch {
        got.push(event.data);
      }
    } else got.push({ binary: Buffer.from(event.data as ArrayBuffer).length, sum: Buffer.from(event.data as ArrayBuffer).reduce((a, b) => a + b, 0) });
  };
  ws.onclose = (event) => (closed = event.code);
  const until = async (test: () => boolean) => {
    for (let i = 0; i < 400 && !test(); i++) await sleep(20);
  };
  await until(() => got.length > 0 || closed !== undefined);
  if (ws.readyState === WebSocket.OPEN) {
    ws.send("hello");
    ws.send(new Uint8Array(70_000).fill(7));
    await until(() => got.length >= 3 || closed !== undefined);
    ws.send("bye");
  }
  await until(() => closed !== undefined);
  t.check("HTTP upgrade /api/device-hub", label, got.length > 0, { got, closed: closed !== undefined });
};

/** The first bytes of a body that does not end. */
const streamed = (t: Side, url: string) =>
  new Promise<{ status: number; type: string; body: string }>((resolve) => {
    let body = "";
    const req = http.request(new URL(`/api/device-hub${url}`, t.server.origin), { headers: { authorization: `Bearer ${t.token}`, "x-t3-orchestration-protocol": `${PROTOCOL}` }, agent: false }, (res) => {
      res.on("data", (chunk) => (body += chunk));
      setTimeout(() => {
        resolve({ status: res.statusCode!, type: `${res.headers["content-type"]} | ${res.headers["cache-control"]} | ${res.headers["x-content-type-options"]}`, body });
        req.destroy();
      }, 1_500);
    });
    req.on("error", () => {});
    req.end();
  });

/** Expo and a Simlock pool as the fakes of tools/eas-e2e and lib/fakeSimlock.mjs play them. */
const cloud = () => {
  const running: ChildProcess[] = [];
  const serve = async (args: string[]) => {
    const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, FAKE_EXPO_TLS: "1" } });
    running.push(child);
    await new Promise((resolve) => child.stdout!.once("data", resolve));
  };
  let expo = "";
  let gateway = "";
  let log = "";
  return {
    stop: () => running.forEach((child) => child.kill()),
    expoCalls: async () => (await (await fetch(`${expo}/__calls`)).text()).split("\n").filter(Boolean).map((line) => JSON.parse(line)),
    gatewayCalls: () => (fs.existsSync(log) ? fs.readFileSync(log, "utf8").trim().split("\n") : []),
    gateway: () => gateway,
    prepare: async (machine: Machine) => {
      const [expoPort, gatewayPort] = [await freePort(), await freePort()];
      expo = `http://127.0.0.1:${expoPort}`;
      gateway = `http://127.0.0.1:${gatewayPort}`;
      log = path.join(machine.root, "gateway.log");
      const certs = path.join(machine.root, "expo");
      await serve([new URL("../../lib/fakeExpo.mjs", import.meta.url).pathname, `${expoPort}`, certs]);
      const pool = new URL("../../lib/fakeSimlock.mjs", import.meta.url).pathname;
      await serve([pool, "gateway", `${gatewayPort}`, log]);
      spawnSync(process.execPath, [pool, "install", path.join(machine.root, "base"), "0.21.41"]);
      return {
        env: { NODE_USE_ENV_PROXY: "1", HTTPS_PROXY: expo, https_proxy: expo, NO_PROXY: "127.0.0.1,localhost", no_proxy: "127.0.0.1,localhost", NODE_EXTRA_CA_CERTS: path.join(certs, "ca.pem"), EXPO_TOKEN: "fake-token" },
        settings: {
          easDeviceHosts: [{ kind: "eas", id: "cloud", label: "Cloud", appId: "app-1", maxSessionMinutes: 30, idleMinutes: 10, maxConcurrentSessions: 2 }],
          simlockDeviceHostsEnabled: true,
          simlockDeviceHosts: [{ kind: "simlock", id: "pool", label: "Pool", gatewayUrl: gateway, agentToken: "agent-token", maxLeases: 2, maxLeaseMinutes: 60 }],
        },
      };
    },
  };
};

/** Asks the server to stop, as a service manager does, and waits for it. */
const stopped = async (side: Side) => {
  side.client.close();
  process.kill(side.server.pid, "SIGTERM");
  for (let i = 0; i < 1_000; i++) {
    try {
      process.kill(side.server.pid, 0);
    } catch {
      return;
    }
    await sleep(20);
  }
};

export const deviceGroups: Group[] = [
  {
    name: "device.cloud",
    run: async (t) => {
      const fakes = cloud();
      try {
        await onMachine(
          t,
          async (side) => {
            await call(side, "device.easAccount", {}, "environment token");
            await call(side, "device.easAccount", { accessToken: "typed" }, "typed token");
            await call(side, "device.simlockIdentity", { gatewayUrl: fakes.gateway(), agentToken: "agent-token" }, "agent token");
            await call(side, "device.simlockIdentity", { gatewayUrl: fakes.gateway(), agentToken: "admin-token" }, "admin token");
            await call(side, "device.simlockIdentity", { gatewayUrl: fakes.gateway(), agentToken: "wrong" }, "unknown token");
            await call(side, "device.simlockIdentity", { gatewayUrl: fakes.gateway(), hostId: "pool" }, "saved token");
            const states = await followed(side, async () => {
              await call(side, "device.configure", { enabled: true, agentAccessEnabled: true }, "cloud: enable");
              await sleep(1_500);
              const listed = await call(side, "device.list", {}, "cloud: list", { sort: true });
              const on = (host: string) => listed?.devices?.find((device: any) => device.hostId === host && device.platform === "ios");
              for (const host of ["cloud", "pool"]) {
                const device = on(host);
                const opened = await call(side, "device.open", { threadId: thread, hostId: host, deviceId: device?.id ?? "none", platform: "ios" }, `open on ${host}`);
                const id = opened?.deviceId ?? "none";
                await side.http(HUB, "GET", `/api/device-hub/vendor/serve-sim/api?hostId=${host}`, { token: side.token, label: `${host} hub`, ignore: ["date"] });
                const ticket = await mediaTicket(side);
                const shot = await request(side.server.origin, "GET", `/api/device-hub/vendor/serve-sim/api/screenshot?hostId=${host}&device=${encodeURIComponent(id)}&wsTicket=${ticket}`);
                side.check(HUB, `${host} screenshot`, shot.status === 200, { status: shot.status, type: shot.headers["content-type"] });
                if (host === "cloud") {
                  // An Expo preview host is TLS: a stream that does not end, and the input socket.
                  const stream = await streamed(side, `/vendor/serve-sim/helper/${id}/stream.mjpeg?hostId=cloud`);
                  side.check(HUB, "cloud mjpeg over TLS", stream.status === 200, stream);
                  await socket(side, `/vendor/serve-sim/helper/ws?hostId=cloud&device=${id}`, "cloud socket over TLS");
                }
                await call(side, "device.close", { threadId: thread, hostId: host, shutdown: true }, `close on ${host}`);
              }
              await call(side, "device.configure", { enabled: false }, "cloud: disable");
            });
            side.check("subscribeDeviceState", "cloud statuses", true, {
              statuses: Object.fromEntries(["cloud", "pool"].map((host) => [host, [...new Set(states.map((s) => s.hostStatuses?.[host]?.status ?? "none"))]])),
            });
            // Sessions and leases are billed or held until released: stopping the server releases them.
            await call(side, "device.configure", { enabled: true }, "cloud: enable again");
            const again = await call(side, "device.list", {}, "cloud: list again", { sort: true });
            for (const host of ["cloud", "pool"]) {
              const device = again?.devices?.find((entry: any) => entry.hostId === host && entry.platform === "ios");
              await call(side, "device.open", { threadId: thread, hostId: host, deviceId: device?.id ?? "none", platform: "ios" }, `open on ${host} before stopping`);
            }
            await stopped(side);
            const operations = (await fakes.expoCalls()).filter((c: any) => c.operation).map((c: any) => `${c.operation} ${c.authorization}`);
            side.check("device.close", "what Expo was asked to stop", true, { stops: operations.filter((o: string) => o.startsWith("T3Stop")).length, creates: operations.filter((o: string) => o.startsWith("T3Create")).length });
            side.check("device.close", "leases the gateway saw released", true, { released: fakes.gatewayCalls().filter((line) => line.startsWith("DELETE")).length });
          },
          fakes.prepare,
        );
      } finally {
        fakes.stop();
      }
    },
  },
  {
    name: "device",
    run: (t) =>
      onMachine(t, async (side, machine) => {
        const states = await followed(side, async () => {
          await call(side, "device.list", {}, "off");
          await call(side, "device.open", { threadId: thread, deviceId: "Pixel_9", platform: "android" }, "off");
          await call(side, "device.detail", { deviceId: "Pixel_9" }, "off");
          await call(side, "device.close", { threadId: thread }, "nothing open");
          await call(side, "device.configure", { onboardingCompleted: true }, "onboarding");
          await call(side, "device.configure", { enabled: true }, "enable");
          await call(side, "device.list", {}, "enabled");
          await call(side, "device.list", { inspectOnly: true }, "inspect");
          await call(side, "device.list", { retryHostId: "nope" }, "retry unknown host");
          await call(side, "device.open", { threadId: thread, deviceId: "SIM-1", platform: "ios" }, "no ios here");
          await call(side, "device.open", { threadId: thread, deviceId: "ghost", platform: "android" }, "unknown device");
          await call(side, "device.open", { threadId: thread, deviceId: "Pixel_9", platform: "android", hostId: "nope" }, "unknown host");
          await call(side, "device.open", { threadId: thread, deviceId: "Pixel_9", platform: "android" }, "boot an AVD");
          await call(side, "device.detail", { deviceId: "emulator-5554" }, "android");
          await call(side, "device.detail", { deviceId: "ghost" }, "unknown device");
          for (const action of [
            { type: "setAppearance", value: "dark" },
            { type: "setTextSize", value: "large" },
            { type: "setToggle", setting: "reduceMotion", value: true },
            { type: "setToggle", setting: "networkEnabled", value: false },
            { type: "setToggle", setting: "voiceOver", value: true },
            { type: "setOrientation", value: "landscape_left" },
            { type: "setLocation", latitude: 52.5, longitude: 13 },
            { type: "clearLocation" },
            { type: "setPermission", appId: "com.example.app", permission: "photos", decision: "grant" },
            { type: "setPermission", appId: "com.example.app", permission: "faceid", decision: "grant" },
            { type: "openUrl", url: "exp://host/--/a b?c='d'" },
            { type: "launchApp", appId: "com.example.app" },
            { type: "terminateApp", appId: "com.example.broken" },
            { type: "setLiquidGlass", value: "clear" },
            { type: "shake" },
            { type: "sendPush", appId: "com.example.app", payload: "hi" },
          ])
            await call(side, "device.action", { deviceId: "emulator-5554", ...action }, JSON.stringify(action));
          side.check("device.action", "what reached adb", true, { calls: machine.calls().filter((line) => /^adb .*(shell (cmd|settings put|svc|pm|am|monkey)|emu (geo|sensor))/.test(line)) });
          await call(side, "device.close", { threadId: thread, deviceId: "emulator-5554" }, "close");
          await call(side, "device.open", { threadId: thread, deviceId: "emulator-5554", platform: "android" }, "open a booted device");
          await call(side, "device.close", { threadId: thread, shutdown: true }, "close and shut down");
          await call(side, "device.shutdown", { deviceId: "emulator-5554", platform: "android" }, "again");
          await call(side, "device.list", { updateTool: "hub" }, "update hub");
          await call(side, "device.configure", { agentAccessEnabled: true }, "agent access");
          await call(side, "device.configure", { agentAccessEnabled: false }, "agent access off");
          await call(side, "device.easAccount", {}, "no credential");
          await call(side, "device.simlockIdentity", {}, "no gateway");
          await call(side, "device.configure", { enabled: false }, "disable");
        });
        side.check("subscribeDeviceState", "first", states.length > 0, { state: states[0] && { ...states[0], revision: 0 } });
        const statuses = [...new Set(states.map((s) => s.hostStatus))];
        side.check("subscribeDeviceState", "host statuses seen", true, { statuses });
        side.check("subscribeDeviceState", "a boot was announced", states.some((s) => s.bootingDevices?.length === 1));
        const last = states.at(-1);
        side.check("subscribeDeviceState", "last", last !== undefined, { state: last && { ...last, revision: 0 } });
        side.check("subscribeDeviceState", "revisions rise", states.every((s, i) => i === 0 || s.revision > states[i - 1].revision));
        const hub = machine.calls().filter((line) => line.startsWith("hub "));
        side.check("device.list", "how the hub was run", true, { run: [...new Set(hub.filter((line) => line.startsWith("hub --")))] });
        side.check("device.list", "helpers stopped with support off", true, { daemonStops: machine.calls().some((line) => line === "agent daemon stop") });
      }),
  },
  {
    name: "device.ssh",
    run: (t) =>
      onMachine(t, async (side, machine) => {
        const host = machine.sshHost;
        await call(side, "device.testHost", host, "probe", { shape: false });
        await call(side, "device.testHost", { ...host, id: "gone", port: 1 }, "refused");
        const states = await followed(side, async () => {
          await call(side, "server.updateSettings", { patch: { deviceHosts: [host, { ...host, id: "self", label: "Self", target: "127.0.0.1", port: 22 }] } }, "add hosts", { as: "device.configure", shape: true });
          // The TypeScript server takes settings changes up on a stream of its own.
          await sleep(1_500);
          await call(side, "device.configure", { enabled: true }, "enable with an ssh host");
          await call(side, "device.open", { threadId: thread, hostId: "box", deviceId: "Pixel_9", platform: "android" }, "open over ssh");
          await call(side, "device.detail", { hostId: "box", deviceId: "emulator-5554" }, "over ssh");
          await call(side, "device.action", { hostId: "box", deviceId: "emulator-5554", type: "setAppearance", value: "dark" }, "over ssh");
          await side.http(HUB, "GET", "/api/device-hub/api/devices?hostId=box", { token: side.token, label: "ssh host devices" });
          await side.http(HUB, "GET", "/api/device-hub/vendor/serve-emu/api?hostId=box&x=1%202", { token: side.token, label: "ssh host headers", ignore: ["user-agent", "date"] });
          await side.http(HUB, "GET", "/api/device-hub/api/devices?hostId=nope", { token: side.token, label: "unknown host" });
          await socket(side, "/vendor/serve-emu/ws?hostId=box", "ssh host socket");
          await call(side, "device.close", { threadId: thread, shutdown: true }, "close over ssh");
          await call(side, "server.updateSettings", { patch: { deviceHosts: [] } }, "remove hosts", { as: "device.configure", shape: true });
          await sleep(1_000);
          await call(side, "device.list", {}, "after removal");
        });
        side.check("subscribeDeviceState", "ssh statuses", true, { statuses: [...new Set(states.map((s) => s.hostStatuses?.box?.status ?? "none"))] });
        side.check("device.list", "the ssh host installed its tools", true, { installs: machine.calls("remote").filter((line) => line.startsWith("npm install")) });
      }),
  },
  {
    name: "device.cleanup",
    run: (t) =>
      onMachine(t, async (side, machine) => {
        const projectId = await side.projectId();
        await call(side, "device.configure", { enabled: true, agentAccessEnabled: true }, "for cleanup");
        const command = (type: string, body: object) =>
          side.call("orchestration.dispatchCommand", { type, commandId: randomUUID(), ...body }, { as: "device.close", label: `${type} for cleanup`, shape: true });
        for (const [type, id] of [["thread.settle", "thread-settled"], ["thread.archive", "thread-archived"], ["thread.delete", "thread-deleted"]]) {
          await command("thread.create", { createdBy: "user", creationSource: "web", threadId: id, projectId, title: id, modelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" }, runtimeMode: "full-access", interactionMode: "default", branch: null, worktreePath: null });
          const states = await followed(side, async () => {
            await call(side, "device.open", { threadId: id, deviceId: "Pixel_9", platform: "android" }, `open for ${type}`);
            await command(type!, { threadId: id });
            await sleep(1_500);
          });
          side.check("device.close", `${type} releases the claim`, states.at(-1)?.sessions.length === 0, { sessions: states.at(-1)?.sessions.map((s: any) => s.threadId), booted: states.at(-1)?.devices.map((d: any) => d.booted) });
        }
        // Stopping the server stops the hubs it started and the agent daemons, which are detached,
        // here and on the SSH host.
        await side.call("server.updateSettings", { patch: { deviceHosts: [machine.sshHost] } }, { as: "device.shutdown", label: "add the ssh host", shape: true });
        await sleep(1_500);
        await call(side, "device.open", { threadId: thread, hostId: "box", deviceId: "Pixel_9", platform: "android" }, "open over ssh before stopping", { as: "device.shutdown" });
        const recorded = () =>
          spawnSync("find", [machine.root, "-name", "hub.json", "-o", "-name", "daemon.json"], { encoding: "utf8" })
            .stdout.split("\n")
            .filter(Boolean)
            .sort()
            .map((file) => ({ name: path.basename(file), where: file.includes("/remote/") ? "ssh" : "local", pid: JSON.parse(fs.readFileSync(file, "utf8")).pid as number }));
        const alive = (pid: number) => {
          try {
            return pid > 0 && process.kill(pid, 0);
          } catch {
            return false;
          }
        };
        const helpers = recorded();
        const before = helpers.filter((h) => alive(h.pid)).map((h) => `${h.where} ${h.name}`);
        await stopped(side);
        for (let i = 0; i < 500 && helpers.some((h) => alive(h.pid)); i++) await sleep(20);
        const left = helpers.filter((h) => alive(h.pid)).map((h) => `${h.where} ${h.name}`);
        side.check("device.shutdown", "stopping the server leaves no helper", left.length === 0, { before, left });
      }),
  },
  {
    name: "deviceHub",
    run: (t) =>
      onMachine(t, async (side, machine) => {
        await call(side, "device.configure", { enabled: true }, "for the hub");
        await side.http(HUB, "GET", "/api/device-hub/api/devices", { token: side.token, label: "before the hub runs" });
        await call(side, "device.list", {}, "start the hub");
        await refusals(side);
        await side.http(HUB, "GET", "/api/device-hub/api/devices", { token: side.token, label: "devices" });
        await side.http(HUB, "HEAD", "/api/device-hub/api/devices", { token: side.token, label: "head" });
        await side.http(HUB, "GET", "/api/device-hub/vendor/serve-emu/api?b=2&wsTicket=x&a=%2F+z&hostId=local", {
          token: side.token,
          headers: { origin: side.server.origin, "x-custom": "yes", cookie: "secret=1", "x-forwarded-proto": "https", dpop: "p" },
          label: "forwarded headers",
          ignore: ["user-agent", "date"],
        });
        await side.http(HUB, "POST", "/api/device-hub/vendor/serve-emu/api/stream-mode", { token: side.token, json: { mode: "h264" }, label: "post", ignore: ["user-agent", "date"] });
        await side.http(HUB, "POST", "/api/device-hub/vendor/serve-sim/helper/x/webrtc/offer", { token: await scoped(side, ["orchestration:read"]), json: { sdp: "v=0" }, label: "read scope signals webrtc", ignore: ["user-agent", "date"] });
        await side.http(HUB, "GET", "/api/device-hub/vendor/serve-sim/api", { token: side.token, label: "stripped headers", ignore: ["date"] });
        await side.http(HUB, "GET", "/api/device-hub/vendor/serve-emu/api/fold", { token: side.token, label: "upstream 404", ignore: ["date"] });
        await side.http(HUB, "GET", "/api/device-hub/vendor/serve-emu/api/screenshot?device=emulator-5554", { token: side.token, label: "screenshot of a missing device" });
        await call(side, "device.open", { threadId: thread, deviceId: "Pixel_9", platform: "android" }, "for a screenshot");
        const ticket = await mediaTicket(side);
        const shot = await request(side.server.origin, "GET", `/api/device-hub/vendor/serve-emu/api/screenshot?device=emulator-5554&wsTicket=${ticket}`);
        side.check(HUB, "screenshot with a media ticket", shot.status === 200, { status: shot.status, type: shot.headers["content-type"], cache: shot.headers["cache-control"] });
        const stream = await streamed(side, "/vendor/serve-sim/helper/x/stream.mjpeg");
        side.check(HUB, "mjpeg repeats a still frame", stream.status === 200, stream);
        for (const url of ["/api/devices/ws", "/vendor/serve-emu/ws?device=emulator-5554", "/vendor/serve-sim/helper/ws"]) await socket(side, url, url);
        side.check(HUB, "what reached the hub", true, { seen: machine.calls().filter((line) => /^hub (upgrade|[A-Z]+ )/.test(line) && !line.includes("/api/devices ")).sort() });
        // A revoked session loses its open sockets.
        const gone = await scoped(side, ["orchestration:read", "orchestration:operate"]);
        const open = new WebSocket(`${side.server.origin.replace("http", "ws")}/api/device-hub/api/devices/ws?wsTicket=${await mediaTicket(side, gone)}`);
        let closed = false;
        open.onclose = () => (closed = true);
        await sleep(800);
        // A session token is its claims and their signature.
        const sessionId = gone.split(".").map((part) => Buffer.from(part, "base64url").toString()).map((text) => /"sid":"([^"]+)"/.exec(text)?.[1]).find(Boolean);
        await request(side.server.origin, "POST", "/api/auth/clients/revoke", { token: side.token, json: { sessionId } });
        for (let i = 0; i < 200 && !closed; i++) await sleep(20);
        side.check(HUB, "revocation closes a socket", closed, { found: sessionId !== undefined });
      }),
  },
];
