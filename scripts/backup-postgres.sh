#!/bin/sh
# =============================================================================
# CoreTask — nightly PostgreSQL backup
# =============================================================================
# Writes a compressed pg_dump of the production database to BACKUP_DIR and
# deletes dumps older than BACKUP_KEEP_DAYS. coretask-backup.timer runs it every
# night, and coretask-release.sh runs it before installing a release.
#
# The dump is then copied to object storage, under backups/postgres/ in the
# bucket the app keeps its files in (the app only ever lists workspaces/), and
# copies older than BACKUP_REMOTE_KEEP_DAYS are removed there. That copy is the
# one that survives losing the server. It needs nothing but the STORAGE_*
# values already in .env.production; set BACKUP_REMOTE=off to skip it.
#
# Restore into an empty database:
#   docker exec -i coretask-postgres sh -c \
#     'pg_restore -U "$POSTGRES_USER" -d "$POSTGRES_DB" --clean --if-exists' < <file>
# =============================================================================
set -eu
# A dump holds every password hash and token in the database.
umask 077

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

# ---------------------------------------------------------------------------
# Off-server copy
# ---------------------------------------------------------------------------
CORETASK_HOME=${CORETASK_HOME:-/opt/coretask}
ENV_FILE=$CORETASK_HOME/.env.production
MARKER=$CORETASK_HOME/state/backup-remote-failed
BACKUP_REMOTE=${BACKUP_REMOTE:-on}
BACKUP_REMOTE_KEEP_DAYS=${BACKUP_REMOTE_KEEP_DAYS:-30}
BACKUP_REMOTE_PREFIX=${BACKUP_REMOTE_PREFIX:-backups/postgres}

env_value() {
  { grep -E "^$1=" "$ENV_FILE" 2>/dev/null || true; } | tail -n 1 | cut -d= -f2-
}

if [ "$BACKUP_REMOTE" = "off" ] || [ ! -f "$ENV_FILE" ]; then
  exit 0
fi

endpoint=$(env_value STORAGE_ENDPOINT)
bucket=$(env_value STORAGE_BUCKET)
if [ -z "$endpoint" ] || [ -z "$bucket" ]; then
  exit 0
fi

# The AWS CLI in a container, as the bucket job in docker-compose.yml uses it:
# nothing to install on the server, and it speaks to R2 as it is.
s3() {
  docker run --rm \
    -e AWS_ACCESS_KEY_ID="$(env_value STORAGE_ACCESS_KEY)" \
    -e AWS_SECRET_ACCESS_KEY="$(env_value STORAGE_SECRET_KEY)" \
    -e AWS_DEFAULT_REGION="$(env_value STORAGE_REGION)" \
    -e AWS_ENDPOINT_URL="$endpoint" \
    -v "$BACKUP_DIR:/backups:ro" \
    amazon/aws-cli:2.38.1 "$@"
}

# The local dump exists either way, so a failed copy is reported (the watchdog
# reads the marker) rather than failing the backup or the release behind it.
if s3 s3 cp --only-show-errors "/backups/$(basename "$file")" "s3://$bucket/$BACKUP_REMOTE_PREFIX/$(basename "$file")"; then
  rm -f "$MARKER"
  echo "$(date -u +%FT%TZ) copied to s3://$bucket/$BACKUP_REMOTE_PREFIX/$(basename "$file")"
else
  mkdir -p "$(dirname "$MARKER")" && date -u +%FT%TZ >"$MARKER"
  echo "$(date -u +%FT%TZ) ERROR: could not copy $file off the server" >&2
  exit 0
fi

# Names carry their own date (coretask-YYYYMMDDTHHMMSSZ.dump), so age is read
# from the name and needs no clock arithmetic on the listing.
cutoff=$(date -u -d "-$BACKUP_REMOTE_KEEP_DAYS days" +%Y%m%d)
s3 s3 ls "s3://$bucket/$BACKUP_REMOTE_PREFIX/" | awk '{print $4}' | while read -r name; do
  stamp=$(printf '%s' "$name" | sed -n 's/^coretask-\([0-9]\{8\}\)T.*\.dump$/\1/p')
  if [ -n "$stamp" ] && [ "$stamp" -lt "$cutoff" ]; then
    s3 s3 rm --only-show-errors "s3://$bucket/$BACKUP_REMOTE_PREFIX/$name" || true
  fi
done
