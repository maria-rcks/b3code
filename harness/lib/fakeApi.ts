import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { cpuMs } from "./proc.ts";

export const startFakeApi = async () => {
  const child = spawn(process.execPath, [fileURLToPath(new URL("./anthropic.ts", import.meta.url))], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const port = await new Promise<number>((resolve, reject) => {
    child.stdout.once("data", (chunk) => resolve(Number(chunk.toString().trim())));
    child.once("exit", () => reject(new Error("fake API exited")));
  });
  const get = async (path: string) => (await fetch(`http://127.0.0.1:${port}${path}`)).json() as any;
  return {
    port,
    pid: child.pid!,
    cpuMs: () => cpuMs(child.pid!),
    log: (from = 0) => get(`/_log?from=${from}`),
    stats: () => get("/_stats"),
    stop: () => child.kill("SIGKILL"),
  };
};
export type FakeApi = Awaited<ReturnType<typeof startFakeApi>>;
