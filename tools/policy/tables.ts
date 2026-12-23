// Writes the schema-derived tables of pkg/policy and pkg/feedback from the TypeScript source.
// Run inside a T3 Code checkout with dependencies, from apps/server/src/policy (see gen.sh):
//   node zz-tables.ts policy|feedback
import * as NodeFS from "node:fs";
import {
  AntigravitySettings,
  ClaudeSettings,
  CloudSpeechCredentials,
  CodexSettings,
  EasDeviceHostConfig,
  ProjectSettingsOverrides,
  ServerSettings,
  SimlockDeviceHostConfig,
  TextGeneratorConfig,
  UsageLimitSourceConfig,
  secretSettingsFields,
} from "@t3tools/contracts";
import { resolveT3McpToolId } from "@t3tools/shared/t3McpToolPresentation";
import { acpRegistryClient } from "@t3tools/provider-acp-registry/client";
import { cursorClient } from "@t3tools/provider-cursor/client";
import { fxClient } from "@t3tools/provider-fx/client";
import { kiroClient } from "@t3tools/provider-kiro/client";
import { museClient } from "@t3tools/provider-muse/client";
import { openCodeClient } from "@t3tools/provider-opencode/client";
import { piClient } from "@t3tools/provider-pi/client";
import { SOURCE_CONTROL_HOST_SECRET_FIELDS } from "../sourceControl/sourceControlHostSecrets.ts";
import { knownDriverLabels } from "./managedProviders.ts";
import { listManageableSettings } from "./managedSettings.ts";

const text = (value: string) => JSON.stringify(value).replaceAll("$", "$$$$");
const list = (values: ReadonlyArray<string>) => `[${values.map(text).join(", ")}]`;

if (process.argv[2] === "feedback") {
  const source = NodeFS.readFileSync(new URL(import.meta.resolve("@t3tools/shared/t3McpToolPresentation")), "utf8");
  const names = [...source.matchAll(/^ {2}([a-z][a-z0-9_]*):/gmu)].map((match) => match[1]!);
  const tools = [...new Set(names)].filter((name) => resolveT3McpToolId(name) === name);
  const report = NodeFS.readFileSync(new URL("../feedback/FeedbackReport.ts", import.meta.url), "utf8");
  const block = report.slice(report.indexOf("T3_CLI_COMMANDS"), report.indexOf("];", report.indexOf("T3_CLI_COMMANDS")));
  const commands = [...block.matchAll(/^ {2}"([^"]+)",$/gmu)].map((match) => match[1]!);
  console.log(`/// Written by tools/policy/gen.sh from t3McpToolPresentation.ts and FeedbackReport.ts. Do not edit.
namespace feedback

/// \`T3_CLI_COMMANDS\`: the \`t3\` commands a report may name.
pub fn cli_commands() -> Vec<str> {
    [
${commands.map((name) => `        ${text(name)},`).join("\n")}
    ]
}

/// Every tool \`resolveT3McpToolId\` knows.
pub fn known_tools() -> Vec<str> {
    [
${tools.map((name) => `        ${text(name)},`).join("\n")}
    ]
}`);
} else {
  const schemas = new Map<string, { readonly fields: object }>([
    ["codex", CodexSettings],
    ["claudeAgent", ClaudeSettings],
    ["antigravity", AntigravitySettings],
    ...[cursorClient, fxClient, kiroClient, museClient, openCodeClient, piClient, acpRegistryClient].map(
      (client) => [client.driverKind as string, client.settingsSchema] as const,
    ),
  ]);
  const noDefault = new Set(
    [cursorClient, fxClient, kiroClient, museClient, openCodeClient, piClient, acpRegistryClient]
      .filter((client) => client.hasDefaultInstance === false)
      .map((client) => client.driverKind as string),
  );
  // settingsSecrets.ts leaves fx out of its map.
  const secretsOf = (driver: string) =>
    driver === "fx" ? [] : secretSettingsFields(schemas.get(driver) as never);
  const groups = {
    cloudSpeechCredentials: secretSettingsFields(CloudSpeechCredentials),
    usageLimitSources: secretSettingsFields(UsageLimitSourceConfig),
    textGenerators: secretSettingsFields(TextGeneratorConfig),
    easDeviceHosts: secretSettingsFields(EasDeviceHostConfig),
    simlockDeviceHosts: secretSettingsFields(SimlockDeviceHostConfig),
  };
  console.log(`/// Written by tools/policy/gen.sh from the TypeScript schemas. Do not edit.
namespace policy

/// A driver this build knows: the config fields of its settings schema and which hold secrets.
pub struct Driver { pub kind: str, pub label: str, pub fields: Vec<str>, pub secrets: Vec<str>, pub has_default: bool }

/// \`KNOWN_DRIVERS\` in managedProviders.ts, in its order.
pub fn drivers() -> Vec<Driver> {
    [
${knownDriverLabels()
  .map(
    ({ driver, label }) =>
      `        Driver { kind: ${text(driver)}, label: ${text(label)}, fields: ${list(Object.keys(schemas.get(driver)!.fields))}, secrets: ${list(secretsOf(driver))}, has_default: ${!noDefault.has(driver)} },`,
  )
  .join("\n")}
    ]
}

/// Top-level keys of \`ServerSettings\`.
priv fn setting_keys() -> Vec<str> {
    ${list(Object.keys(ServerSettings.fields))}
}

/// Keys of \`ProjectSettingsOverrides\`, which mirror top-level keys.
priv fn project_keys() -> Vec<str> {
    ${list(Object.keys(ProjectSettingsOverrides.fields))}
}

/// Secret fields of the setting groups in settingsSecrets.ts.
priv fn secret_fields(group: str) -> Vec<str> {
    match group {
${Object.entries(groups)
  .map(([key, fields]) => `        ${text(key)} => ${list(fields)},`)
  .join("\n")}
        _ => [],
    }
}

/// Secret fields per source control host kind.
priv fn host_secret_fields(kind: str) -> Vec<str> {
    match kind {
${[...SOURCE_CONTROL_HOST_SECRET_FIELDS].map(([kind, fields]) => `        ${text(kind)} => ${list(fields)},`).join("\n")}
        _ => [],
    }
}

/// \`listManageableSettings\`: each path a policy can manage and its built-in default as JSON, empty
/// when it has none.
pub fn manageable_settings() -> Vec<(str, str)> {
    [
${listManageableSettings()
  .map(([path, value]) => `        (${text(path)}, ${text(value === undefined ? "" : JSON.stringify(value))}),`)
  .join("\n")}
    ]
}`);
}
