// A stand-in for the `tailscale` command: `node tailscale.mjs <folder> <arguments>`. It keeps its Serve
// configuration in <folder>/serve.json and notes every call in <folder>/calls.
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";

const [dir, ...args] = process.argv.slice(2);
const name = "box.tailnet.ts.net";
const file = `${dir}/serve.json`;
const config = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { Web: {} };
appendFileSync(`${dir}/calls`, `${args.join(" ")}\n`);
const flag = (prefix) => args.find((arg) => arg.startsWith(prefix))?.slice(prefix.length);

if (args[0] === "status") {
  console.log(
    JSON.stringify({
      BackendState: "Running",
      Self: { DNSName: `${name}.`, TailscaleIPs: ["100.64.1.2"], CapMap: { https: null } },
    }),
  );
} else if (args[0] === "debug") {
  console.log(JSON.stringify({ RunSSH: true, WantRunning: true }));
} else if (args[1] === "status") {
  console.log(JSON.stringify(config));
} else {
  const site = `${name}:${flag("--https=")}`;
  if (args.at(-1) === "off") delete config.Web[site]?.Handlers[flag("--set-path=")];
  else config.Web[site] = { Handlers: { "/": { Proxy: args.at(-1) } } };
  writeFileSync(file, JSON.stringify(config));
}
