# LCD Rotator server as a Linux container.
# With Docker: docker build --build-arg SERVER_HOSTS=192.168.1.50 -t lcd-rotator .
# With Apple `container` on a Mac: npm run image (scripts/build-image.sh, from a clean copy of HEAD).
FROM node:26-slim

# ffmpeg (with libvpx VP9) for conversions; curl + CA certs to fetch yt-dlp when it's wanted.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*

# YouTube downloads are opt-in (YOUTUBE=1): yt-dlp's standalone release (no Python needed). "Update yt-dlp" on the Videos page later installs a newer
# copy into /data/bin, which takes precedence.
ARG TARGETARCH
ARG YOUTUBE=0
RUN [ "$YOUTUBE" = "1" ] || exit 0; \
    asset=yt-dlp_linux; [ "$TARGETARCH" = "arm64" ] && asset=yt-dlp_linux_aarch64; \
    curl -fsSL -o /usr/local/bin/yt-dlp "https://github.com/yt-dlp/yt-dlp/releases/latest/download/$asset" \
 && chmod 755 /usr/local/bin/yt-dlp \
 && yt-dlp --version

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# Where the PC reaches this server (baked into the widget).
ARG SERVER_HOSTS
ARG SERVER_PORT=8787
RUN npm run build:display && npm run build:control && npm run package:widget \
 && npm prune --omit=dev --no-audit --no-fund

ARG ALLOWED_HOSTS=
ENV DATA_DIR=/data HOST=0.0.0.0 PORT=8787 YOUTUBE=$YOUTUBE ALLOWED_HOSTS=$ALLOWED_HOSTS
EXPOSE 8787
CMD ["node", "server/main.ts"]
