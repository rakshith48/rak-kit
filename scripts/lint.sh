#!/usr/bin/env bash
# swift-format over every tracked Swift source. CI runs the same check.
#   scripts/lint.sh         check
#   scripts/lint.sh --fix   rewrite files in place, then check
set -euo pipefail
cd "$(dirname "$0")/.."
fmt() { if command -v xcrun >/dev/null; then xcrun swift-format "$@"; else swift format "$@"; fi; }
files=()
while IFS= read -r -d '' f; do files+=("$f"); done < <(git ls-files -z --cached --others --exclude-standard -- '*.swift')
if [ "${1:-}" = "--fix" ]; then fmt format -i "${files[@]}"; fi
fmt lint --strict --parallel "${files[@]}"
echo "lint: OK (${#files[@]} files)"
