#!/usr/bin/env bash
# =============================================================================
# CoreTask — release manager (runs on the server)
# =============================================================================
#   coretask-release.sh check            install the newest release, if there is one
#   coretask-release.sh deploy <version> install that version
#   coretask-release.sh rollback         go back to the version before this one
#   coretask-release.sh status           what is running, what failed
#
# A systemd timer runs `check` every two minutes. It asks the registry for
# `coretask-deploy:latest`, reads the version on its label, and installs it
# when it is neither the running version nor one that already failed here.
#
# Installing a version: take its compose files out of the bundle image, pull
# its images, dump the database, apply migrations, start the stack and wait for
# every container to report healthy. If any step fails, the previous version's
# files and images are put back and started, and the failed version is written
# down so the timer does not try it again. Publish a new release to move on.
#
# What a rollback does not undo is a migration that already ran: the previous
# version starts against the newer schema. Migrations therefore have to be ones
# the previous release can run on. The dump taken before the migration is kept
# for the case where that was not true.
#
# See docs/architecture/production.md.
# =============================================================================
set -Eeuo pipefail

main() {
  HOME_DIR=${CORETASK_HOME:-/opt/coretask}
  APP_DIR=$HOME_DIR/app
  STATE_DIR=$HOME_DIR/state
  ENV_FILE=$HOME_DIR/.env.production
  DOCKER=${DOCKER:-docker}
  WAIT_TIMEOUT=${CORETASK_WAIT_TIMEOUT:-240}

  mkdir -p "$STATE_DIR"

  if [ ! -f "$ENV_FILE" ]; then
    die "Missing $ENV_FILE — copy .env.production.example there and fill it in."
  fi

  REGISTRY=$(env_value IMAGE_REGISTRY)
  [ -n "$REGISTRY" ] || die "IMAGE_REGISTRY is not set in $ENV_FILE."

  local command=${1:-status}
  case "$command" in
    status) status ;;
    check) with_lock check ;;
    deploy)
      [ -n "${2:-}" ] || die "Usage: coretask-release.sh deploy <version>"
      with_lock deploy "$2"
      ;;
    rollback) with_lock rollback ;;
    *) die "Unknown command: $command" ;;
  esac
}

log() { echo "$(date -u +%FT%TZ) $*"; }
die() {
  log "ERROR: $*" >&2
  exit 1
}

# Tells a person. Never fatal: a release must not fail because mail did.
# The installed copy first: after a rollback, $APP_DIR may hold a release from
# before the alert script existed.
alert() {
  local ops=${CORETASK_OPS:-/usr/local/bin/coretask-ops}
  [ -x "$ops" ] || ops="$APP_DIR/scripts/coretask-ops.py"
  python3 "$ops" notify "$1" "$2" >/dev/null 2>&1 ||
    log "Could not send the alert: $1"
}

env_value() {
  # Last assignment wins, as it does for Compose. No quotes are expected.
  { grep -E "^$1=" "$ENV_FILE" || true; } | tail -n 1 | cut -d= -f2-
}

current_version() { cat "$STATE_DIR/current" 2>/dev/null || true; }
previous_version() { cat "$STATE_DIR/previous" 2>/dev/null || true; }
has_failed() { grep -qxF "$1" "$STATE_DIR/failed" 2>/dev/null; }

# One release operation at a time: a timer tick must not start while a deploy
# someone ran by hand is half way through.
with_lock() {
  exec 9>"$STATE_DIR/lock"
  if ! flock -n 9; then
    log "Another release operation is running; leaving it to finish."
    exit 0
  fi
  "$@"
}

compose() {
  local version=$1
  shift
  IMAGE_TAG=$version CORETASK_ENV_FILE=$ENV_FILE "$DOCKER" compose \
    --project-directory "$APP_DIR" --env-file "$ENV_FILE" \
    -f "$APP_DIR/docker-compose.yml" \
    -f "$APP_DIR/docker-compose.prod.yml" \
    -f "$APP_DIR/docker-compose.deploy.yml" "$@"
}

