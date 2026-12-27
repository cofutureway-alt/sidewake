# AmneziaWG userspace tool (awg) for the VPN agent; same tag as the host's PPA package.
FROM debian:bookworm-slim AS awg
RUN apt-get update && apt-get install -y --no-install-recommends build-essential git ca-certificates  && git clone --depth 1 --branch v3.1.20260812 https://github.com/amnezia-vpn/amneziawg-tools.git /src  && make -C /src/src  && install -D -m 755 "$( [ -f /src/src/awg ] && echo /src/src/awg || echo /src/src/wg )" /out/awg
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY team-apps/package*.json ./
RUN npm ci
COPY team-apps/ ./
RUN npm run build && npm prune --omit=dev
FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends wireguard-tools && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /app/package*.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/server ./server
COPY --from=build /app/connector ./connector
COPY --from=awg /out/awg /usr/local/bin/awg
USER 10001:10001
ENV NODE_ENV=production SIDEWAKE_DATA_DIR=/data PORT=4311
CMD ["node", "server/index.mjs"]
