// Prints the rows of pkg/rpc/scopes.blood. Copy into a t3code checkout as scripts/gen-scopes.ts and run with node.
import { RPC_REQUIRED_SCOPES } from "../apps/server/src/auth/RpcAuthorization.ts";
const rows = Object.entries(RPC_REQUIRED_SCOPES).sort(([a], [b]) => (a < b ? -1 : 1));
console.log(rows.map(([m, s]) => `    Scope { method: "${m}", scope: "${s}" },`).join("\n"));
