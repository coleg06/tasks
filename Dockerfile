FROM node:24.23.0-alpine@sha256:da569d43a16b0fb87cfd57abdbf55e8bf7175a19683ebca4328bbddb68061a4c AS build

WORKDIR /app
COPY . .
# Keep build-only dependencies and the npm cache out of Kaniko snapshots.
# The scoped runner enforces a 2 GiB ephemeral-storage limit.
RUN npm ci --ignore-scripts --no-audit --no-fund \
  && npm rebuild --ignore-scripts=false esbuild workerd \
  && npm run build \
  && npm cache clean --force \
  && rm -rf node_modules

FROM node:24.23.0-alpine@sha256:da569d43a16b0fb87cfd57abdbf55e8bf7175a19683ebca4328bbddb68061a4c AS node-runtime

# Both final images execute self-contained bundles with node only. Keep the
# pinned base, but remove its unused installers and their transitive packages.
# The build stage and Dockerfile.base still need npm to prepare tenant builds.
# Refresh the pinned Alpine packages. BusyBox takes a patched floor for CVE-2026-140044 because
# Alpine drops superseded revisions, so an exact pin stops resolving when a new one lands.
RUN apk add --no-cache --upgrade libcrypto3=3.5.10-r0 libssl3=3.5.10-r0 \
      'busybox>=1.37.0-r34' 'busybox-binsh>=1.37.0-r34' 'ssl_client>=1.37.0-r34' \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
      /opt/yarn-* \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg /usr/local/bin/pnpm /usr/local/bin/pnpx

FROM node-runtime AS mcp-runtime

ARG SOURCE_COMMIT
LABEL org.opencontainers.image.title="Tasks MCP runtime" \
      org.opencontainers.image.revision=$SOURCE_COMMIT

ENV NODE_ENV=production \
    TASKS_MCP_HOST=0.0.0.0 \
    TASKS_MCP_PORT=8090

WORKDIR /app
COPY --from=build --chown=node:node /app/dist/mcp ./dist/mcp

USER node
EXPOSE 8090
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8090/live"]
CMD ["node", "dist/mcp/standalone.js"]

FROM node-runtime AS runtime

ARG SOURCE_COMMIT
LABEL org.opencontainers.image.title="Tasks self-hosted runtime" \
      org.opencontainers.image.revision=$SOURCE_COMMIT

ENV NODE_ENV=production \
    TASKS_SITE_HOST=0.0.0.0 \
    TASKS_SITE_PORT=8080

WORKDIR /app
COPY --from=build --chown=node:node /app/dist/server.js ./dist/server.js
COPY --from=build --chown=node:node /app/dist/migrate.js ./dist/migrate.js
COPY --from=build --chown=node:node /app/dist/mcp-create-credential.js ./dist/mcp-create-credential.js
COPY --from=build --chown=node:node /app/migrations ./migrations
COPY --from=build --chown=node:node /app/web/dist ./web/dist

# Writable data location for the optional SQLite/filesystem mode (TASKS_DATASTORE=sqlite). Mount a
# volume here; the rest of the image can run with a read-only root filesystem. Nothing is written
# here, and no datastore is opened, unless TASKS_DATASTORE is set.
# Artifact download/copy can preserve permissive runner modes (including 0666 on
# migrations and copied static assets). Set final product modes explicitly; the
# exact-image verifier still rejects every group/world-writable product member.
RUN find /app/dist /app/migrations /app/web/dist -type d -exec chmod 0755 {} + \
    && find /app/dist /app/migrations /app/web/dist -type f -exec chmod 0644 {} + \
    && mkdir -p /data && chown node:node /data && chmod 0755 /data
VOLUME ["/data"]

USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/healthz"]
CMD ["node", "dist/server.js"]
