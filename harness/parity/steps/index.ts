import type { Side } from "../core.ts";
import { assetGroups } from "./assets.ts";
import { deviceGroups } from "./device.ts";
import { previewGroups } from "./preview.ts";
import { connectGroups } from "./connect.ts";
import { feedbackGroups } from "./feedback.ts";
import { forgeGroups } from "./forge.ts";
import { httpGroups } from "./http.ts";
import { launchGroups } from "./launch.ts";
import { projectGroups } from "./projects.ts";
import { scheduledGroups } from "./scheduled.ts";
import { serverGroups } from "./server.ts";
import { threadGroups } from "./threads.ts";
import { usageGroups } from "./usage.ts";
import { workspaceGroups } from "./workspace.ts";

export interface Group {
  name: string;
  run: (t: Side) => Promise<unknown>;
}

// `auth` ends other sessions and so runs last.
export const groups: Group[] = [
  // First: it saves a price list before anything asks for one.
  ...usageGroups,
  ...serverGroups,
  ...assetGroups,
  ...previewGroups,
  ...deviceGroups,
  ...workspaceGroups,
  ...projectGroups,
  ...forgeGroups,
  ...threadGroups,
  ...feedbackGroups,
  ...launchGroups,
  ...scheduledGroups,
  ...connectGroups,
  ...httpGroups.filter((g) => g.name !== "auth"),
  ...httpGroups.filter((g) => g.name === "auth"),
];
