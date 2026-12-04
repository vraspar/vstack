#!/bin/sh
set -eu

repo=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$repo"

if [ ! -f tofu/channel/node_modules/@modelcontextprotocol/sdk/package.json ]; then
  if ! command -v npm >/dev/null 2>&1; then
    echo 'The Tofu watcher needs npm to install its dependencies.' >&2
    exit 1
  fi
  npm --prefix tofu/channel ci --no-audit --no-fund
fi

mcp_config=$(node -e '
  console.log(JSON.stringify({
    mcpServers: { "tofu-watcher": { command: process.execPath, args: [process.argv[1]] } },
  }));
' "$repo/tofu/channel/server.ts")

# Set TOFU_CHANNELS to add chat channels, for example
# TOFU_CHANNELS="plugin:imessage@claude-plugins-official plugin:discord@claude-plugins-official".
# Without it, you talk to Tofu in the Claude app (Remote Control).
set -- --remote-control tofu \
  --mcp-config "$mcp_config" \
  --append-system-prompt-file "$repo/skills/tofu/SKILL.md" \
  --allowedTools 'Bash(node tofu/cli/vstack.ts inbox *)' 'Bash(node tofu/cli/vstack.ts list *)' \
    'Bash(node tofu/cli/vstack.ts status *)'
if [ -n "${TOFU_CHANNELS:-}" ]; then
  # shellcheck disable=SC2086 # Each plugin is one word.
  set -- "$@" --channels $TOFU_CHANNELS
fi
exec claude "$@" --dangerously-load-development-channels server:tofu-watcher
