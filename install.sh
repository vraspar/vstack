#!/usr/bin/env bash
set -euo pipefail

if ! command -v git >/dev/null 2>&1; then
  echo 'vstack requires Git.' >&2
  exit 1
fi
if ! command -v node >/dev/null 2>&1 ||
   ! node -e 'const [major, minor] = process.versions.node.split(".").map(Number); process.exit(major < 24 || (major === 24 && minor < 2) ? 1 : 0)' >/dev/null 2>&1; then
  echo 'vstack requires Node.js 24.2 or later.' >&2
  exit 1
fi

checkout="$HOME/.local/share/vstack"

if [[ -n ${BASH_SOURCE[0]:-} && -f ${BASH_SOURCE[0]} ]]; then
  repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
elif [[ -e $checkout || -L $checkout ]]; then
  repo=$(cd -- "$checkout" && pwd -P)
  # A clone from before the Tofu-to-Lumi rename has tofu/ until the pull below.
  if [[ ! -f $repo/.claude-plugin/plugin.json || ( ! -f $repo/lumi/cli/install.ts && ! -f $repo/tofu/cli/install.ts ) ]]; then
    echo "vstack cannot use $checkout because it is not a vstack checkout." >&2
    exit 1
  fi
  git -C "$repo" pull --ff-only
else
  mkdir -p -- "$(dirname -- "$checkout")"
  git clone -- "${VSTACK_REPO_URL:-https://github.com/vraspar/vstack.git}" "$checkout"
  repo=$(cd -- "$checkout" && pwd -P)
fi

if [[ ! -f $repo/lumi/cli/install.ts ]]; then
  echo "vstack cannot find its installer in $repo." >&2
  exit 1
fi

node "$repo/lumi/cli/install.ts" install

if ( : </dev/tty ) 2>/dev/null; then
  choices=()
  printf 'Add the vstack working-style rules to Claude Code and Codex? [y/N] ' >&2
  if IFS= read -r answer </dev/tty && [[ $answer == [yY] || $answer == [yY][eE][sS] ]]; then
    choices+=(rules)
  fi
  printf 'Add the Lumi status hooks to Claude Code and Codex? [y/N] ' >&2
  if IFS= read -r answer </dev/tty && [[ $answer == [yY] || $answer == [yY][eE][sS] ]]; then
    choices+=(hooks)
  fi
  printf 'Lumi can text you its briefs by iMessage. Type your own iMessage address (phone or email), or press Enter to skip: ' >&2
  IFS= read -r address </dev/tty || address=
  if (( ${#choices[@]} )) || [[ -n $address ]]; then
    node "$repo/lumi/cli/install.ts" setup ${choices[@]+"${choices[@]}"} ${address:+--imessage "$address"}
  fi
else
  echo 'To add the working-style rules and Lumi status hooks later, run: vstack setup'
fi
