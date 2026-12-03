#!/bin/sh
# Back up the production MySQL database from the Compose "mysql" service, and the encrypted
# photo blobs of the "api-blobs" volume next to it.
# Run on the server from anywhere inside the repository: `pnpm db:backup` or `sh scripts/db-backup.sh`.
# The dump contains v2 plaintext data: it is written owner-only under .local/db-backups/,
# which is excluded from Git and Docker builds. Dumps older than 30 days are deleted.
set -eu

cd "$(dirname "$0")/.."

fail() { echo "db-backup: $*" >&2; exit 1; }

# Without .env, Compose falls back to the development defaults and would dump the wrong database.
[ -f .env ] || fail ".env not found in $(pwd). Run this on the server repository."
docker compose ps --status running --services 2>/dev/null | grep -qx mysql || fail "mysql service is not running."

umask 077
dir=.local/db-backups
mkdir -p "$dir"
file="$dir/thread-$(date +%Y%m%d-%H%M%S).sql"
tmp="$file.partial"
trap 'rm -f "$tmp"' EXIT INT TERM

echo "db-backup: dumping to $file"
docker compose exec -T mysql sh -c \
  'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" exec mysqldump --single-transaction --routines --triggers --hex-blob -uroot "$MYSQL_DATABASE"' \
  > "$tmp" || fail "mysqldump failed."

# mysqldump writes this footer only when the dump finished.
tail -n 1 "$tmp" | grep -q "^-- Dump completed" || fail "dump is incomplete."
mv "$tmp" "$file"
trap - EXIT INT TERM

echo "db-backup: done ($(du -h "$file" | cut -f1)) $file"
echo "db-backup: tables: $(grep -c '^CREATE TABLE' "$file")"

# Encrypted task photos (#114) live on the api-blobs volume, outside MySQL. They are ciphertext
# (keys stay in the encrypted task records), archived as they are next to the dump. Before the
# first deploy with photos the volume does not exist yet and is skipped.
blobs_volume=thread_api-blobs
if docker volume inspect "$blobs_volume" >/dev/null 2>&1; then
  blobs="$dir/thread-blobs-$(basename "$file" .sql | sed 's/^thread-//').tar.gz"
  btmp="$blobs.partial"
  trap 'rm -f "$btmp"' EXIT INT TERM
  echo "db-backup: archiving photo blobs to $blobs"
  docker run --rm -v "$blobs_volume:/src:ro" alpine:3.20 tar czf - -C /src . > "$btmp" || fail "photo blob archive failed."
  gzip -t "$btmp" || fail "photo blob archive is damaged."
  mv "$btmp" "$blobs"
  trap - EXIT INT TERM
  echo "db-backup: photo blobs done ($(du -h "$blobs" | cut -f1)) $blobs"
else
  echo "db-backup: no $blobs_volume volume yet, photo blobs skipped"
fi

# The privacy policy promises backups are kept for 30 days. Only this folder's dumps are
# removed; copies moved elsewhere must be cleaned up by hand.
find "$dir" -maxdepth 1 -type f \( -name 'thread-*.sql' -o -name 'thread-blobs-*.tar.gz' \) -mtime +29 -print | while read -r old; do
  rm -f "$old" && echo "db-backup: removed backup older than 30 days: $old"
done
