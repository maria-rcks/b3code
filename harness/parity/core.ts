// Records what one server answers to a scripted list of calls, with volatile values normalized.
import * as fs from "node:fs";
import * as path from "node:path";

import { createProject, launchThread, watchThread } from "../lib/client.ts";
import { sleep } from "../lib/clock.ts";
import { startFakeApi, type FakeApi } from "../lib/fakeApi.ts";
import { exchange, http, Rpc, type Exit, type HttpResult } from "../lib/rpc.ts";
import { CHECKOUT, makeRepo, git, start, removeRoot, type Server, type Target } from "../lib/server.ts";
import { startForge, type Forge } from "./forgeClient.ts";

export interface Options {
  /** Report under this method name. */
  as?: string;
  label?: string;
  /** Compare keys and types only: for values that describe this machine or moment. */
  shape?: boolean;
  /** Keys whose values are not compared. */
  ignore?: string[];
  /** Keys left out altogether: for members either side may or may not have yet. */
  omit?: string[];
  /** Keys whose whole subtree is compared by shape. */
  shapeKeys?: string[];
  /** Order of arrays is not part of the contract here. */
  sort?: boolean;
  /** Call with a token that holds only these scopes. */
  timeoutMs?: number;
}

export interface Step {
  method: string;
  label: string;
  outcome: "success" | "error";
  result: unknown;
  notImplemented: boolean;
}

const NOT_IMPLEMENTED = /not[ _-]?(yet[ _-])?(implemented|ported|supported by this server)|unimplemented|unknown (request )?(tag|method)/i;

export class Side {
  target: Target;
  api!: FakeApi;
  forge!: Forge;
  server!: Server;
  token!: string;
  client!: Rpc;
  steps: Step[] = [];
  /** Payloads that reached the server, replayed with no privilege to compare permission checks. */
  sent = new Map<string, unknown>();
  blocked = new Map<string, string>();
  private memo = new Map<string, Promise<any>>();
  restarts = 0;

  constructor(target: Target) {
    this.target = target;
  }

  /** `extra` adds to the server's environment and settings, for a group with a server of its own. */
  async boot(extra: { root?: string; env?: Record<string, string>; settings?: object } = {}) {
    this.api ??= await startFakeApi();
    this.forge ??= await startForge();
    this.memo.clear();
    this.server = await start(this.target, this.api.port, {
      root: extra.root,
      env: { ...this.forge.env, ...extra.env },
      settings: {
        textGenerationModelSelection: { instanceId: "claudeAgent", model: "claude-haiku-4-5" },
        enableProviderUpdateChecks: false,
        // Off by default; on, their methods do something more than refuse.
        guestSharingEnabled: true,
        linkedEnvironmentsEnabled: true,
        providerInstances: {
          devReplay: {
            driver: "acpRegistry",
            displayName: "Replay (dev)",
            config: {
              source: "local",
              commandPath: process.execPath,
              commandArgs: [path.join(CHECKOUT, "apps/server/scripts/dev-replay-agent.ts")],
            },
          },
        },
        ...extra.settings,
      },
    });
    this.token = await exchange(this.server.origin, this.server.credential);
    this.client = await Rpc.connect(this.server.origin, this.token);
  }

  async close() {
    this.client?.close();
    await this.server?.stop();
    if (this.server) removeRoot(this.server);
    this.forge?.stop();
    this.api?.stop();
  }

  get root() {
    return this.server.root;
  }
  get project() {
    return this.server.project;
  }
  path(...parts: string[]) {
    return path.join(this.root, ...parts);
  }

  /** A connection that survives a server that closed or crashed. */
  async rpc(): Promise<Rpc> {
    if (this.client.socket.readyState === WebSocket.OPEN) return this.client;
    try {
      this.client = await Rpc.connect(this.server.origin, this.token);
    } catch {
      console.error(`${this.target.name}: server gone, restarting\n${this.server.output().slice(-1500)}`);
      this.restarts++;
      await this.server.stop();
      await this.boot();
    }
    return this.client;
  }

  private once<A>(key: string, make: () => Promise<A>): Promise<A> {
    let value = this.memo.get(key);
    if (!value) this.memo.set(key, (value = make()));
    return value;
  }

  projectId() {
    return this.once("project", async () => createProject(await this.rpc(), this.project));
  }

  /** A second project whose origin is the fake GitHub, on a branch with an open pull request. */
  forgeProject() {
    return this.once("forge", async () => {
      const dir = makeRepo(this.path("forge-project"));
      await this.forge.setup(dir);
      return { dir, id: await createProject(await this.rpc(), dir) };
    });
  }

