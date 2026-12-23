// T3 Connect: the routes clients link with and the two the relay calls. The harness plays the relay: it
// signs the proofs with its own key and checks what the server signs. Nothing leaves the machine, since
// the relay's address is a port nobody listens on.
import * as NodeCrypto from "node:crypto";
import { isDeepStrictEqual } from "node:util";

import type { Group } from "./index.ts";

const RELAY = "https://127.0.0.1:9";
const keys = (seed: number) => {
  const der = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), Buffer.alloc(32, seed)]);
  const privateKey = NodeCrypto.createPrivateKey({ key: der, format: "der", type: "pkcs8" });
  return { privateKey, pem: NodeCrypto.createPublicKey(privateKey).export({ format: "pem", type: "spki" }) as string };
};
const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const sign = (key: NodeCrypto.KeyObject, typ: string, claims: object) => {
  const input = `${b64({ alg: "EdDSA", typ })}.${b64(claims)}`;
  return `${input}.${NodeCrypto.sign(null, Buffer.from(input), key).toString("base64url")}`;
};

/** The claims of a token this server signed, or why it is not good. */
const open = (token: unknown, typ: string, pem?: string): { claims: any; ok: boolean } => {
  const [head, body, signature] = String(token).split(".");
  try {
    const claims = JSON.parse(Buffer.from(body!, "base64url").toString());
    const header = JSON.parse(Buffer.from(head!, "base64url").toString());
    const key = NodeCrypto.createPublicKey(pem ?? claims.environmentPublicKey);
    const signed = NodeCrypto.verify(null, Buffer.from(`${head}.${body}`), key, Buffer.from(signature!, "base64url"));
    return { claims, ok: signed && header.alg === "EdDSA" && header.typ === typ };
  } catch {
    return { claims: {}, ok: false };
  }
};

