// Values that break assumptions, and changes to well-formed JSON. Everything follows from one seed.
export class Rng {
  private s: number;
  constructor(seed: number) {
    this.s = (seed * 2654435761 + 1013904223) >>> 0 || 1;
  }
  next() {
    this.s ^= this.s << 13;
    this.s >>>= 0;
    this.s ^= this.s >>> 17;
    this.s ^= this.s << 5;
    this.s >>>= 0;
    return this.s;
  }
  int = (n: number) => this.next() % n;
  chance = (p: number) => this.next() / 4294967296 < p;
  pick = <T>(list: readonly T[]): T => list[this.int(list.length)]!;
}

const NUMBERS = [0, -0, 1, -1, 2, 3, 7, 64, 100, 255, 256, 65535, 65536, 1e6, 2147483647, 2147483648, -2147483649, 4294967295, 4294967296, 8640000000000000, 8640000000000001, 253402300800000, 9007199254740991, -9007199254740991, 9007199254740992, 1e300, -1e300, 0.1, -0.5, 1.7976931348623157e308, 5e-324];
const PIECES = ["é", "日本", "😀", "👨‍👩‍👧", "\u0000", "\u001b[", "\n", "\r\n", "\t", " ", "\u2028", "\ufeff", "\ud800", "\udc00", "\uffff", "/", "\\", "..", "~", "%", "%zz", "%e9", "$", "`", '"', "'", "<", ">", "&", "@", ":", "::", ";", "=", "#", "?", "*", "[", "](", "{", "}}", "|", "-", "--", "0", "٣", "ß", "İ", "ﬃ"];
const WORDS = ["", " ", ".", "..", "/", "//", "a/", "/a", "~", "-", "--help", "null", "é", "日", "😀", "a:b", ":", "@", "@x", "x@", "a@b:c", "0", "-1", "99999999999999999999", "1e999", "NaN", "refs/heads/", "refs/heads/é", "HEAD", "HEAD~1", "@{-1}", "main..", "0000000000000000000000000000000000000000", "https://", "https://é", "https://dev.azure.com", "https://dev.azure.com/", "https://dev.azure.com/a", "https://github.com", "https://github.com/a", "https://github.com//", "git@github.com", "git@github.com:", "git@ssh.dev.azure.com:v3/a", "https://[::1", "http://[::1]:99999/", "ws://x", "file:///", "javascript:x", "data:,", "data:image/png;base64,é", "2026-13-45T99:99:99Z", "9999-12-31T23:59:59.999Z", "0000-01-01T00:00:00.000Z", "+275760-09-13T00:00:00.000Z", "2026-12-23T10:00:00.000Z", "2262-04-12T00:00:00.000Z", "* * * * *", "0 0 31 2 *", "*/0 * * * *", "PT-1S", "P9999999Y", "#", "#é", "PR-", "-1..", "a=", "=a", "{", "[", '{"a":', "<svg", "```", "```é", "| a |\n|", "[^é]: ", "1. ", "$$", "\\"];
/** A key that names a kind of value gets one that is nearly right. */
const LONG = (r: Rng) => r.pick(["x", "é", "日", "😀", "a/", " ", "[", "(", "\n", "> ", "* ", "`", "{\"a\":"]).repeat(r.pick([24, 80, 81, 255, 256, 257, 1000, 5000]));

export const text = (r: Rng): string => {
  switch (r.int(6)) {
    case 0: return LONG(r);
    case 1: return r.pick(WORDS);
    case 2: return r.pick(WORDS) + r.pick(PIECES) + r.pick(WORDS);
    default: return Array.from({ length: 1 + r.int(6) }, () => r.pick(PIECES)).join("");
  }
};
export const number = (r: Rng) => (r.chance(0.3) ? r.int(2000) - 500 : r.pick(NUMBERS));
const deep = (r: Rng) => {
  let v: unknown = r.pick([null, 1, "é"]);
  for (let i = r.pick([3, 30, 150]); i > 0; i--) v = r.chance(0.5) ? [v] : { a: v };
  return v;
};
export const value = (r: Rng): unknown => [() => text(r), () => text(r), () => number(r), () => number(r), () => null, () => true, () => false, () => [], () => ({}), () => [text(r), number(r)], () => ({ [text(r)]: text(r) }), () => deep(r)][r.int(12)]!();

