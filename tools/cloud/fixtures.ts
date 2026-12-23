// Writes pkg/remote/fixtures_tests.blood: keys and relay JWTs made by the TypeScript implementation.
// Run in a T3 Code checkout's apps/server, whose packages it uses:
//   node --input-type=module-typescript - < fixtures.ts > fixtures_tests.blood
import * as NodeCrypto from "node:crypto";
import * as PlatformCrypto from "@effect/platform-node/NodeCrypto";
import { signRelayJwt } from "@t3tools/shared/relayJwt";
import * as Effect from "effect/Effect";

const pair = (seed: number) => {
  const pkcs8 = Buffer.concat([
    Buffer.from("302e020100300506032b657004220420", "hex"),
    Buffer.alloc(32, seed),
  ]);
  const key = NodeCrypto.createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
  return {
    privateKey: key.export({ format: "pem", type: "pkcs8" }) as string,
    publicKey: NodeCrypto.createPublicKey(key).export({ format: "pem", type: "spki" }) as string,
  };
};
const relay = pair(7);
const other = pair(9);
const NOW = 1_800_000_000;
const mint = {
  iss: "https://relay.example.test",
  aud: "t3-env:env_123",
  sub: "user_1",
  jti: "jti-1",
  iat: NOW,
  exp: NOW + 120,
  environmentId: "env_123",
  clientProofKeyThumbprint: "jkt-1",
  cnf: { jkt: "jkt-1" },
  nonce: "nonce-1",
  scope: ["environment:connect"],
};
const health = {
  iss: mint.iss,
  aud: mint.aud,
  sub: mint.sub,
  jti: "jti-h",
  iat: NOW,
  exp: NOW + 120,
  environmentId: "env_123",
  nonce: "nonce-h",
  scope: ["environment:status"],
};
const sign = (payload: object, typ = "t3-cloud-mint+jwt", key = relay.privateKey): Promise<string> =>
  Effect.runPromise(
    signRelayJwt({ privateKey: key, typ, payload }).pipe(
      Effect.provide(PlatformCrypto.layerSignature),
    ),
  );
const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

const good = await sign(mint);
const [head, , signature] = good.split(".");
const hmac = (() => {
  const input = `${b64({ alg: "HS256", typ: "t3-cloud-mint+jwt" })}.${b64(mint)}`;
  return `${input}.${NodeCrypto.createHmac("sha256", relay.publicKey).update(input).digest("base64url")}`;
})();

const tokens: Array<[string, string]> = [
  ["MINT_GOOD", good],
  ["HEALTH_GOOD", await sign(health, "t3-cloud-health+jwt")],
  ["MINT_TAMPERED", `${head}.${b64({ ...mint, sub: "user_2" })}.${signature}`],
  ["MINT_OTHER_KEY", await sign(mint, undefined, other.privateKey)],
  ["MINT_WRONG_TYPE", await sign(mint, "t3-cloud-health+jwt")],
  ["MINT_WRONG_AUDIENCE", await sign({ ...mint, aud: "t3-env:env_999" })],
  ["MINT_WRONG_ISSUER", await sign({ ...mint, iss: "https://evil.example.test" })],
  ["MINT_WRONG_USER", await sign({ ...mint, sub: "user_2" })],
  ["MINT_WRONG_ENVIRONMENT", await sign({ ...mint, environmentId: "env_999" })],
  ["MINT_WRONG_SCOPE", await sign({ ...mint, scope: ["environment:status"] })],
  ["MINT_TWO_SCOPES", await sign({ ...mint, scope: ["environment:connect", "environment:connect"] })],
  ["MINT_KEY_MISMATCH", await sign({ ...mint, cnf: { jkt: "jkt-2" } })],
  ["MINT_LONG_LIVED", await sign({ ...mint, exp: NOW + 301 })],
  ["MINT_NO_EXPIRY", await sign({ ...mint, exp: undefined })],
  ["MINT_FROM_FUTURE", await sign({ ...mint, iat: NOW + 61, exp: NOW + 120 })],
  ["MINT_UNSIGNED", `${b64({ alg: "none", typ: "t3-cloud-mint+jwt" })}.${b64(mint)}.`],
  ["MINT_HMAC", hmac],
];
const raw = (value: string) => JSON.stringify(value);
const lines = [
  "// Written by tools/cloud/fixtures.ts from the TypeScript implementation. Do not edit.",
  "namespace remote",
  "",
  `priv const FIXED_NOW: i64 = ${NOW}`,
  `priv const RELAY_PRIVATE_PEM: str = ${raw(relay.privateKey)}`,
  `priv const RELAY_PUBLIC_PEM: str = ${raw(relay.publicKey)}`,
  `priv const MINT_CLAIMS: str = ${raw(JSON.stringify(mint))}`,
  ...tokens.map(([name, token]) => `priv const ${name}: str = ${raw(token)}`),
];
console.log(lines.join("\n"));
