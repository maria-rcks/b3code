// The TypeScript side of the TanStack Source proof: the package's own driver.
import { serveHost } from "./forge-proof-host.ts";
import { driver } from "./src/server/driver.ts";

await serveHost(driver);
