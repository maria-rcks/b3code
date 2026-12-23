// A machine with devices that are not there: the Android SDK, ffmpeg, npm, expo-device-hub and
// agent-device as stand-ins (fake.mjs), and a second sshd on loopback as an SSH device host.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { sleep } from "../../lib/clock.ts";
import { freePort } from "../../lib/server.ts";

const FAKE = fs.readFileSync(new URL("./fake.mjs", import.meta.url), "utf8");

const write = (file: string, body: string, mode = 0o644) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body, { mode });
};

const fake = (file: string, dir: string, mode: string) => write(file, `const FAKE_DIR = ${JSON.stringify(dir)};\nconst FAKE_MODE = ${JSON.stringify(mode)};\n${FAKE}`);

/** An executable named `file` that runs the stand-in in `mode`. */
const tool = (file: string, dir: string, mode: string) => {
  fake(path.join(dir, `${mode}.mjs`), dir, mode);
  write(file, `#!/bin/sh\nexec ${process.execPath} ${path.join(dir, `${mode}.mjs`)} "$@"\n`, 0o755);
};

/** An SDK and the tools beside it, with their own state in `dir`. */
const machine = (dir: string, bin: string, sdk: string) => {
  tool(path.join(sdk, "platform-tools/adb"), dir, "adb");
  tool(path.join(sdk, "emulator/emulator"), dir, "emulator");
  tool(path.join(sdk, "cmdline-tools/latest/bin/avdmanager"), dir, "avdmanager");
  tool(path.join(bin, "ffmpeg"), dir, "ffmpeg");
  tool(path.join(bin, "npm"), dir, "npm");
  fake(path.join(dir, "expo-device-hub.mjs"), dir, "hub");
  fake(path.join(dir, "agent-device.mjs"), dir, "agent");
};

const installed = (base: string, dir: string, name: string, version: string, entry: string, source: string) => {
  const install = path.join(base, "tools", name, version);
  write(path.join(install, "node_modules", name, entry), fs.readFileSync(path.join(dir, source), "utf8"));
  write(path.join(install, ".install-complete"), `${version}\n`);
};

export interface Machine {
  root: string;
  env: Record<string, string>;
  /** The SSH device host's settings entry. */
  sshHost: { kind: "ssh"; id: string; label: string; target: string; port: number; identityFile: string };
  calls: (side?: "local" | "remote") => string[];
  stop: () => void;
}

export const fakeMachine = async (): Promise<Machine> => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "t3h-device-"));
  const node = path.dirname(process.execPath);
  const local = path.join(root, "fake");
  const bin = path.join(local, "bin");
  const sdk = path.join(root, "sdk");
  machine(local, bin, sdk);
  installed(path.join(root, "base"), local, "expo-device-hub", "0.26.1", "dist/server/cli.mjs", "expo-device-hub.mjs");
  installed(path.join(root, "base"), local, "agent-device", "0.21.41", "bin/agent-device.mjs", "agent-device.mjs");

  // The SSH host: its own home, SDK and tools, none installed, so the bootstrap runs `npm`.
  const remote = path.join(root, "rfake");
  const home = path.join(root, "remote");
  const remoteBin = path.join(home, ".local/bin");
  const remoteSdk = path.join(root, "rsdk");
  machine(remote, remoteBin, remoteSdk);
  const ssh = path.join(root, "ssh");
  fs.mkdirSync(ssh, { recursive: true });
  for (const key of ["host", "user"]) spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", path.join(ssh, key)]);
  const port = await freePort();
  write(
    path.join(ssh, "sshd_config"),
    [
      `ListenAddress 127.0.0.1:${port}`,
      `HostKey ${ssh}/host`,
      `AuthorizedKeysFile ${ssh}/user.pub`,
      `PidFile ${ssh}/sshd.pid`,
      "StrictModes no",
      "UsePAM no",
      "PasswordAuthentication no",
      "KbdInteractiveAuthentication no",
      `SetEnv HOME=${home} PATH=${remoteBin}:${node}:/usr/bin:/bin SHELL=/bin/sh ANDROID_HOME=${remoteSdk}`,
      "",
    ].join("\n"),
  );
  const sshd: ChildProcess = spawn("/usr/sbin/sshd", ["-D", "-f", path.join(ssh, "sshd_config"), "-E", path.join(ssh, "sshd.log")], { stdio: "ignore" });
  write(path.join(ssh, "known_hosts"), `[127.0.0.1]:${port} ${fs.readFileSync(path.join(ssh, "host.pub"), "utf8").split(" ").slice(0, 2).join(" ")}\n`);
  write(path.join(ssh, "ssh_config"), `Host *\n  UserKnownHostsFile ${ssh}/known_hosts\n  GlobalKnownHostsFile none\n  StrictHostKeyChecking yes\n  IdentitiesOnly yes\n  IdentityAgent none\n`);
  write(path.join(bin, "ssh"), `#!/bin/sh\nexec /usr/bin/ssh -F ${ssh}/ssh_config "$@"\n`, 0o755);
  await sleep(300);

  return {
    root,
    env: { PATH: `${bin}:${node}:/usr/bin:/bin`, ANDROID_HOME: sdk, FFMPEG_UNUSED: "1" },
    sshHost: { kind: "ssh", id: "box", label: "Box", target: `${os.userInfo().username}@127.0.0.1`, port, identityFile: path.join(ssh, "user") },
    calls: (side = "local") => {
      const file = path.join(side === "local" ? local : remote, "calls.log");
      return fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim().split("\n") : [];
    },
    stop: () => {
      sshd.kill("SIGTERM");
      // Helpers a server left on either machine; each was started from this root.
      for (const record of spawnSync("find", [root, "-name", "hub.json", "-o", "-name", "daemon.json"], { encoding: "utf8" }).stdout.split("\n").filter(Boolean)) {
        try {
          process.kill(JSON.parse(fs.readFileSync(record, "utf8")).pid);
        } catch {}
      }
    },
  };
};
