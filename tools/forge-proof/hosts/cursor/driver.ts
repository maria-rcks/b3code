// The TypeScript side of the Cursor Origin proof: the package's own driver. Its HTTP client brings its own
// keep-alive agent, which NODE_USE_ENV_PROXY does not reach, so the agent is given the proxy here, and
// nothing but this machine can be looked up in case that ever stops working.
import * as Module from "node:module";

const require = Module.createRequire(import.meta.url);
const https = require("node:https");
const dns = require("node:dns");
const { Agent } = https;
https.Agent = class extends Agent {
  constructor(options: object) {
    super({ ...options, proxyEnv: process.env });
  }
};
const lookup = dns.lookup;
dns.lookup = (name: string, ...rest: any[]) => {
  if (name !== "localhost" && !/^127\./u.test(name)) throw new Error(`the proof reaches no real host, and asked for ${name}`);
  return lookup(name, ...rest);
};
Module.syncBuiltinESMExports();

const { serveHost } = await import("./forge-proof-host.ts");
const { driver } = await import("./src/server/driver.ts");

// Asking who is signed in also starts reads for what comes next.
const asksViewer = ({ op, args }: any) => op === "getViewer" || (op === "seq" && args.steps.some(asksViewer));
await serveHost(driver, (input) => (asksViewer(input) ? 700 : 0));
