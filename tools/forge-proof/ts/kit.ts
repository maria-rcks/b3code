// What a host's TypeScript driver needs: the case loop and the layers both sides stand on. run.sh
// copies this and <host>/driver.ts into a T3 Code checkout's packages/ directory.
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as TestHost from "../source-control-testing/src/TestSourceControlHost.ts";

export * from "./forge-proof-serve.ts";
export { NodeServices, TestHost };
