// pago-automatico.js — Prueba 402 -> pago -> 200 totalmente automática
// Uso en Termux, en ~/l402-proxy (donde ya están node_modules, .env y server.js):
//   node pago-automatico.js
//
// Hace todo solo, sin copiar preimage a mano:
//   1. POST sin pagar -> 402 con factura de 50 sats, token y payment_hash
//   2. Paga con NWC_PAGADOR si existe; si no, con NWC_URL de .env (solo laboratorio)
//   3. Reintenta con Authorization: L402 <token>:<preimage> -> 200
//   4. Replay con el mismo token -> 401 token_already_spent
//
// Seguridad: lee NWC_URL con dotenv, directo del archivo .env.
// No hagas `source .env` en shell: el & de la NWC_URL parte la variable
// en varios trabajos y expone el secret. Aquí no se loguea NWC_URL,
// ni token completo, ni preimage completo, solo prefijos.
// Cada corrida cuesta 50 sats. Payer = receiver con tu propia NWC,
// es prueba técnica, no ingreso externo.

import "dotenv/config";
import { nwc } from "@getalby/sdk";

const PROXY_URL = process.env.PROXY_URL || "http://localhost:8402";
const NWC_URL = process.env.NWC_PAGADOR || process.env.NWC_URL || "";
const MODEL = process.env.MODEL || "gpt-6-luna";
const BODY = {
  model: MODEL,
  messages: [{ role: "user", content: "pong" }],
};

if (!NWC_URL || NWC_URL.includes("nostr+walletconnect://...")) {
  console.error("FALTA NWC_URL real en .env");
  process.exit(1);
}

const short = (s) => String(s || "").slice(0, 8);

async function post(auth) {
  const headers = { "Content-Type": "application/json" };
  if (auth) headers.Authorization = auth;
  return fetch(`${PROXY_URL}/v1/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify(BODY),
  });
}

// 1. Sin pagar -> 402
console.log("1. POST sin pagar...");
const first = await post();
console.log("   status:", first.status);
if (first.status !== 402) {
  console.log("   Esperaba 402, llegó:", await first.text());
  process.exit(1);
}
const challenge = await first.json();
console.log("   402 ok, price_sats:", challenge.price_sats, "payment_hash:", short(challenge.payment_hash), "expires_in_s:", challenge.expires_in_s);

// 2. Pagar automáticamente con NWC
console.log("2. Pagando 50 sats con NWC...");
const client = new nwc.NWCClient({ nostrWalletConnectUrl: NWC_URL });
const paid = await client.payInvoice({ invoice: challenge.invoice });
const preimage = paid?.preimage || paid?.payment_preimage || paid?.preimage_hex;
if (!preimage || !/^[0-9a-f]{64}$/i.test(preimage)) {
  console.error("   Pago sin preimage válido:", JSON.stringify(paid));
  process.exit(1);
}
console.log("   pagado, fees:", paid.fees_paid_in_sats ?? paid.fees_paid ?? "?", "preimage:", short(preimage) + "...");

// 3. Reintento con pago -> 200
console.log("3. Reintentando con token + preimage...");
const second = await post(`L402 ${challenge.token}:${preimage.toLowerCase()}`);
const secondText = await second.text();
console.log("   status:", second.status);
console.log("   body:", secondText.slice(0, 500));
if (second.status !== 200) process.exit(1);

// 4. Replay -> 401
console.log("4. Replay con el mismo token (esperado 401)...");
const replay = await post(`L402 ${challenge.token}:${preimage.toLowerCase()}`);
console.log("   status:", replay.status, await replay.text());
console.log("Listo: 402 -> pago -> 200 confirmado.");
