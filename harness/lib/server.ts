// A server under test is a command that takes `serve --base-dir --port --host <cwd>` and prints
// `Token: <pairing credential>` once it is ready. Nothing else is assumed about it.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";

import { now, sleep } from "./clock.ts";
import { descendants } from "./proc.ts";

export const CHECKOUT = process.env.T3_CHECKOUT ?? path.join(os.homedir(), "t3code");
export const SERVER_DIR = path.join(CHECKOUT, "apps/server");

export interface Target {
  /** ts-src, ts-bundle or blood. */
  name: string;
  argv: string[];
  cwd: string;
}

const WEB_CLIENT = path.join(CHECKOUT, "apps/web/dist");
const kind = (t: Target) => (t.name.startsWith("blood") ? "blood" : "ts");

export const target = (name: string): Target => {
  const kind = name.replace(/#.*$/, "");
  if (kind === "ts-src")
    return { name, argv: [process.execPath, path.join(SERVER_DIR, "src/bin.ts")], cwd: SERVER_DIR };
  if (kind === "ts-bundle")
    return { name, argv: [process.execPath, path.join(SERVER_DIR, "dist/bin.mjs")], cwd: SERVER_DIR };
  // `blood@/tmp/t3-before`: this binary, so two builds compare in one run.
  if (kind.startsWith("blood@")) return { name, argv: [kind.slice(6)], cwd: os.homedir() };
  if (kind === "blood") {
    const bin = process.env.T3_BLOOD ?? "t3-blood";
    return { name, argv: bin.split(" "), cwd: os.homedir() };
  }
  throw new Error(`unknown server ${name}; use ts-src, ts-bundle or blood`);
};

export const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });

export const git = (cwd: string, ...args: string[]) => {
  const result = spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      // Fixed identity and dates, so two runs make the same commit ids.
      GIT_AUTHOR_NAME: "bench",
      GIT_AUTHOR_EMAIL: "bench@t3.codes",
      GIT_AUTHOR_DATE: "2026-01-01T00:00:00Z",
      GIT_COMMITTER_NAME: "bench",
      GIT_COMMITTER_EMAIL: "bench@t3.codes",
      GIT_COMMITTER_DATE: "2026-01-01T00:00:00Z",
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout;
};

export const makeRepo = (dir: string, files: Record<string, string> = { "README.md": "# bench\n" }) => {
  fs.mkdirSync(dir, { recursive: true });
  git(dir, "-c", "init.defaultRefFormat=files", "init", "-q", "-b", "main");
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), body);
  }
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "init");
  return dir;
};

export interface Server {
  target: Target;
  pid: number;
  port: number;
  origin: string;
  /** base dir, HOME and project repo, all under `root`. */
  root: string;
  baseDir: string;
  home: string;
  project: string;
  startedAt: number;
  /** ms from spawn to the first HTTP 200 on the environment descriptor. */
  httpMs: number;
  /** ms from spawn to the pairing token on stdout. */
  readyMs: number;
  credential: string;
  output: () => string;
  /** Everything it printed. */
  logFile: string;
  stop: () => Promise<void>;
}

export interface StartOptions {
  /** Reuse a stopped server's directories, for a warm restart. */
  root?: string;
  env?: Record<string, string>;
  settings?: unknown;
  /** Wait for the pairing token; a warm restart only needs HTTP. */
  waitForToken?: boolean;
  setupProject?: (project: string) => void;
  /** Before the first start: files of the agents' own. */
  setupHome?: (home: string, project: string) => void;
}

export const CLAUDE_MODEL = "claude-haiku-4-5";

