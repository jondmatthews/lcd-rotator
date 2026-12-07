#!/bin/zsh
# Run by launchd (local.lcd-rotator): the LCD Rotator container in the foreground, so launchd restarts it if
# it stops. Data lives in the repo's data/ folder on the Mac, mounted at /data.
set -u
export PATH=/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin
repo=${0:A:h:h:h}
name=lcd-rotator
mkdir -p "$repo/data"

container system start >/dev/null 2>&1 || true        # the container service (no-op when already running)
container stop "$name" >/dev/null 2>&1 || true         # a leftover from a crash or an earlier run
container delete "$name" >/dev/null 2>&1 || true

# launchd stopping us (unload, restart) stops the container too.
trap 'container stop "$name" >/dev/null 2>&1; exit 0' TERM INT

container run --name "$name" --rm \
  --publish 0.0.0.0:8787:8787 \
  --memory 4G --cpus 4 \
  --volume "$repo/data:/data" \
  lcd-rotator:latest &
wait $!
