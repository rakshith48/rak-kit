#!/usr/bin/env bash
# This repository is public. Fail if a tracked file, or any commit in its history, holds something
# that must stay private: a JWT or Supabase key, a private key, a Supabase project URL, or an email
# address outside the reserved test domains (example.com/.org/.net, *.test, *.example), in
# file contents and commit messages. Commit author and committer metadata is the owner's git
# identity and isn't checked.
#   scripts/check-public.sh            files and full history
#   scripts/check-public.sh --files    tracked files only
set -euo pipefail
cd "$(dirname "$0")/.."

secrets='eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}|sb_(secret|publishable)_[A-Za-z0-9_-]{10,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|[a-z0-9]{20}\.supabase\.(co|in)|sk_(live|test)_[A-Za-z0-9]{10,}|sk-[A-Za-z0-9_-]{20,}|key-[0-9a-f]{32}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[0-9A-Z]{16}|xox[abposr]-[A-Za-z0-9-]{10,}|https://[0-9a-f]{32}@[a-z0-9.]*sentry\.io'
email='[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}'
allowed_email='@(example\.(com|org|net)|[A-Za-z0-9.-]+\.(test|example)|users\.noreply\.github\.com)$'

scan() { # reads text on stdin, prints what offends
  local text
  text=$(cat)
  printf '%s\n' "$text" | grep -EoI "$secrets" || true
  printf '%s\n' "$text" | grep -EoI "$email" | grep -Ev "$allowed_email" || true
}

found=$(git ls-files -z | xargs -0 cat -- 2>/dev/null | scan)
if [ "${1:-}" != "--files" ]; then
  history=$(git log --all -p --no-color --format='%n%B' | grep -v '^[ @]' | scan)
  found="$found$history"
fi
if [ -n "$found" ]; then
  echo "check-public: private-looking values found (values hidden):" >&2
  printf '%s\n' "$found" | sed -E 's/[A-Za-z0-9._%+-]{3,}/…/g' | sort -u | head -20 >&2
  exit 1
fi
echo "check-public: OK"
