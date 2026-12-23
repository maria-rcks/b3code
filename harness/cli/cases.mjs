// The command lines `compare.mjs` runs. A case is `{ name, argv, env?, stdin?, cwd? }`, or
// `{ name, both() }` when the two sides need more than one command.
import * as fs from "node:fs";
import * as path from "node:path";

const quote = (argv) => argv.map((a) => (/^[\w@%+=:,./<>-]+$/.test(a) ? a : JSON.stringify(a))).join(" ");
const plain = (argv, extra = {}) => ({ name: `${extra.env ? `${Object.entries(extra.env).map(([k, v]) => `${k}=${v}`).join(" ")} ` : ""}${quote(argv)}`, argv, ...extra });

/** Every command there is, from the help of the TypeScript CLI, plus the ones help does not list. */
async function commands({ run }) {
  const out = [[]];
  const hidden = ["start", "acp-mcp-bridge", "acp-mcp-call", "connect", "__service-launcher", "__claude-history", "__speech-worker", "__ssh-helper", "__service-preflight"].map((c) => [c]);
  const visit = async (argv) => {
    const { stdout } = await run("ts", [...argv, "--help"]);
    const section = /^SUBCOMMANDS\n((?: {2}.*\n)*)/m.exec(`${stdout}\n`)?.[1] ?? "";
    const names = [...section.matchAll(/^ {2}(\S+)/gm)].map((m) => m[1]);
    const children = names.map((n) => [...argv, n]);
    out.push(...children);
    await Promise.all(children.map(visit));
  };
  await Promise.all([visit([]), ...hidden.map((c) => (out.push(c), visit(c)))]);
  return out.map((c) => c.join(" ")).sort().map((c) => (c === "" ? [] : c.split(" ")));
}

const CONNECT = { T3CODE_RELAY_URL: "https://relay.example.com", T3CODE_CLERK_PUBLISHABLE_KEY: "pk_test_Y2xlcmsuZXhhbXBsZS5jb20k", T3CODE_CLERK_CLI_OAUTH_CLIENT_ID: "abc" };

