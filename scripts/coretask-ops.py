#!/usr/bin/env python3
"""CoreTask — alerts and the health watchdog (runs on the server).

    coretask-ops notify "<subject>" "<body>"   send one alert
    coretask-ops watch                          check the stack; alert on a change
    coretask-ops test                           send a test alert

An alert is an e-mail to ALERT_EMAIL, sent through the same Microsoft Graph
application the app sends its own mail with, and, if ALERT_WEBHOOK_URL is set,
a `{"text": ...}` POST to it as well (Slack, Teams, Google Chat and Discord all
accept that shape on an incoming webhook).

`watch` runs every five minutes from coretask-watch.timer. It looks at what an
operator would look at: are the containers up and healthy, does the public API
answer, is the disk filling, did last night's backup happen, are the API and
worker logging errors. It alerts when the list of problems changes — a new
problem, or all of them gone — and repeats a standing problem every six hours,
so one bad night is a handful of messages and not a hundred.

The one thing it cannot report is the server itself being down; the Uptime
workflow in GitHub Actions checks from outside for that.

Only the standard library: the server has Python and nothing else to install.
See docs/architecture/production.md.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

HOME = Path(os.environ.get("CORETASK_HOME", "/opt/coretask"))
ENV_FILE = HOME / ".env.production"
STATE_DIR = HOME / "state"
WATCH_STATE = STATE_DIR / "watch.json"
DOCKER = os.environ.get("DOCKER", "docker")

CONTAINERS = [
    "coretask-postgres",
    "coretask-redis",
    "coretask-api",
    "coretask-worker",
    "coretask-webapp",
    "coretask-website",
    "coretask-ingress",
]

REPEAT_AFTER_SECONDS = 6 * 60 * 60
ERROR_ALERT_GAP_SECONDS = 30 * 60
DISK_LIMIT_PERCENT = 85
BACKUP_MAX_AGE_HOURS = 26
# Pino's numeric levels: 50 is error, 60 is fatal.
ERROR_LEVEL = 50


def read_env() -> dict[str, str]:
    values: dict[str, str] = {}
    if not ENV_FILE.exists():
        return values
    for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        values[key.strip()] = value.strip()
    return values


def http(url: str, *, data: bytes | None = None, headers: dict[str, str] | None = None, timeout: int = 20):
    request = urllib.request.Request(url, data=data, headers=headers or {})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        return response.status, response.read()


def send_mail(env: dict[str, str], subject: str, body: str) -> None:
    tenant = env.get("MICROSOFT_GRAPH_TENANT_ID")
    client = env.get("MICROSOFT_GRAPH_CLIENT_ID")
    secret = env.get("MICROSOFT_GRAPH_CLIENT_SECRET")
    sender = env.get("MAIL_FROM_ADDRESS")
    recipient = env.get("ALERT_EMAIL")
    if not (tenant and client and secret and sender and recipient):
        raise RuntimeError("ALERT_EMAIL or the Microsoft Graph mail settings are not set")

    form = urllib.parse.urlencode(
        {
            "client_id": client,
            "client_secret": secret,
            "scope": "https://graph.microsoft.com/.default",
            "grant_type": "client_credentials",
        }
    ).encode()
    _, raw = http(f"https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token", data=form)
    token = json.loads(raw)["access_token"]

    base = env.get("MICROSOFT_GRAPH_BASE_URL", "https://graph.microsoft.com/v1.0").rstrip("/")
    message = {
        "message": {
            "subject": subject,
            "body": {"contentType": "Text", "content": body},
            "toRecipients": [
                {"emailAddress": {"address": address.strip()}}
                for address in recipient.split(",")
                if address.strip()
            ],
        },
        "saveToSentItems": False,
    }
    http(
        f"{base}/users/{urllib.parse.quote(sender)}/sendMail",
        data=json.dumps(message).encode(),
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
    )


def send_webhook(env: dict[str, str], subject: str, body: str) -> None:
    url = env.get("ALERT_WEBHOOK_URL")
    if not url:
        return
    payload = json.dumps({"text": f"{subject}\n{body}"}).encode()
    http(url, data=payload, headers={"Content-Type": "application/json"})


def notify(subject: str, body: str) -> bool:
    """Sends by every configured route. True when at least one got through."""
    env = read_env()
    host = env.get("APP_DOMAIN", "coretask")
    subject = f"[CoreTask {host}] {subject}"
    delivered = False
    for send in (send_mail, send_webhook):
        try:
            send(env, subject, body)
            delivered = delivered or send is send_mail or bool(env.get("ALERT_WEBHOOK_URL"))
        except Exception as error:  # noqa: BLE001 - an alert must never raise
            detail = ""
            if isinstance(error, urllib.error.HTTPError):
                detail = " " + error.read().decode(errors="replace")[:300]
            print(f"alert via {send.__name__} failed: {error}{detail}", file=sys.stderr)
    print(f"alert {'sent' if delivered else 'NOT sent'}: {subject}")
    return delivered


def docker(*args: str) -> str:
    result = subprocess.run([DOCKER, *args], capture_output=True, text=True, timeout=60, check=False)
    return result.stdout if result.returncode == 0 else ""


def check_containers() -> list[str]:
    problems = []
    for name in CONTAINERS:
        state = docker(
            "inspect",
            "--format",
            "{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}} {{.RestartCount}}",
            name,
        ).split()
        if not state:
            problems.append(f"{name} does not exist")
        elif state[0] != "running":
            problems.append(f"{name} is {state[0]}")
        elif state[1] == "unhealthy":
            problems.append(f"{name} is unhealthy")
    return problems


def check_public_api(env: dict[str, str]) -> list[str]:
    domain = env.get("API_DOMAIN")
    if not domain:
        return []
    url = f"https://{domain}/api/v1/health"
    try:
        status, _ = http(url, timeout=15)
        return [] if status == 200 else [f"{url} answered {status}"]
    except Exception as error:  # noqa: BLE001
        return [f"{url} did not answer ({error})"]


def check_disk() -> list[str]:
    usage = shutil.disk_usage("/")
    percent = round(usage.used * 100 / usage.total)
    return [f"disk is {percent}% full"] if percent >= DISK_LIMIT_PERCENT else []


def check_backup(installed_at: float | None) -> list[str]:
    # Nothing to expect until the stack has been up for a full backup cycle.
    if installed_at is None or time.time() - installed_at < BACKUP_MAX_AGE_HOURS * 3600:
        return []
    directory = Path(os.environ.get("BACKUP_DIR", "/var/backups/coretask"))
    dumps = sorted(directory.glob("coretask-*.dump"), key=lambda path: path.stat().st_mtime)
    if not dumps:
        return ["no database backup has been written"]
    age_hours = (time.time() - dumps[-1].stat().st_mtime) / 3600
    if age_hours > BACKUP_MAX_AGE_HOURS:
        return [f"the newest database backup is {round(age_hours)} hours old"]
    marker = STATE_DIR / "backup-remote-failed"
    return ["the last database backup was not copied off the server"] if marker.exists() else []


def recent_errors() -> list[str]:
    """Error and fatal lines the API and worker logged in the last five minutes."""
    found = []
    for name in ("coretask-api", "coretask-worker"):
        result = subprocess.run(
            [DOCKER, "logs", "--since", "5m", name], capture_output=True, text=True, timeout=60, check=False
        )
        for line in (result.stdout + result.stderr).splitlines():
            if not line.startswith("{"):
                continue
            try:
                entry = json.loads(line)
            except ValueError:
                continue
            if isinstance(entry.get("level"), int) and entry["level"] >= ERROR_LEVEL:
                message = entry.get("msg") or (entry.get("err") or {}).get("message") or "error"
                found.append(f"{name}: {str(message)[:200]}")
    return found


def load_state() -> dict:
    try:
        return json.loads(WATCH_STATE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


def watch() -> int:
    current = STATE_DIR / "current"
    if not current.exists():
        return 0  # Nothing is installed yet; there is nothing to watch.

    env = read_env()
    now = time.time()
    state = load_state()

    problems = (
        check_containers()
        + check_public_api(env)
        + check_disk()
        + check_backup(current.stat().st_mtime)
    )
    previous = state.get("problems", [])
    version = current.read_text(encoding="utf-8").strip()

    if problems != previous:
        if problems:
            notify(
                f"{len(problems)} problem{'s' if len(problems) != 1 else ''}: {problems[0]}",
                f"Release {version}.\n\n" + "\n".join(f"- {problem}" for problem in problems),
            )
        else:
            notify("Recovered", f"Release {version}. Everything checked is healthy again.")
        state["alerted_at"] = now
    elif problems and now - state.get("alerted_at", 0) >= REPEAT_AFTER_SECONDS:
        notify(
            f"Still failing: {problems[0]}",
            f"Release {version}.\n\n" + "\n".join(f"- {problem}" for problem in problems),
        )
        state["alerted_at"] = now
    state["problems"] = problems

    errors = recent_errors()
    if errors and now - state.get("errors_alerted_at", 0) >= ERROR_ALERT_GAP_SECONDS:
        shown = "\n".join(f"- {line}" for line in errors[:10])
        more = f"\n…and {len(errors) - 10} more." if len(errors) > 10 else ""
        notify(
            f"{len(errors)} error{'s' if len(errors) != 1 else ''} logged in the last 5 minutes",
            f"Release {version}.\n\n{shown}{more}\n\nFull log: docker logs --since 10m coretask-api",
        )
        state["errors_alerted_at"] = now

    STATE_DIR.mkdir(parents=True, exist_ok=True)
    WATCH_STATE.write_text(json.dumps(state), encoding="utf-8")
    for problem in problems:
        print(f"problem: {problem}")
    return 0


def main(argv: list[str]) -> int:
    command = argv[1] if len(argv) > 1 else ""
    if command == "notify" and len(argv) >= 4:
        return 0 if notify(argv[2], argv[3]) else 1
    if command == "test":
        ok = notify("Test alert", "If you are reading this, production alerts reach you.")
        return 0 if ok else 1
    if command == "watch":
        return watch()
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
