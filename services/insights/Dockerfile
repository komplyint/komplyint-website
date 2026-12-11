# Same tested official Node 22 Bookworm-slim base as WEB-OVH-002.
FROM node@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070
WORKDIR /app
COPY services/insights/package.json services/insights/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
ENV NODE_ENV=production HOST=0.0.0.0 PORT=18100 KOMP_INSIGHTS_ENVIRONMENT=staging
COPY --chown=node:node services/insights/contract.mjs services/insights/store.mjs services/insights/dashboard.mjs services/insights/dashboard.css services/insights/server.mjs services/insights/admin-access.mjs services/insights/oidc-admin.mjs services/insights/identity-session.mjs services/insights/identity-view.mjs services/insights/identity-response.mjs services/insights/account-server.mjs services/insights/identity.css services/insights/komplyint-logo.svg services/insights/google-continue.png services/insights/event-schema.json services/insights/feature-registry.json ./
RUN mkdir -p /data && chown node:node /data && chmod 700 /data
USER node
EXPOSE 18100
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD node -e "fetch('http://127.0.0.1:18100/healthz').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node","server.mjs"]
