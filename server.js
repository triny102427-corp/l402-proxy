// server.js — Proxy L402 de producción delante de OmniRoute
// Node 22 + Express. Plan B endurecido (ver despliegue-produccion.md).
//
// Decisiones fijadas:
// - L402 es el riel primario. x402 NO está en este servidor (segunda vía
//   futura, solo si un comprador real pide USDC).
// - Token HMAC de un solo uso, TTL 300 s, ligado a payment_hash + ruta +
//   monto. Sin atenuación/delegación nativa (eso sería Macaroon).
// - La factura BOLT11 caduca también a los 300 s (TOKEN_TTL_S): así no
//   hay desfase factura-token.
// - Verificación: HMAC válido + sha256(preimage) == payment_hash +
//   lookupInvoice liquidado + spendOnce atómico en Redis.
// - Códigos: 402 solo sin credencial; 401 tras presentar credencial
//   inválida/expirada/gastada; 400 antes de gastar; 429 al limitar
//   facturas; 503 si Redis/NWC no responde (fail closed, nunca cobrar
//   sin verificar ni regalar acceso).
// - NUNCA se loguean tokens, preimages, facturas completas, NWC_URL
//   ni L402_SECRET. Solo el prefijo (8 hex) del payment_hash.
//
// Variables (ver .env.example): NWC_URL, L402_SECRET, OMNIROUTE_URL,
// PORT, PRICE_SATS, TOKEN_TTL_S, REDIS_URL, PUBLIC_URL, etc.
// Sin valores reales en este archivo.

import "dotenv/config";
import crypto from "node:crypto";
import express from "express";
import bolt11 from "bolt11";
import { nwc } from "@getalby/sdk";
import {
  spendOnce,
  isSpent,
  getReusableChallenge,
  saveChallenge,
  clearChallenge,
  hitRateLimit,
  redisPing,
} from "./redis-store.js";

// ---------- Configuración (fail fast si falta algo obligatorio) ----------
const PORT = Number(process.env.PORT || 8402);
const PRICE_SATS = Number(process.env.PRICE_SATS || 50);
const TOKEN_TTL_S = Number(process.env.TOKEN_TTL_S || 300);
const CHALLENGE_REUSE_S = Number(process.env.CHALLENGE_REUSE_S || 180);
const INVOICE_CAP_PER_MIN = Number(process.env.INVOICE_CAP_PER_MIN || 30);
const OMNIROUTE_URL =
  process.env.OMNIROUTE_URL || "http://localhost:20128/v1/chat/completions";
const PUBLIC_URL = process.env.PUBLIC_URL || `http://localhost:${PORT}`;
const NWC_URL = process.env.NWC_URL || "";
const L402_SECRET = process.env.L402_SECRET || "";

if (!NWC_URL || NWC_URL.includes("nostr+walletconnect://...")) {
  console.error("FATAL: NWC_URL real no configurado (receive-only, Alby Hub o Zeus).");
  process.exit(1);
}
if (!L402_SECRET || L402_SECRET.length < 32) {
  console.error("FATAL: L402_SECRET no configurado (mín. 32 caracteres, 32 bytes hex).");
  process.exit(1);
}
if (!Number.isInteger(PRICE_SATS) || PRICE_SATS <= 0) {
  console.error("FATAL: PRICE_SATS inválido.");
  process.exit(1);
}

const nwcClient = new nwc.NWCClient({ nostrWalletConnectUrl: NWC_URL });
const SECRET = Buffer.from(L402_SECRET, "utf8");

// ---------- Utilidades ----------
const b64url = (buf) =>
  Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64url = (s) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");
const shortHash = (ph) => (ph || "").slice(0, 8); // solo para logs, nunca el hash completo en errores al cliente

function log(level, msg, meta = {}) {
  if (process.env.LOG_LEVEL === "silent") return;
  console.log(JSON.stringify({ ts: new Date().toISOString(), level, msg, ...meta }));
}