/** A small change to a text: a piece put in, a cut anywhere, a stretch doubled. */
export const bend = (r: Rng, s: string): string => {
  const at = r.int(s.length + 1);
  switch (r.int(6)) {
    case 0: return s.slice(0, at);
    case 1: return s.slice(at);
    case 2: return s + r.pick(PIECES);
    case 3: return s.slice(0, at) + s.slice(Math.max(0, at - 20), at) + s.slice(at);
    case 4: return r.pick(PIECES) + s;
    default: return s.slice(0, at) + r.pick(PIECES) + s.slice(at);
  }
};

type Slot = { of: any; key: string | number };
const slots = (v: any, out: Slot[] = []): Slot[] => {
  if (v && typeof v === "object") for (const key of Array.isArray(v) ? v.keys() : Object.keys(v)) {
    out.push({ of: v, key });
    if (out.length < 4000) slots(v[key], out);
  }
  return out;
};
/** `times` changes somewhere inside `json`, mostly ones that keep the type. */
export const mutate = <T>(r: Rng, json: T, times = 1 + r.int(3)): T => {
  if (json === undefined) return value(r) as T;
  const box = { it: structuredClone(json) as any };
  for (let i = 0; i < times; i++) {
    const all = slots(box);
    if (all.length === 0) return value(r) as T;
    const { of, key } = r.pick(all.length > 1 && r.chance(0.97) ? all.slice(1) : all);
    const old = of[key];
    const kind = r.int(10);
    if (kind === 0 && !Array.isArray(of)) delete of[key];
    else if (kind === 1 && Array.isArray(of)) of.splice(Number(key), r.int(2), structuredClone(old), structuredClone(old));
    else if (kind === 2) of[key] = value(r);
    else if (kind === 3 && r.chance(0.3)) of[key] = null;
    else if (typeof old === "string") of[key] = r.chance(0.55) ? bend(r, old) : text(r);
    else if (typeof old === "number") of[key] = number(r);
    else if (typeof old === "boolean") of[key] = !old;
    else if (Array.isArray(old)) of[key] = r.pick([[], old.slice(1), [...old].reverse(), [...old, ...old], [value(r), ...old]]);
    else if (old && typeof old === "object") of[key] = r.pick([{}, { ...old, [text(r)]: value(r) }]);
    else of[key] = value(r);
  }
  return box.it;
};

/** Bytes a program might print: text, escape sequences whole and cut, and noise. */
export const bytes = (r: Rng, size: number): Buffer => {
  const parts: Buffer[] = [];
  let n = 0;
  const num = () => r.pick(["", "0", "1", "2", "5", "80", "999", "4294967296", "99999999999999999999", "-1", ":", "38:2::1:2:3", "38;5;300", "48;2;1;2"]);
  while (n < size) {
    const part = Buffer.from(
      [
        () => text(r),
        () => `\x1b[${Array.from({ length: r.int(5) }, num).join(";")}${r.pick([..."ABCDEFGHJKLMPSTXZ@`abcdefghlmnpqrstu~ \"$'!?>"])}`,
        () => `\x1b[?${num()}${r.pick(["h", "l", "$p", "s", "r"])}`,
        () => `\x1b]${r.pick(["0", "2", "4", "7", "8", "10", "52", "133", "777", "1337", "9", ""])};${text(r)}${r.pick(["\x07", "\x1b\\", "\x9c", ""])}`,
        () => `\x1b${r.pick(["P", "X", "^", "_", "(", ")", "#", "%", "c", "7", "8", "=", ">", "D", "E", "H", "M", "N", "O", "Z"])}${text(r)}`,
        () => `${"x".repeat(r.int(400))}\r${"\b".repeat(r.int(9))}`,
        () => "\n".repeat(r.int(40)),
      ][r.int(7)]!(),
      r.chance(0.9) ? "utf8" : "latin1",
    );
    const noise = r.chance(0.15) ? Buffer.from(Array.from({ length: 1 + r.int(12) }, () => r.int(256))) : Buffer.alloc(0);
    const cut = r.chance(0.2) ? part.subarray(0, r.int(part.length + 1)) : part;
    parts.push(cut, noise);
    n += cut.length + noise.length + 1;
  }
  return Buffer.concat(parts);
};
