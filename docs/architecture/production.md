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
UTC, and each install runs it first, as above. It writes a compressed dump to
`/var/backups/coretask` (14 days kept), then copies it to the files bucket
under `backups/postgres/` (30 days kept). The copy in the bucket is the one
that survives losing the server; the app only ever lists `workspaces/`, so it
never sees it. Uploaded files are in the bucket already and are not part of
the dump.

Restore into a scratch database first, to see what you have:

```bash
docker exec coretask-postgres sh -c 'createdb -U "$POSTGRES_USER" restore_drill'
docker exec -i coretask-postgres sh -c \
  'pg_restore -U "$POSTGRES_USER" -d restore_drill --no-owner' < /var/backups/coretask/<file>
```

This was done on 2026-12-11 against the first production dump: 106 tables and
all 88 migrations came back. Repeat it after any change to the backup script.

## Alerts

`scripts/coretask-ops.py` e-mails `ALERT_EMAIL` through the same Microsoft
Graph application the app sends mail with (and posts to `ALERT_WEBHOOK_URL`,
if set):

- **A release that fails**, whether it rolled back or not, and a release that
  was not installed because the database could not be backed up first.
- **The watchdog**, `coretask-watch.timer`, every five minutes: a container
  that is not running or not healthy, the public API not answering, the disk
  over 85%, no backup in 26 hours, a backup that could not be copied off the
  server. It alerts when the list of problems changes, again when they clear,
  and every six hours while one stands.
- **Errors in the logs**: error and fatal lines from the API and the worker in
  the last five minutes, at most one e-mail every half hour.

```bash
coretask-ops test     # send a test alert
coretask-ops watch    # run the checks now
```

None of that can report the server itself being gone.
`.github/workflows/uptime.yml` asks the three public addresses from GitHub,
every ten minutes on paper and often hours apart in practice. When one stops
answering, a second machine asks again, because some of GitHub's data centres
have been unable to reach a server that was up. If that one gets no answer
either, it opens an issue titled "Production is down", closed again when all
three are back. Where each machine ran is in its log, under "Set up job".

## Who may sign up

`SIGNUP_MODE=invite` closes public registration: only someone with a pending
invitation, or an address in `SIGNUP_ALLOWED_EMAILS`, may create an account.
The first owner is let in through that list; everyone after is invited from
the app. `open` lets anyone register and create their own workspace.

`EMAIL_VERIFICATION_GRACE_DAYS=0` means a new account sees only "Confirm your
e-mail address" until the link in its confirmation e-mail is followed, and the
API refuses it everything else. Accepting an invitation counts as confirming,
as does a first sign-in with Google or Microsoft.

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

- DKIM signing for `coretask.org` (a Microsoft 365 admin enables it in
  Defender and adds the two `selector*._domainkey` CNAMEs it shows); the DMARC
  record stays at `p=none` until then.
- An error tracker with stack traces and grouping. The log alerts say that
  something failed and what the message was, not where in the code.
- The browser suite in CI.
