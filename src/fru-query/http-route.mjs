import { createHash, createHmac, timingSafeEqual } from "node:crypto";

const route = "/api/fru/query";
const denied = Object.freeze({ kind: "denied" });
const maxBodyBytes = 256 * 1024;
const jsonType = /^application\/json(?: *; *charset=utf-8)?$/i;
const base64url = /^[A-Za-z0-9_-]+$/;
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

function verifyContext(header, token, secret, audience, now) {
  if (typeof header !== "string" || header.length > 2048) return;
  const [encoded, mac, extra] = header.split(".");
  if (extra !== undefined || !base64url.test(encoded) || !mac || mac.length !== 43 || !base64url.test(mac)) return;
  const signature = Buffer.from(mac, "base64url");
  if (signature.toString("base64url") !== mac) return;
  const expected = createHmac("sha256", secret).update(encoded).digest();
  if (!timingSafeEqual(signature, expected)) return;

  const bytes = Buffer.from(encoded, "base64url");
  if (bytes.toString("base64url") !== encoded) return;
  const payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  if (!Array.isArray(payload) || payload.length !== 11) return;
  const [aud, method, path, issuedAt, expiresAt, nonce, tenantId, taskRef, personId, tokenHash, bodyHash] = payload;
  if (
    aud !== audience ||
    method !== "POST" ||
    path !== route ||
    !Number.isSafeInteger(issuedAt) ||
    !Number.isSafeInteger(expiresAt) ||
    issuedAt > now + 1000 ||
    expiresAt <= now ||
    expiresAt <= issuedAt ||
    expiresAt - issuedAt > 15_000 ||
    typeof nonce !== "string" ||
    !/^[A-Za-z0-9_-]{21}[AQgw]$/.test(nonce) ||
    typeof tenantId !== "string" ||
    !/^[A-Za-z0-9_-]{1,64}$/.test(tenantId) ||
    typeof taskRef !== "string" ||
    !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(taskRef) ||
    typeof personId !== "string" ||
    !/^user:[A-Za-z0-9_-]{1,200}$/.test(personId) ||
    tokenHash !== sha256(token) ||
    typeof bodyHash !== "string" ||
    !/^[0-9a-f]{64}$/.test(bodyHash)
  )
    return;
  return { nonce, expiresAt, tenantId, taskRef, personId, bodyHash };
}

export function createSqlQueryRoute({ gateway, audience, secret, spendNonce }) {
  return async function queryRoute(req, res) {
    res.setHeader("Cache-Control", "no-store");
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return res.status(405).json(denied);
    }
    if (req.url !== route) return res.status(404).json(denied);
    const { authorization, "content-type": contentType, "content-encoding": encoding, "x-fru-query-context": proof } = req.headers;
    if (typeof contentType !== "string" || !jsonType.test(contentType) || encoding !== undefined) {
      return res.status(415).json(denied);
    }
    const token =
      typeof authorization === "string" && authorization.length <= 32_007
        ? /^Bearer ([A-Za-z0-9._~-]+)$/i.exec(authorization)?.[1]
        : undefined;
    if (!token || typeof proof !== "string") return res.status(403).json(denied);

    let context;
    try {
      context = verifyContext(proof, token, secret, audience, Date.now());
    } catch {
      return res.status(403).json(denied);
    }
    if (!context) return res.status(403).json(denied);

    let size = 0;
    const chunks = [];
    try {
      for await (const chunk of req) {
        size += chunk.length;
        if (size > maxBodyBytes) {
          // Respond before closing the connection when an unbounded caller is
          // still uploading. The async iterator is then destroyed on return.
          res.setHeader("Connection", "close");
          return res.status(413).json(denied);
        }
        chunks.push(chunk);
      }
    } catch {
      return res.status(400).json(denied);
    }

    const body = Buffer.concat(chunks);
    if (context.bodyHash !== sha256(body)) return res.status(403).json(denied);

    let input;
    try {
      input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(body));
    } catch {
      return res.status(400).json(denied);
    }

    const { nonce, expiresAt, tenantId, taskRef, personId } = context;
    try {
      if (!spendNonce(nonce, expiresAt) || Date.now() >= expiresAt) return res.status(403).json(denied);
    } catch {
      return res.status(503).json(denied);
    }

    let outcome;
    try {
      outcome = await gateway.bind({ token, tenantId, taskRef, expectedPersonId: personId }).execute(input);
    } catch {
      return res.status(400).json(denied);
    }
    return outcome?.kind === "executed" ? res.status(200).json(outcome) : res.status(403).json(denied);
  };
}
