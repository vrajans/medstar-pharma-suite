# MedStar API — build from the repository root:  docker build -f apps/api/Dockerfile -t medstar-api .
FROM node:22-alpine AS build
WORKDIR /repo
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/core/package.json packages/core/
COPY apps/api/package.json apps/api/
RUN pnpm install --frozen-lockfile --filter @medstar/api...
COPY packages/core packages/core
COPY apps/api apps/api
RUN pnpm --filter @medstar/api build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production PORT=8080 STORAGE_FS_ROOT=/app/data/files
COPY --from=build /repo/apps/api/dist ./dist
COPY supabase/migrations ./migrations
COPY db/bootstrap ./db/bootstrap
RUN mkdir -p /app/data/files && chown -R node /app/data
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -qO- http://127.0.0.1:${PORT}/health >/dev/null || exit 1
# Migrations: docker run --rm -e MIGRATION_DATABASE_URL=… medstar-api node dist/migrate.mjs
CMD ["node", "--enable-source-maps", "dist/server.mjs"]
