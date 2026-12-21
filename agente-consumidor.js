// agente-consumidor.js — Un agente de IA consume la API L402 pagando 50 sats.
// Uso en Termux, en ~/l402-proxy:
//   node agente-consumidor.js "Explica L402 en una frase"
//   PROXY_URL=https://TU-TUNEL.trycloudflare.com node agente-consumidor.js "hola"
// Requiere NWC_PAGADOR en .env (conexion separada, presupuesto chico).
// Nunca usa la credencial del proxy para pagar. No loguea secretos.
import "dotenv/config";
import { nwc } from "@getalby/sdk";

const PROXY_URL = (process.env.PROXY_URL || "http://localhost:8402").replace(/\/$/, "");
const MODEL = process.env.MODEL || "gpt-6-luna";
const prompt = process.argv.slice(2).join(" ") || "Responde solo: pong";
const payer = process.env.NWC_PAGADOR || "";

if (!payer || payer.length < 100) {
  console.error("FALTA NWC_PAGADOR real en .env (conexion pagadora separada, presupuesto chico)");
  process.exit(1);
}

const body = { model: MODEL, messages: [{ role: "user", content: prompt }] };
async function post(auth) {
  const headers = { "Content-Type": "application/json" };
  if (auth) headers.Authorization = auth;
  return fetch(`${PROXY_URL}/v1/chat/completions`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

const first = await post();
console.log("1. sin pagar, status:", first.status);
if (first.status !== 402) {
  console.log((await first.text()).slice(0, 300));
  process.exit(1);
}
const ch = await first.json();
console.log("   402 ok, price_sats:", ch.price_sats, "ph:", String(ch.payment_hash || "").slice(0, 8));

const client = new nwc.NWCClient({ nostrWalletConnectUrl: payer });
const paid = await client.payInvoice({ invoice: ch.invoice });
const preimage = paid?.preimage || paid?.payment_preimage || paid?.preimage_hex;
if (!preimage || !/^[0-9a-f]{64}$/i.test(preimage)) {
  console.error("2. pago sin preimage valido");
  process.exit(1);
}
console.log("2. pagado, fees:", paid.fees_paid_in_sats ?? paid.fees_paid ?? "?");

const second = await post(`L402 ${ch.token}:${preimage.toLowerCase()}`);
const text = await second.text();
console.log("3. con pago, status:", second.status);
try {
  const j = JSON.parse(text);
  console.log("respuesta:", j.choices?.[0]?.message?.content || text.slice(0, 500));
  console.log("tokens:", j.usage?.total_tokens ?? "?");
} catch {
  console.log(text.slice(0, 500));
}
if (second.status !== 200) process.exit(1);
