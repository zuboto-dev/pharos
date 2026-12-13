# syntax=docker/dockerfile:1

FROM node:24-slim AS builder
WORKDIR /app

RUN npm install -g pnpm@12.9.1

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json LICENSE ./
COPY packages/schema/package.json ./packages/schema/
COPY apps/server/package.json ./apps/server/
COPY apps/web/package.json ./apps/web/
COPY apps/desktop/package.json ./apps/desktop/

RUN pnpm install --frozen-lockfile

COPY packages/schema ./packages/schema
COPY apps/server ./apps/server
COPY apps/web ./apps/web
COPY apps/desktop ./apps/desktop
COPY scripts ./scripts

RUN pnpm build && pnpm prune --prod

FROM node:24-slim AS runtime
WORKDIR /app

ARG PHAROS_COMMIT_SHA=""
ENV NODE_ENV=production \
    PHAROS_HOST=0.0.0.0 \
    PHAROS_PORT=4310 \
    PHAROS_HOME=/data \
    PHAROS_COMMIT_SHA=${PHAROS_COMMIT_SHA}

RUN mkdir -p /data && chown node:node /data

COPY --from=builder --chown=node:node /app/package.json /app/pnpm-workspace.yaml /app/LICENSE ./
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/packages/schema/package.json ./packages/schema/
COPY --from=builder --chown=node:node /app/packages/schema/dist ./packages/schema/dist
COPY --from=builder --chown=node:node /app/packages/schema/node_modules ./packages/schema/node_modules
COPY --from=builder --chown=node:node /app/apps/server/package.json ./apps/server/
COPY --from=builder --chown=node:node /app/apps/server/dist ./apps/server/dist
COPY --from=builder --chown=node:node /app/apps/server/node_modules ./apps/server/node_modules
COPY --from=builder --chown=node:node /app/apps/web/dist ./apps/web/dist
COPY --from=builder --chown=node:node /app/scripts ./scripts

USER node
EXPOSE 4310
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PHAROS_PORT || 4310) + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "apps/server/dist/index.js"]