export const start = async (t: Target, apiPort: number, options: StartOptions = {}): Promise<Server> => {
  const root = options.root ?? fs.mkdtempSync(path.join(os.tmpdir(), "t3h-"));
  const baseDir = path.join(root, "base");
  const home = path.join(root, "home");
  const project = path.join(root, "project");
  // A caller may prepare a root; a stopped server's root already has its project and is left alone.
  if (options.root === undefined || !fs.existsSync(project)) {
    fs.mkdirSync(path.join(baseDir, "userdata"), { recursive: true });
    fs.mkdirSync(home, { recursive: true });
    makeRepo(project);
    options.setupProject?.(project);
    options.setupHome?.(home, project);
    fs.writeFileSync(
      path.join(baseDir, "userdata/settings.json"),
      JSON.stringify(
        options.settings ?? {
          textGenerationModelSelection: { instanceId: "claudeAgent", model: CLAUDE_MODEL },
        },
      ),
    );
  }
  const port = await freePort();
  // Built from nothing, so neither server sees the caller's logins, T3CODE_* or systemd scope.
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: home,
    USER: os.userInfo().username,
    ...(process.env.SCOPES ? { XDG_RUNTIME_DIR: `/run/user/${process.getuid!()}` } : {}),
    SHELL: "/bin/bash",
    LANG: "C.UTF-8",
    TMPDIR: os.tmpdir(),
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${apiPort}`,
    ANTHROPIC_API_KEY: "sk-bench",
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    DISABLE_AUTOUPDATER: "1",
    OTEL_SDK_DISABLED: "true",
    T3CODE_TELEMETRY_ENABLED: "false",
    T3CODE_DEV_SEED: "0",
    // A source checkout has no prebuilt resource monitor; TypeScript needs one for telemetry.
    ...(process.env.T3CODE_RESOURCE_MONITOR_PATH ? { T3CODE_RESOURCE_MONITOR_PATH: process.env.T3CODE_RESOURCE_MONITOR_PATH } : {}),
    // Both serve the web client built in the checkout; a native binary looks beside itself.
    ...(kind(t) === "blood" && fs.existsSync(WEB_CLIENT) ? { T3CODE_STATIC_DIR: WEB_CLIENT } : {}),
    ...options.env,
  };
  const startedAt = now();
  const child: ChildProcess = spawn(
    t.argv[0]!,
    [...t.argv.slice(1), "serve", "--base-dir", baseDir, "--port", `${port}`, "--host", "127.0.0.1", project],
    { cwd: t.cwd, env, stdio: ["ignore", "pipe", "pipe"] },
  );
  let out = "";
  let readyMs = -1;
  let credential = "";
  const logFile = path.join(root, "server.log");
  const collect = (chunk: Buffer) => {
    fs.appendFileSync(logFile, chunk);
    out = (out + chunk.toString()).slice(-20_000);
    const match = /^Token: (\S+)$/m.exec(out);
    if (match && !credential) {
      credential = match[1]!;
      readyMs = now() - startedAt;
    }
  };
  child.stdout!.on("data", collect);
  child.stderr!.on("data", collect);
  let exit: string | undefined;
  child.on("error", (error) => (exit = String(error)));
  child.on("exit", (code, signal) => (exit ??= `code ${code} signal ${signal}`));

  const stop = async () => {
    const kids = child.pid === undefined ? [] : descendants(child.pid);
    if (exit === undefined) {
      child.kill("SIGTERM");
      for (let i = 0; i < 1000 && exit === undefined; i++) await sleep(10);
      if (exit === undefined) {
        // Working or waiting: a loop that cannot end uses the processor, a call that is not over does not.
        const used = () => fs.readdirSync(`/proc/${child.pid}/task`).reduce((n, id) => n + Number(fs.readFileSync(`/proc/${child.pid}/task/${id}/stat`, "utf8").split(") ")[1]!.split(" ")[11]) * 10, 0);
        const before = used();
        await sleep(1000);
        const threads = fs.readdirSync(`/proc/${child.pid}/task`).map((id) => fs.readFileSync(`/proc/${child.pid}/task/${id}/wchan`, "utf8"));
        const kids = descendants(child.pid!).map((k) => fs.readFileSync(`/proc/${k}/cmdline`, "utf8").replaceAll("\0", " ").slice(0, 60));
        console.error(`${t.name} did not stop within 10 s of SIGTERM and was killed: ${used() - before} ms of processor in its last second, threads not in a futex: ${threads.filter((w) => !/futex/.test(w)).join(",")}, children: ${kids.join(" | ") || "none"}`);
        child.kill("SIGKILL");
      }
    }
    for (const kid of kids) {
      try {
        process.kill(kid, "SIGKILL");
      } catch {}
    }
  };
  const origin = `http://127.0.0.1:${port}`;
  const fail = async (what: string) => {
    await stop();
    throw new Error(`${t.name}: ${what}\n${out.slice(-4000)}`);
  };
  let httpMs = -1;
  while (httpMs < 0) {
    if (exit !== undefined) await fail(`exited (${exit}) before answering HTTP`);
    if (now() - startedAt > 120_000) await fail("never answered HTTP");
    try {
      const response = await fetch(`${origin}/.well-known/t3/environment`, {
        signal: AbortSignal.timeout(1000),
      });
      await response.arrayBuffer();
      if (response.ok) httpMs = now() - startedAt;
      else await sleep(5);
    } catch {
      await sleep(5);
    }
  }
  while (options.waitForToken !== false && !credential) {
    if (exit !== undefined) await fail(`exited (${exit}) before printing a token`);
    if (now() - startedAt > 120_000) await fail("never printed `Token: ...`");
    await sleep(5);
  }
  return {
    target: t,
    pid: child.pid!,
    port,
    origin,
    root,
    baseDir,
    home,
    project,
    startedAt,
    httpMs,
    readyMs,
    credential,
    output: () => out,
    logFile,
    stop,
  };
};

export const removeRoot = (server: { root: string }) =>
  fs.rmSync(server.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
