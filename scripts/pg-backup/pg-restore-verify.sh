#!/usr/bin/env bash
set -euo pipefail
# Restore one pg_dump archive into a fresh database and prove it matches the
# producer's manifest (issue #3023, slice S3).
#
# Usage:
#   pg-restore-verify.sh --dump P --sha256 P --manifest P
#                        [--target-db NAME] [--require-rows] [--summary P]
#
# Connection: libpq environment only (PGHOST, PGPORT, PGUSER, PGPASSWORD). The
# maintenance database is postgres. The script never reads, prints or passes
# the password; libpq takes it from the environment.
#
# Order of work, each step gated on the previous one:
#   1. The .sha256 sidecar must be exactly 64 lowercase hex characters (plus
#      an optional LF) and equal the dump's SHA-256.               exit 3
#   2. Every manifest line must match the allowlist shared with
#      pg-r2-backup.sh, and the locale and encoding fields must be
#      usable in CREATE DATABASE.                                   exit 4
#   3. CREATE DATABASE <target> TEMPLATE template0 with the manifest's
#      encoding, locale provider and locales.                       exit 5
#   4. pg_restore --exit-on-error --no-owner --no-acl
#      --no-subscriptions --no-publications into <target>.          exit 5
#   5. Recompute the manifest on the restored copy with manifest.sql
#      in a REPEATABLE READ READ ONLY transaction.                  exit 6
#   6. Compare every table and sequence line exactly (the meta line
#      is excluded, since the server version may differ).           exit 6
#   7. With --require-rows, refuse an empty result.                 exit 7
#   8. Print PASS tables=N rows=M.                                  exit 0
# Usage errors exit 2.
#
# Output is value-free: table and sequence names, row counts, exit codes and
# line counts. Checksums are never printed. pg_restore and psql stderr can
# quote row values (a failing constraint prints the key), so it is counted,
# not shown, unless PG_RESTORE_VERIFY_SHOW_ERRORS=1 is set for a local
# investigation. The drill never sets it.
#
# The script never drops a database: a target that already exists fails at
# CREATE DATABASE. bash 3.2-safe, because the pre-push gate runs its tests with
# macOS /bin/bash.

umask 077
export LC_ALL=C

usage() {
  printf 'usage: pg-restore-verify.sh --dump P --sha256 P --manifest P [--target-db NAME] [--require-rows] [--summary P]\n' >&2
}
usage_error() {
  printf '[pg-restore-verify] usage: %s\n' "$1" >&2
  usage
  exit 2
}

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

dump='' sha_path='' manifest='' target_db='restore_verify' require_rows=0 summary_path=''
while [ $# -gt 0 ]; do
  case "$1" in
    --dump | --sha256 | --manifest | --target-db | --summary)
      [ $# -ge 2 ] || usage_error "$1 needs a value"
      case "$1" in
        --dump) dump="$2" ;;
        --sha256) sha_path="$2" ;;
        --manifest) manifest="$2" ;;
        --target-db) target_db="$2" ;;
        --summary) summary_path="$2" ;;
      esac
      shift 2
      ;;
    --require-rows)
      require_rows=1
      shift
      ;;
    *) usage_error 'unknown argument' ;;
  esac
done

[ -n "$dump" ] || usage_error '--dump is required'
[ -n "$sha_path" ] || usage_error '--sha256 is required'
[ -n "$manifest" ] || usage_error '--manifest is required'
target_re='^[a-z][a-z0-9_]{0,62}$'
[[ $target_db =~ $target_re ]] || usage_error '--target-db must match ^[a-z][a-z0-9_]{0,62}$'
for f in "$dump" "$sha_path" "$manifest"; do
  [ -f "$f" ] && [ -r "$f" ] || usage_error 'an input file is missing or unreadable'
done
manifest_sql="${PG_BACKUP_MANIFEST_SQL:-$script_dir/manifest.sql}"
[ -f "$manifest_sql" ] && [ -r "$manifest_sql" ] || usage_error 'manifest.sql is missing or unreadable'
# A relative path that starts with '-' would read as an option to pg_restore.
case "$dump" in -*) dump="./$dump" ;; esac

work="$(mktemp -d "${TMPDIR:-/tmp}/pg-restore-verify.XXXXXX")"
trap 'rm -rf -- "$work"' EXIT
trap 'exit 130' INT TERM

src_tables='' src_rows=''

