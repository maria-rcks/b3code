// A WebSocket client that writes whatever bytes it is told to.
import { randomBytes } from "node:crypto";
import * as net from "node:net";
import * as zlib from "node:zlib";

import { http, PROTOCOL } from "../lib/rpc.ts";

export interface FrameOptions {
  opcode?: number;
  fin?: boolean;
  /** RSV1 to RSV3 as they sit in the first byte: 0x40, 0x20, 0x10. */
  rsv?: number;
  masked?: boolean;
  /** Written instead of the payload's own length. */
  length?: bigint;
}

export const frame = (payload: Buffer | string, o: FrameOptions = {}) => {
  const body = Buffer.from(payload);
  const head = [(o.fin === false ? 0 : 0x80) | (o.rsv ?? 0) | (o.opcode ?? 1)];
  const bit = o.masked === false ? 0 : 0x80;
  const n = o.length ?? BigInt(body.length);
  if (n < 126n) head.push(bit | Number(n));
  else if (n < 65536n) head.push(bit | 126, Number(n >> 8n), Number(n & 255n));
  else {
    const wide = Buffer.alloc(8);
    wide.writeBigUInt64BE(n);
    head.push(bit | 127, ...wide);
  }
  if (!bit) return Buffer.concat([Buffer.from(head), body]);
  const key = randomBytes(4);
  const masked = Buffer.from(body);
  for (let i = 0; i < masked.length; i++) masked[i]! ^= key[i & 3]!;
  return Buffer.concat([Buffer.from(head), key, masked]);
};

/** What `flush` returns for one message, without the four closing bytes. */
export const deflater = (options: zlib.ZlibOptions = {}) => {
  const stream = zlib.createDeflateRaw(options);
  const parts: Buffer[] = [];
  stream.on("data", (d) => parts.push(d));
  return (body: Buffer | string) =>
    new Promise<Buffer>((resolve) => {
      stream.write(body);
      stream.flush(zlib.constants.Z_SYNC_FLUSH, () => resolve(Buffer.concat(parts.splice(0)).subarray(0, -4)));
    });
};

export interface Message {
  opcode: number;
  compressed: boolean;
  text: string;
  wire: number;
}

export class Raw {
  socket: net.Socket;
  status = 0;
  headers = "";
  body = "";
  extensions: string | null = null;
  messages: Message[] = [];
  close: number | null = null;
  ended = false;
  pongs: string[] = [];
  private waiters: Array<() => void> = [];
  private inflate = zlib.createInflateRaw();
  private parts: Buffer[] = [];

  private constructor(socket: net.Socket) {
    this.socket = socket;
    this.inflate.on("data", (d) => this.parts.push(d));
    this.inflate.on("error", (e) => {
      this.messages.push({ opcode: -1, compressed: true, text: `undecodable: ${e.message}`, wire: 0 });
      this.wake();
    });
    socket.on("error", () => {});
    socket.on("close", () => {
      this.ended = true;
      this.wake();
    });
  }

  static async connect(origin: string, token: string, extensions?: string, query = "", headers: string[] = []) {
    const ticket = (await http(origin, "POST", "/api/auth/websocket-ticket", { token })).body.ticket;
    const { port, hostname } = new URL(origin);
    const raw = new Raw(net.connect(Number(port), hostname));
    const lines = [
      `GET /ws?orchestrationProtocol=${PROTOCOL}&wsTicket=${encodeURIComponent(ticket)}${query} HTTP/1.1`,
      `Host: ${hostname}:${port}`,
      "Connection: Upgrade",
      "Upgrade: websocket",
      "Sec-WebSocket-Version: 13",
      `Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}`,
      ...(extensions === undefined ? [] : [`Sec-WebSocket-Extensions: ${extensions}`]),
      ...headers,
    ];
    raw.socket.write(`${lines.join("\r\n")}\r\n\r\n`);
    raw.read().catch(() => {});
    await raw.until(() => raw.status !== 0);
    return raw;
  }

  write(...frames: Buffer[]) {
    this.socket.write(Buffer.concat(frames));
  }

  private wake() {
    for (const w of this.waiters.splice(0)) w();
  }

  async until(done: () => boolean, ms = 8000) {
    const end = Date.now() + ms;
    while (!done() && !this.ended && Date.now() < end)
      await Promise.race([
        new Promise<void>((r) => this.waiters.push(r)),
        new Promise<void>((r) => setTimeout(r, Math.min(200, ms))),
      ]);
    return done();
  }

  private async read() {
    let held: Buffer = Buffer.alloc(0);
    for await (const chunk of this.socket) {
      held = held.length ? Buffer.concat([held, chunk as Buffer]) : (chunk as Buffer);
      if (this.status !== 101) {
        const end = held.indexOf("\r\n\r\n");
        if (end < 0) continue;
        this.headers = held.subarray(0, end).toString();
        this.status = Number(this.headers.split(" ")[1]);
        this.extensions = /^sec-websocket-extensions: *(.*)$/im.exec(this.headers)?.[1]?.trim() ?? null;
        held = held.subarray(end + 4);
        this.body = this.status === 101 ? "" : held.toString();
        this.wake();
        if (this.status !== 101) continue;
      }
      for (;;) {
        if (held.length < 2) break;
        let at = 2;
        let n = held[1]! & 127;
        if (n === 126) {
          if (held.length < 4) break;
          n = held.readUInt16BE(2);
          at = 4;
        } else if (n === 127) {
          if (held.length < 10) break;
          n = Number(held.readBigUInt64BE(2));
          at = 10;
        }
        if (held.length < at + n) break;
        const opcode = held[0]! & 15;
        const compressed = (held[0]! & 0x40) !== 0;
        let body = held.subarray(at, at + n);
        held = held.subarray(at + n);
        if (opcode === 8) this.close = body.length >= 2 ? body.readUInt16BE(0) : 1005;
        else if (opcode === 10) this.pongs.push(body.toString());
        else {
          if (compressed) {
            this.inflate.write(Buffer.concat([body, Buffer.from([0, 0, 255, 255])]));
            await new Promise<void>((r) => this.inflate.flush(() => r()));
            body = Buffer.concat(this.parts.splice(0));
          }
          this.messages.push({ opcode, compressed, text: body.toString(), wire: n });
        }
        this.wake();
      }
    }
  }

  end() {
    this.socket.destroy();
  }
}
