import type { Side } from "../core.ts";
import { forgeGroups } from "./forge.ts";
import { httpGroups } from "./http.ts";
import { serverGroups } from "./server.ts";
import { threadGroups } from "./threads.ts";
import { workspaceGroups } from "./workspace.ts";

export interface Group {
  name: string;
  run: (t: Side) => Promise<unknown>;
}

// `auth` ends other sessions and so runs last.
export const groups: Group[] = [
  ...serverGroups,
  ...workspaceGroups,
  ...forgeGroups,
  ...threadGroups,
  ...httpGroups.filter((g) => g.name !== "auth"),
  ...httpGroups.filter((g) => g.name === "auth"),
];
