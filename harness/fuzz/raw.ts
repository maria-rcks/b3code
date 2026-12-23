import * as net from "node:net";

/** Writes bytes to a port and answers with the first line that comes back, "" when none does. */
export const sendRaw = (port: number, data: Buffer | Buffer[], ms = 1200) =>
  new Promise<string>((resolve) => {
    let got = "";
    const socket = net.connect(port, "127.0.0.1", () => {
      for (const d of [data].flat()) socket.write(d);
    });
    const end = () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(got.split("\r\n")[0]!);
    };
    const timer = setTimeout(end, ms);
    socket.on("data", (d) => {
      got += d.toString("latin1");
      if (got.includes("\r\n")) end();
    });
    socket.on("error", end);
    socket.on("close", end);
  });