// Token HMAC: payload base64url . hmac base64url
// payload = { v: 0, ph: payment_hash, path, amt: sats, exp: unix }
function signToken({ ph, path, amt }) {
  const payload = { v: 0, ph, path, amt, exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_S };
  const payloadB64 = b64url(JSON.stringify(payload));
  const sig = crypto.createHmac("sha256", SECRET).update(payloadB64).digest();
  return `${payloadB64}.${b64url(sig)}`;
}

function verifyToken(token, path) {
  const [payloadB64, sigB64] = String(token || "").split(".");
  if (!payloadB64 || !sigB64) return { ok: false, error: "token_malformed" };
  const expected = crypto.createHmac("sha256", SECRET).update(payloadB64).digest();
  let given;
  try {
    given = unb64url(sigB64);
  } catch {
    return { ok: false, error: "token_malformed" };
  }
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    return { ok: false, error: "token_invalid" };
  }
  let claims;
  try {
    claims = JSON.parse(unb64url(payloadB64).toString("utf8"));
  } catch {
    return { ok: false, error: "token_malformed" };
  }
  if (claims.v !== 0 || claims.path !== path || claims.amt !== PRICE_SATS) {
    return { ok: false, error: "token_mismatch" }; // ruta o monto distintos
  }
  if (typeof claims.exp !== "number" || claims.exp < Math.floor(Date.now() / 1000)) {
    return { ok: false, error: "token_expired" };
  }
  if (!/^[0-9a-f]{64}$/.test(claims.ph || "")) return { ok: false, error: "token_malformed" };
  return { ok: true, claims };
}

// Acepta "L402 <token>:<preimage>" y la forma macaroon="..." por compatibilidad.
function parseL402Auth(header) {
  if (!header) return null;
  const m = String(header).trim().match(/^L402\s+(.+)$/i);
  if (!m) return null;
  const [token, preimage] = m[1].split(":");
  if (!token || !preimage) return null;
  return { token, preimage: preimage.toLowerCase() };
}

function clientIp(req) {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string") return fwd.split(",")[0].trim();
  return req.socket.remoteAddress || "unknown";
}

// ---------- App ----------
const app = express();
app.set("trust proxy", 1); // detrás de Cloudflare Tunnel
app.disable("x-powered-by");

// CORS para clientes de navegador (p. ej. bitcoin-connect-react con Axios):
// sin esto el navegador no puede leer WWW-Authenticate en el 402 ni mandar
// Authorization en el reintento pagado. Sin cookies, el pago es la puerta.
// CORS_ORIGINS: lista separada por comas; "*" por defecto, restringir en
// producción a los orígenes de la webapp que cobra.
const CORS_ORIGINS = (process.env.CORS_ORIGINS || "*")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && (CORS_ORIGINS.includes("*") || CORS_ORIGINS.includes(origin))) {
    res.set("Access-Control-Allow-Origin", CORS_ORIGINS.includes("*") ? "*" : origin);
    res.set("Vary", "Origin");
    res.set("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
    res.set("Access-Control-Expose-Headers", "WWW-Authenticate, Retry-After");
    res.set("Access-Control-Max-Age", "86400");
  }
  if (req.method === "OPTIONS") return res.status(204).end();
  return next();
});
app.use(express.json({ limit: "100kb" }));

// Salud: /health (Docker), /health/live y /health/ready (Redis)
app.get("/health", (req, res) => res.json({ status: "ok", price_sats: PRICE_SATS }));
app.get("/health/live", (req, res) => res.json({ status: "ok" }));
app.get("/health/ready", async (req, res) => {
  try {
    const ok = await redisPing();
    if (!ok) return res.status(503).json({ status: "not_ready", redis: "down" });
    return res.json({ status: "ready", redis: "ok" });
  } catch {
    return res.status(503).json({ status: "not_ready", redis: "down" });
  }
});