# Writes the value-free summary (when asked for) and exits.
finish() {
  local code="$1" result="$2"
  if [ -n "$summary_path" ]; then
    if ! printf 'tables=%s\nrows=%s\nresult=%s\n' "$src_tables" "$src_rows" "$result" >"$summary_path"; then
      printf '[pg-restore-verify] WARN: could not write the summary file\n' >&2
    fi
  fi
  exit "$code"
}
fail() {
  printf '[pg-restore-verify] FAIL %s\n' "$3" >&2
  finish "$1" "$2"
}
# Prints a captured stderr file only on explicit request.
show_errors() {
  if [ "${PG_RESTORE_VERIFY_SHOW_ERRORS:-0}" = 1 ]; then
    cat -- "$1" >&2
  fi
}
line_count() {
  wc -l <"$1" | tr -d ' '
}

# --- 1. SHA-256 sidecar ------------------------------------------------------
sha_bytes="$(wc -c <"$sha_path" | tr -d ' ')"
sidecar="$(cat -- "$sha_path")"
hex_re='^[0-9a-f]{64}$'
if { [ "$sha_bytes" != 64 ] && [ "$sha_bytes" != 65 ]; } || ! [[ $sidecar =~ $hex_re ]]; then
  fail 3 SHA256_MISMATCH 'sha256: the sidecar is not 64 lowercase hex characters'
fi
if command -v sha256sum >/dev/null 2>&1; then
  sha_cmd=(sha256sum)
elif command -v shasum >/dev/null 2>&1; then
  sha_cmd=(shasum -a 256)
else
  fail 3 SHA256_MISMATCH 'sha256: neither sha256sum nor shasum is installed'
fi
if ! actual_line="$("${sha_cmd[@]}" <"$dump")"; then
  fail 3 SHA256_MISMATCH 'sha256: could not hash the dump'
fi
actual="${actual_line%% *}"
if [ "$actual" != "$sidecar" ]; then
  fail 3 SHA256_MISMATCH 'sha256: the dump does not match its sidecar'
fi
printf '[pg-restore-verify] sha256 ok\n'

# --- 2. Manifest allowlist ---------------------------------------------------
# The same allowlist as pg-r2-backup.sh, with S = a JSON string. Groups are
# added only to read fields back; the accepted language is unchanged.
S='("([^"\\]|\\.)*")'
re_meta='^\{"kind":"meta","format":"pg-backup-manifest/v1","server_version_num":[0-9]+,"encoding":"([A-Z0-9_]+)","locale_provider":"([bci])","datcollate":"([A-Za-z0-9._@-]*)","datctype":"([A-Za-z0-9._@-]*)","datlocale":(null|"([A-Za-z0-9._@-]*)")\},?$'
re_table='^\{"kind":"table","schema":'"$S"',"table":'"$S"',"rows":([0-9]+),"sum":"(-?[0-9]+)","xor":"(-?[0-9]+)"\},?$'
re_seq='^\{"kind":"sequence","schema":'"$S"',"sequence":'"$S"',"owned_by_table":(null|'"$S"'),"owned_by_column":(null|'"$S"'),"covers_max":(true|false|null)\},?$'

