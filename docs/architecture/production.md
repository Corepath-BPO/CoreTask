# Production on one server

Production is the production images on a single Linux server, behind Caddy,
which owns ports 80 and 443 and the TLS certificates. The images come from
GitHub's container registry, one set per GitHub release, and the server
installs each new release by itself. Three compose files
stack:

| File                        | Adds                                                  |
| --------------------------- | ----------------------------------------------------- |
| `docker-compose.yml`        | the services, their network and volumes               |
| `docker-compose.prod.yml`   | production images, resource limits, R2 for files      |
| `docker-compose.deploy.yml` | the ingress, no other open port, the full environment |

| Hostname           | Served by          | For                                     |
| ------------------ | ------------------ | --------------------------------------- |
| `coretask.org`     | `coretask-website` | the marketing site (`www` redirects)    |
| `app.coretask.org` | `coretask-webapp`  | the app                                 |
| `api.coretask.org` | `coretask-api`     | REST, WebSocket, callbacks and webhooks |

PostgreSQL and Redis run on the same server and are reachable only on the
compose network. Files live in Cloudflare R2.

## DNS

The zone is on Cloudflare. Four records, all pointing at the server's address:

| Type | Name  | Content       | Proxy    |
| ---- | ----- | ------------- | -------- |
| A    | `@`   | `<server IP>` | DNS only |
| A    | `www` | `<server IP>` | DNS only |
| A    | `app` | `<server IP>` | DNS only |
| A    | `api` | `<server IP>` | DNS only |

**DNS only (grey cloud), not proxied.** Caddy proves it owns each hostname to
Let's Encrypt over port 80, and the API trusts exactly one proxy in front of it
(`trust proxy 1`). Behind Cloudflare's proxy there would be two, and the rate
limiter would count every visitor as one of Cloudflare's addresses. Turning the
proxy on later means telling both Caddy and the API about it first.

Leave the Microsoft 365 records (MX, SPF, `MS=`, autodiscover) and the
`staging*` records as they are.

## How a release reaches the server

Nobody deploys by hand, and nothing is built on the server.

1. **Publish a GitHub release** with a version tag (`v1.4.0`).
   `.github/workflows/release.yml` builds the three production images and a
   small `coretask-deploy` bundle (this release's compose files and scripts),
   and pushes all four to `ghcr.io/corepath-bpo`, tagged `1.4.0` and `latest`.
   A pre-release gets its version tag only, so the server ignores it.
2. **The server notices.** `coretask-release.timer` runs
   `coretask-release check` every two minutes. It pulls
   `coretask-deploy:latest`, reads the version on its label, and installs it
   when it is neither the running version nor one that already failed here.
3. **Installing** is: unpack the bundle into `/opt/coretask/app`, pull the
   images, dump the database, apply migrations, start the stack, wait for
   every container to be healthy, then ask the API for its health from the
   ingress.
4. **If any of that fails, it rolls back**: the previous version's files and
   images are put back and started, the failed version is written to
   `/opt/coretask/state/failed` with its logs beside it, and the timer leaves
   that version alone from then on. Publish a fixed release to move forward.

A rollback does not undo a migration that already ran — the previous version
starts against the newer schema. So a migration has to be one the previous
release can run on: add a column in one release, stop using the old one in the
next. The dump taken just before each install
(`/opt/coretask/backups/pre-release`, kept 30 days) is there for the case where
that rule was broken.

```bash
coretask-release status          # running, previous, failed
coretask-release rollback        # go back one version by hand
coretask-release deploy 1.3.2    # install a particular version
journalctl -u coretask-release -f
```

## Setting up a server

1. **Server.** Ubuntu with Docker Engine and the compose plugin.
2. **Registry access.** The packages are private. On the server,
   `docker login ghcr.io` with a GitHub token that has `read:packages` and
   nothing else.
3. **Bundle.** Copy `scripts/`, `infrastructure/systemd/` and
   `.env.production.example` to the server, or take them from a published
   release:

   ```bash
   id=$(docker create ghcr.io/corepath-bpo/coretask-deploy:latest)
   docker cp "$id:/bundle" /root/coretask-bundle && docker rm "$id"
   ```

4. **Install.** `scripts/server-install.sh` installs the release manager and
   its timers, turns the firewall on with only 22, 80 and 443 open, and writes
   `/opt/coretask/.env.production` from the template.
5. **Environment.** Fill in every `<placeholder>` in that file. The API refuses
   to start in production on a development secret, a development storage
   credential, or matching JWT secrets.
6. **R2.** The bucket's CORS policy must allow `https://app.coretask.org` — see
   "Object storage" in [docker.md](docker.md).
7. **DNS.** Add the four records above.
8. **Start.** Run `scripts/server-install.sh` again: with the environment
   filled in, it starts the timers, and the first check installs the newest
   release.
9. **Check.** `https://api.coretask.org/api/v1/health` answers 200, and
   `https://app.coretask.org` shows the sign-in page.

There is no seed in production: the first person registers, and creates the
workspace.

## Backups

`coretask-backup.timer` runs `scripts/backup-postgres.sh` every night at 08:15
UTC: a compressed dump in `/var/backups/coretask`, 14 days kept. Each install
takes its own dump first, as above.

Those dumps are on the same disk as the database. They cover a bad migration or
a mistaken delete, not the loss of the server — keep the provider's server
backups on as well. Files are in R2 and are not part of the dump.

Test a restore before relying on it: restore the newest dump into a scratch
database and count the rows in `users` and `tasks`.

## After the first deploy

These point at the public addresses, so they wait for them:

- **Sign in with Google / Microsoft** — register
  `https://api.coretask.org/api/v1/auth/sso/<google|microsoft>/callback`
  ([sso.md](../integrations/sso.md)).
- **Slack** — the app's request URLs and redirect URL
  ([slack.md](../integrations/slack.md)).
- **E-mail** — DKIM and DMARC records for `coretask.org`, and
  `noreply@coretask.org` as a real (shared) mailbox before it becomes
  `MAIL_FROM_ADDRESS`.

## Not here yet

- Error tracking and uptime alerts. A failed release rolls back and is logged,
  but nobody is told.
- A copy of the database dumps off the server.