// Descubrimiento gratuito para agentes: sin pago, sin API key.
app.get("/.well-known/l402.json", (req, res) => {
  res.json({
    name: "OmniRoute via L402",
    version: "0",
    base_url: PUBLIC_URL,
    price_sats: PRICE_SATS,
    price_usd_approx_note: "Re-preciar en el momento de cobrar: 50 sats varían con el precio de BTC.",
    routes: [{ path: "/v1/chat/completions", method: "POST", price_sats: PRICE_SATS }],
    protocol: "L402",
    auth_header: "Authorization: L402 <token>:<preimage>",
    challenge_header: 'WWW-Authenticate: L402 version="0", token="<token>", invoice="<bolt11>"',
    token_ttl_s: TOKEN_TTL_S,
    invoice_expiry_s: TOKEN_TTL_S,
    token: "single-use HMAC (no macaroon attenuation)",
    how_it_works: [
      "POST sin pagar -> 402 con factura bolt11 de 50 sats",
      "Pagar la factura y guardar el preimage",
      "Reintentar el mismo POST con Authorization: L402 <token>:<preimage> -> 200",
      "El mismo token no se puede reutilizar: segundo uso -> 401 token_already_spent",
    ],
    client_example: "cliente-ejemplo.js",
  });
});

app.get("/", (req, res) =>
  res.json({ service: "l402-proxy", price_sats: PRICE_SATS, discovery: "/.well-known/l402.json", health: "/health" })
);


async function makeInvoiceWithRetry(client, params, retries = 3) {
  let lastErr;
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      return await client.makeInvoice(params);
    } catch (err) {
      lastErr = err;
      const msg = String(err?.message || err || "");
      const isTransientRelay =
        msg.includes("Failed to connect") ||
        msg.includes("no info event") ||
        msg.includes("SendingOnClosedConnection");
      if (!isTransientRelay || attempt === retries) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 400 * attempt));
    }
  }
  throw lastErr;
}