  /** A finished Claude thread that edited a file, so it has turns, items and a checkpoint. */
  thread() {
    return this.once("thread", async () => {
      const rpc = await this.rpc();
      const projectId = await this.projectId();
      const thread = await launchThread(rpc, projectId, "Edit a file. [[edit-files]] bench-run-1");
      const watch = await watchThread(rpc, thread.threadId);
      await watch.runDone(thread.messageId, 60_000);
      watch.interrupt();
      await sleep(500);
      return { id: thread.threadId, messageId: thread.messageId, projectId };
    });
  }

  /**
   * Waits until the provider checks a server started with are over: until then a status message or a version
   * advisory is there or not by how far a check has come.
   */
  async providersSettled() {
    let last = "";
    let still = 0;
    for (let i = 0; i < 60 && still < 6; i++) {
      const config: any = await (await this.rpc()).call("server.getConfig", {});
      const now = JSON.stringify((config.providers ?? []).map((p: any) => [p.instanceId, p.status, p.message ?? null, p.versionAdvisory?.status ?? null, p.usageLimits === undefined]));
      still = now === last ? still + 1 : 0;
      last = now;
      await sleep(1_000);
    }
  }

  /** The thread once its runs have ended and their checkpoint is stored, or as it is after ten seconds. */
  async checkpointed(threadId: string): Promise<any> {
    let projection: any;
    for (let i = 0; i < 100; i++) {
      projection = await (await this.rpc()).call("orchestration.getThreadProjection", { threadId });
      const at = projection.projection ?? projection;
      const ended = (at.runs ?? []).every((r: any) => ["completed", "failed", "interrupted", "cancelled"].includes(r.status));
      if (ended && (at.turnItems ?? []).some((item: any) => item.type === "checkpoint")) break;
      await sleep(100);
    }
    return projection;
  }

  private record(method: string, label: string, outcome: Step["outcome"], value: unknown, options: Options) {
    // Errors are the contract's own words even where a success value only compares by shape.
    const http = typeof (value as any)?.status === "number";
    const normalized = this.normalize(value, outcome === "error" && !http ? { ...options, shape: false } : options);
    this.steps.push({
      method,
      label,
      outcome,
      result: normalized,
      notImplemented: outcome === "error" && NOT_IMPLEMENTED.test(JSON.stringify(value) ?? ""),
    });
  }

  /** Makes a call and records it; returns the raw success value, or undefined. */
  async call(method: string, payload: unknown = {}, options: Options = {}): Promise<any> {
    const name = options.as ?? method;
    const label = options.label ?? "";
    if (!this.sent.has(method)) this.sent.set(method, payload);
    const rpc = await this.rpc();
    const request = rpc.request(method, payload);
    const exit = await Promise.race([request.done, sleep(options.timeoutMs ?? 20_000).then(() => undefined)]);
    if (exit === undefined) {
      request.interrupt();
      this.record(name, label, "error", { timeout: true }, options);
      return undefined;
    }
    if (exit._tag === "Success") {
      this.record(name, label, "success", exit.value ?? null, options);
      return exit.value;
    }
    this.record(name, label, "error", failure(exit), options);
    return undefined;
  }

  /** Subscribes, gathers items until `until` (plus a settle) or the stream ends, then interrupts. */
  async stream(
    method: string,
    payload: unknown,
    /** `fold` names the state an item is; of several in a row with one name only the last is compared. */
    options: Options & { until?: (item: any) => boolean; idleMs?: number; during?: () => Promise<unknown>; fold?: (item: any) => string } = {},
  ): Promise<any[]> {
    const name = options.as ?? method;
    if (!this.sent.has(method)) this.sent.set(method, payload);
    const rpc = await this.rpc();
    const items: any[] = [];
    let last = Date.now();
    let reached = false;
    const request = rpc.request(method, payload, (value) => {
      items.push(value);
      last = Date.now();
      if (options.until?.(value)) reached = true;
    });
    let exit: Exit | undefined;
    void request.done.then((e) => (exit = e));
    const startAt = Date.now();
    let ran = false;
    while (!exit && Date.now() - startAt < (options.timeoutMs ?? 15_000)) {
      await sleep(50);
      if (!ran && options.during && (items.length > 0 || Date.now() - startAt > 1000)) {
        ran = true;
        await options.during();
        last = Date.now();
      }
      if (reached && Date.now() - last > 300) break;
      if (!options.until && items.length > 0 && Date.now() - last > (options.idleMs ?? 600)) break;
      if (!options.until && items.length === 0 && Date.now() - startAt > 2500) break;
    }
    request.interrupt();
    if (exit && exit._tag !== "Success") {
      this.record(name, options.label ?? "", "error", failure(exit), options);
    } else {
      this.record(name, options.label ?? "", "success", { items: options.fold ? items.filter((item, i) => i === items.length - 1 || options.fold!(items[i + 1]) !== options.fold!(item)) : items, ended: exit !== undefined }, options);
    }
    return items;
  }

