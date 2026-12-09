# WEB-OVH-001 — preserve root Next.js standalone application.
# Build and runtime use the same resolved official Node 22 Bookworm-slim digest.
# CI generates/records the dependency lock and exports the exact tested image.
ARG NODE_IMAGE=node:22-bookworm-slim
FROM ${NODE_IMAGE} AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build \
    && mkdir -p .next/standalone/.next \
    && cp -r .next/static .next/standalone/.next/static \
    && cp -r public .next/standalone/public

FROM ${NODE_IMAGE} AS runtime
WORKDIR /app
ARG RELEASE_SHA
RUN test "${#RELEASE_SHA}" -eq 40 && printf '%s' "$RELEASE_SHA" | grep -Eq '^[0-9a-f]{40}$'
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000 KOMPLYINT_HOSTING=ovh
ENV KOMPLYINT_DEPLOY_COMMIT=${RELEASE_SHA}
LABEL org.opencontainers.image.revision=${RELEASE_SHA} org.opencontainers.image.source="https://github.com/komplyint/komplyint-website"
COPY --from=builder --chown=node:node /app/.next/standalone/ ./
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=25s --retries=3 CMD node -e "fetch('http://127.0.0.1:3000/api/release').then(async r=>{const x=await r.json();if(!r.ok||x.commit!==process.env.KOMPLYINT_DEPLOY_COMMIT||x.hosting!=='ovh')process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node","server.js"]
