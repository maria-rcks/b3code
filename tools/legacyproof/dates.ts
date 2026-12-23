// Asks Node and `legacyproof dates` what damaged, foreign and random date texts mean.
// In the VM: DATES=300000 tools/legacyproof/run.sh <legacyproof binary> dates
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { spawnSync } from "node:child_process";
import * as NodeFs from "node:fs";
import * as NodeOs from "node:os";
import * as NodePath from "node:path";

import { TIMES } from "./cases.ts";

const PIECES = ["2026", "26", "2026-01-02", "T03:04:05.678Z", "03:04", ":", "::", "-", "+", ".", " ", ",", "/", "(", ")", "(x)", "Jan", "january", "feb-", "am", "PM", "UTC", "gmt", "Z", "EST", "pdt", "T", "foo", "Mon", "0", "1", "5", "12", "13", "24", "31", "32", "59", "60", "99", "100", "999", "0530", "+02:00", "-8", "+5", "123456789", "0000000001", "é", "\u00a0", "]", "[UTC]", "_", "N", "+002026", "-000001"];
export const compareDates = (bin: string) => {
  let state = Number(process.env["SEED"] ?? 7);
  const next = () => { state = (Math.imul(state ^ (state >>> 15), 2246822519) + 0x9e3779b9) >>> 0; return (state ^ (state >>> 13)) >>> 0; };
  const pick = <T>(xs: ReadonlyArray<T>): T => xs[next() % xs.length]!;
  const good = ["2026-07-13T14:13:00.123Z", "2026-07-13 14:13:00+02:00", "Fri, 02 Jan 2026 03:04:05 GMT", "Jan 2, 2026 3:04 PM", "2026-07-13", "1/2/2026 3:04:05.6 pm EST"];
  const letters = [..."0123456789:-+. TZ/,()NamPpGgUuTtCc"];
  const texts: string[] = [...TIMES, ...good];
  const total = Number(process.env["DATES"] ?? 100_000);
  while (texts.length < total) {
    if (next() % 2) {
      const at = [...pick(good)];
      for (let i = next() % 3; i >= 0; i--) { const j = next() % (at.length + 1), kind = next() % 3; if (kind === 0) at.splice(j, 1); else if (kind === 1) at.splice(j, 0, pick(letters)); else at[j] = pick(letters); }
      texts.push(at.join(""));
    } else texts.push(Array.from({ length: next() % 7 + 1 }, () => pick(PIECES)).join(next() % 2 ? "" : " "));
  }
  const file = NodePath.join(NodeOs.tmpdir(), `legacy-dates-${process.pid}.json`);
  NodeFs.writeFileSync(file, JSON.stringify(texts));
  const ran = spawnSync(bin, ["dates", file], { encoding: "utf8", maxBuffer: 1 << 30 });
  const got = ran.stdout.trimEnd().split("\n");
  if (ran.status !== 0) console.log(`legacyproof exited ${ran.status} after ${JSON.stringify(texts[got.length])}: ${ran.stderr}`);
  NodeFs.rmSync(file);
  let wrong = 0, valid = 0;
  texts.forEach((text, i) => {
    const want = Option.match(DateTime.make(text), { onNone: () => "null", onSome: (t) => String(t.epochMilliseconds) });
    if (want !== "null") valid += 1;
    if (got[i] !== want && wrong++ < 40) console.log(`  ${JSON.stringify(text)}: ts ${want} blood ${got[i]}`);
  });
  console.log(`dates: ${texts.length} texts, ${valid} valid, ${wrong} differ (TZ=${process.env["TZ"] ?? Intl.DateTimeFormat().resolvedOptions().timeZone})`);
  return wrong;
};
