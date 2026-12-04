#!/bin/sh
set -eu

if ! command -v node >/dev/null 2>&1 ||
   ! node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major < 24 || (major === 24 && minor < 2) ? 1 : 0)' >/dev/null 2>&1; then
  echo 'vstack requires Node.js 24.2 or later.' >&2
  exit 1
fi

script=$0
while [ -L "$script" ]; do
  target=$(readlink "$script")
  case "$target" in
    /*) script=$target ;;
    *) script=$(dirname -- "$script")/$target ;;
  esac
done
exec node "$(dirname -- "$script")/vstack.ts" "$@"
