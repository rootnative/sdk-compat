#!/usr/bin/env bash
# Run one matrix cell locally, in the same order compat.yml runs it.
#
# Usage: scripts/run-cell.sh [--runtime <tarball>]... <fixture> <spec-or-tarball> [tarball...]
#   scripts/run-cell.sh sdk-57 @rootnative/inertia@0.0.12
#   scripts/run-cell.sh sdk-57 ../inertia/packages/core/rootnative-inertia-0.0.10.tgz
#   scripts/run-cell.sh sdk-58 ../ui/pack/rootnative-components-0.0.0-alpha.28.tgz \
#     ../ui/pack/rootnative-core-0.0.0-alpha.28.tgz
#   scripts/run-cell.sh rn-cli-0.88 @rootnative/inertia@0.0.30
#   scripts/run-cell.sh --runtime ../web/pack/rootnative-web-0.0.10.tgz \
#     --runtime ../web/pack/rootnative-web-metro-0.0.10.tgz \
#     rn-cli-0.88 @rootnative/components@latest
#
# Each extra tarball is a package that releases with the candidate. It is
# installed beside the candidate, as the CI gate installs every tarball of its
# artifact, so that peer does not come from the registry.
#
# Each --runtime tarball replaces a package of the fixture's runtime, as the CI
# gate installs a runtime-artifact. See scripts/install-runtime.mjs.
#
# The fixture's package.json and yarn.lock are restored afterwards, because a
# fixture pins the SDK runtime only and must never record the candidate.
set -euo pipefail

USAGE="usage: run-cell.sh [--runtime <tarball>]... <fixture> <spec-or-tarball> [tarball...]"
RUNTIME=()
while [ "${1:-}" = "--runtime" ]; do
  TGZ="${2:?$USAGE}"
  [ -f "$TGZ" ] || { echo "no such tarball: $TGZ"; exit 1; }
  RUNTIME+=("$(cd "$(dirname "$TGZ")" && pwd)/$(basename "$TGZ")")
  shift 2
done
FIXTURE="${1:?$USAGE}"
SPEC="${2:?$USAGE}"
shift 2
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DIR="$ROOT/fixtures/$FIXTURE"

[ -d "$DIR" ] || { echo "no such fixture: $FIXTURE"; exit 1; }

file_target() {
  echo "file:$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
}

SIBLINGS=()
# The same tarballs for the range audit: a peer on a package of the same
# release is read from its tarball, not from npm.
RANGE_SIBLINGS=()
for FILE in "$@"; do
  case "$FILE" in
    *.tgz) [ -f "$FILE" ] || { echo "no such tarball: $FILE"; exit 1; } ;;
    *) echo "not a tarball: $FILE"; exit 1 ;;
  esac
  SIBLINGS+=("$(file_target "$FILE")")
  RANGE_SIBLINGS+=(--sibling "$(cd "$(dirname "$FILE")" && pwd)/$(basename "$FILE")")
done

cleanup() {
  git -C "$ROOT" checkout -- "fixtures/$FIXTURE/package.json" \
    "fixtures/$FIXTURE/yarn.lock" "fixtures/$FIXTURE/candidate.ts" 2>/dev/null || true
  rm -rf "$DIR/dist" "$DIR/dist-web"
}
trap cleanup EXIT

case "$SPEC" in
  *.tgz)
    TARGET="$(file_target "$SPEC")"
    PKG="$(tar -xzOf "$SPEC" package/package.json | node -pe 'JSON.parse(require("fs").readFileSync(0,"utf8")).name')"
    ;;
  *)
    TARGET="$SPEC"
    # Strip the version, keeping the scope: @scope/name@1.2.3 -> @scope/name.
    # node rather than sed: BSD and GNU sed disagree on branch syntax, and this
    # script has to run on a macOS laptop as well as an ubuntu runner.
    PKG="$(node -pe 'const s=process.argv[1]; const i=s.lastIndexOf("@"); i>0?s.slice(0,i):s' "$SPEC")"
    ;;
