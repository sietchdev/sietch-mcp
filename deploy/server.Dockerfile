# The engine server. It drives the host's Docker to run one container per desktop,
# so it runs with the host network (desktop ports are published on the host's 127.0.0.1)
# and the Docker socket mounted. Treat this container as root on the host.
FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends docker.io ca-certificates && rm -rf /var/lib/apt/lists/* \
    && corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --prod=false
COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
ENV NODE_ENV=production RUNTIME=docker DATA_DIR=/data PORT=8787
VOLUME /data
EXPOSE 8787
CMD ["node_modules/.bin/tsx", "src/main.ts"]
