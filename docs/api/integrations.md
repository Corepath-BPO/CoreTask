# Integrations: API keys and webhooks

Base URL: `/api/v1`. Interactive reference: `/api/docs`. Both features are managed
under **Integrations** in the app by a workspace admin.

## Two directions

| Direction | Mechanism                                   | Typical use                                     |
| --------- | ------------------------------------------- | ----------------------------------------------- |
| Inbound   | Workspace API key on the existing REST API  | n8n creates a task, later completes it          |
| Inbound   | A project's webhook URL, no key or header   | GoHighLevel turns each new lead into a task     |
| Outbound  | Signed webhook `POST` to a URL you register | n8n reacts when a task is completed in CoreTask |

A tool that can send headers and make several calls is best served by an API
key. A tool that can only be given a URL, like GoHighLevel's **Webhook**
action, uses a project's webhook URL: see
[Inbound: a webhook URL](#inbound-a-webhook-url-gohighlevel-and-any-tool).

## Inbound: API keys

See [authentication.md](authentication.md#api-keys-integrations) for the security
model. The short version: a key is `ctk_` plus 43 URL-safe characters, sent as
`X-API-Key: ctk_…` (or `Authorization: Bearer ctk_…`), and acts as a hidden
service account in one workspace with the role it was given.

Everything a key does is attributed to that account under the key's name, and
the app badges it **Integration** wherever an author or actor is shown. User
objects in responses carry `isServiceAccount: true` for it.

A key sees what its account sees. It is capped at MANAGER, so it never has the
workspace admins' override on private projects: **a private project is a `404`
to a key until the key's account is added to that project's members** (from the
project's Share dialog, like anyone else). Public projects need nothing. See
[project-members.md](project-members.md).

### Try it in the browser first

**Integrations → Playground** runs the calls below from the app, as you or as a
pasted API key, with projects and sections picked from dropdowns rather than
ids typed by hand. It shows the exact request, the real response, and the same
call as a curl line or an n8n HTTP Request node to copy. Everything it does is
real: a task created there is a task. The complete endpoint reference stays at
`/api/docs` (Swagger), which is for developers.

### The n8n recipe

1. Create a key under **Integrations → API keys**. Copy it; it is shown once.
2. In n8n, add a **Header Auth** credential: name `X-API-Key`, value the key.
3. Add an **HTTP Request** node using that credential.

Check the key and learn the workspace id:

```http
GET /api/v1/integration/whoami
```

```json
{
  "principal": "api_key",
  "user": { "id": "…", "name": "n8n", "email": "api-key-…@integrations.coretask.invalid" },
  "workspace": { "id": "01a0…", "name": "CoreTask Demo", "slug": "coretask-demo" },
  "apiKey": { "id": "…", "name": "n8n", "role": "MEMBER" }
}
```

Find where to file work:

```http
GET /api/v1/workspaces/{workspaceId}/projects
GET /api/v1/workspaces/{workspaceId}/projects/{projectId}/sections
GET /api/v1/workspaces/{workspaceId}/projects/{projectId}/field-metadata
```

Create a task and keep its id:

```http
POST /api/v1/workspaces/{workspaceId}/tasks
{ "title": "Filed from n8n", "sectionId": "…", "description": "…", "priority": "HIGH" }
```

The response's `data.id` is the task. Complete it later:

```http
PATCH /api/v1/workspaces/{workspaceId}/tasks/{taskId}
{ "status": "DONE" }
```

Comment on it:

```http
POST /api/v1/workspaces/{workspaceId}/tasks/{taskId}/comments
{ "body": "Synced from the CRM." }
```

Break it into subtasks. A subtask is an ordinary task with a `parentTaskId`
(and may have subtasks of its own, to any depth), so it is completed and
commented on exactly like its parent, by its own id:

```http
POST /api/v1/workspaces/{workspaceId}/tasks
{ "title": "Check the deploy", "parentTaskId": "{taskId}" }

GET  /api/v1/workspaces/{workspaceId}/tasks/{taskId}/subtasks
PATCH /api/v1/workspaces/{workspaceId}/tasks/{subtaskId}
{ "status": "DONE" }
```

The list comes back in board order (the app shows subtasks by due date, but
this route does not) with each subtask's `status`, and the
parent's own `subtaskCount` / `completedSubtaskCount` keep the tally. (The
task detail carries `subtasks` too, if you are fetching the parent anyway.)

Set custom fields inline by creating through the project's work-items route
instead (`POST …/projects/{projectId}/work-items` with `customFieldValues`), or
per field with `PUT …/tasks/{taskId}/custom-fields/{fieldId}`.

Every response is the standard envelope: `{ success, data, meta }` or
`{ success: false, error: { code, message } }`. Branch on `error.code`:

| Code                          | Status | What to do                                 |
| ----------------------------- | ------ | ------------------------------------------ |
| `API_KEY_INVALID`             | 401    | The key is wrong; check the credential     |
| `API_KEY_REVOKED`             | 401    | An admin revoked it; create a new key      |
| `API_KEY_EXPIRED`             | 401    | Past its expiry; create a new key          |
| `API_KEY_NOT_ALLOWED`         | 403    | That route needs a signed-in person        |
| `WORKSPACE_ACCESS_DENIED`     | 403    | Wrong workspace id for this key            |
| `INSUFFICIENT_WORKSPACE_ROLE` | 403    | The key's role cannot do that              |
| `VALIDATION_FAILED`           | 422    | `error.details.issues` names the bad field |
| `RATE_LIMIT_EXCEEDED`         | 429    | Slow down; the limit is per key            |

### Safe retries: `Idempotency-Key`

A workflow that retries on a timeout can create the same task twice. Send an
`Idempotency-Key` header with any create — tasks, tickets, comments and work
items accept it — and a repeat within 24 hours gets the first response back
instead of a second record:

```http
POST /api/v1/workspaces/{workspaceId}/tasks
Idempotency-Key: {{ $execution.id }}-{{ $itemIndex }}
{ "title": "Filed from n8n", "sectionId": "…" }
```

- The key is anything unique to the attempt, up to 255 characters. In n8n,
  the execution id plus the item index works well.
- A replayed response carries `Idempotency-Replayed: true` and is byte-for-byte
  the original.
- The same key with a different body or path is refused with 422
  `IDEMPOTENCY_KEY_REUSED`. A repeat while the first request is still running
  gets 409 `IDEMPOTENCY_IN_PROGRESS`.
- Keys are scoped to the caller: two API keys may use the same value.
- A request that failed is not remembered, so the retry runs for real.

## Inbound: a webhook URL (GoHighLevel and any tool)

Some tools can call a URL but cannot sign in or set a header. GoHighLevel's
**Webhook** workflow action is the common case. For them, a project hands out
webhook URLs, and every request posted to one becomes a task in that project.

Set one up under the project's **Customize → Webhooks**. Anyone who can edit
the project (a workspace MEMBER or above with access to it) can do this. A
project takes up to 10 webhooks. Each one has:

- **A URL** of the form `/api/v1/inbound/webhooks/cth_…`. The token in the path
  is the only credential, so treat the URL like a password. **Get a new URL**
  replaces it, and the old one stops working at once. A switch turns the
  webhook off without changing it.
- **Task name** and **Task description**, templates over the request's fields
  (described below).
- **One task per**: an optional key. See [Repeats](#repeats-one-task-per-contact).
- **Add new tasks to**: a section of the project, or the first section.
- **Assign to** and **Due after (days)**: both optional.
- **Recent requests**: the last 20 requests with what happened to each, and a
  link to the task each one made.

### Setting it up in GoHighLevel

1. In CoreTask, open the project, then **Customize → Webhooks**. Add a webhook
   named after what it receives, for example _GHL new leads_, and copy its URL.
2. In GoHighLevel, open a workflow, add the **Webhook** action, paste the URL
   and keep the method `POST`. GoHighLevel sends the contact's standard fields,
   such as `full_name`, `email`, `phone` and `contact_id`. You can add your
   own custom data fields there.
3. Run the workflow once with a test contact. The request shows up under
   **Recent requests** within a few seconds, and its fields appear as buttons.
   Clicking one inserts it where the cursor was in the task name, description
   or key.

n8n, Zapier, Make and plain `curl` work the same way:

```bash
curl -X POST https://api.example.org/api/v1/inbound/webhooks/cth_… \
  -H 'Content-Type: application/json' \
  -d '{"full_name":"Ada Lovelace","email":"ada@example.com","contact_id":"c-123"}'
```

### Templates

A template is text with `{{ field }}` placeholders, each replaced by the
request's value:

- Nested fields use dots, and list items use their index:
  `{{ contact.email }}`, `{{ tags[0] }}`. A field whose whole name contains a
  dot, such as `contact.email` sent as one key, is matched first.
- `||` tries the next field when one is missing or empty, and a quoted
  literal can come last: `{{ full_name || email || "New lead" }}`.
- Lists are joined with commas, objects are written as JSON, and a missing
  field becomes empty text.

The default task name is
`{{ full_name || name || title || subject || email || phone }}`. If that comes
out empty, the task is named _Request from {webhook name}_. When the
description is left empty, the task lists every field the request sent, one
line each. Either way, the description ends by naming the webhook that added
the task.

### Repeats: one task per contact

Tools retry, and a workflow can fire again for the same contact. Set
**One task per** to a template that names what a request is about, usually
`{{ contact_id }}`. A later request with the same key does not make a second
task. Instead it is either:

- **Ignored** (the default), recorded as `DUPLICATE`, or
- **Commented** on the first task, with the request's fields as the comment,
  recorded as `COMMENTED`.

A key that renders empty means a new task for that request. Archiving or
deleting the first task frees its key, so the next request makes a new one. Two requests
with the same key arriving at once still make one task.

### What counts as a request

The body is a JSON object, or form fields
(`application/x-www-form-urlencoded`), up to 100 KB. Anything else, such as a
JSON array or an empty body, is refused and recorded. The task is credited to
whoever created the webhook while they can still edit the project, and
otherwise to the workspace's longest-standing owner. No API key or service
account is involved.

### Responses

| Status | `outcome` or `error.code`    | Meaning                                                     |
| ------ | ---------------------------- | ----------------------------------------------------------- |
| 201    | `TASK_CREATED`               | `data.taskId` is the new task                               |
| 200    | `DUPLICATE`                  | The key matched an earlier task, and the request is ignored |
| 200    | `COMMENTED`                  | The key matched, and the request is a comment on that task  |
| 403    | `INBOUND_WEBHOOK_TURNED_OFF` | The webhook is off, or its project is archived              |
| 404    | `RESOURCE_NOT_FOUND`         | No webhook has this URL (it may have been given a new one)  |
| 422    | `VALIDATION_FAILED`          | The body is not a JSON object or form fields                |
| 422    | `INBOUND_WEBHOOK_REFUSED`    | No task could be made, for the reason in `error.message`    |
| 429    | `RATE_LIMIT_EXCEEDED`        | Over 600 requests a minute to this URL                      |

A success looks like `{ "success": true, "data": { "outcome": "TASK_CREATED",
"taskId": "…" } }`. A refused request is kept under **Recent requests** with
its reason, unless the URL was wrong (404), the limit was hit (429) or the body
was over 100 KB. A 5xx is not recorded, so the
tool's retry runs as if it were the first attempt.

### Management endpoints

All are under `/api/v1/workspaces/{workspaceId}/projects/{projectId}` and need
edit access to the project:

| Method   | Path                                | Does                                    |
| -------- | ----------------------------------- | --------------------------------------- |
| `GET`    | `/inbound-webhooks`                 | List the project's webhooks             |
| `POST`   | `/inbound-webhooks`                 | Create one: `{ "name": "GHL leads" }`   |
| `GET`    | `/inbound-webhooks/{webhookId}`     | One webhook with its 20 latest requests |
| `PATCH`  | `/inbound-webhooks/{webhookId}`     | Change its settings or turn it off      |
| `POST`   | `/inbound-webhooks/{webhookId}/url` | Give it a new URL                       |
| `DELETE` | `/inbound-webhooks/{webhookId}`     | Delete it; the tasks it made stay       |

## Outbound: webhooks

An admin registers an endpoint under **Integrations → Webhooks**: a URL, the
events it wants, optionally one project. CoreTask then POSTs a JSON event to it
whenever one of those things happens, signs every request, retries failures, and
lists every attempt on the page.

### Events

| Type                    | When                                     | `data`                           |
| ----------------------- | ---------------------------------------- | -------------------------------- |
| `task.created`          | A task is created                        | `{ task }`                       |
| `task.updated`          | Any field edit, with `changes`           | `{ task }`                       |
| `task.completed`        | Status becomes done                      | `{ task }`                       |
| `task.moved`            | Moved to another section                 | `{ task }`                       |
| `task.assigned`         | Assignee changes                         | `{ task }`                       |
| `task.due_date_changed` | Due date changes                         | `{ task }`                       |
| `comment.created`       | A comment is added to a task or ticket   | `{ comment, task, ticket }`      |
| `ticket.created`        | A ticket is reported                     | `{ ticket }`                     |
| `ticket.status_changed` | Ticket status changes                    | `{ ticket }`                     |
| `custom_field.changed`  | A custom field value changes             | `{ task, field, value }`         |
| `ping`                  | "Send test event" was pressed            | `{ endpointId, name, message }`  |
| `automation.webhook`    | A "Send a webhook" automation action ran | `{ task, rule, trigger, extra }` |

One edit can raise several events: completing a task raises `task.updated` and
`task.completed`. Subscribe to `task.updated` alone if you want one notification
per edit; its `changes` object says what changed.

### Payload

```json
{
  "id": "01a0…",
  "type": "task.completed",
  "createdAt": "2026-09-15T08:12:44.201Z",
  "workspaceId": "…",
  "projectId": "…",
  "actor": { "id": "…", "name": "Demo Owner", "kind": "user" },
  "causedByRuleId": null,
  "correlationId": "…",
  "data": { "task": { "id": "…", "title": "…", "status": "DONE", "…": "…" } },
  "changes": { "status": { "before": "IN_PROGRESS", "after": "DONE" } }
}
```

- `id` is stable across retries: treat it as your idempotency key.
- `actor.kind` is `integration` when an API key's service account made the change,
  so a tool can ignore its own writes.
- `causedByRuleId` is set when an automation rule made the change.
- `data.task` is exactly what `GET /tasks/{id}` returns at delivery time; `null`
  if the item was deleted in between.

### Headers

| Header                 | Value                                                   |
| ---------------------- | ------------------------------------------------------- |
| `X-CoreTask-Event`     | The event type                                          |
| `X-CoreTask-Event-Id`  | Same as the payload `id`                                |
| `X-CoreTask-Delivery`  | This attempt's delivery id                              |
| `X-CoreTask-Workspace` | The workspace id                                        |
| `X-CoreTask-Signature` | `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">` |
| `User-Agent`           | `CoreTask-Webhooks/1.0`                                 |

### Verifying the signature

The secret is shown once when the endpoint is created (or rotated). Compute
HMAC-SHA256 over the string `"<t>.<raw body>"` with it and compare to `v1`;
reject if `|now − t|` is more than 300 seconds.

In an n8n **Webhook** node, enable _Raw Body_, then in a **Code** node:

```js
const crypto = require("crypto");
const secret = $env.CORETASK_WEBHOOK_SECRET;
const header = $input.first().headers["x-coretask-signature"];
const raw = $input.first().binary.data
  ? Buffer.from($input.first().binary.data.data, "base64").toString()
  : JSON.stringify($input.first().json.body);

const parts = Object.fromEntries(header.split(",").map((p) => p.split("=")));
const expected = crypto.createHmac("sha256", secret).update(`${parts.t}.${raw}`).digest("hex");
if (expected !== parts.v1 || Math.abs(Date.now() / 1000 - Number(parts.t)) > 300) {
  throw new Error("Bad CoreTask signature");
}
return $input.all();
```

### Delivery, retries and health

- Timeout 10 s; redirects are not followed.
- A 2xx is success. 408, 425, 429 and 5xx (and network errors) are retried with
  exponential backoff from 30 s, five attempts by default. Other 4xx are final.
- After 20 consecutive final failures the endpoint disables itself and says so
  on the page; re-enabling it clears the count.
- A settled delivery can be pushed again — **Redeliver** in the deliveries
  panel, or the endpoint below. The same bytes go out, signed afresh, and the
  earlier attempts stay on the record.
- Delivery records are kept for 30 days (`WEBHOOK_DELIVERY_RETENTION_DAYS`);
  the worker purges older settled ones daily.
- Deliveries are made by the worker process, so it must be running.

Environment: `WEBHOOK_TIMEOUT_MS`, `WEBHOOK_MAX_ATTEMPTS`,
`WEBHOOK_RETRY_BASE_DELAY_MS`, `WEBHOOK_AUTO_DISABLE_AFTER`,
`WEBHOOK_DELIVERY_RETENTION_DAYS`, `WEBHOOK_ALLOW_PRIVATE_URLS` (allow localhost
and private networks — needed when n8n runs on the same machine),
`WEBHOOK_SECRET_ENCRYPTION_KEY` (required in production).

### Management endpoints

All require ADMIN and a signed-in session (never an API key).

| Method | Path                                                 | Purpose                                    |
| ------ | ---------------------------------------------------- | ------------------------------------------ |
| GET    | `/workspaces/{ws}/webhooks`                          | List endpoints (never the secret)          |
| POST   | `/workspaces/{ws}/webhooks`                          | Add; returns `{ endpoint, secret }` once   |
| GET    | `/workspaces/{ws}/webhooks/{id}`                     | One endpoint                               |
| PATCH  | `/workspaces/{ws}/webhooks/{id}`                     | Change name, URL, events, project, enabled |
| DELETE | `/workspaces/{ws}/webhooks/{id}`                     | Remove, with its deliveries                |
| POST   | `/workspaces/{ws}/webhooks/{id}/rotate-secret`       | New secret, returned once                  |
| POST   | `/workspaces/{ws}/webhooks/{id}/test`                | Queue a `ping`                             |
| GET    | `/workspaces/{ws}/webhook-deliveries?endpointId=…`   | Deliveries, newest first, `before` cursor  |
| GET    | `/workspaces/{ws}/webhook-deliveries/{id}`           | Payload, response and every attempt        |
| POST   | `/workspaces/{ws}/webhook-deliveries/{id}/redeliver` | Queue a settled delivery again (202)       |
