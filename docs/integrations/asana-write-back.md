# Asana write-back

Until the move to CoreTask is complete, people may work in either tool. [Live sync](asana-import.md#live-sync) brings Asana's changes into CoreTask. Write-back is the other direction: what people change in CoreTask goes to Asana within seconds.

It is **off by default**. A super admin switches it on in **Admin console › Apps › Asana sync**, and chooses which projects send their changes. Every project can be included, but a test project should come first. Turning the switch on or off, and changing the project list, are both recorded in the audit log.

## What goes back

Only projects that came from Asana can send. Within them:

| Change in CoreTask                            | Sent to Asana as                                                                                                                                             |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A new task, or a new subtask                  | `POST /tasks` straight into its section (`memberships`), or `POST /tasks/{parent}/subtasks`                                                                  |
| Name, description                             | `PUT /tasks/{gid}` `name`, `html_notes`                                                                                                                      |
| Completed or reopened                         | `completed`                                                                                                                                                  |
| Assignee                                      | `assignee`. This only works for people who have an Asana account.                                                                                            |
| Start and due dates and times                 | `start_on` / `start_at`, `due_on` / `due_at`                                                                                                                 |
| Moved to another section, or reordered in one | `POST /sections/{gid}/addTask`, after the task above it                                                                                                      |
| A comment                                     | `POST /tasks/{gid}/stories`, starting "Name (in CoreTask):"                                                                                                  |
| A custom field value                          | `PUT /tasks/{gid}` `custom_fields`: text, number, date, an option, options, people. A formula, ID or reference field is Asana's to work out, and is not sent |
| A tag added or taken off                      | `POST /tasks/{gid}/addTag`, `removeTag`. A tag made in CoreTask is found in Asana by name, or made there first                                               |
| A file attached to a task                     | `POST /attachments`, uploaded from storage. Up to Asana's 100 MB                                                                                             |

**A subtask's row moves as a task's does.** A subtask Asana lists in a project is a row there ([import](asana-import.md#how-it-looks-here)). Dragging that row to another section, or within one, sends `addTask` for that project's section, placed after the row above it, exactly as for a task; its place under its parent is not touched. The move is sent rather than held: held, the next catch-up would find the row where Asana still has it and put it back, undoing the drag without a word. While the move is on its way, the import leaves the row where it was dragged.

**Not sent yet:**

- projects made in CoreTask, project and section edits;
- followers, dependencies and likes;
- links to further projects.

**Archiving a task deletes it in Asana.** Asana has no archive, so the task goes to Asana's trash (`DELETE /tasks/{gid}`), with its subtasks, as archiving here takes the subtasks too. Whoever owns the token can bring it back from the trash for 30 days. Anything else waiting to be sent for that task is dropped, and a task restored here before the send is left alone in Asana.

Restoring a task in CoreTask does **not** bring it back in Asana: the API cannot undelete. Bring it back from Asana's trash by hand.

**Deleting a comment is not sent.** It leaves Asana as it is.

Asana shows every change as made by the account `ASANA_ACCESS_TOKEN` belongs to. A personal access token cannot act as anyone else. Asana notifies people as it usually does, for example "… assigned you".

## Nothing happens twice

- **Only a person's change goes out.** Write-back reads CoreTask's own events, which only people's edits and rules raise. The import and live sync write to the database without raising any. So a change that came from Asana is never sent back.
- **Rules run once, in Asana.** Asana's rules, and n8n's workflows that watch Asana, react to changes made through the API too. While a project sends, CoreTask's rules there stand down. Their Active switch is not touched; the automation worker simply hands the project's events to write-back instead of the rules. What Asana's rules do comes back by live sync, within about a minute.
- **Our own change coming back changes nothing.** Live sync sees the change, reads the task again, and finds the values CoreTask already has.
- **A change on its way is not undone.** While a field's change is waiting or being sent, the import keeps CoreTask's value for it. A copy of the task read before CoreTask's write is older than the one that write kept (`modified_at`), so the import does not write it at all.
- **Asana's history lines for our writes are not imported.** CoreTask already has its own line for the change, naming whoever made it.
- **A comment posted from CoreTask stays CoreTask's.** Its Asana copy is mapped to it, and is never imported over it.
- **A file uploaded from CoreTask is not imported back as a second file.** Its Asana copy is mapped to it as soon as Asana answers.
- **Tags and custom fields on their way are held too.** While a task's tags are being sent, the import leaves its tags alone; while a custom field's value is, it leaves that field alone.
- **A new task goes straight into its section.** Made at the top of the project and moved after, it would pass through the first section, and that section's rules would run on it. If Asana leaves it out of the project, it is added with `addProject`, into that section.
- **A task made from CoreTask is not imported a second time.** Its ref is written as soon as Asana answers. If the import meets a task of the same name while that send is under way, it waits for the ref.
- **Every task in a sending project ends up in Asana.** A task made here before sending was on, or while its project was off the list, was never sent. The next time someone changes it, a create goes with the change, and the task is made in Asana as it is now, the change included. The sweep also looks every ten minutes for such tasks nobody has touched since, and queues a create for up to twenty at a time; a subtask waits until its parent is in Asana. A task whose earlier create was **Refused** or dismissed is left for someone to look at, since Asana may have it already: it is never made twice.

## Conflicts: Asana wins

Before writing, the sender reads the task in Asana and compares each field with the copy kept at the last sync:

- **Asana still has the value from the last sync:** CoreTask's value is written.
- **Someone changed that field in Asana since:** Asana's value stays. The change is marked **Changed in Asana first**, with both values, and live sync brings Asana's value in.

Conflicts are per field, so other fields of the same change still go. Each custom field is a field of its own.

Tags go one at a time, compared with the tags the last sync saw:

- **A tag added in CoreTask** is added in Asana, unless someone took that same tag off in Asana since. Then Asana wins.
- **A tag taken off in CoreTask** comes off in Asana, but only one the last sync saw. A tag someone added in Asana since stays.

## Rate limits

Writes go through the same per-token gate as the import (`ASANA_MAX_REQUESTS_PER_MINUTE`, default 1,200; Asana allows 1,500). A 429 holds reads and writes alike. The sender sends one task at a time and waits two seconds after an edit, so an edit and the next one a moment later go as one write. A full sync uses about 380 requests a minute, which leaves plenty of room.

## When a change does not go

Every change is a row in `asana_write_backs`. Admin console › Apps › Asana sync lists those still waiting and those that need a look. Each can be tried again or dismissed. When a change is refused, its task also gets an activity line: "Couldn't update Asana: …".

| What Asana answered                         | What happens                                                                                                                                                                                                |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 429                                         | Waits as Asana says, then sends again                                                                                                                                                                       |
| 5xx, or the connection dropped              | An update is tried again after 30 s, 2 min, 10 min and 1 h, then marked **Refused**. A create or a comment is marked **Refused** at once, because it may have been taken: look in Asana before trying again |
| 400, 403, 404                               | **Refused**, with Asana's reason                                                                                                                                                                            |
| The person, section or task is not in Asana | **Skipped**, with the reason                                                                                                                                                                                |

**Switching it off holds changes rather than losing them.** They wait, and the import keeps CoreTask's values for their fields meanwhile. When sending is switched back on, they go, after the conflict check. They can also be discarded instead. A project taken off the list holds its changes the same way.

## Switching it on

1. Live sync must be on: Integrations › Asana.
2. Admin console › Apps › Asana sync: choose **Only these projects** and tick one kept for testing, or **Every project from Asana**.
3. Switch **Send changes made here to Asana** on and confirm.

## Code

- **API:** `api/src/modules/asana-write-back/`
  - `asana-sync-admin.*` is the admin console's routes, under `/workspaces/:id/admin/asana-sync`: super admin, session only.
  - `asana-write-back.capture.ts` picks changes out of automation events, in the worker.
  - `asana-write-back.sender.ts` does the conflict check and the writes.
  - `asana-write-back.ledger.ts` tells the import what is in flight.
  - `asana-html.ts` converts CoreTask's rich text to Asana's XML.
- **Asana client:** `api/src/integrations/asana/asana-write.client.ts`, the only code that writes to Asana. Only the worker's write-back module imports it.
- **Queue:** `coretask.asana-write-back`, one job at a time. It holds a send per task and a sweep every 30 s, for retries and sends a restart stopped part way.