  async http(
    name: string,
    method: string,
    url: string,
    options: Parameters<typeof http>[3] & Options = {},
  ): Promise<HttpResult | undefined> {
    const label = options.label ?? "";
    let response: HttpResult;
    try {
      response = await http(this.server.origin, method, url, options);
    } catch (error) {
      this.record(name, label, "error", { transport: String((error as Error).message) }, options);
      return undefined;
    }
    const headers: Record<string, string> = {};
    for (const key of ["content-type", "cache-control", "location", "www-authenticate", "access-control-allow-origin", "content-disposition", "x-content-type-options", "content-security-policy", "set-cookie"])
      if (response.headers[key] !== undefined) headers[key] = response.headers[key]!;
    // `pkg/http` writes a content type on every answer; without a body it says nothing.
    if (response.body === "") delete headers["content-type"];
    // Cookie names carry the port and values are random.
    if (headers["set-cookie"])
      headers["set-cookie"] = headers["set-cookie"].replace(/=[^;]+/, "=<v>").replace(/(Expires|Max-Age)=[^;]+/gi, "$1=<t>").replace(/_\d+=/, "_<port>=");
    let body = response.body;
    if (typeof body === "string" && body.length > 300) body = { textOfType: headers["content-type"], nonEmpty: true };
    const value = { status: response.status, headers, body };
    this.record(name, label, response.status < 400 ? "success" : "error", value, options);
    if (response.status === 501) this.steps.at(-1)!.notImplemented = true;
    return response;
  }

  /** A fact the harness established itself, such as a turn finishing or a command's output. */
  check(method: string, label: string, ok: boolean, detail: object = {}) {
    this.record(method, label, ok ? "success" : "error", { ok, ...detail }, {});
  }

  /** A connection whose session can do nothing but read relay state. */
  private unprivileged() {
    return this.once("unprivileged", async () => {
      const pairing = await http(this.server.origin, "POST", "/api/auth/pairing-token", {
        token: this.token,
        json: { scopes: ["relay:read"] },
      });
      return Rpc.connect(this.server.origin, await exchange(this.server.origin, pairing.body.credential));
    });
  }

  private async openUnprivileged() {
    const rpc = await this.unprivileged();
    if (rpc.socket.readyState === WebSocket.OPEN) return rpc;
    this.memo.delete("unprivileged");
    return this.unprivileged();
  }

