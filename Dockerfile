# Preflight service image. No secrets and no .env go in here: Kamal injects them at run time.

FROM node:24-slim AS build
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.34.6 --activate
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
COPY test ./test
COPY contracts ./contracts
RUN pnpm build && pnpm prune --prod

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# The frozen label sets (not the source snapshots); loaded from labels/sets relative to /app.
COPY labels/sets ./labels/sets
# The SQLite file lives on a host volume mounted here (see config/deploy.yml).
RUN mkdir -p /app/data && chown node:node /app/data
USER node
EXPOSE 8402
CMD ["node", "dist/src/index.js"]
