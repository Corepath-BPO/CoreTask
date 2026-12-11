#!/bin/sh
# =============================================================================
# CoreTask — nightly PostgreSQL backup
# =============================================================================
# Writes a compressed pg_dump of the production database to BACKUP_DIR and
# deletes dumps older than BACKUP_KEEP_DAYS. coretask-backup.timer runs it every
# night, and coretask-release.sh runs it before installing a release.
#
# These dumps sit on the same disk as the database, so they cover a bad
# migration or a mistaken delete, not the loss of the server. Keep the
# provider's own server backups switched on for that.
#
# Restore into an empty database:
#   docker exec -i coretask-postgres sh -c \
#     'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' < <file>
# =============================================================================
set -eu

BACKUP_DIR=${BACKUP_DIR:-/var/backups/coretask}
BACKUP_KEEP_DAYS=${BACKUP_KEEP_DAYS:-14}

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

file="$BACKUP_DIR/coretask-$(date -u +%Y%m%dT%H%M%SZ).dump"

# Custom format: already compressed, and pg_restore can pick tables out of it.
# Written under a temporary name so a dump cut short is never mistaken for one.
docker exec coretask-postgres sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$file.partial"
mv "$file.partial" "$file"

find "$BACKUP_DIR" -name 'coretask-*.dump' -mtime +"$BACKUP_KEEP_DAYS" -delete
find "$BACKUP_DIR" -name '*.partial' -mtime +1 -delete

echo "$(date -u +%FT%TZ) wrote $file ($(du -h "$file" | cut -f1))"
