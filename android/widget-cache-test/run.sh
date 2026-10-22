#!/usr/bin/env bash
#
# Compiles the real widget-cache sources against the minimal Android fakes in
# ./fakes and runs the harness suites on a plain JVM.
#
# Usage:
#   ./run.sh
#   WIDGETCACHE_SUITE=WidgetCacheBugConditionTest ./run.sh
#   ./run.sh -Dwidgetcache.sequences=10 -Dwidgetcache.seed=42
#   ./run.sh -Dwidgetcache.verboseLog=true
#
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MAIN_JAVA="$HERE/../app/src/main/java"
OUT="$HERE/out/classes"

rm -rf "$OUT"
mkdir -p "$OUT"

SOURCES="$(mktemp)"
trap 'rm -f "$SOURCES"' EXIT

# The sources under test are the widget-cache path only: the atomic store, the
# push handler that drives it, the provider that owns the key contract, and the
# photo filter matrices the provider applies.
#
# MainActivity, WidgetCachePlugin and WidgetRefreshWorker are deliberately NOT
# compiled here. They are glue with no cache logic (plugin registration, a
# WorkManager enqueue, a repaint), and each drags in a dependency this harness has
# no reason to fake: Capacitor's Plugin/PluginCall, androidx.work, and Firebase
# Messaging's token API. MainActivity used to be on this list, which is why the
# harness stopped compiling the moment it gained an `android.os.Bundle` import and
# a call into WidgetRefreshWorker.
{
  find "$HERE/fakes" -name '*.java'
  find "$HERE/src" -name '*.java'
  echo "$MAIN_JAVA/com/snapit/widget/WidgetCacheStore.java"
  echo "$MAIN_JAVA/com/snapit/widget/SnapMessagingService.java"
  echo "$MAIN_JAVA/com/snapit/widget/SnapWidgetProvider.java"
  echo "$MAIN_JAVA/com/snapit/widget/SnapFilters.java"
} >"$SOURCES"

javac -nowarn -d "$OUT" "@$SOURCES"

# Every suite runs by default; WIDGETCACHE_SUITE=<ClassName> runs just that one.
# All selected suites run even if an earlier one fails; the exit code is non-zero
# when any of them failed.
ALL_SUITES=(WidgetCacheAtomicityTest WidgetCacheBugConditionTest WidgetCachePreservationTest WidgetCacheWebpTest WidgetCacheWebpVerbatimTest WebpPayloadCheck WidgetCacheEventRoutingTest SnapFiltersTest)
if [ -n "${WIDGETCACHE_SUITE:-}" ]; then
  SUITES=("$WIDGETCACHE_SUITE")
else
  SUITES=("${ALL_SUITES[@]}")
fi
FAILED=()
for suite in "${SUITES[@]}"; do
  echo "=== $suite ==="
  if ! java -cp "$OUT" -Dwidgetcache.fixtures="$HERE/fixtures" ${JAVA_OPTS:-} "$@" "com.snapit.widget.$suite"; then
    FAILED+=("$suite")
  fi
done
if [ "${#FAILED[@]}" -gt 0 ]; then
  echo "FAILED suites: ${FAILED[*]}"
  exit 1
fi
