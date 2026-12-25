# One image for setup, api, worker and web; workspace TypeScript sources stay in place.
# NPM_REGISTRY may select an installation mirror without changing the committed lock.
FROM node:24.22.3-trixie-slim@sha256:af02d57b57719b9657a45199a79264a9437940cd55b3c7b3fc99615654f124a0 AS base
ARG NPM_REGISTRY=
# Install tools and prepare writable directories before copying any application code.
# Normalize only entries created or changed by this install; keep the pinned Node layers reusable.
ARG SOURCE_DATE_EPOCH=0
RUN set -eu; \
    stamp=$(mktemp); \
    apt-get update; \
    apt-get install -y --no-install-recommends postgresql-client ca-certificates; \
    npm install -g npm@11.19.0 --ignore-scripts --no-audit --no-fund ${NPM_REGISTRY:+--registry=$NPM_REGISTRY}; \
    rm -rf /var/lib/apt/lists/* /var/log/* /var/cache/ldconfig/aux-cache /root/.npm /tmp/node-compile-cache*; \
    mkdir -p /app /data /backups; chown node:node /data /backups; chmod 700 /backups; \
    find /etc /usr /var /root /run /opt /tmp /app /data /backups -xdev -depth \
      ! -path /etc/hosts ! -path /etc/resolv.conf ! -path /etc/hostname \
      -cnewer "$stamp" -exec touch -h -d "@$SOURCE_DATE_EPOCH" {} +; \
    rm "$stamp"; touch -d "@$SOURCE_DATE_EPOCH" /tmp /app /data /backups
WORKDIR /app

FROM base AS dependencies
ARG NPM_REGISTRY=
COPY package.json package-lock.json .npmrc ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/worker/package.json apps/worker/package.json
COPY packages/backend/package.json packages/backend/package.json
COPY packages/contracts/package.json packages/contracts/package.json
COPY industry/package.json industry/package.json
COPY site/package.json site/package.json
COPY modules/metals/package.json modules/metals/package.json
COPY modules/policy/package.json modules/policy/package.json
COPY modules/site-admin/package.json modules/site-admin/package.json
COPY packages/backend/vendor packages/backend/vendor
# Source edits reuse the installed workspace dependencies; installation scripts stay disabled by .npmrc.
RUN npm ci --no-audit --no-fund ${NPM_REGISTRY:+--registry=$NPM_REGISTRY} \
 && npm cache clean --force
FROM dependencies AS production-dependencies
# The libraries that only the web pages use are in the bundles, so they count as development dependencies.
RUN npm prune --omit=dev --no-audit --no-fund ${NPM_REGISTRY:+--registry=$NPM_REGISTRY} \
 && npm cache clean --force \
 && find node_modules -name '*.map' -type f -delete

# npm extraction and workspace links inherit wall-clock mtimes on fresh builders.
RUN find /app -depth -exec touch -h -d @0 {} +

FROM dependencies AS build
COPY . .
# What the image has besides the sources: the web build, and each server program in one file, which its entry starts.
RUN npm run build --workspace @amp/web \
 && node scripts/bundle.ts /built \
 && mv apps/web/build /built/apps/web/build

FROM base
# Node keeps what it no longer uses until its limits near: these fit a server that holds the database too. Fewer malloc
# arenas leave fewer gaps behind the picture and PDF libraries.
ENV NODE_ENV=production NODE_OPTIONS="--max-old-space-size=1024 --max-semi-space-size=8" MALLOC_ARENA_MAX=2
# The program belongs to root: whoever gets hold of it from outside cannot rewrite it. It writes to /data and /backups only.
COPY --from=production-dependencies /app /app
COPY . .
COPY --from=build /built /app
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.ts"]
