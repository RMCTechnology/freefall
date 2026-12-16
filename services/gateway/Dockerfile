# syntax=docker/dockerfile:1.7
#
# Freefall gateway image. Build from the repository root:
#   docker build -f services/gateway/Dockerfile -t freefall/gateway .
#
# Stage 1 installs the workspace and uses `pnpm deploy` to produce a pruned,
# production-only copy of the gateway and its workspace dependencies.
# Stage 2 is a slim, non-root runtime. Packages export TypeScript source, so the
# service runs through tsx (no build step), exactly like `pnpm start`.

ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-slim AS build
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable
WORKDIR /repo

# Manifests first for better layer caching.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY packages ./packages
COPY services/gateway ./services/gateway
# The workspace file lists every package directory; install only what the
# gateway needs via --filter, so other manifests are not required here.
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --filter @freefall/gateway...
# Pruned production tree (workspace packages are copied in, not symlinked).
RUN pnpm --filter @freefall/gateway deploy --legacy --prod /out \
 && rm -rf /out/test /out/Dockerfile*

FROM node:${NODE_VERSION}-slim AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8080 \
    FREEFALL_STORAGE=sqlite \
    FREEFALL_DATA_DIR=/data \
    NODE_OPTIONS=--disable-warning=ExperimentalWarning
LABEL org.opencontainers.image.title="freefall-gateway" \
      org.opencontainers.image.vendor="RMC Technology"
# tsx runs the TypeScript sources; pinned to the major used by the workspace.
RUN npm install -g --no-audit --no-fund tsx@^4 && npm cache clean --force
WORKDIR /app
COPY --from=build --chown=node:node /out /app
# SQLite volume; owned by the unprivileged user.
RUN mkdir -p /data && chown node:node /data
VOLUME ["/data"]
USER node
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/healthz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
# Exec form; the tsx launcher forwards SIGTERM/SIGINT to the gateway for graceful shutdown.
ENTRYPOINT ["tsx", "src/server.ts"]
