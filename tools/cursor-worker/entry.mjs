// The process of `t3 __cursor-sdk-worker` (binMain.ts), alone. `@cursor/sdk` is not bundled: sdk.ts
// requires it from beside this file.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { runCursorSdkWorker } from "@t3tools/provider-cursor/server/worker";

await runCursorSdkWorker(NodeServices.layer);
