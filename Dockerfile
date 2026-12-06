# syntax=docker/dockerfile:1
FROM oven/bun:1.4.4 AS base
WORKDIR /app

FROM base AS build
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile
COPY tsconfig.json tsconfig.build.json ./
COPY src/ ./src/
COPY web/ ./web/
RUN bun run --bun build

FROM build AS test
COPY vitest.config.mjs ./
COPY test/ ./test/
CMD ["bun", "run", "--bun", "vitest", "run", "--project", "integration"]

FROM base AS runtime
ENV NODE_ENV=production
COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production \
    && install -d -m 0750 -o bun -g bun /app/uploads
COPY --from=build /app/dist ./dist
USER bun
EXPOSE 3000
CMD ["bun", "dist/main.js"]
