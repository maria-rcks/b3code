// Records calls to the TypeScript Antigravity modules as golden cases for the Blood port.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Cause from "effect/Cause";

const OUT = process.env.AGYREC_OUT ?? "/tmp/agyrec";
NodeFS.mkdirSync(OUT, { recursive: true });
const seen = new Set<string>();
let ids = 0;

const encode = (value: unknown): unknown =>
  JSON.parse(
    JSON.stringify(value === undefined ? { $undef: true } : value, (key, entry) => {
      if (key === "fileSystem" || key === "path" && typeof entry === "object") return undefined;
      if (entry instanceof Map) return { $map: [...entry] };
      if (entry instanceof Set) return { $set: [...entry] };
      if (typeof entry === "symbol") return { $symbol: entry.description };
      if (typeof entry === "function") return { $fn: true };
      if (typeof entry === "number" && !Number.isFinite(entry)) return { $number: String(entry) };
      if (entry instanceof Uint8Array) return { $b64: Buffer.from(entry).toString("base64") };
      if (entry && typeof entry === "object" && entry.type === "Buffer" && Array.isArray(entry.data))
        return { $b64: Buffer.from(entry.data).toString("base64") };
      return entry;
    }),
  );

export function write(group: string, record: Record<string, unknown>, unique = true) {
  const line = JSON.stringify(record);
  // Keep the corpus reviewable: a case bigger than this repeats what smaller ones pin.
  if (line.length > 400_000) return;
  if (unique) {
    if (seen.has(line)) return;
    seen.add(line);
  }
  NodeFS.appendFileSync(NodePath.join(OUT, `${group}.${process.pid}.ndjson`), line + "\n");
}

export const nextId = () => `${process.pid}-${++ids}`;

export function pure<F extends (...args: any[]) => any>(group: string, fn: string, impl: F): F {
  return ((...args: any[]) => {
    const input = args.map(encode);
    const result = impl(...args);
    write(group, { fn, args: input, result: encode(result) });
    return result;
  }) as F;
}

/** Like `pure`, with the reads a file callback answered. */
export function withFiles<F extends (...args: any[]) => any>(
  group: string,
  fn: string,
  call: (read: (inner: (path: string) => string | undefined) => (path: string) => string | undefined, args: any[]) => any,
): F {
  return ((...args: any[]) => {
    const input = args.map(encode);
    const files: Record<string, string | null> = {};
    const result = call(
      (inner) => (path) => {
        const text = inner(path);
        files[path] = text ?? null;
        return text;
      },
      args,
    );
    write(group, { fn, args: input, files, result: encode(result) });
    return result;
  }) as F;
}

export function snapshot(root: string): Record<string, unknown> | null {
  const files: Record<string, unknown> = {};
  let bytes = 0;
  const visit = (path: string, name: string) => {
    let info: NodeFS.Stats;
    try {
      info = NodeFS.lstatSync(path);
    } catch {
      return;
    }
    if (info.isSymbolicLink()) files[name] = { link: NodeFS.readlinkSync(path) };
    else if (info.isDirectory()) {
      files[name] = { dir: info.mode & 0o777 };
      for (const entry of NodeFS.readdirSync(path).toSorted()) visit(NodePath.join(path, entry), name === "" ? entry : `${name}/${entry}`);
    } else if (info.isFile()) {
      let data: Buffer;
      try {
        data = NodeFS.readFileSync(path);
      } catch {
        files[name] = { unreadable: true };
        return;
      }
      bytes += data.length;
      const text = data.toString("utf8");
      files[name] = Buffer.from(text, "utf8").equals(data) && !text.includes("\0") ? { text } : { b64: data.toString("base64") };
    }
  };
  visit(root, "");
  return bytes > 300_000 ? null : files;
}

const outcome = (exit: Exit.Exit<any, any>) =>
  Exit.isSuccess(exit)
    ? { ok: encode(exit.value) }
    : { fail: encode(Object.fromEntries(Object.entries((Cause.squash(exit.cause) as object) ?? {}))), message: String((Cause.squash(exit.cause) as Error)?.message) };

/** An Effect whose answer depends on files below `roots(input)`. */
export function effect<F extends (...args: any[]) => any>(
  group: string,
  fn: string,
  impl: F,
  roots: (args: any[]) => ReadonlyArray<string> = () => [],
  after = false,
): F {
  return ((...args: any[]) =>
    Effect.suspend(() => {
      const input = args.map(encode);
      const before = roots(args).map((root) => [root, snapshot(root)] as const);
      return impl(...args).pipe(
        Effect.onExit((exit: Exit.Exit<any, any>) =>
          Effect.sync(() => {
            if (before.some(([, files]) => files === null)) return;
            // A live test may write while the call reads; then the snapshot is not what the call saw.
            if (!after && before.some(([root, files]) => JSON.stringify(files) !== JSON.stringify(snapshot(root)))) return;
            write(group, {
              fn,
              args: input,
              roots: before,
              ...outcome(exit),
              ...(after ? { after: roots(args).map((root) => [root, snapshot(root)]) } : {}),
            });
          }),
        ),
      );
    })) as unknown as F;
}
