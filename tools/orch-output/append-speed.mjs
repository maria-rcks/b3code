// How fast terminalOutput.ts folds output, for the same input as the Blood test "folding keeps up with output".
// Run in packages/shared of a T3 Code checkout: node append-speed.mjs
import { pathToFileURL } from "node:url";
import path from "node:path";
const t = await import(pathToFileURL(path.resolve("src/terminalOutput.ts")).href);
const line = (i) => `\u001b[32m   Compiling\u001b[0m crate-${i} v0.1.${i % 10} (/work/crate-${i})\n`;
const kinds = {
  lines: Array.from({ length: 2000 }, (_, c) => Array.from({ length: 60 }, (_, i) => line(c * 60 + i)).join("")),
  progress: Array.from({ length: 20000 }, (_, i) => `\r${i % 100}% [${"=".repeat(i % 60)}>]`),
  wide: Array.from({ length: 2000 }, () => "進度 è 100% ".repeat(100) + "\n"),
};
for (const [name, chunks] of Object.entries(kinds)) {
  const times = [];
  for (let round = 0; round < 5; round++) {
    let state = t.EMPTY_TERMINAL_OUTPUT;
    const started = performance.now();
    for (const chunk of chunks) state = t.appendTerminalOutput(state, chunk);
    times.push(performance.now() - started);
  }
  const bytes = chunks.reduce((n, c) => n + Buffer.byteLength(c), 0);
  const ms = times.sort((a, b) => a - b)[2];
  console.log(`${name}: ${chunks.length} chunks, ${(bytes / 1e6).toFixed(1)} MB in ${ms.toFixed(1)} ms, ${((ms * 1000) / chunks.length).toFixed(1)} us per chunk`);
}
