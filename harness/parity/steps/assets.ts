// Signed asset URLs, ranges, uploads and attachments: statuses, headers and body bytes.
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";

import type { Side } from "../core.ts";
import type { Group } from "./index.ts";

const HEADERS = [
  "content-type",
  "content-length",
  "content-range",
  "accept-ranges",
  "cache-control",
  "content-disposition",
  "content-security-policy",
  "x-content-type-options",
  "referrer-policy",
  "access-control-allow-origin",
  "etag",
  "last-modified",
];

/** Bytes that do not repeat, so a wrong offset shows. */
export const pattern = (length: number, seed = 1) => {
  const out = Buffer.alloc(length);
  let x = seed >>> 0 || 1;
  for (let i = 0; i + 4 <= length; i += 4) {
    x ^= x << 13;
    x >>>= 0;
    x ^= x >>> 17;
    x ^= x << 5;
    x >>>= 0;
    out.writeUInt32LE(x, i);
  }
  return out;
};

export const raw = (origin: string, method: string, url: string, headers: Record<string, string> = {}, body?: Buffer) =>
  new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    const request = http.request(new URL(url, origin), { method, headers, agent: false }, (response) => {
      const chunks: Buffer[] = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve({ status: response.statusCode!, headers: response.headers, body: Buffer.concat(chunks) }));
      response.on("error", reject);
    });
    request.on("error", reject);
    request.setTimeout(20_000, () => request.destroy(new Error("timeout")));
    request.end(body);
  });

/** Records one request's status, headers and body hash under `name`. */
export const probe = async (
  t: Side,
  name: string,
  label: string,
  method: string,
  url: string | undefined,
  options: { headers?: Record<string, string>; body?: Buffer; validators?: "present" | "exact" } = {},
) => {
  const response = await raw(t.server.origin, method, url ?? "/api/assets/missing/x", options.headers, options.body).catch((error) => ({
    status: 0,
    headers: {} as http.IncomingHttpHeaders,
    body: Buffer.from(String(error.message)),
  }));
  const headers: Record<string, unknown> = {};
  for (const key of HEADERS) {
    let value = response.headers[key];
    // Files the server wrote carry its own clock.
    if (value !== undefined && (key === "etag" || key === "last-modified") && options.validators !== "exact") value = "<present>";
    if (value !== undefined) headers[key] = value;
  }
  const body = response.body.length > 200 ? { length: response.body.length, sha256: createHash("sha256").update(response.body).digest("hex") } : response.body.toString("latin1");
  t.check(name, label, true, { status: response.status, headers, body });
  return response;
};

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAMAAAACCAIAAAASFvFNAAAAEElEQVR4nGP4z8AARAxQCgAm2QT8E+vL2QAAAABJRU5ErkJggg==", "base64");