# check_manifest FILE OUT
# Validates FILE and writes one tab-separated line per table or sequence to
# OUT. Sets m_tables, m_rows and the meta fields. Prints only line numbers on
# failure and returns 1.
check_manifest() {
  local file="$1" out="$2" line n=0 i last
  local lines=()
  while IFS= read -r line || [ -n "$line" ]; do
    lines[n]="$line"
    n=$((n + 1))
  done <"$file"
  m_tables=0 m_rows=0
  if [ "$n" -lt 3 ] || [ "${lines[0]}" != '[' ] || [ "${lines[n - 1]}" != ']' ]; then
    printf '[pg-restore-verify] manifest: the first line must be [ and the last ]\n' >&2
    return 1
  fi
  if ! [[ ${lines[1]} =~ $re_meta ]]; then
    printf '[pg-restore-verify] manifest: line 2 is not an allowed meta object\n' >&2
    return 1
  fi
  m_encoding="${BASH_REMATCH[1]}"
  m_provider="${BASH_REMATCH[2]}"
  m_collate="${BASH_REMATCH[3]}"
  m_ctype="${BASH_REMATCH[4]}"
  m_has_locale=0 m_locale=''
  if [ "${BASH_REMATCH[5]}" != null ]; then
    m_has_locale=1
    m_locale="${BASH_REMATCH[6]}"
  fi
  : >"$out"
  last=$((n - 2))
  i=1
  while [ "$i" -le "$last" ]; do
    line="${lines[i]}"
    # Every object line except the last ends with a comma.
    case "$line" in
      *,) [ "$i" -lt "$last" ] || { printf '[pg-restore-verify] manifest: line %s has a trailing comma\n' "$((i + 1))" >&2; return 1; } ;;
      *) [ "$i" -eq "$last" ] || { printf '[pg-restore-verify] manifest: line %s lacks its comma\n' "$((i + 1))" >&2; return 1; } ;;
    esac
    if [ "$i" -gt 1 ]; then
      if [[ $line =~ $re_table ]]; then
        # A count needs at most 19 digits (bigint); 18 keeps the running total
        # inside shell arithmetic. 10# stops a leading zero reading as octal.
        if [ "${#BASH_REMATCH[5]}" -gt 18 ]; then
          printf '[pg-restore-verify] manifest: line %s has an impossible row count\n' "$((i + 1))" >&2
          return 1
        fi
        printf 'T\t%s\t%s\t%s\t%s\t%s\n' "${BASH_REMATCH[1]}" "${BASH_REMATCH[3]}" \
          "${BASH_REMATCH[5]}" "${BASH_REMATCH[6]}" "${BASH_REMATCH[7]}" >>"$out"
        m_tables=$((m_tables + 1))
        m_rows=$((m_rows + 10#${BASH_REMATCH[5]}))
      elif [[ $line =~ $re_seq ]]; then
        # Groups: 1 schema, 3 sequence, 5 owned_by_table, 8 owned_by_column,
        # 11 covers_max (each S adds two groups of its own).
        printf 'S\t%s\t%s\t%s\t%s\t%s\n' "${BASH_REMATCH[1]}" "${BASH_REMATCH[3]}" \
          "${BASH_REMATCH[5]}" "${BASH_REMATCH[8]}" "${BASH_REMATCH[11]}" >>"$out"
      else
        printf '[pg-restore-verify] manifest: line %s is not an allowed table or sequence object\n' "$((i + 1))" >&2
        return 1
      fi
    fi
    i=$((i + 1))
  done
  if [ -n "$(cut -f1-3 "$out" | sort | uniq -d)" ]; then
    printf '[pg-restore-verify] manifest: a table or sequence appears twice\n' >&2
    return 1
  fi
  return 0
}

if ! check_manifest "$manifest" "$work/source.tsv"; then
  fail 4 MANIFEST_INVALID 'manifest: not within the allowlist'
fi
src_tables="$m_tables" src_rows="$m_rows"
# The allowlist already excludes quotes and spaces from these fields; the
# checks below make sure CREATE DATABASE gets a coherent set.
if [ -z "$m_collate" ] || [ -z "$m_ctype" ]; then
  fail 4 MANIFEST_INVALID 'manifest: datcollate and datctype must not be empty'
fi
case "$m_provider" in
  c)
    [ "$m_has_locale" = 0 ] || fail 4 MANIFEST_INVALID 'manifest: a libc database has no datlocale'
    provider_sql='LOCALE_PROVIDER libc'
    ;;
  i)
    [ -n "$m_locale" ] || fail 4 MANIFEST_INVALID 'manifest: an ICU database needs datlocale'
    provider_sql="LOCALE_PROVIDER icu ICU_LOCALE '$m_locale'"
    ;;
  b)
    [ -n "$m_locale" ] || fail 4 MANIFEST_INVALID 'manifest: a builtin-provider database needs datlocale'
    provider_sql="LOCALE_PROVIDER builtin BUILTIN_LOCALE '$m_locale'"
    ;;
esac
printf '[pg-restore-verify] manifest ok tables=%s rows=%s\n' "$src_tables" "$src_rows"

# --- 3. Fresh target database ------------------------------------------------
create_sql="CREATE DATABASE \"$target_db\" TEMPLATE template0 ENCODING '$m_encoding' $provider_sql LC_COLLATE '$m_collate' LC_CTYPE '$m_ctype'"
set +e
psql -X -q -A -t -v ON_ERROR_STOP=1 --no-password --dbname=postgres \
  -c "$create_sql" >"$work/create.err" 2>&1