/** A client's proof key, signing as browsers and the mobile app do. */
const proofKey = () => {
  const { privateKey, publicKey } = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { kty, crv, x, y } = publicKey.export({ format: "jwk" }) as Record<string, string>;
  return (method: string, url: string, claims: { token?: string; age?: number } = {}) => {
    const input = `${b64({ typ: "dpop+jwt", alg: "ES256", jwk: { kty, crv, x, y } })}.${b64({
      htm: method,
      htu: url,
      jti: NodeCrypto.randomUUID(),
      iat: Math.floor(Date.now() / 1000) - (claims.age ?? 0),
      ...(claims.token ? { ath: NodeCrypto.createHash("sha256").update(claims.token).digest("base64url") } : {}),
    })}`;
    return `${input}.${NodeCrypto.sign("sha256", Buffer.from(input), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
  };
};

export const connectGroups: Group[] = [
  {
    name: "dpop",
    async run(t) {
      const ignore = ["traceId", "sessionId", "expiresAt", "expires_in", "access_token", "ticket", "id", "credential"];
      const origin = t.server.origin;
      const mine = proofKey();
      const other = proofKey();
      const paired = async () =>
        (await t.http("HTTP POST /api/auth/pairing-token", "POST", "/api/auth/pairing-token", { token: t.token, json: {}, label: "for dpop", ignore }))!.body.credential as string;
      const form = async (subject: string, type: string) => ({
        grant_type: "urn:ietf:params:oauth:grant-type:token-exchange",
        subject_token: subject,
        subject_token_type: type,
        requested_token_type: "urn:ietf:params:oauth:token-type:access_token",
      });
      const bootstrap = "urn:t3:params:oauth:token-type:environment-bootstrap";
      const access = "urn:ietf:params:oauth:token-type:access_token";
      const exchange = (label: string, body: Record<string, string>, proof?: string) =>
        t.http("HTTP POST /oauth/token", "POST", "/oauth/token", { form: body, label, ignore, headers: proof ? { dpop: proof } : {} });
      const url = `${origin}/oauth/token`;

      await exchange("dpop: tampered proof", await form(await paired(), bootstrap), `${mine("POST", url).slice(0, -4)}AAAA`);
      await exchange("dpop: expired proof", await form(await paired(), bootstrap), mine("POST", url, { age: 1000 }));
      await exchange("dpop: wrong method", await form(await paired(), bootstrap), mine("GET", url));
      await exchange("dpop: wrong url", await form(await paired(), bootstrap), mine("POST", `${origin}/other`));
      const made = await exchange("dpop: bound", await form(await paired(), bootstrap), mine("POST", url));
      const token = (made?.body?.access_token ?? "x") as string;

      const session = `${origin}/api/auth/session`;
      const state = (label: string, authorization: string, proof?: string) =>
        t.http("HTTP GET /api/auth/session", "GET", "/api/auth/session", { label, ignore, headers: { authorization, ...(proof ? { dpop: proof } : {}) } });
      const once = mine("GET", session, { token });
      await state("dpop: authenticated", `DPoP ${token}`, once);
      await state("dpop: replayed", `DPoP ${token}`, once);
      await state("dpop: as a bearer", `Bearer ${token}`);
      await state("dpop: no proof", `DPoP ${token}`);
      await state("dpop: another key", `DPoP ${token}`, other("GET", session, { token }));
      await state("dpop: wrong method", `DPoP ${token}`, mine("POST", session, { token }));
      await state("dpop: no token hash", `DPoP ${token}`, mine("GET", session));
      await state("dpop: a plain token as bound", `DPoP ${t.token}`, mine("GET", session, { token: t.token }));

      const tickets = "/api/auth/websocket-ticket";
      const ticket = (label: string, proof?: string) =>
        t.http(`HTTP POST ${tickets}`, "POST", tickets, { label, ignore, headers: { authorization: `DPoP ${token}`, ...(proof ? { dpop: proof } : {}) } });
      await ticket("dpop: ticket", mine("POST", `${origin}${tickets}`, { token }));
      await ticket("dpop: ticket without proof");
      // Sockets cannot set headers, so their proof travels in the query and names the ticket. Only a
      // ticket asked for the RPC socket is bound to the key.
      const opens = (ticketValue: string, query: string) =>
        new Promise<boolean>((resolve) => {
          const open = new WebSocket(`${origin.replace(/^http/, "ws")}/ws?orchestrationProtocol=2&wsTicket=${encodeURIComponent(ticketValue)}${query}`);
          open.addEventListener("open", () => (open.close(), resolve(true)), { once: true });
          open.addEventListener("error", () => resolve(false), { once: true });
        });
      const mintFor = async (route: string, label: string) =>
        (await t.http(`HTTP POST ${tickets}`, "POST", route, { label, ignore, headers: { authorization: `DPoP ${token}`, dpop: mine("POST", `${origin}${route}`, { token }) } }))?.body?.ticket as string;
      const rpcTicket = await mintFor(`${tickets}/rpc`, "dpop: ticket for the RPC socket");
      const proofFor = (ticketValue: string, named = ticketValue) => `&dpop=${encodeURIComponent(mine("GET", `${origin}/ws`, { token: named }))}`;
      const upgrade = proofFor(rpcTicket);
      const sockets = {
        bare: await opens(rpcTicket, ""),
        namesAnotherToken: await opens(rpcTicket, proofFor(rpcTicket, token)),
        proven: await opens(rpcTicket, upgrade),
        replayed: await opens(rpcTicket, upgrade),
        unnamedTicketBare: await opens(await mintFor(tickets, "dpop: ticket with no use"), ""),
      };
      t.check(`HTTP POST ${tickets}`, "dpop: an RPC socket needs its own unused proof", !sockets.bare && !sockets.namesAnotherToken && sockets.proven && !sockets.replayed, sockets);

      await exchange("dpop: renew without proof", await form(token, access));
      await exchange("dpop: renew with another key", await form(token, access), other("POST", url));
      const renewal = mine("POST", url);
      const next = await exchange("dpop: renewed", await form(token, access), renewal);
      await exchange("dpop: renewal replayed", await form(token, access), renewal);
      const renewed = (next?.body?.access_token ?? "x") as string;
      await state("dpop: the renewed token", `DPoP ${renewed}`, mine("GET", session, { token: renewed }));
    },
  },
  {
    name: "connect",
    async run(t) {
      const { token } = t;
      const post = (route: string, label: string, json: unknown, options: object = {}) =>
        t.http(`HTTP POST ${route}`, "POST", route, { token, json, label, ...options });
      const state = (label: string) =>
        t.http("HTTP GET /api/connect/link-state", "GET", "/api/connect/link-state", { token, label, shapeKeys: ["reachability"] });

      const known = (await t.http("HTTP GET /.well-known/t3/environment", "GET", "/.well-known/t3/environment", { shape: true, label: "before linking" }))!.body;
      const environmentId = known.environmentId as string;
      const relay = keys(7);

      // Both servers look at the tunnel three seconds after start, so whether this first answer has a
      // `reachability` yet is a race on either side.
      await t.http("HTTP GET /api/connect/link-state", "GET", "/api/connect/link-state", { token, label: "not linked", omit: ["reachability"] });
      await t.http("HTTP GET /api/connect/link-state", "GET", "/api/connect/link-state", { label: "anonymous", ignore: ["traceId"] });
      await post("/api/connect/reachability", "not linked", undefined, { ignore: ["checkedAt"] });
      await post("/api/connect/unlink", "not linked", undefined);
      await post("/api/connect/live-activity-preference", "not linked", { liveActivitiesEnabled: true });
      await post("/api/connect/live-activity-preference", "bad body", { liveActivitiesEnabled: "yes" });
      await post("/api/connect/preferences", "hold webhooks, not linked", { publishAgentActivity: true, holdWebhooksWhileOffline: true });
      await post("/api/t3-connect/health", "not linked", { proof: "x" });
      await post("/api/t3-connect/mint-credential", "not linked", { proof: "x" });
      await post("/api/t3-connect/mint-credential", "bad body", {});

      // What this server signs, checked by node with the key it presents.
      const request = {
        // Its clock is what the proof's own times follow.
        challenge: sign(relay.privateKey, "t3-link-challenge+jwt", { iat: 1_800_000_000 }),
        relayIssuer: `${RELAY}/`,
        endpoint: { httpBaseUrl: "https://env.example.test", wsBaseUrl: "wss://env.example.test", providerKind: "cloudflare_tunnel" },
        origin: { localHttpHost: "172.24.162.233", localHttpPort: 5432 },
      };
      const proof = open((await post("/api/connect/link-proof", "managed", request))?.body, "t3-env-link+jwt");
      t.check("HTTP POST /api/connect/link-proof", "node verifies the signature", proof.ok);
      t.check("HTTP POST /api/connect/link-proof", "claims", proof.ok, {
        keys: Object.keys(proof.claims),
        iss: proof.claims.iss === `t3-env:${environmentId}`,
        aud: proof.claims.aud,
        iat: proof.claims.iat,
        exp: proof.claims.exp,
        host: proof.claims.origin?.localHttpHost,
        ownPort: proof.claims.origin?.localHttpPort === Number(new URL(t.server.origin).port),
        scopes: proof.claims.scopes,
        endpoint: proof.claims.endpoint,
        descriptor: JSON.stringify(proof.claims.descriptor?.environmentId) === JSON.stringify(environmentId),
      });
      const unread = open((await post("/api/connect/link-proof", "unreadable challenge", { ...request, challenge: "opaque" }))?.body, "t3-env-link+jwt");
      t.check("HTTP POST /api/connect/link-proof", "own clock without a readable challenge", unread.ok && Math.abs(unread.claims.iat - Date.now() / 1000) < 60);
      await post("/api/connect/link-proof", "unsupported endpoint", { ...request, endpoint: { ...request.endpoint, providerKind: "t3_relay" } });
      await post("/api/connect/link-proof", "bad body", { challenge: 1 });

      const config = { relayUrl: RELAY, cloudUserId: "user_1", environmentCredential: "credential-1", cloudMintPublicKey: relay.pem, endpointRuntime: null };
      await post("/api/connect/relay-config", "plain http", { ...config, relayUrl: "http://relay.example.test" });
      await post("/api/connect/relay-config", "bad issuer", { ...config, relayIssuer: "relay" });
      await post("/api/connect/relay-config", "no credential", { ...config, environmentCredential: " " });
      await post("/api/connect/relay-config", "no user", { ...config, cloudUserId: "" });
      await post("/api/connect/relay-config", "not a key", { ...config, cloudMintPublicKey: "test-public-key" });
      await post("/api/connect/relay-config", "unsupported tunnel", { ...config, endpointRuntime: { providerKind: "t3_relay", connectorToken: "t" } });
      await post("/api/connect/relay-config", "links", config);
      await state("linked");
      await post("/api/connect/relay-config", "another account", { ...config, cloudUserId: "user_2" });
      await post("/api/connect/relay-config", "same account again", { ...config, relayIssuer: `${RELAY}/` });

      const now = Math.floor(Date.now() / 1000);
      const base = { iss: RELAY, aud: `t3-env:${environmentId}`, sub: "user_1", iat: now, exp: now + 120, environmentId };
      let serial = 0;
      for (const [route, typ, extra, answerTyp] of [
        ["/api/t3-connect/health", "t3-cloud-health+jwt", { scope: ["environment:status"] }, "t3-env-health+jwt"],
        ["/api/t3-connect/mint-credential", "t3-cloud-mint+jwt", { scope: ["environment:connect"], clientProofKeyThumbprint: "jkt-1", cnf: { jkt: "jkt-1" } }, "t3-env-mint+jwt"],
      ] as const) {
        const claims = (change: object = {}) => ({ ...base, ...extra, jti: `jti-${++serial}`, nonce: `nonce-${serial}`, ...change });
        const send = (label: string, value: string) => post(route, label, { proof: value }, { token: undefined, ignore: ["proof", "credential", "checkedAt", "expiresAt", "descriptor"] });
        const refused: Array<[string, string]> = [
          ["another key", sign(keys(9).privateKey, typ, claims())],
          ["another type", sign(relay.privateKey, "t3-link-challenge+jwt", claims())],
          ["another audience", sign(relay.privateKey, typ, claims({ aud: "t3-env:other" }))],
          ["another issuer", sign(relay.privateKey, typ, claims({ iss: "https://evil.example.test" }))],
          ["another user", sign(relay.privateKey, typ, claims({ sub: "user_2" }))],
          ["another environment", sign(relay.privateKey, typ, claims({ environmentId: "other" }))],
          ["another scope", sign(relay.privateKey, typ, claims({ scope: ["environment:other"] }))],
          ["expired", sign(relay.privateKey, typ, claims({ iat: now - 300, exp: now - 61 }))],
          ["too old", sign(relay.privateKey, typ, claims({ iat: now - 400, exp: now - 101 }))],
          ["from the future", sign(relay.privateKey, typ, claims({ iat: now + 120, exp: now + 200 }))],
          ["lives too long", sign(relay.privateKey, typ, claims({ exp: now + 301 }))],
          ["no expiry", sign(relay.privateKey, typ, claims({ exp: undefined }))],
        ];
        const genuine = claims();
        const good = sign(relay.privateKey, typ, genuine);
        const [head, , signature] = good.split(".");
        refused.push(["changed after signing", `${head}.${b64({ ...genuine, sub: "user_2" })}.${signature}`]);
        refused.push(["unsigned", `${b64({ alg: "none", typ })}.${b64(genuine)}.`]);
        for (const [label, value] of refused) await send(label, value);
        const answer = (await send("good", good))?.body ?? {};
        const said = open(answer.proof, answerTyp, proof.claims.environmentPublicKey);
        t.check(`HTTP POST ${route}`, "node verifies the answer", said.ok, {
          keys: Object.keys(said.claims),
          aud: said.claims.aud,
          nonce: said.claims.requestNonce === genuine.nonce,
          credential: said.claims.credential === answer.credential,
          // The descriptor itself is compared where it is served.
          descriptor: isDeepStrictEqual(answer.descriptor, said.claims.descriptor),
        });
        await send("used again", good);
        await send("same nonce, new id", sign(relay.privateKey, typ, claims({ nonce: genuine.nonce })));
        await send("same id, new nonce", sign(relay.privateKey, typ, claims({ jti: genuine.jti })));
      }

      await post("/api/connect/preferences", "publish activity", { publishAgentActivity: true });
      await t.http("HTTP GET /.well-known/t3/environment", "GET", "/.well-known/t3/environment", { shape: true, label: "publishing activity" });
      await post("/api/connect/preferences", "relay away", { publishAgentActivity: false, holdWebhooksWhileOffline: true });
      await state("preferences rolled back");
      await post("/api/connect/live-activity-preference", "relay away", { liveActivitiesEnabled: true });
      await post("/api/connect/unlink", "linked", undefined);
      await state("unlinked");
      await post("/api/t3-connect/health", "after unlinking", { proof: "x" });
    },
  },
];
