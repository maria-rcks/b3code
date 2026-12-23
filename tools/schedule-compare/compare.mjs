// Random schedules, zones and instants through Schedule.ts and through the Blood port.
//   node compare.mjs <t3code checkout> <blood binary> [cases] [seed] [zoneinfo]
// Node asks ICU for offsets, so give the Blood side the tzdata release `process.versions.tz` names.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";

const [repo, binary, count = "20000", seed = "1", zoneinfo = "/usr/share/zoneinfo"] = process.argv.slice(2);
const server = path.join(path.resolve(repo), "apps/server");
const require = createRequire(path.join(server, "package.json"));
const DateTime = await import(pathToFileURL(require.resolve("effect/DateTime")));
const Schedule = await import(pathToFileURL(path.join(server, "src/scheduledTasks/Schedule.ts")));

let state = BigInt(seed) * 2654435761n + 1n;
const random = () => {
  state = (state * 6364136223846793005n + 1442695040888963407n) & 0xffffffffffffffffn;
  return Number(state >> 33n) / 2147483648;
};
const int = (low, high) => low + Math.floor(random() * (high - low + 1));
const pick = (list) => list[int(0, list.length - 1)];

// Both sides must know the zone: ICU still lists old names Debian moved to `tzdata-legacy`.
const zones = [...new Set([...Intl.supportedValuesOf("timeZone"), "UTC"])].filter((zone) => existsSync(`${zoneinfo}/${zone}`));
const missing = Intl.supportedValuesOf("timeZone").filter((zone) => !existsSync(`${zoneinfo}/${zone}`));
if (missing.length) console.log(`not in ${zoneinfo}: ${missing.join(" ")}`);

const pad = (n) => String(n).padStart(2, "0");
const offsetAt = (zone, ms) => DateTime.zonedOffset(DateTime.makeZonedUnsafe(ms, { timeZone: zone }));
/** An instant near a clock change of the zone, found by bisecting a random year. */
const nearTransition = (zone) => {
  const year = int(1990, 2036);
  let previous = Date.UTC(year, 0, 1);
  const changes = [];
  for (let month = 1; month <= 12; month += 1) {
    const next = Date.UTC(year, month, 1);
    if (offsetAt(zone, previous) !== offsetAt(zone, next)) {
      let [low, high] = [previous, next];
      while (high - low > 60_000) {
        const middle = low + Math.floor((high - low) / 2);
        if (offsetAt(zone, middle) === offsetAt(zone, low)) low = middle;
        else high = middle;
      }
      changes.push(high);
    }
    previous = next;
  }
  return changes.length === 0 ? undefined : pick(changes) + int(-30 * 3600_000, 30 * 3600_000);
};

const cases = [];
for (let index = 0; index < Number(count); index += 1) {
  const zone = pick(zones);
  const near = random() < 0.6 ? nearTransition(zone) : undefined;
  const from = near ?? int(Math.floor(Date.UTC(1990, 0, 1) / 1000), Math.floor(Date.UTC(2037, 0, 1) / 1000)) * 1000 + int(0, 999);
  const kind = random();
  let schedule;
  if (kind < 0.7) {
    const wall = new Date(from + offsetAt(zone, from));
    // Half of the times sit close to the wall clock of `from`, where gaps and repeats are.
    const close = random() < 0.5;
    const minutes = close ? (wall.getUTCHours() * 60 + wall.getUTCMinutes() + int(-90, 90) + 1440) % 1440 : int(0, 1439);
    const weekdays = random() < 0.5 ? undefined : Array.from({ length: int(0, 7) }, () => int(0, 6));
    schedule = { type: "fixed_time", timeOfDay: `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`, ...(weekdays ? { weekdays } : {}) };
  } else if (kind < 0.85) {
    schedule = { type: "interval", everyMs: pick([1, 60_000, 3600_000, 86_400_000, int(1, 1_000_000_000)]) };
  } else {
    const at = new Date(from + int(-10 * 86_400_000, 10 * 86_400_000));
    const offset = pick([0, 330, -480, 765]);
    const local = new Date(at.getTime() + offset * 60_000).toISOString().slice(0, pick([16, 19, 23]));
    const suffix = offset === 0 && random() < 0.5 ? "Z" : `${offset < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(offset) / 60))}:${pad(Math.abs(offset) % 60)}`;
    schedule = { type: "once", runAt: local + suffix };
  }
  cases.push({ zone, from, schedule });
}

const expected = cases.map(({ zone, from, schedule }) => {
  const at = DateTime.makeZonedUnsafe(from, { timeZone: zone });
  const millis = (value) => (value === null ? "null" : String(DateTime.toEpochMillis(value)));
  return `${millis(Schedule.nextScheduledRunAt(schedule, at))}\t${millis(Schedule.currentFixedTimeSlot(schedule, at))}`;
});
const input = cases.map((c) => `${c.zone}\t${c.from}\t${JSON.stringify(c.schedule)}`).join("\n") + "\n";
const run = spawnSync(binary, [zoneinfo], { input, maxBuffer: 1 << 28, encoding: "utf8" });
if (run.status !== 0) throw new Error(`blood exited ${run.status}: ${run.stderr}`);
const got = run.stdout.split("\n");
const wrong = cases.flatMap((c, i) => (got[i] === expected[i] ? [] : [{ ...c, expected: expected[i], got: got[i] }]));
for (const one of wrong.slice(0, 15)) console.log(JSON.stringify(one));
const byZone = {};
for (const one of wrong) byZone[one.zone] = (byZone[one.zone] ?? 0) + 1;
console.log(`${cases.length} cases, ${zones.length} zones, seed ${seed}: ${wrong.length} differ`, wrong.length ? byZone : "");
process.exit(wrong.length === 0 ? 0 : 1);
