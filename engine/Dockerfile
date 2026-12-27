# The Sidewake engine: AltKeeper's pinned source with our changes. Build from the repository root:
#   docker build -f engine/Dockerfile -t sidewake-engine .
# Nothing secret goes into the image: pairing, account and state live in the /data volume.
FROM node:24-bookworm-slim AS source
WORKDIR /work
COPY engine engine
RUN node engine/source.mjs /src

FROM rust:1-bookworm AS build
WORKDIR /src
COPY --from=source /src .
RUN cargo build --release --locked

FROM debian:bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates tzdata curl \
 && rm -rf /var/lib/apt/lists/*
COPY --from=build /src/target/release/altkeeper /usr/local/bin/altkeeper
# The licence of AltKeeper requires that these travel with the program.
COPY --from=build /src/LICENSE /src/THIRD-PARTY-NOTICES.md /usr/share/doc/altkeeper/
WORKDIR /data
VOLUME /data
ENTRYPOINT ["altkeeper"]
CMD ["serve", "--bind", "127.0.0.1:8787"]
