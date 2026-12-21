// redis-store.js — store durable para el proxy L402.
// Sustituye el Map en memoria: un token gastado debe seguir gastado
// tras un reinicio. Fail closed: si Redis no responde, las funciones
// lanzan y el proxy devuelve 503, nunca acceso gratis.
//
// Claves (ver despliegue-produccion.md §5):
//   spent:<payment_hash>    -> "1", EX 86400, creado solo con SET NX
//   challenge:<ruta>        -> JSON { header, body }, EX CHALLENGE_REUSE_S
//   rl:invoice:<ip>         -> contador, EX 60
//   rl:req:<identidad>      -> contador, EX 60

import { createClient } from "redis";

let redis = null;
let connecting = null;

async function getRedis() {
  if (redis?.isOpen) return redis;
  if (!connecting) {
    connecting = (async () => {
      const client = createClient({
        url: process.env.REDIS_URL || "redis://redis:6379",
        password: process.env.REDIS_PASSWORD || undefined,
        socket: {
          connectTimeout: 5000,
          // Sin reintentos infinitos: si Redis no responde, la conexión
          // debe fallar rápido para que el proxy devuelva 503 (fail
          // closed) en vez de dejar la petición colgada.
          reconnectStrategy: false,
        },
      });
      client.on("error", (err) => console.error("redis error", err.message));
      await client.connect();
      redis = client;
      return client;
    })().catch((err) => {
      connecting = null;
      throw err;
    });
  }
  return connecting;
}

export async function redisPing() {
  try {
    const client = await getRedis();
    return (await client.ping()) === "PONG";
  } catch {
    return false;
  }
}

// 1. Marcar un payment_hash como gastado, de forma atómica.
//    Devuelve true solo la primera vez; false = replay -> 401.
export async function spendOnce(paymentHashHex) {
  const client = await getRedis();
  const ok = await client.set(`spent:${paymentHashHex}`, "1", {
    NX: true,
    EX: 86_400, // 1 día: sobrevive al reinicio aunque el token caduque a los 300 s
  });
  return ok !== null;
}

export async function isSpent(paymentHashHex) {
  const client = await getRedis();
  return (await client.exists(`spent:${paymentHashHex}`)) === 1;
}

// 2. Challenge reutilizado por ruta: no crear una factura nueva en cada
//    petición sin pagar (anti invoice-grinding / DoS).
export async function getReusableChallenge(path) {
  const client = await getRedis();
  const raw = await client.get(`challenge:${path}`);
  return raw ? JSON.parse(raw) : null;
}

export async function saveChallenge(path, challenge, reuseSeconds = 180) {
  const client = await getRedis();
  await client.set(`challenge:${path}`, JSON.stringify(challenge), {
    EX: reuseSeconds,
  });
}

export async function clearChallenge(path) {
  const client = await getRedis();
  await client.del(`challenge:${path}`);
}

// 3. Rate limit genérico (contar + expirar en el primer incremento).
//    Devuelve el contador actual tras incrementar.
export async function hitRateLimit(key, limit, windowSeconds = 60) {
  const client = await getRedis();
  const count = await client.incr(key);
  if (count === 1) await client.expire(key, windowSeconds);
  return { count, allowed: count <= limit };
}

export default { getRedis, redisPing, spendOnce, isSpent, getReusableChallenge, saveChallenge, clearChallenge, hitRateLimit };