rc=$?
set -e
if [ "$rc" -ne 0 ]; then
  show_errors "$work/create.err"
  fail 5 RESTORE_FAILED "create database exit=$rc error_lines=$(line_count "$work/create.err")"
fi

# --- 4. Restore --------------------------------------------------------------
set +e
pg_restore --exit-on-error --no-owner --no-acl --no-subscriptions --no-publications \
  --no-password --dbname="$target_db" "$dump" >"$work/restore.err" 2>&1
rc=$?
set -e
if [ "$rc" -ne 0 ]; then
  show_errors "$work/restore.err"
  fail 5 RESTORE_FAILED "pg_restore exit=$rc error_lines=$(line_count "$work/restore.err")"
fi
printf '[pg-restore-verify] pg_restore ok\n'

# --- 5. Recompute ------------------------------------------------------------
set +e
psql -X -q -A -t -v ON_ERROR_STOP=1 --no-password --dbname="$target_db" \
  -c 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' \
  -f "$manifest_sql" \
  -c 'COMMIT' >"$work/restored.json" 2>"$work/recompute.err"
rc=$?
set -e
if [ "$rc" -ne 0 ]; then
  show_errors "$work/recompute.err"
  fail 6 MANIFEST_MISMATCH "manifest recompute exit=$rc error_lines=$(line_count "$work/recompute.err")"
fi
if ! check_manifest "$work/restored.json" "$work/restored.tsv"; then
  fail 6 MANIFEST_MISMATCH 'the recomputed manifest is not within the allowlist'
fi

# --- 6. Compare --------------------------------------------------------------
# Fields are compared as strings: awk would compare numeric-looking strings as
# doubles and could call two different 64-bit checksums equal. The source file
# is recognised by name, not by FNR == NR: a source with no table or sequence
# is an empty file, and FNR == NR would then also hold for every restored line.
set +e
awk -F '\t' '
  function unq(s) { return substr(s, 2, length(s) - 2) }
  function label(kind, schema, name) {
    return (kind == "S" ? "sequence " : "") unq(schema) "." unq(name)
  }
  FILENAME == ARGV[1] { key = $1 FS $2 FS $3; src[key] = $0; order[++n] = key; next }
  { key = $1 FS $2 FS $3; dst[key] = $0; dorder[++m] = key }
  END {
    bad = 0
    for (i = 1; i <= n; i++) {
      key = order[i]
      split(src[key], a, FS)
      name = label(a[1], a[2], a[3])
      if (!(key in dst)) {
        if (a[1] == "T") print "MISSING " name " rows source=" a[4] " restored=-"
        else print "MISSING " name
        bad = 1
        continue
      }
      split(dst[key], b, FS)
      if (a[1] == "T") {
        if (("x" a[4]) != ("x" b[4])) {
          print "MISMATCH " name " rows source=" a[4] " restored=" b[4]
          bad = 1
        } else if (("x" a[5]) != ("x" b[5]) || ("x" a[6]) != ("x" b[6])) {
          print "MISMATCH " name " checksum"
          bad = 1
        }
      } else {
        if (("x" a[4]) != ("x" b[4]) || ("x" a[5]) != ("x" b[5])) {
          print "MISMATCH " name " owned_by"
          bad = 1
        }
        if (("x" a[6]) != ("x" b[6])) {
          print "MISMATCH " name " covers_max source=" a[6] " restored=" b[6]
          bad = 1
        }
      }
    }
    for (j = 1; j <= m; j++) {
      key = dorder[j]
      if (key in src) continue
      split(dst[key], b, FS)
      name = label(b[1], b[2], b[3])
      if (b[1] == "T") print "EXTRA " name " rows source=- restored=" b[4]
      else print "EXTRA " name
      bad = 1
    }
    exit bad
  }
' "$work/source.tsv" "$work/restored.tsv"
rc=$?
set -e
if [ "$rc" -ne 0 ]; then
  fail 6 MANIFEST_MISMATCH 'the restored copy does not match the manifest'
fi

# --- 7. Non-empty ------------------------------------------------------------
if [ "$require_rows" = 1 ] && { [ "$src_tables" -eq 0 ] || [ "$src_rows" -eq 0 ]; }; then
  fail 7 NO_ROWS "require-rows: tables=$src_tables rows=$src_rows"
fi

# --- 8. PASS -----------------------------------------------------------------
printf 'PASS tables=%s rows=%s\n' "$src_tables" "$src_rows"
finish 0 PASS
