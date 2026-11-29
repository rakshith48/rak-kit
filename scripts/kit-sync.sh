#!/usr/bin/env bash
# Vendors the kit's Deno modules (deno/mcp, tests left out) into an app at a tag, pinned to the
# tag's commit, so an app's Supabase functions bundle them with nothing new and a broken kit
# can't reach a deploy by itself. Run from the app's repo, fetching this script by commit (a tag
# can move; a commit can't):
#
#   bash <(curl -fsSL https://raw.githubusercontent.com/rakshith48/rak-kit/<commit>/scripts/kit-sync.sh) \
#     v0.3.0 supabase/functions/_kit             # write or update the copy
#   bash <(curl -fsSL https://raw.githubusercontent.com/rakshith48/rak-kit/<commit>/scripts/kit-sync.sh) \
#     --check supabase/functions/_kit            # CI: the copy is exactly its VERSION's commit
#
# The copy is <dest>/mcp/*.ts plus <dest>/VERSION ("tag commit"). Never edit it by hand: change the
# kit, tag it, sync again.
set -euo pipefail
repo=https://github.com/rakshith48/rak-kit
usage() { echo "usage: kit-sync.sh <tag> <dest> | --check <dest>" >&2; exit 64; }
[ $# -eq 2 ] && [ -n "$2" ] || usage

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

fetch() { # <commit> <dir>: the kit's deno modules at that commit, without tests; regular files only
  local src="$work/src-$1"
  mkdir -p "$src" "$2/mcp"
  curl -fsSL "https://codeload.github.com/rakshith48/rak-kit/tar.gz/$1" | tar xz -C "$src" --strip-components=1
  find "$src/deno/mcp" -maxdepth 1 -type f -name '*.ts' ! -name '*_test.ts' -exec cp {} "$2/mcp/" \;
}

if [ "$1" = --check ]; then
  dest=$2
  read -r tag commit < "$dest/VERSION"
  [[ $commit =~ ^[0-9a-f]{40}$ ]] || { echo "kit-sync: $dest/VERSION has no commit" >&2; exit 1; }
  fetch "$commit" "$work/want"
  if ! diff -r "$work/want/mcp" "$dest/mcp"; then
    echo "kit-sync: $dest differs from rak-kit $tag ($commit); run kit-sync.sh $tag $dest" >&2
    exit 1
  fi
  echo "kit-sync: $dest matches rak-kit $tag ($commit)"
  exit 0
fi

tag=$1 dest=$2
[[ $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+$ ]] || usage
# An annotated tag lists its own object first and the commit as <tag>^{}; prefer the commit.
refs=$(git ls-remote "$repo" "refs/tags/$tag" "refs/tags/$tag^{}")
commit=$(awk '$2 ~ /\^\{\}$/ {print $1}' <<<"$refs")
[ -n "$commit" ] || commit=$(awk 'NR==1 {print $1}' <<<"$refs")
[[ $commit =~ ^[0-9a-f]{40}$ ]] || { echo "kit-sync: no tag $tag in $repo" >&2; exit 1; }
fetch "$commit" "$work/new"
echo "$tag $commit" > "$work/new/VERSION"
mkdir -p "$dest"
rm -rf "$dest/mcp"
mv "$work/new/mcp" "$dest/mcp"
mv "$work/new/VERSION" "$dest/VERSION"
echo "kit-sync: $dest is rak-kit $tag ($commit)"
