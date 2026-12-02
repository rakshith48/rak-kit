#!/usr/bin/env bash
# How a change reaches main: there are no pull requests (AGENTS.md rule 1). Run this from the
# checkout whose HEAD holds your commits, after your own test run and the review:
#   scripts/push-main.sh             check, then push HEAD to main (a plain push, never forced)
#   scripts/push-main.sh --check     the checks only
#   scripts/push-main.sh --onto-red  push although a check on main's head failed: only for the
#                                    fix or the revert of that failure
# It refuses unless HEAD is origin/main plus your commits in a straight line (rebase first; no
# merge commits), every one of them carries "Thread:", "Issue:" and "Tested:" trailers, and no
# check on main's head has failed. It runs scripts/check-public.sh first (files and history, your
# commits and their messages included): the repository is public, and CI's copy of that check
# only runs after the push, when a secret would already be out. A skip marker
# ("[ci skip]" and the like) in any commit message is refused too: it would suppress CI.
# Needs gh, signed in with access to rakshith48/rak-kit.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
repo=rakshith48/rak-kit
skip_marker='\[(ci skip|skip ci|no ci|skip actions|actions skip)\]'
die() { echo "push-main: $*" >&2; exit 1; }

mode=push onto_red=false
for arg in "$@"; do
  case "$arg" in
    --check) mode=check ;;
    --onto-red) onto_red=true ;;
    *) die "unknown argument $arg" ;;
  esac
done

[ -z "$(git status --porcelain --untracked-files=no)" ] || die "uncommitted changes: commit or stash them first"
git fetch --quiet origin main
before=$(git rev-parse origin/main)
after=$(git rev-parse HEAD)
[ "$before" != "$after" ] || die "nothing to push: HEAD is origin/main"
git merge-base --is-ancestor "$before" "$after" || die "main has moved: git pull --rebase origin main, run your tests again, then retry"
[ -z "$(git rev-list --merges "$before..$after")" ] || die "merge commits in $before..HEAD: rebase onto origin/main instead"

for commit in $(git rev-list --reverse "$before..$after"); do
  for key in Thread Issue Tested; do
    value=$(git log -1 --format="%(trailers:key=$key,valueonly)" "$commit")
    [ -n "${value// /}" ] || die "$(git log -1 --format='%h %s' "$commit") has no \"$key:\" trailer (git commit --amend --trailer \"$key: ...\", or git rebase -x for older ones, before it is pushed)"
  done
done

messages=$(git log --format=%B "$before..$after")
if grep -qiE "$skip_marker" <<< "$messages"; then
  die "a commit message holds a skip marker ([ci skip] and the like): GitHub would start neither CI nor a deploy for this push. Reword it"
fi

scripts/check-public.sh || die "scripts/check-public.sh failed: something private is in the files or in a commit about to be pushed. Remove it from the commits themselves (amend or rebase; a later commit doesn't take it out of history) before pushing"

failed=$(gh api "repos/$repo/commits/$before/check-runs?per_page=100" \
  --jq '[.check_runs[] | select(.conclusion == "failure" or .conclusion == "timed_out" or .conclusion == "action_required") | .name] | join(", ")') \
  || die "couldn't read the checks on main's head ($before): is gh signed in?"
if [ -n "$failed" ] && [ "$onto_red" = false ]; then
  die "main is red at ${before:0:7} ($failed). Whoever pushed it fixes forward or reverts first; if this push is that fix, pass --onto-red"
fi

echo "push-main: $(git rev-list --count "$before..$after") commit(s), ${before:0:7}..${after:0:7}, checks passed"
[ "$mode" = push ] || exit 0
git push origin "$after:refs/heads/main" || die "the push was refused. If main moved: git pull --rebase origin main, run your tests again, retry. Never force"
echo "push-main: pushed $after to main. Watch its runs now (AGENTS.md rule 1): a red one is yours to fix forward or revert at once"
