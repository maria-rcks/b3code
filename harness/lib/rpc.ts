// The Effect RPC JSON protocol, spoken raw so frames are compared and timed as the server sent them.
import { now } from "./clock.ts";

export const PROTOCOL = 2;

export interface HttpResult {
  status: number;
  headers: Record<string, string>;
  body: any;
}

export const http = async (
  origin: string,
  method: string,
  path: string,
  options: { token?: string; json?: unknown; form?: Record<string, string>; body?: any; headers?: Record<string, string> } = {},
): Promise<HttpResult> => {
  const headers: Record<string, string> = { "x-t3-orchestration-protocol": `${PROTOCOL}`, ...options.headers };
  if (options.token) headers.authorization = `Bearer ${options.token}`;
  let body = options.body;
  if (options.json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.json);
  }
  if (options.form !== undefined) {
    headers["content-type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(options.form).toString();
  }
  const response = await fetch(origin + path, {
    method,
    headers,
    body,
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  });
  const text = await response.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {}
  return { status: response.status, headers: Object.fromEntries(response.headers), body: parsed };
};

export const exchange = async (origin: string, credential: string, scope?: string) => {
  const result = await http(origin, "POST", "/oauth/token", {
    form: {
      grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
      subject_token: credential,
      subject_token_type: "urn:t3:params:oauth:token-type:environment-bootstrap",
      requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
      client_label: "harness",
      ...(scope ? { scope } : {}),
    },
  });
  if (!result.body?.access_token)
    throw new Error(`token exchange failed: ${result.status} ${JSON.stringify(result.body)}`);
  return result.body.access_token as string;
};

export type Exit =
  | { _tag: "Success"; value?: any }
  | { _tag: "Failure"; cause: Array<{ _tag: string; error?: any; defect?: any }> };

export class RpcError extends Error {
  exit: Exit;
  constructor(method: string, exit: Exit) {
    super(`${method}: ${JSON.stringify(exit).slice(0, 600)}`);
    this.exit = exit;
  }
}

interface Pending {
  values?: (value: any, frame: string, at: number) => void;
  done: (exit: Exit) => void;
}

export class Rpc {
  socket: WebSocket;
  pending = new Map<string, Pending>();
  nextId = 1;
  /** Decompressed bytes of every message, both ways. */
  received = 0;
  sent = 0;
  closed: Promise<void>;
  private ping: ReturnType<typeof setInterval>;

  private constructor(socket: WebSocket) {
    this.socket = socket;
    socket.addEventListener("message", (event) => this.onMessage(event.data as string));
    this.closed = new Promise((resolve) => {
      socket.addEventListener("close", (event) => {
        clearInterval(this.ping);
        const exit: Exit = { _tag: "Failure", cause: [{ _tag: "Die", defect: `socket closed ${event.code}` }] };
        for (const p of this.pending.values()) p.done(exit);
        this.pending.clear();
        resolve();
      });
    });
    this.ping = setInterval(() => this.write({ _tag: "Ping" }), 5_000);
  }

  /** `url` overrides where the socket goes, e.g. a byte-counting proxy; `query` is what a client says about itself. */
  static async connect(origin: string, token: string, url = origin, query = ""): Promise<Rpc> {
    const ticket = await http(origin, "POST", "/api/auth/websocket-ticket", { token });
    if (!ticket.body?.ticket) throw new Error(`no ws ticket: ${ticket.status} ${JSON.stringify(ticket.body)}`);
    const socket = new WebSocket(
      `${url.replace(/^http/, "ws")}/ws?orchestrationProtocol=${PROTOCOL}&wsTicket=${encodeURIComponent(ticket.body.ticket)}${query}`,
    );
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", () => reject(new Error("websocket failed to open")), { once: true });
    });
    return new Rpc(socket);
  }

  private write(message: object) {
    if (this.socket.readyState !== WebSocket.OPEN) return;
    const text = JSON.stringify(message);
    this.sent += text.length;
    this.socket.send(text);
  }

  private onMessage(data: string) {
    const at = now();
    this.received += data.length;
    const parsed = JSON.parse(data);
    for (const message of Array.isArray(parsed) ? parsed : [parsed]) {
      if (message._tag === "Ping") this.write({ _tag: "Pong" });
      else if (message._tag === "Chunk") {
        const pending = this.pending.get(String(message.requestId));
        for (const value of message.values) pending?.values?.(value, data, at);
        this.write({ _tag: "Ack", requestId: message.requestId });
      } else if (message._tag === "Exit") {
        const pending = this.pending.get(String(message.requestId));
        this.pending.delete(String(message.requestId));
        pending?.done(message.exit);
      } else if (message._tag === "Defect" || message._tag === "ClientProtocolError") {
        // Not tied to a request: every waiting call gets it.
        const exit: Exit = { _tag: "Failure", cause: [{ _tag: "Die", defect: message.defect ?? message.error }] };
        for (const p of this.pending.values()) p.done(exit);
        this.pending.clear();
      }
    }
  }

  /** Starts a request; `done` resolves with its exit. */
  request(tag: string, payload: unknown, values?: Pending["values"]) {
    const id = String(this.nextId++);
    const done = new Promise<Exit>((resolve) => {
      if (this.socket.readyState === WebSocket.OPEN) this.pending.set(id, { values, done: resolve });
      else resolve({ _tag: "Failure", cause: [{ _tag: "Die", defect: "socket closed" }] });
    });
    this.write({ _tag: "Request", id, tag, payload, headers: [] });
    return {
      id,
      done,
      interrupt: () => this.write({ _tag: "Interrupt", requestId: id }),
    };
  }

  async call(tag: string, payload: unknown = {}, timeoutMs = 60_000): Promise<any> {
    const request = this.request(tag, payload);
    let timer: ReturnType<typeof setTimeout>;
    const exit = await Promise.race([
      request.done,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${tag}: no answer in ${timeoutMs}ms`)), timeoutMs);
      }),
    ]).finally(() => clearTimeout(timer));
    if (exit._tag !== "Success") throw new RpcError(tag, exit);
    return exit.value;
  }

  /** A subscription; resolves once `until` accepts an item. */
  async subscribe(
    tag: string,
    payload: unknown,
    until: (value: any) => boolean,
    onValue?: (value: any, frame: string, at: number) => void,
    timeoutMs = 60_000,
  ) {
    let ready: () => void;
    let failed: (error: Error) => void;
    const synced = new Promise<void>((resolve, reject) => {
      ready = resolve;
      failed = reject;
    });
    const request = this.request(tag, payload, (value, frame, at) => {
      onValue?.(value, frame, at);
      if (until(value)) ready();
    });
    void request.done.then((exit) => failed(new RpcError(tag, exit)));
    const timer = setTimeout(() => failed(new Error(`${tag}: never synchronized`)), timeoutMs);
    await synced.finally(() => clearTimeout(timer));
    return request;
  }

  close() {
    this.socket.close();
  }
}
