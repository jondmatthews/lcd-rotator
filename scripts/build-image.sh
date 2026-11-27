#!/bin/sh
# Build the lcd-rotator image from the committed source only.
#
# Why not `container build .`: Apple `container` 0.8.0 ignores .dockerignore, so the whole repo folder became the
# build context (~470 MB: data/, node_modules, worktrees). With that context it reused a stale `COPY . .` layer,
# and a deploy shipped the previous code. A clean `git archive` of HEAD (~1 MB) is copied correctly every time.
# The context lives inside the repo (git-ignored): the builder couldn't read a context under /private/tmp.
set -eu
cd "$(dirname "$0")/.."

if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "build-image: note: uncommitted changes are NOT in the image (it is built from HEAD $(git rev-parse --short HEAD))" >&2
fi

ctx=.image-context
rm -rf "$ctx"
mkdir -p "$ctx"
trap 'rm -rf "$ctx"' EXIT
git archive HEAD | tar -x -C "$ctx"
container build -t lcd-rotator:latest "$ctx"