  /** Records only how a session without the scope is refused: safe for calls that must not run. */
  async denied(method: string, payload: unknown, label = "without scope") {
    this.sent.delete(method);
    let exit: Exit | undefined;
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const request = (await this.openUnprivileged()).request(method, payload);
        exit = await Promise.race([request.done, sleep(1500).then(() => undefined)]);
        if (!exit) request.interrupt();
        // A connection that had idled out answers every request with its closing; that is not a refusal.
        const closed = exit?._tag === "Failure" && String(exit.cause[0]?.defect ?? "").startsWith("socket closed");
        if (!closed) break;
        this.memo.delete("unprivileged");
      }
    } catch (error) {
      this.record(method, label, "error", { transport: (error as Error).message }, {});
      return;
    }
    const value = !exit ? { stillRunning: true } : exit._tag === "Success" ? exit.value : failure(exit);
    // A stream that stays open was not refused.
    this.record(method, label, exit?._tag === "Success" ? "success" : "error", value ?? null, { shape: exit?._tag === "Success" });
  }

  git(dir: string, ...args: string[]) {
    return git(dir, ...args);
  }
  write(file: string, body: string | Buffer) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  }

  normalize(value: unknown, options: Options = {}): unknown {
    const uuids = new Map<string, number>();
    const shas = new Map<string, number>();
    const numbered = (map: Map<string, number>, key: string, tag: string) => {
      if (!map.has(key)) map.set(key, map.size + 1);
      return `<${tag}:${map.get(key)}>`;
    };
    const port = this.server.port;
    // A native server names itself by its own path where the reference says `t3`.
    const own = this.target.name.startsWith("blood") ? this.target.argv[0]! : "";
    const text = (s: string) =>
      (own.startsWith("/") ? s.replaceAll(`${own} doctor`, "t3 doctor") : s)
        .replaceAll(fs.realpathSync(this.root), "<root>")
        .replaceAll(this.root, "<root>")
        .replaceAll(path.basename(this.root), "<run>")
        .replaceAll(CHECKOUT, "<checkout>")
        .replace(/t3_session_\d+_[0-9a-f]+/g, "t3_session_<id>")
        .replace(/-[0-9a-f]{16}\b/g, "-<hash>")
        .replace(new RegExp(`%3A${port}\\b`, "g"), "%3A<port>")
        .replaceAll(this.forge.dir, "<forge>")
        .replace(new RegExp(`(127\\.0\\.0\\.1|localhost):${port}\\b`, "g"), "<origin>")
        .replace(new RegExp(`\\b${port}\\b`, "g"), "<port>")
        .replace(/127\.0\.0\.1:\d+/g, "127.0.0.1:<n>")
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, (m) => numbered(uuids, m, "uuid"))
        .replace(/\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[+-]\d\d:\d\d)?/g, "<time>")
        .replace(/\b[0-9a-f]{40}\b/g, (m) => numbered(shas, m, "sha"))
        .replace(/\beyJ[\w-]+(\.[\w-]+)+/g, "<jwt>");
    const shapeOf = (v: any): unknown => {
      if (Array.isArray(v)) {
        const shapes = [...new Set(v.map((x) => stable(shapeOf(x))))].sort();
        return shapes.map((s) => JSON.parse(s));
      }
      if (v !== null && typeof v === "object")
        return Object.fromEntries(Object.entries(v).filter(([k]) => k !== "cause" && k !== "stack" && !options.omit?.includes(k)).map(([k, x]) => [text(k), options.ignore?.includes(k) ? "<ignored>" : shapeOf(x)]));
      return v === null ? "null" : typeof v;
    };
    const walk = (v: any, key: string): unknown => {
      if (options.ignore?.includes(key)) return "<ignored>";
      if (options.shapeKeys?.includes(key)) return shapeOf(v);
      if (Array.isArray(v)) {
        const out = v.map((x) => walk(x, key));
        return options.sort ? out.sort((a, b) => (stable(a) < stable(b) ? -1 : 1)) : out;
      }
      if (v !== null && typeof v === "object")
        return Object.fromEntries(
          Object.entries(v)
            // Defect causes and stacks describe the implementation, not the contract.
            .filter(([k]) => k !== "cause" && k !== "stack" && k !== "traceId" && !options.omit?.includes(k))
            .map(([k, x]) => [text(k), walk(x, k)]),
        );
      if (typeof v === "string") {
        if (/^(token|access_token|ticket|credential|csrfToken|client_id|secret|refreshToken)$/i.test(key) && v.length >= 8) return "<secret>";
        // Pairing codes; error `code` fields are part of the contract.
        if (/^(code|credential)$/i.test(key) && /^[A-Z0-9]{12}$/.test(v)) return "<secret>";
        return text(v);
      }
      if (typeof v === "number") {
        if (v > 1.6e12) return "<time>";
        if (/sequence$/i.test(key)) return "<seq>";
        if (/^(pid|ppid)$/i.test(key)) return "<pid>";
        if (v === port) return "<port>";
        return v;
      }
      return v;
    };
    return options.shape ? shapeOf(value) : walk(value, "");
  }
}

const failure = (exit: Exit) => {
  if (exit._tag === "Success") return null;
  return exit.cause.map((c) => (c._tag === "Fail" ? { fail: c.error } : c._tag === "Die" ? { die: c.defect } : { interrupt: true }));
};

/** Key order never matters. */
export const stable = (value: unknown): string =>
  JSON.stringify(value, (_, v) =>
    v !== null && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1)))
      : v,
  ) ?? "undefined";

/** The first place two normalized results differ. */
export const firstDifference = (a: any, b: any, at = "$"): string | undefined => {
  if (stable(a) === stable(b)) return undefined;
  if (a !== null && b !== null && typeof a === "object" && typeof b === "object" && Array.isArray(a) === Array.isArray(b)) {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const found = firstDifference(a[key], b[key], Array.isArray(a) ? `${at}[${key}]` : `${at}.${key}`);
      if (found) return found;
    }
  }
  const show = (v: unknown) => (stable(v) ?? "").slice(0, 160);
  return `${at}: expected ${show(a)} got ${show(b)}`;
};
