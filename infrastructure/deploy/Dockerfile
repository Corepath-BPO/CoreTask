# =============================================================================
# CoreTask — deploy bundle
# =============================================================================
# Not a program: a release's compose files, ingress configuration and server
# scripts, shipped through the registry so the server needs one credential and
# no checkout. `coretask-release` copies /bundle out of it (`docker cp`) and
# never runs it.
#
# Build context: the repository root.
# =============================================================================
FROM scratch

COPY docker-compose.yml docker-compose.prod.yml docker-compose.deploy.yml /bundle/
COPY .env.production.example /bundle/
COPY infrastructure/caddy /bundle/infrastructure/caddy
COPY infrastructure/postgres /bundle/infrastructure/postgres
COPY infrastructure/systemd /bundle/infrastructure/systemd
COPY scripts/coretask-release.sh scripts/coretask-ops.py scripts/backup-postgres.sh scripts/server-install.sh /bundle/scripts/

# `docker create` needs a command to record, though nothing ever runs it.
CMD ["/bundle"]