esac

# In CI, `range` and `cell` are separate jobs with fail-fast disabled, so a
# bad declared range never hides a tree result. Mirror that here: record the
# failure, keep going, and fail at the end.
STATUS=0
echo "==> range"
node "$ROOT/scripts/check-range.mjs" \
  ${RANGE_SIBLINGS[@]+"${RANGE_SIBLINGS[@]}"} "$SPEC" || STATUS=1

echo "==> install runtime"
(cd "$DIR" && yarn install --frozen-lockfile >/dev/null)

if [ ${#RUNTIME[@]} -gt 0 ]; then
  echo "==> install runtime candidate"
  (cd "$ROOT" && node scripts/install-runtime.mjs "$FIXTURE" "${RUNTIME[@]}")
fi

# The guarded expansion: bash 3.2 on macOS fails on an empty array with -u.
echo "==> install candidate: $TARGET ${SIBLINGS[*]+${SIBLINGS[*]}}"
(cd "$DIR" && yarn add "$TARGET" ${SIBLINGS[@]+"${SIBLINGS[@]}"} >/dev/null)

# yarn classic does not install peers; a real consumer has them.
echo "==> install candidate peers"
node "$ROOT/scripts/install-peers.mjs" "$FIXTURE"

echo "==> point the fixture entry at $PKG"
node "$ROOT/scripts/set-candidate.mjs" "$FIXTURE" "$PKG"

echo "==> peers"
node "$ROOT/scripts/check-peers.mjs" "fixtures/$FIXTURE"

echo "==> no Expo runtime"
node "$ROOT/scripts/check-no-expo.mjs" "fixtures/$FIXTURE"

bundle() {
  local script="$1" label="$2" log modules
  log="$(mktemp)"
  echo "==> $label"
  # The Android and iOS bundles share an output folder. Start each bundle
  # with none, so the module count below reads this bundle only.
  rm -rf "$DIR/dist" "$DIR/dist-web"
  if (cd "$DIR" && yarn "$script") >"$log" 2>&1; then
    # Expo prints "Bundled", the React Native CLI prints "Done writing", and
    # rootnative-web prints "Wrote". Expo also prints "(N modules)", but N
    # depends on the Metro cache, and a warm cache prints too low a number.
    # So drop it, and count the __d( calls (one for each module) in the files.
    grep -E "Bundled|Done writing bundle output|^Wrote " "$log" |
      while IFS= read -r line; do echo "${line% (* modules)}"; done || true
    modules="$(find "$DIR/dist" "$DIR/dist-web" -type f \
      \( -name '*.js' -o -name '*.bundle' -o -name '*.jsbundle' \) \
      -exec cat {} + 2>/dev/null | grep -o '__d(' | wc -l | tr -d ' ')" || true
    echo "$modules modules (__d( calls in the bundle)"
  else
    # Metro reports a failed resolution over many lines. An earlier version
    # piped this through grep and printed nothing at all when it failed.
    echo "--- $label FAILED ---"
    grep -vE "^warning|^\$ |^yarn run|^error Command failed" "$log" | tail -25
    rm -f "$log"
    return 1
  fi
  rm -f "$log"
}

has_script() {
  node -e 'process.exit(require(process.argv[1]).scripts?.[process.argv[2]] ? 0 : 1)' \
    "$DIR/package.json" "$1"
}

bundle bundle "bundle Android (src path)"
if has_script bundle:ios; then
  bundle bundle:ios "bundle iOS (src path)"
else
  echo "==> bundle iOS: n/a, the fixture has no iOS bundle script"
fi
if has_script bundle:web; then
  bundle bundle:web "bundle web (dist path)"
else
  echo "==> bundle web: n/a, the fixture has no web target"
fi

if [ "$STATUS" -ne 0 ]; then
  echo "==> tree assertions passed, but the declared range over-promises"
  exit 1
fi
echo "==> cell OK: $FIXTURE / $SPEC"
