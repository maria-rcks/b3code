import { spawn } from "node:child_process";
import * as readline from "node:readline";
import { fileURLToPath } from "node:url";

export const startForge = async (host = "bench.test") => {
  // The extended fake: the checkout's, plus writes, issues and reviews, behind a CA-signed certificate.
  const child = spawn(process.execPath, [fileURLToPath(new URL("../mcp-forge/forge.ts", import.meta.url))], {
    stdio: ["pipe", "pipe", "inherit"],
    env: { ...process.env, FAKE_HOST: host },
  });
  const lines = readline.createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => {
    const line = await lines.next();
    if (line.done) throw new Error("the fake GitHub exited");
    return line.value;
  };
  const info = JSON.parse(await next()) as { env: Record<string, string>; host: string; dir: string };
  return {
    ...info,
    async setup(project: string) {
      child.stdin.write(`${project}\n`);
      while ((await next()) !== "done");
    },
    stop: () => child.kill("SIGKILL"),
  };
};
export type Forge = Awaited<ReturnType<typeof startForge>>;
