// The providers and Hugging Face on 127.0.0.1:443. Answers depend on the request alone, and every
// request is recorded with its exact bytes.
import { createHash } from "node:crypto";
import { once } from "node:events";
import * as fs from "node:fs";
import * as https from "node:https";
import * as path from "node:path";

export interface Seen {
  host: string;
  method: string;
  url: string;
  headers: Record<string, string>;
  /** Form fields in order, or JSON; long values as digests. */
  body: unknown;
  /** The whole body with the multipart boundary replaced. */
  bytes: string;
}

const digest = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex").slice(0, 16);

/** Deterministic bytes of any length, so a resumed transfer can be checked. */
export const modelBytes = (from: number, to: number) => {
  const out = Buffer.alloc(to - from);
  for (let i = from; i < to; i++) out[i - from] = (i * 31 + (i >> 11)) & 255;
  return out;
};

export interface ModelFile {
  id: string;
  revision: string;
  filename: string;
  size: number;
}

const decodeBody = async (raw: Buffer, type: string) => {
  if (type.startsWith("application/json"))
    return JSON.parse(raw.toString("utf8"), (key, value) => (key === "data" && typeof value === "string" ? digest(value) : value));
  if (!type.startsWith("multipart/form-data")) return raw.length ? digest(raw) : undefined;
  const form = await new Response(new Uint8Array(raw), { headers: { "content-type": type } }).formData();
  return Promise.all(
    [...form].map(async ([name, value]) =>
      typeof value === "string"
        ? [name, value]
        : [name, value.name, value.type, digest(new Uint8Array(await value.arrayBuffer()))],
    ),
  );
};

export const startFake = async (models: Record<string, ModelFile>) => {
  const seen: Seen[] = [];
  const dir = process.env.T3_FAKE_DIR!;
  const server = https.createServer(
    { key: fs.readFileSync(path.join(dir, "key.pem")), cert: fs.readFileSync(path.join(dir, "cert.pem")) },
    async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const raw = Buffer.concat(chunks);
      const type = req.headers["content-type"] ?? "";
      const boundary = /boundary=(.+)$/.exec(type)?.[1];
      const plain = boundary ? raw.toString("latin1").replaceAll(boundary, "<boundary>") : raw.toString("latin1");
      const headers = Object.fromEntries(
        Object.entries(req.headers).map(([k, v]) => [k, String(v).replace(boundary ?? "\0", "<boundary>")]),
      );
      const host = req.headers.host ?? "";
      const url = req.url ?? "";
      seen.push({ host, method: req.method ?? "", url, headers, body: await decodeBody(raw, type), bytes: digest(Buffer.from(plain, "latin1")) });
      const json = (status: number, body: unknown, more: Record<string, string> = {}) => {
        res.writeHead(status, { "content-type": "application/json", ...more });
        res.end(typeof body === "string" ? body : JSON.stringify(body));
      };
      const key = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1] ?? "";
      if (host === "openrouter.ai" && url.startsWith("/api/v1/models"))
        return json(200, { data: [{ id: "acme/transcribe-1", name: " Acme One " }, { id: "acme/transcribe-2" }, { id: "openrouter/auto", name: "Auto" }, { id: "bad" }] });
      if (["api.openai.com", "api.x.ai", "openrouter.ai"].includes(host)) {
        const status = Number(/^status-(\d+)$/.exec(key)?.[1] ?? 200);
        if (key === "not-json") return json(200, "nope");
        if (key === "no-text") return json(200, { words: [] });
        if (status === 302) return json(302, "", { location: "https://huggingface.co/stolen" });
        return json(status, status === 200 ? { text: " Um, open tee three code.  Uh sorry I mean kubernets,\n hmm and Clod's work. " } : { error: "secret upstream diagnostic" });
      }
      const file = Object.values(models).find((m) => url === `/${m.id}/resolve/${m.revision}/${m.filename}`);
      if (file === models.redirected && host === "huggingface.co") {
        res.writeHead(302, { location: `https://cdn.huggingface.test${url}` });
        return res.end();
      }
      if (!file || file === models.missing) return json(404, { error: "no such file" });
      const from = Number(/^bytes=(\d+)-$/.exec(req.headers.range ?? "")?.[1] ?? 0);
      if (file === models.wrongSize) {
        res.writeHead(200, { "content-length": "10" });
        return res.end("0123456789");
      }
      res.writeHead(from ? 206 : 200, {
        "content-length": `${file.size - from}`,
        ...(from ? { "content-range": `bytes ${from}-${file.size - 1}/${file.size}` } : {}),
      });
      // The first answer for this file stops half way; the rest comes when it is asked for again.
      const closed = once(res, "close");
      const first = file === models.slow && from === 0;
      const until = first ? 1_000_000 : file.size;
      for (let at = from; at < until; at += 1 << 20) {
        if (res.destroyed) return;
        if (!res.write(modelBytes(at, Math.min(until, at + (1 << 20)))))
          await Promise.race([once(res, "drain"), closed]);
      }
      if (!first) res.end();
    },
  );
  await new Promise<void>((resolve) => server.listen(443, "127.0.0.1", resolve));
  return {
    take: () => seen.splice(0),
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
};