export const groups = {
  async help(context) {
    const all = await commands(context);
    return [
      ...all.map((c) => plain([...c, "--help"])),
      ...[[], ["connect"], ["connect", "login"], ["connect", "link"], ["connect", "publish"], ["connect", "status"], ["connect", "unlink"], ["connect", "logout"]].map((c) => plain([...c, "--help"], { env: CONNECT })),
      ...["auth", "auth pairing", "project", "thread", "environment", "browser", "service", "theme", "trace", "policy", "workflow store", "__ssh-helper", "help"].map((c) => plain(c.split(" "))),
      plain(["--help"], { env: { FORCE_COLOR: "1" } }),
      plain(["up", "--help"], { env: { FORCE_COLOR: "1" } }),
      plain(["pair", "--nope"], { env: { FORCE_COLOR: "1" } }),
      plain(["--version"], { env: { FORCE_COLOR: "1" } }),
      plain(["--help"], { env: { FORCE_COLOR: "1", TERM: "dumb" } }),
      plain(["--help"], { env: { FORCE_COLOR: "1", NO_COLOR: "1" } }),
    ];
  },

  completions() {
    return ["bash", "sh", "zsh", "fish", "powershell", "pwsh"].flatMap((s) => [plain(["--completions", s]), ...(s === "zsh" ? [plain(["--completions", s], { env: CONNECT })] : [])]);
  },

  usage() {
    const lines = [
      ["--version"], ["-v"], ["-hv"], ["--help", "--version"], ["--version=false"], ["--no-version"], ["--help=maybe"], ["--no-help"],
      ["--completions"], ["--completions", "tcsh"], ["auth", "--completions"], ["auth", "--completions", "bash", "--nope"],
      ["nope"], ["nope", "--help"], ["pari"], ["projec"], ["has space"], ["quote\"d"], ["nope", "extra"],
      ["help", "pair"], ["help", "--nope"], ["auth", "-j"], ["auth", "--json", "pairing", "list"], ["--port", "1", "auth", "pairing", "list"],
      ["auth", "pairing", "lis"], ["auth", "pairing", "--bogus"], ["auth", "pairing", "list", "extra"], ["auth", "pairing", "list", "a", "b\"c"],
      ["auth", "pairing", "list", "--json=maybe"], ["auth", "pairing", "list", "--no-json=1"], ["auth", "pairing", "list", "--no-json", "false"],
      ["auth", "pairing", "list", "--json", "--json"], ["auth", "pairing", "list", "--base-dir"], ["auth", "pairing", "list", "--base-dir", "--json"],
      ["auth", "pairing", "list", "--jsn"], ["auth", "pairing", "list", "--no-jsn"], ["auth", "pairing", "list", "-x"], ["auth", "pairing", "list", "-xy=1"],
      ["auth", "pairing", "list", "--=x"], ["auth", "pairing", "list", "--", "--json"], ["auth", "pairing", "list", "-"], ["auth", "pairing", "list", "-5"],
      ["auth", "pairing", "revoke"], ["auth", "pairing", "revoke", ""], ["auth", "session", "revoke", "  "], ["environment", "unlink", ""], ["environment", "unlink"],
      ["auth", "pairing", "create", "--ttl", "foo"], ["auth", "pairing", "create", "--ttl", "5"], ["auth", "pairing", "create", "--ttl", ""], ["auth", "pairing", "create", "--ttl", "5 m"],
      ["auth", "pairing", "create", "--base-url", "ftp://x"], ["auth", "pairing", "create", "--base-url", "nope"], ["auth", "pairing", "create", "--dev-url", "nope"],
      ["auth", "pairing", "create", "--scope", "nope"], ["auth", "pairing", "create", "--scope"], ["environment", "link", "--access", "x"],
      ["--log-level", "foo"], ["--log-level"], ["auth", "pairing", "list", "--log-level", "foo"], ["auth", "--log-level", "info"],
      ["project", "list", "--base-dir", "x"], ["project", "add"], ["project", "remove"], ["project", "rename", "x"], ["thread", "wait"], ["thread", "show"], ["thread", "send"],
      ["thread", "show", "x", "--messages", "-1"], ["thread", "show", "x", "--messages", "1.5"], ["thread", "show", "x", "--messages", "x"],
      ["trace", "summary", "--limit", "0"], ["trace", "summary", "--limit", "-3"], ["trace", "summary", "--since", "x"], ["trace", "summry"],
      ["workflow", "start"], ["workflow", "signal", "a"], ["workflow", "store", "st"], ["status", "--jso"], ["doctor", "--bogsu"], ["policy", "sho"], ["theme", "set"],
      ["connect"], ["connect", "foo"], ["connect", "login", "--x"], ["__service-launcher", "bogus"], ["__ssh-helper", "pick-prot"], ["update", "-yz"], ["feedback"], ["feedback", "lst"],
      ["serve", "a", "b"], ["serve", "--auto-bootstrap-project-from-cwd"], ["\u0007bell"], ["auth", "\u001b[31mred"],
    ];
    const ports = ["x", "1.5", "", "0x10", " 5", "5 ", "-5", "0", "65536", "Infinity", "NaN", "1e9", "99999999999999999999", "1e3", "+7", ".5", "5.", "1_0"];
    return [...lines.map((l) => plain(l)), ...ports.map((p) => plain(["serve", "--port", p, "--bootstrap-fd", "zz"])), ...ports.map((p) => plain(["serve", `--port=${p}`, "--bootstrap-fd", "zz"]))];
  },

  config({ root }) {
    const base = path.join(root, "config-base");
    const list = ["auth", "pairing", "list", "--json", "--base-dir", base];
    const env = [
      { T3CODE_PORT: "abc" }, { T3CODE_PORT: "70000" }, { T3CODE_PORT: "1.5" }, { T3CODE_LOG_LEVEL: "foo" }, { T3CODE_LOG_LEVEL: "debug" }, { T3CODE_TRACE_MIN_LEVEL: "x" },
      { T3CODE_LAN: "maybe" }, { T3CODE_NO_BROWSER: "2" }, { T3CODE_MODE: "foo" }, { T3CODE_BOOTSTRAP_FD: "x" }, { VITE_DEV_SERVER_URL: "foo" }, { T3CODE_OTLP_PROTOCOL: "foo" },
      { T3CODE_TRACE_MAX_BYTES: "x" }, { T3CODE_TAILSCALE_SERVE_PORT: "0" }, { VITE_DEV_SERVER_URL: "http://localhost:5173", T3CODE_DEV_AUTH_TOKEN: "short" },
    ];
    const envelope = (name, text) => {
      const file = path.join(root, `envelope-${name}`);
      fs.writeFileSync(file, text);
      return { name: `serve --bootstrap-fd 0 (${name})`, argv: ["serve", "--base-dir", base, "--port", "4999", "--bootstrap-fd", "0"], stdin: text };
    };
    return [...env.map((e) => plain(list, { env: e })), envelope("garbage", "garbage\n"), envelope("wrong", '{"mode":"nope"}\n')];
  },
};