// ---------- Ruta protegida ----------
app.post("/v1/chat/completions", async (req, res) => {
  const path = "/v1/chat/completions";
  const auth = parseL402Auth(req.headers.authorization);

  // --- Sin credencial: 402 (reutilizando challenge si existe) ---
  if (!auth) {
    try {
      const cached = await getReusableChallenge(path);
      if (cached?.body?.payment_hash && !(await isSpent(cached.body.payment_hash))) {
        return res.status(402).set("WWW-Authenticate", cached.header).json(cached.body);
      }
      if (cached) await clearChallenge(path);
    } catch (err) {
      log("error", "redis challenge lookup failed", { ph: undefined });
      return res.status(503).json({ error: "service_unavailable" });
    }

    // Rate limit de creación de facturas (anti invoice-grinding)
    try {
      const rl = await hitRateLimit(`rl:invoice:${clientIp(req)}`, INVOICE_CAP_PER_MIN, 60);
      if (!rl.allowed) {
        res.set("Retry-After", "60");
        return res.status(429).json({ error: "invoice_rate_limited" });
      }
    } catch {
      return res.status(503).json({ error: "service_unavailable" });
    }

    let invoice;
    try {
      invoice = await makeInvoiceWithRetry(nwcClient, {
        amount: PRICE_SATS * 1000, // msats
        description: `OmniRoute ${path} — ${PRICE_SATS} sats`,
        expiry: TOKEN_TTL_S, // alinear factura (3600 s por defecto) con el token (300 s)
      });
    } catch (err) {
      const msg = String(err?.message || err || "");
      log("error", "makeInvoice failed", { err: msg.slice(0, 160) });
      if (msg.includes("LiquidityRequestFailed")) {
        return res.status(503).json({
          error: "insufficient_inbound_liquidity",
          message: "La wallet NWC no tiene liquidez entrante suficiente para emitir la factura."
        });
      }
      return res.status(500).json({ error: "payment_gateway_error" });
    }

    let paymentHash;
    try {
      // bolt11 1.4.2: el hash está en .tagsObject.payment_hash,
      // no en .payment_hash (eso es undefined y JSON lo omitiría
      // del token, dejándolo malformado). Fallar antes de emitir.
      paymentHash = bolt11.decode(invoice.invoice).tagsObject?.payment_hash;
      if (!/^[0-9a-f]{64}$/.test(paymentHash || "")) throw new Error("payment_hash missing/invalid");
    } catch {
      return res.status(500).json({ error: "payment_gateway_error" });
    }

    const token = signToken({ ph: paymentHash, path, amt: PRICE_SATS });
    // Se emite token="..." (forma bLIP-0026 2026) y macaroon="..." con el
    // mismo valor por compatibilidad con clientes que esperan macaroon=.
    const header = `L402 version="0", token="${token}", macaroon="${token}", invoice="${invoice.invoice}"`;
    const body = {
      error: "payment_required",
      price_sats: PRICE_SATS,
      invoice: invoice.invoice,
      payment_hash: paymentHash,
      token,
      expires_in_s: TOKEN_TTL_S,
      auth_header: `L402 ${token}:<preimage>`,
    };
    try {
      await saveChallenge(path, { header, body }, CHALLENGE_REUSE_S);
    } catch {
      // Si no se pudo guardar el challenge, seguir: la factura ya existe.
      log("warn", "saveChallenge failed");
    }
    log("info", "402 issued", { ph: shortHash(paymentHash) });
    return res.status(402).set("WWW-Authenticate", header).json(body);
  }

  // --- Con credencial: 400 antes de gastar, 401 si no es válida ---
  const { ok, claims, error } = verifyToken(auth.token, path);
  if (!ok) return res.status(401).json({ error: error || "token_invalid" });

  let preimageBuf;
  try {
    preimageBuf = Buffer.from(auth.preimage, "hex");
  } catch {
    return res.status(400).json({ error: "preimage_malformed" });
  }
  if (preimageBuf.length !== 32) return res.status(400).json({ error: "preimage_malformed" });

  const digest = crypto.createHash("sha256").update(preimageBuf).digest("hex");
  if (digest !== claims.ph) return res.status(401).json({ error: "preimage_mismatch" });

  // El preimage solo no prueba el pago (el emisor lo conoce antes):
  // confirmar liquidación en la wallet.
  let settled = false;
  try {
    const lookup = await nwcClient.lookupInvoice({ payment_hash: claims.ph });
    // @getalby/sdk 5.x: Nip47Transaction.state = "settled" | "pending" | "failed"
    // (también trae settled_at cuando está liquidada).
    settled = lookup?.state === "settled" || Boolean(lookup?.settled_at);
  } catch (err) {
    log("error", "lookupInvoice failed", { ph: shortHash(claims.ph) });
    return res.status(503).json({ error: "service_unavailable" });
  }
  if (!settled) return res.status(401).json({ error: "invoice_not_settled" });

  // Marcar gastado de forma atómica ANTES de reenviar (single-use).
  try {
    const firstUse = await spendOnce(claims.ph);
    if (!firstUse) return res.status(401).json({ error: "token_already_spent" });
  } catch {
    return res.status(503).json({ error: "service_unavailable" });
  }

  // --- Reenviar a OmniRoute (solo después de pagar y marcar) ---
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const upstream = await fetch(OMNIROUTE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(req.body || {}),
      signal: controller.signal,
    });
    const text = await upstream.text();
    log("info", "200 forwarded", { ph: shortHash(claims.ph), upstream_status: upstream.status });
    res.status(upstream.status);
    // Reenviar el Content-Type del upstream si es JSON; si no, texto.
    const ct = upstream.headers.get("content-type");
    if (ct) res.set("Content-Type", ct);
    return res.send(text);
  } catch (err) {
    log("error", "upstream failed", { ph: shortHash(claims.ph) });
    return res.status(502).json({ error: "upstream_unavailable" });
  } finally {
    clearTimeout(timeout);
  }
});

// GET a la ruta POST (y resto de rutas): 404, no 402.
app.use((req, res) => res.status(404).json({ error: "not_found" }));

// Errores de JSON mal formado, etc.
app.use((err, req, res, next) => {
  if (err?.type === "entity.too.large") return res.status(413).json({ error: "payload_too_large" });
  return res.status(400).json({ error: "bad_request" });
});

const server = app.listen(PORT, () => {
  log("info", `l402-proxy listening on ${PORT}`, { price_sats: PRICE_SATS, token_ttl_s: TOKEN_TTL_S });
});

function shutdown(signal) {
  log("info", `shutdown ${signal}`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
