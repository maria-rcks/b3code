// Resolves the npm packages of a T3 Code checkout the way its own code does, so that every script
// here uses the exact versions the web client ships.
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { homedir } from "node:os";

export const T3CODE = process.env.T3CODE ?? join(homedir(), "t3code");
export const SHARED = join(T3CODE, "packages/shared/src");

/** Follows dependencies from packages/shared: `resolve("rehype-raw", "hast-util-raw", "parse5")`. */
export function resolve(...names) {
  let from = join(T3CODE, "packages/shared/package.json");
  for (const name of names) from = createRequire(from).resolve(name);
  return from;
}
export const load = (...names) => import(pathToFileURL(resolve(...names)).href);
export const loadFile = (file) => import(pathToFileURL(file).href);
export const directory = (...names) => dirname(resolve(...names));
