# LCD Rotator server as a Linux container (Apple `container` on the Mac mini today; Docker on an x86 host later).
# Build: npm run image (scripts/build-image.sh builds from a clean copy of HEAD); npm run deploy builds and restarts it.
FROM node:26-slim

# ffmpeg (with libvpx VP9) for conversions; curl + CA certs to fetch yt-dlp.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*

# yt-dlp's standalone release (no Python needed). "Update yt-dlp" on the Videos page later installs a newer
# copy into /data/bin, which takes precedence.
ARG TARGETARCH
RUN asset=yt-dlp_linux; [ "$TARGETARCH" = "arm64" ] && asset=yt-dlp_linux_aarch64; \
    curl -fsSL -o /usr/local/bin/yt-dlp "https://github.com/yt-dlp/yt-dlp/releases/latest/download/$asset" \
 && chmod 755 /usr/local/bin/yt-dlp \
 && yt-dlp --version

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build:display && npm run build:control && npm run package:widget \
 && npm prune --omit=dev --no-audit --no-fund

ENV DATA_DIR=/data HOST=0.0.0.0 PORT=8787
EXPOSE 8787
CMD ["node", "server/main.ts"]
