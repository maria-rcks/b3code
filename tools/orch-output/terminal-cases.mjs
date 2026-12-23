// Records what packages/shared/src/terminalOutput.ts makes of random and hand-written output, one JSON object per line.
// Run in packages/shared of a T3 Code checkout: node terminal-cases.mjs <count> <seed> > terminal.jsonl
import { pathToFileURL } from "node:url";
import path from "node:path";
const t = await import(pathToFileURL(path.resolve("src/terminalOutput.ts")).href);
const count = Number(process.argv[2] ?? 200);
let seed = Number(process.argv[3] ?? 1);
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648), seed / 2147483648);
const int = (n) => Math.floor(rnd() * n);
const pick = (xs) => xs[int(xs.length)];
const E = "\u001b";
const params = () => pick(["", "0", "1", "2", "3", "5", "12", "999999999999999999999", "07", "2;3", ";4", "4;", "1;;2"]);
const colours = ["31", "1;32", "0", "", "38;5;196", "48;5;300", "38;2;1;2;3", "38;2;257;99999999999999999999;9007199254740993", "38:2::12:34:56", "38:2:1:2:3", "38;2:255:0:0", "38;5:9", "4:3", "4:0", "58;5;3;1", "58:2::1:2:3;9", "7", "27", "22", "23", "24", "29", "39", "49", "90", "107", "38", "38;5", "38;2;1", "38;9;1", "2;3;4;9", "1:2", "48:5:7:8;1"];
const pieces = [
  () => pick(["a", "hello ", "wide 进度 ", "é", "e\u0301", "\u0301", "👍🏽", "👍", "🏽", "👩‍👩‍👧", "🇫🇷", "🇫", "ｶﾞ", "\u00ad", "\u200d", "❤️", "☝\ufe0f🏽", "x".repeat(int(40)), "漢".repeat(int(12))]),
  () => pick(["\n", "\n", "\r\n", "\r", "\t", "\b", "\u0007", "\0", "\u000b", "\u007f", "\u0085", "\u0099"]),
  () => `${pick([E + "[", "\u009b"])}${pick(colours)}m`,
  () => `${pick([E + "[", "\u009b"])}${params()}${pick("ABCDEFGHfJKsuhlSTPq".split(""))}`,
  () => `${E}${pick(["7", "8", "M", "c", "#8", "(B", "\0(\0B", " F", "=", "%G", E, "é", "(é", "\u0080"])}`,
  () => `${pick([E + "]", E + "P", E + "_", "\u009d", "\u0090", E + "X", "\u009e"])}${pick(["0;title", "", "x".repeat(70), "a;b\n", "\u009c"])}${pick(["\u0007", E + "\\", "\u009c", "\u0018", "", E, E + "[31m"])}`,
  () => `${E}[${pick(["3\r1", "1\n", "?25", "3\u0018", "3\u001a", "3é", "3👍", ">0", " ", "1".repeat(70)])}${pick(["m", "h", ""])}`,
  () => `line ${int(1000)}\n`.repeat(int(30)),
  () => "\n".repeat(int(70)),
];
const text = () => Array.from({ length: 1 + int(30) }, () => pick(pieces)()).join("");
const split = (input) => {
  const chars = Array.from(input);
  const chunks = [];
  const pace = pick([1, 3, 20, 400]);
  for (let i = 0; i < chars.length;) {
    const n = 1 + int(pace);
    chunks.push(chars.slice(i, i + n).join(""));
    i += n;
  }
  return chunks.length > 60 ? [...chunks.slice(0, 59), chunks.slice(59).join("")] : chunks;
};
const fixed = [
  [["[1/3]", "\r[2/3]", "\r[3/3] done\nnext"], 65536],
  [["12345\r进度"], 65536],
  [["abcdefgh\nij\nklmnop"], 8],
  [["abcdefgh\nijk\nlmnop"], 8],
  [["a\r\u0301", "a"], 65536],
  [[Array.from({ length: 40 }, (_, i) => `line ${i}`).join("\n"), `${E}[1A\rLINE`, " edited"], 120],
  [[`${E}[31mx${E}[32my`.repeat(1500)], 65536],
  [["🇫🇷".repeat(20)], 11],
  [["👍🏽".repeat(20)], 11],
  [["进".repeat(50), "\r" + "a".repeat(7)], 40],
];
const cases = [...fixed, ...Array.from({ length: Math.max(0, count - fixed.length) }, () => [split(text()), pick([3, 7, 16, 40, 100, 1024, 65536])])];
for (const [chunks, max] of cases) {
  let state = t.EMPTY_TERMINAL_OUTPUT;
  const steps = [];
  for (const chunk of chunks) {
    state = t.appendTerminalOutput(state, chunk, max);
    steps.push([state.text, state.truncated, state.pending]);
  }
  const last = steps.at(-1);
  // One digest over every step keeps the file small while each step is still checked.
  let h = 0xcbf29ce484222325n;
  for (const s of steps) for (const b of Buffer.from(JSON.stringify(s) + "\n")) h = ((h ^ BigInt(b)) * 0x100000001b3n) & 0xffffffffffffffffn;
  console.log(JSON.stringify({ max, chunks, text: last[0], truncated: last[1], pending: last[2], steps: h.toString(16), resume: t.terminalOutputResumeText(state) }));
}
