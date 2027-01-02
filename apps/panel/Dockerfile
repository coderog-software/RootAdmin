# RootAdmin panel build (M19). Build from the repository root:
#   docker build -f apps/panel/Dockerfile -t rootadmin/panel .          optional image
#   docker buildx build -f apps/panel/Dockerfile --target bundle \
#     --output type=local,dest=out .                                     native bundle
# Building on Debian 12 keeps the bundle's glibc needs low enough for every
# supported system (Debian 12/13, Ubuntu 22.04/24.04).
# Base images are pinned by digest; a release bumps them. The runtime image is
# distroless: Node and its libraries only, no shell or package manager, and it
# runs as an unprivileged user. Build and runtime share Debian 12 (same glibc).
ARG NODE_IMAGE=node:24-bookworm-slim@sha256:115c0283a4266dd3efe6c0cd3841738842d8fd66fb8b4fd2eebbaee2ff7d27b8
ARG RUNTIME_IMAGE=gcr.io/distroless/nodejs24-debian12:nonroot@sha256:14d42e2511532589a7c7e01a753667a74fcc96266e137e8125006b87b0c32d0a

FROM ${NODE_IMAGE} AS build
# Only for better-sqlite3 when no prebuilt binary matches.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY package.json package-lock.json LICENSE ./
COPY apps/panel/package.json apps/panel/
COPY packages/ui/package.json packages/ui/
COPY packages/cli/package.json packages/cli/
COPY packages/plugin-sdk/package.json packages/plugin-sdk/
RUN npm ci --no-audit --no-fund
COPY packages packages
COPY apps/panel apps/panel
# The release version, which the panel shows and compares with newer releases.
ARG VERSION=development
RUN cd apps/panel && node ace build \
 && cp docker/entrypoint.mjs build/docker-entrypoint.mjs \
 && printf '%s\n' "$VERSION" > build/version \
 && rm -rf build/tmp && mkdir /src/tmp
# Production dependencies only. Some Adonis packages list build and test tools
# (TypeScript, Vite, Japa) as dependencies; the built server never loads them.
RUN rm -rf node_modules && npm ci --omit=dev --omit=peer --no-audit --no-fund --workspace @rootadmin/panel \
 && cd node_modules && rm -rf typescript @faker-js @ts-morph @ast-grep rolldown @rolldown \
      lightningcss lightningcss-linux-* vite @japa playwright playwright-core

# Native install bundle (the default install): Node, dependencies and the built
# panel, exported with: docker buildx build --target bundle --output type=local,dest=out
FROM scratch AS bundle
COPY --from=build /usr/local/bin/node /node/bin/node
COPY --from=build /src/LICENSE /LICENSE
COPY --from=build /src/node_modules /app/node_modules
COPY --from=build /src/packages /app/packages
COPY --from=build /src/apps/panel/build /app/apps/panel

# Optional container image (the last stage, so a plain docker build makes it).
FROM ${RUNTIME_IMAGE}
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3333 \
    TZ=UTC \
    LOG_LEVEL=info \
    SESSION_DRIVER=cookie \
    DB_DATABASE=db.sqlite3 \
    LIMITER_STORE=memory
# Code is owned by root and read-only to the app (uid 65532); only tmp (database,
# uploads, backups) is writable, and it is the volume to keep.
COPY --from=build --chown=65532:65532 /src/tmp /app/apps/panel/tmp
COPY --from=build /src/node_modules /app/node_modules
COPY --from=build /src/packages /app/packages
COPY --from=build /src/apps/panel/build /app/apps/panel
WORKDIR /app/apps/panel
VOLUME ["/app/apps/panel/tmp"]
EXPOSE 3333
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
  CMD ["/nodejs/bin/node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3333)+'/login').then(r=>process.exit(r.status<500?0:1)).catch(()=>process.exit(1))"]
ENTRYPOINT ["/nodejs/bin/node", "docker-entrypoint.mjs"]
CMD ["serve"]
