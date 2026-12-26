# Remote MCP server image. Build from the repository root:
#   docker build -f deploy/docker/Dockerfile .
# compose.yaml in this folder does that for you.
FROM node:22.22.0-alpine3.23 AS build
WORKDIR /app
COPY package.json package-lock.json tsconfig.json ./
COPY scripts ./scripts
RUN npm ci --no-audit --no-fund
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22.22.0-alpine3.23
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# Owned by node so a fresh named volume mounted here is writable (compose keeps STATE_FILE in it).
RUN mkdir /data && chown node:node /data
USER node
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:8787/healthz >/dev/null || exit 1
CMD ["node", "dist/remote/index.js"]