# Replaces $APP_DIR with the files of one release. The directory keeps its
# path, so the bind mounts in the compose files do not change between releases
# and PostgreSQL is not recreated by one.
install_bundle() {
  local version=$1 image container staging
  image="$REGISTRY/coretask-deploy:$version"
  staging="$HOME_DIR/app.incoming"

  # Every step is checked by hand: callers test this function's result, and
  # bash turns `set -e` off inside a function called that way. Without the
  # checks, a release that cannot be pulled went on to move the running
  # release's files away.
  "$DOCKER" pull --quiet "$image" >/dev/null || return 1
  rm -rf "$staging"
  container=$("$DOCKER" create "$image") || return 1
  "$DOCKER" cp "$container:/bundle" "$staging" >/dev/null || {
    "$DOCKER" rm "$container" >/dev/null 2>&1
    return 1
  }
  "$DOCKER" rm "$container" >/dev/null || true
  [ -f "$staging/docker-compose.deploy.yml" ] || return 1

  rm -rf "$HOME_DIR/app.outgoing"
  if [ -d "$APP_DIR" ]; then mv "$APP_DIR" "$HOME_DIR/app.outgoing" || return 1; fi
  mv "$staging" "$APP_DIR" || {
    # Put the running release's files back rather than leave nothing.
    [ -d "$HOME_DIR/app.outgoing" ] && mv "$HOME_DIR/app.outgoing" "$APP_DIR"
    return 1
  }
  rm -rf "$HOME_DIR/app.outgoing"
  chmod +x "$APP_DIR"/scripts/*
}

latest_version() {
  local image="$REGISTRY/coretask-deploy:latest"
  "$DOCKER" pull --quiet "$image" >/dev/null
  "$DOCKER" image inspect \
    --format '{{ index .Config.Labels "org.opencontainers.image.version" }}' "$image"
}

database_is_running() {
  [ "$("$DOCKER" inspect --format '{{.State.Running}}' coretask-postgres 2>/dev/null || true)" = "true" ]
}

# Brings one version up and proves it serves. Returns non-zero on any failure;
# deciding what to do about that is the caller's job.
start_version() {
  local version=$1 migrate=$2

  install_bundle "$version" || return 1
  compose "$version" pull --quiet || return 1
  compose "$version" up -d --wait --wait-timeout 120 coretask-postgres coretask-redis || return 1

  if [ "$migrate" = "migrate" ]; then
    compose "$version" run --rm --no-deps coretask-api \
      ./node_modules/.bin/prisma migrate deploy || return 1
  fi

  compose "$version" up -d --no-build --remove-orphans --wait --wait-timeout "$WAIT_TIMEOUT" || return 1

  # Healthy containers are not quite the same as a stack that answers: ask the
  # API from the ingress, across the network a visitor's request would cross.
  "$DOCKER" exec coretask-ingress \
    wget -q -T 10 -O /dev/null http://coretask-api:3000/api/v1/health || return 1
}

deploy() {
  local version=$1 previous
  previous=$(current_version)

  log "Installing $version (running: ${previous:-nothing})"

  if database_is_running; then
    BACKUP_DIR=$HOME_DIR/backups/pre-release BACKUP_KEEP_DAYS=30 \
      "$APP_DIR/scripts/backup-postgres.sh" || {
      alert "Release $version was not installed" \
        "The database could not be backed up first, so $version was left alone. ${previous:-Nothing} is still running."
      die "Could not back up the database; $version was not installed."
    }
  fi

  if start_version "$version" migrate; then
    echo "$version" >"$STATE_DIR/current"
    if [ -n "$previous" ] && [ "$previous" != "$version" ]; then
      echo "$previous" >"$STATE_DIR/previous"
    fi
    log "Running $version"
    # The timers run installed copies of the scripts and units; bring them to
    # this release's. Skipped where there is no systemd to install into.
    if [ -z "${CORETASK_SKIP_REFRESH:-}" ]; then
      "$APP_DIR/scripts/server-install.sh" --refresh >/dev/null 2>&1 ||
        log "Could not refresh the installed scripts; run scripts/server-install.sh by hand."
    fi
    "$DOCKER" image prune --force --filter "until=168h" >/dev/null 2>&1 || true
    return 0
  fi

  log "ERROR: $version failed to start"
  echo "$version" >>"$STATE_DIR/failed"
  compose "$version" logs --no-color --tail 80 >"$STATE_DIR/failed-$version.log" 2>&1 || true

  if [ -z "$previous" ]; then
    alert "Release $version failed" \
      "$version failed to start and there is no earlier version to return to. Nothing is running. Logs on the server: $STATE_DIR/failed-$version.log"
    die "$version failed and there is no earlier version to return to. Logs: $STATE_DIR/failed-$version.log"
  fi

  log "Rolling back to $previous"
  if start_version "$previous" no-migrate; then
    log "Rolled back: running $previous. $version will not be retried. Logs: $STATE_DIR/failed-$version.log"
    alert "Release $version failed; rolled back to $previous" \
      "$version failed to start. $previous is running again and $version will not be retried: publish a fixed release to move on. Logs on the server: $STATE_DIR/failed-$version.log"
  else
    alert "Release $version failed and the rollback failed" \
      "$version failed to start, and going back to $previous failed as well. The site is probably down and needs a person. Logs on the server: $STATE_DIR/failed-$version.log"
    die "Rollback to $previous failed as well. The stack needs a person."
  fi
  exit 1
}

check() {
  local latest current
  latest=$(latest_version) || die "Could not read the latest release from $REGISTRY."
  [ -n "$latest" ] || die "coretask-deploy:latest carries no version label."
  current=$(current_version)

  if [ "$latest" = "$current" ]; then return 0; fi
  if has_failed "$latest"; then return 0; fi

  deploy "$latest"
}

rollback() {
  local current previous
  current=$(current_version)
  previous=$(previous_version)
  [ -n "$previous" ] || die "There is no earlier version recorded."

  log "Rolling back from ${current:-nothing} to $previous"
  # Written down first, so the timer does not put it straight back.
  if [ -n "$current" ]; then echo "$current" >>"$STATE_DIR/failed"; fi

  start_version "$previous" no-migrate || die "Rollback to $previous failed."
  echo "$previous" >"$STATE_DIR/current"
  rm -f "$STATE_DIR/previous"
  log "Running $previous"
}

status() {
  echo "Running:  $(current_version)"
  echo "Previous: $(previous_version)"
  echo "Failed:   $(cat "$STATE_DIR/failed" 2>/dev/null | tr '\n' ' ')"
}

# The whole file is read before anything runs: a release replaces the installed
# copy of this script while it is executing, and a shell that reads as it goes
# would pick up the new file half way through.
main "$@"
exit $?
