# Voxlet for a NAS: builds the web client and the server, then runs the server (one bundled file, no node_modules).
FROM node:22-alpine AS build
WORKDIR /src
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
COPY packages/core/package.json packages/core/
COPY packages/node-files/package.json packages/node-files/
COPY packages/ui/package.json packages/ui/
COPY apps/web/package.json apps/web/
COPY apps/server/package.json apps/server/
RUN pnpm install --frozen-lockfile --filter @voxlet/server... --filter @voxlet/web...
COPY tsconfig.base.json ./
COPY packages packages
COPY apps/web apps/web
COPY apps/server apps/server
RUN pnpm --filter @voxlet/web build && pnpm --filter @voxlet/server build

FROM node:22-alpine
ENV NODE_ENV=production PORT=8812 VOXLET_DIR=/data VOXLET_STATIC=/app/web
WORKDIR /app
COPY --from=build /src/apps/server/out server
COPY --from=build /src/apps/web/dist web
USER node
EXPOSE 8812
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8812/api/info >/dev/null || exit 1
CMD ["node", "server/main.js"]
