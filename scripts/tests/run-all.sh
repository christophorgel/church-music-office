#!/usr/bin/env bash
# scripts/tests/run-all.sh — runs every test in scripts/tests/ (test-*.php with PHP, test-*.mjs with
# Node) and ends with exit code 1 when one of them is red. The nightly deploy (scripts/deploy-live.sh)
# calls it between the PHP syntax check and the migrations and rolls back when it fails.
#
#   scripts/tests/run-all.sh [--with-db] [--quiet]
#
#   --with-db   also run the tests that need the database of the instance (its .env). Without the
#               flag they are listed as "skip … (needs database)". A test needs the database when
#               its file calls getDB() or appStartUserSession(), or says `needs-database` in a
#               comment (for a test whose database use is inside a library it loads).
#   --quiet     print only the red tests and the summary.
#   PHP=…       the PHP binary (default: `php` from the PATH; on the server /opt/plesk/php/8.3/bin/php).
#               It is also put in front of the PATH as `php`, for the tests that start PHP themselves.
#
# A test is red when its process ends with a code other than 0 OR its output reports a failure
# (a line with FAIL, FAILED or FAILURES, or "FAIL: <n>" with n > 0). Both are checked because a
# test that prints its failures but exits 0 would otherwise pass unnoticed.
#
# Output: one line per test — ok / FAIL / skip, the test file, and the last line the test printed
# (its own summary). For a red test the lines that name the failures follow, indented.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.." || exit 1

PHP="${PHP:-php}"
WITH_DB=0
QUIET=0
for arg in "$@"; do
    case "$arg" in
        --with-db) WITH_DB=1 ;;
        --quiet)   QUIET=1 ;;
        -h|--help) sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) echo "run-all.sh: unknown option $arg" >&2; exit 2 ;;
    esac
done

PHP_BIN="$(command -v "$PHP" 2>/dev/null || true)"
if [ -z "$PHP_BIN" ]; then echo "run-all.sh: PHP not found ($PHP). Pass PHP=/path/to/php." >&2; exit 2; fi
if ! command -v node >/dev/null 2>&1; then echo "run-all.sh: node not found in PATH." >&2; exit 2; fi

# Tests that start PHP themselves call plain `php` (test-help-coverage.mjs, test-ws-token.mjs,
# test-rituals.php …): give them the chosen binary under that name.
if [ "$PHP" != "php" ]; then
    SHIM="$(mktemp -d)"
    trap 'rm -rf "$SHIM"' EXIT
    ln -s "$PHP_BIN" "$SHIM/php"
    export PATH="$SHIM:$PATH"
fi

needs_db() { grep -qE 'getDB\(|appStartUserSession\(|needs-database' "$1"; }
reports_failure() { printf '%s\n' "$1" | grep -qE '(^|[^[:alnum:]_])FAIL(ED|URES)?([^[:alnum:]_:]|$)|FAIL: *[1-9]'; }

ok=0; failed=0; skipped=0
red_names=()

for file in $(ls scripts/tests/test-*.php scripts/tests/test-*.mjs | sort); do
    name="${file#scripts/tests/}"
    if [ "$WITH_DB" = 0 ] && needs_db "$file"; then
        skipped=$((skipped + 1))
        [ "$QUIET" = 1 ] || printf 'skip %-42s skipped (needs database)\n' "$name"
        continue
    fi
    case "$file" in
        *.php) out="$("$PHP_BIN" "$file" 2>&1 </dev/null)"; rc=$? ;;
        *)     out="$(node "$file" 2>&1 </dev/null)"; rc=$? ;;
    esac
    last="$(printf '%s\n' "$out" | grep -v '^[[:space:]]*$' | tail -n 1 | cut -c1-120)"
    if [ "$rc" -ne 0 ] || reports_failure "$out"; then
        failed=$((failed + 1))
        red_names+=("$name")
        printf 'FAIL %-42s %s (exit %s)\n' "$name" "$last" "$rc"
        printf '%s\n' "$out" | grep -E 'FAIL|✗|rror|thrown' | grep -v 'FAIL: 0' | head -n 15 | sed 's/^/        /'
    else
        ok=$((ok + 1))
        [ "$QUIET" = 1 ] || printf 'ok   %-42s %s\n' "$name" "$last"
    fi
done

echo
echo "$ok ok, $failed failed, $skipped skipped$( [ "$WITH_DB" = 1 ] || [ "$skipped" = 0 ] || printf ' (run with --with-db where the .env is)' )"
if [ "$failed" -gt 0 ]; then
    echo "red: ${red_names[*]}"
    exit 1
fi
exit 0
