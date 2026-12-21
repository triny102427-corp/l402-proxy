# Proxy L402 — Node.js / Express delante de OmniRoute
# Base: Node 22 (LTS). No se instala nada de Lightning en la imagen:
# la wallet es externa, vía NWC (Alby Hub / Zeus, receive-only).
FROM node:22-alpine

WORKDIR /app

# Dependencias primero para aprovechar la caché de capas de Docker.
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Código del proxy. El repo debe contener al menos:
# server.js, package.json, package-lock.json
COPY server.js ./
COPY redis-store.js ./
COPY cliente-ejemplo.js ./

# Usuario no root.
RUN addgroup -S app && adduser -S app -G app \
  && chown -R app:app /app
USER app

ENV NODE_ENV=production
ENV PORT=8402
EXPOSE 8402

# Healthcheck: requiere que server.js exponga GET /health.
# Si aún no existe, añadirlo antes de desplegar (ver despliegue-produccion.md §8).
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8402/health || exit 1

CMD ["node", "server.js"]
