// A TCP pass-through that counts what really crosses the socket, compression included.
import * as net from "node:net";

export const startByteProxy = async (port: number) => {
  const count = { down: 0, up: 0 };
  const sockets = new Set<net.Socket>();
  const server = net.createServer((client) => {
    const upstream = net.connect(port, "127.0.0.1");
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on("error", () => {
        client.destroy();
        upstream.destroy();
      });
    }
    client.on("data", (d) => (count.up += d.length));
    upstream.on("data", (d) => (count.down += d.length));
    client.pipe(upstream).pipe(client);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    origin: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`,
    count,
    close: () => {
      for (const s of sockets) s.destroy();
      server.close();
    },
  };
};