export const assetGroups: Group[] = [
  {
    name: "attachments",
    async run(t) {
      const create = "attachments.createUploadUrl";
      const volatile = { ignore: ["relativeUrl", "expiresAt"] };
      const image = await t.call(create, { name: "shot.png", mimeType: "image/png", sizeBytes: png.length }, volatile);
      await t.call(create, { name: "x", mimeType: "image/png", sizeBytes: 0 }, { label: "empty" });
      await t.call(create, { name: "x", mimeType: "image/tiff", sizeBytes: 5 }, { label: "unsupported image" });
      const upload = "HTTP POST /api/attachments/upload/*";
      const post = (label: string, url: string | undefined, body: Buffer) => probe(t, upload, label, "POST", url, { body, headers: { "content-length": String(body.length) } });
      await post("short body", image?.relativeUrl, png.subarray(1));
      await post("ok", image?.relativeUrl, png);
      await post("same bytes again", image?.relativeUrl, png);
      const other = Buffer.from(png);
      other[other.length - 1] ^= 1;
      await post("other bytes", image?.relativeUrl, other);
      await post("bad signature", image?.relativeUrl.slice(0, -3) + "abc", png);
      await post("no token", "/api/attachments/upload/nope", png);

      const big = pattern(12 * 1024 * 1024, 7);
      const file = await t.call(create, { type: "file", name: "données (1).bin", mimeType: "application/x-thing", sizeBytes: big.length }, volatile);
      await post("big", file?.relativeUrl, big);

      const url = "assets.createUrl";
      const mint = (label: string, resource: object) => t.call(url, { resource }, { label, ignore: ["relativeUrl", "expiresAt", "fileRevision"] });
      const shot = await mint("image attachment", { _tag: "attachment", attachmentId: image?.attachmentId });
      const get = "HTTP GET /api/assets/*";
      await probe(t, get, "image", "GET", shot?.relativeUrl);
      await probe(t, get, "image head", "HEAD", shot?.relativeUrl);
      await probe(t, get, "image range", "GET", shot?.relativeUrl, { headers: { range: "bytes=0-9" } });
      const download = await mint("file download", { _tag: "attachment", attachmentId: file?.attachmentId, fileName: "données (1).bin", mimeType: "application/x-thing" });
      await probe(t, get, "download", "GET", download?.relativeUrl);
      for (const range of ["bytes=0-99", "bytes=-100", "bytes=12582000-", "bytes=1048576-9437183", "bytes=99999999-", "bytes=5-1", "items=0-1", "bytes=0-1,4-5"])
        await probe(t, get, `download ${range}`, "GET", download?.relativeUrl, { headers: { range } });
      await probe(t, get, "download if-range", "GET", download?.relativeUrl, { headers: { range: "bytes=0-9", "if-range": '"x"' } });
      await probe(t, get, "download cross origin", "GET", download?.relativeUrl, { headers: { origin: "https://app.t3.codes", range: "bytes=0-9" } });
      const video = await mint("video attachment", { _tag: "attachment", attachmentId: file?.attachmentId, mimeType: "video/mp4; codecs=x", disposition: "inline" });
      await probe(t, get, "attachment as video", "GET", video?.relativeUrl, { headers: { range: "bytes=10-19" } });
      await mint("missing attachment", { _tag: "attachment", attachmentId: "pending-00000000-0000-0000-0000-000000000000" });
      await mint("traversal id", { _tag: "attachment", attachmentId: "../secrets/x" });

      const persist = "assets.persistChatAttachments";
      const data = (bytes: Buffer, over: object = {}) => ({
        threadId: "Thread One!",
        messageId: "message-1",
        attachments: [{ type: "image", name: "a.png", mimeType: "image/png", sizeBytes: bytes.length, dataUrl: `data:image/png;base64,${bytes.toString("base64")}`, ...over }],
      });
      const saved = await t.call(persist, data(png));
      await t.call(persist, data(png), { label: "retry keeps the id" });
      await t.call(persist, data(png, { sizeBytes: 1 }), { label: "size mismatch" });
      await t.call(persist, data(png, { dataUrl: "data:image/jpeg;base64,AAAA" }), { label: "mime mismatch" });
      await t.call(persist, data(png, { dataUrl: "data:image/png;base64,A===" }), { label: "bad base64" });
      const persisted = await mint("persisted attachment", { _tag: "attachment", attachmentId: saved?.attachments?.[0]?.id });
      await probe(t, get, "persisted", "GET", persisted?.relativeUrl);

      const remove = "attachments.delete";
      await t.call(remove, { attachmentId: saved?.attachments?.[0]?.id ?? "x" }, { label: "sent attachment stays" });
      await probe(t, get, "still there", "GET", persisted?.relativeUrl);
      await t.call(remove, { attachmentId: file?.attachmentId ?? "x" }, { label: "pending" });
      await probe(t, get, "deleted", "GET", download?.relativeUrl);
      await mint("after delete", { _tag: "attachment", attachmentId: file?.attachmentId });
    },
  },
  {
    name: "assets",
    async run(t) {
      const url = "assets.createUrl";
      const get = "HTTP GET /api/assets/*";
      const dir = t.path("media");
      const at = new Date("2026-01-02T03:04:05.000Z");
      const file = (name: string, body: string | Buffer) => {
        const full = path.join(dir, name);
        t.write(full, body);
        fs.utimesSync(full, at, at);
        return full;
      };
      const mint = (label: string, resource: object) => t.call(url, { resource }, { label, ignore: ["relativeUrl", "expiresAt", "fileRevision"] });
      const media = (label: string, p: string, more: object = {}) => mint(label, { _tag: "media-file", threadId: "nope", path: p, ...more });
      const video = pattern(24 * 1024 * 1024, 11);
      const clip = await media("video", file("clip one.mp4", video));
      const exact = { validators: "exact" as const };
      await probe(t, get, "video", "GET", clip?.relativeUrl, exact);
      await probe(t, get, "video head", "HEAD", clip?.relativeUrl, exact);
      for (const range of ["bytes=0-", "bytes=0-1", "bytes=1000000-2000000", "bytes=-4096", "bytes=25165823-", "bytes=25165824-", "bytes=-0"])
        await probe(t, get, `video ${range}`, "GET", clip?.relativeUrl, { ...exact, headers: { range } });
      await probe(t, get, "video wrong name", "GET", clip?.relativeUrl.replace(/[^/]+$/, "other.mp4"));
      await probe(t, get, "video tampered signature", "GET", clip?.relativeUrl.replace(/\.[^/.]+\//, ".AAAA/"));
      await probe(t, get, "video tampered claims", "GET", clip?.relativeUrl.replace("/api/assets/ey", "/api/assets/eY"));
      await probe(t, get, "video no signature", "GET", clip?.relativeUrl.replace(/\.[^/.]+\//, "/"));
      await probe(t, get, "video no name", "GET", clip?.relativeUrl.replace(/\/[^/]+$/, ""));

      // Past what the server holds in memory: streamed, with the same length on the wire.
      const huge = await media("huge", file("huge.mp4", pattern(40 * 1024 * 1024, 13)));
      await probe(t, get, "huge", "GET", huge?.relativeUrl, exact);
      await probe(t, get, "huge head", "HEAD", huge?.relativeUrl, exact);
      for (const range of ["bytes=1-", "bytes=1048576-41000000", "bytes=-35000000"])
        await probe(t, get, `huge ${range}`, "GET", huge?.relativeUrl, { ...exact, headers: { range } });
      const image = await media("image", file("dot.png", png));
      await probe(t, get, "image", "GET", image?.relativeUrl, exact);
      // A replaced file is a different file: the old URL must not serve it.
      fs.rmSync(path.join(dir, "dot.png"));
      file("dot.png", png);
      file("spare", "x");
      const svg = await media("svg", file("v.svg", "<svg xmlns='http://www.w3.org/2000/svg'/>"));
      await probe(t, get, "svg", "GET", svg?.relativeUrl, exact);
      const page = await media("html", file("p.html", "<!doctype html><p>hi"));
      await probe(t, get, "html", "GET", page?.relativeUrl, exact);
      const pdf = await media("pdf", file("d.pdf", "%PDF-1.4"));
      await probe(t, get, "pdf", "GET", pdf?.relativeUrl, exact);
      const save = await media("download", file("notes.txt", "hello"), { disposition: "attachment" });
      await probe(t, get, "download", "GET", save?.relativeUrl, exact);
      const empty = await media("empty", file("none.mp4", ""));
      await probe(t, get, "empty", "GET", empty?.relativeUrl, exact);
      await probe(t, get, "empty range", "GET", empty?.relativeUrl, { ...exact, headers: { range: "bytes=0-" } });
      await media("unsupported type", file("x.txt", "hello"));
      await media("missing", path.join(dir, "nope.png"));
      await media("folder", dir);
      await media("relative without a thread", "nope.png");
      const state = path.join(t.server.baseDir, "userdata");
      await media("the database", path.join(state, "statev2.sqlite"), { disposition: "attachment" });
      await media("the signing key", path.join(state, "secrets", "asset-access-signing-key.bin"), { disposition: "attachment" });
      fs.symlinkSync(path.join(state, "secrets", "asset-access-signing-key.bin"), path.join(dir, "key.png"));
      await media("a link to the key", path.join(dir, "key.png"));

      const root = t.path("site");
      const put = (name: string, body: string) => {
        t.write(path.join(root, name), body);
        fs.utimesSync(path.join(root, name), at, at);
      };
      put("web/index.html", "<!doctype html><link rel=stylesheet href=a.css><p>page");
      put("web/a.css", "p{}");
      put("web/sub/b.js", "1");
      put("web/.env", "SECRET=1");
      put("web/notes.txt", "no");
      put("outside.css", "p{}");
      t.write(path.join(root, "..", "beyond.css"), "p{}");
      fs.symlinkSync(path.join(root, "outside.css"), path.join(root, "web/link.css"));
      fs.symlinkSync(path.join(root, "..", "beyond.css"), path.join(root, "escape.html"));
      const draft = (label: string, p: string, more: object = {}) => mint(label, { _tag: "draft-workspace-file", cwd: root, path: p, ...more });
      const site = await draft("page", "web/index.html");
      const sibling = (name: string) => site?.relativeUrl.replace(/[^/]+$/, name);
      for (const name of ["index.html", "a.css", "sub%2Fb.js", "sub/b.js", ".env", "%2Eenv", "notes.txt", "..%2Foutside.css", "%2e%2e%2Foutside.css", "link.css", "nope.css", "%zz.css", "a.css%00.png"])
        await probe(t, get, `page ${name}`, "GET", sibling(name), { validators: "present" });
      await probe(t, get, "page range", "GET", sibling("index.html"), { validators: "present", headers: { range: "bytes=0-3" } });
      await draft("traversal", "../beyond.css");
      await draft("absolute outside", "/etc/passwd");
      await draft("unsupported entry", "web/notes.txt");
      await draft("link out of the root", "escape.html");
      await draft("missing root", "a.html", { path: "a.html" });
      await mint("missing root", { _tag: "draft-workspace-file", cwd: path.join(root, "gone"), path: "a.html" });
      const single = await draft("single file", "outside.css".replace(".css", ".css"));
      await probe(t, get, "single", "GET", single?.relativeUrl);

      put("proj/public/favicon.png", "not really a png");
      await mint("favicon without a project", { _tag: "project-favicon", cwd: path.join(root, "proj") });
      put("project-icon/favicon.svg", "<svg/>");
      await mint("theme background", { _tag: "environment-theme-background", themeId: "harness" });
      await mint("workspace file without thread", { _tag: "workspace-file", threadId: "nope", path: "a.html" });
      await mint("tool image without item", { _tag: "tool-output-image", threadId: "nope", itemId: "nope", index: 0 });
      // Needs a project, so it runs last.
      await t.projectId();
      const favicon = await mint("favicon fallback", { _tag: "project-favicon", cwd: t.project });
      await probe(t, get, "favicon fallback", "GET", favicon?.relativeUrl);
    },
  },
];
