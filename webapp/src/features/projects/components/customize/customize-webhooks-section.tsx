import {
  INBOUND_WEBHOOK_DEFAULT_TITLE,
  INBOUND_WEBHOOK_MAX_DUE_DAYS,
  INBOUND_WEBHOOK_REPEATS,
  INBOUND_WEBHOOK_REPEAT_LABEL,
  InboundWebhookOutcome,
  MAX_INBOUND_WEBHOOKS_PER_PROJECT,
  inboundPlaceholder,
  listInboundFields,
  renderInboundTemplate,
  type InboundWebhookRepeat,
} from '@coretask/contracts';
import type {
  InboundWebhook,
  InboundWebhookRequestRecord,
  UpdateInboundWebhookPayload,
} from '@coretask/types';
import { useNavigate } from '@tanstack/react-router';
import {
  ArrowLeft,
  CircleCheck,
  CircleSlash,
  MessageSquare,
  Plus,
  RefreshCw,
  Trash2,
  Webhook,
} from 'lucide-react';
import { useRef, useState, type FormEvent, type ReactNode } from 'react';

import { CopyButton } from '@/components/common/copy-button';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { assignablePeople } from '@/features/tasks/lib/assignable';
import { formatRelativeTime } from '@/lib/utils/format';

import {
  useCreateInboundWebhook,
  useDeleteInboundWebhook,
  useInboundWebhook,
  useInboundWebhooks,
  useResetInboundWebhookUrl,
  useUpdateInboundWebhook,
} from '../../hooks/use-inbound-webhooks';
import { useFieldMetadata } from '../../hooks/use-project-views';
import { useProject } from '../../hooks/use-projects';

const FIRST_SECTION = 'FIRST_SECTION';
const NOBODY = 'NOBODY';
/** Fields offered to pick from; a request can hold far more. */
const PICKABLE_FIELDS = 60;

/**
 * Customize › Webhooks — URLs other tools post to, each request a task here.
 *
 * Made for tools that can call a URL but cannot sign in, GoHighLevel's
 * Webhook action first among them: no key, no header, nothing to map before
 * the first request. A webhook opens to its URL, what its tasks are called
 * and hold — templates over the fields a request posts, picked from the last
 * request it received — and the requests themselves.
 */
export function CustomizeWebhooksSection({
  workspaceId,
  projectId,
  canEdit,
}: {
  workspaceId: string | undefined;
  projectId: string;
  canEdit: boolean;
}) {
  const [openId, setOpenId] = useState<string | null>(null);
  const { data: webhooks, isLoading } = useInboundWebhooks(
    canEdit ? workspaceId : undefined,
    projectId,
  );

  if (!canEdit) {
    return (
      <p className="text-sm text-muted-foreground">
        Tools like GoHighLevel can add tasks to this project through a webhook URL. Ask a project
        editor to set one up.
      </p>
    );
  }

  if (isLoading || !webhooks) {
    return <Skeleton className="h-40 w-full" />;
  }

  const open = openId ? webhooks.find((webhook) => webhook.id === openId) : undefined;
  if (open) {
    return (
      <WebhookEditor
        key={open.id}
        workspaceId={workspaceId}
        projectId={projectId}
        summary={open}
        onBack={() => setOpenId(null)}
      />
    );
  }

  return (
    <WebhookList
      workspaceId={workspaceId}
      projectId={projectId}
      webhooks={webhooks}
      onOpen={setOpenId}
    />
  );
}

// ---------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------

function WebhookList({
  workspaceId,
  projectId,
  webhooks,
  onOpen,
}: {
  workspaceId: string | undefined;
  projectId: string;
  webhooks: InboundWebhook[];
  onOpen: (id: string) => void;
}) {
  const create = useCreateInboundWebhook(workspaceId, projectId);
  const [name, setName] = useState('');
  const full = webhooks.length >= MAX_INBOUND_WEBHOOKS_PER_PROJECT;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) return;
    create.mutate(
      { name: trimmed },
      {
        onSuccess: (webhook) => {
          setName('');
          onOpen(webhook.id);
        },
      },
    );
  };

  return (
    <div className="space-y-5">
      <section className="space-y-1" aria-labelledby="webhooks-intro">
        <h3 id="webhooks-intro" className="text-sm font-semibold">
          Add tasks from other tools
        </h3>
        <p className="text-xs text-muted-foreground">
          Give a tool like GoHighLevel, n8n or Zapier a URL. Every request it sends becomes a task
          here, named and filled in from the fields it sends. No API key or header is needed.
        </p>
      </section>

      {webhooks.length === 0 ? (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-6 text-center">
          <Webhook className="size-5 text-muted-foreground" aria-hidden="true" />
          <p className="text-sm text-muted-foreground">No webhooks yet.</p>
        </div>
      ) : (
        <ul className="space-y-1.5" aria-label="Webhooks">
          {webhooks.map((webhook) => (
            <li key={webhook.id}>
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-md border px-3 py-2 text-left hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => onOpen(webhook.id)}
              >
                <Webhook className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{webhook.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {webhook.lastReceivedAt
                      ? `${webhook.receivedCount} received · last ${formatRelativeTime(webhook.lastReceivedAt)}`
                      : 'Nothing received yet'}
                  </span>
                </span>
                {!webhook.isActive && <Badge variant="secondary">Off</Badge>}
              </button>
            </li>
          ))}
        </ul>
      )}

      {full ? (
        <p className="text-xs text-muted-foreground">
          A project takes at most {MAX_INBOUND_WEBHOOKS_PER_PROJECT} webhooks.
        </p>
      ) : (
        <form className="flex items-center gap-2" onSubmit={submit}>
          <Input
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Name it after the tool, e.g. GHL new leads"
            aria-label="New webhook name"
            maxLength={80}
            className="h-8"
          />
          <Button type="submit" size="sm" disabled={!name.trim() || create.isPending}>
            <Plus />
            Add webhook
          </Button>
        </form>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// One webhook
// ---------------------------------------------------------------------------

type TemplateField = 'titleTemplate' | 'descriptionTemplate' | 'keyTemplate';
type Caret = { currentTarget: HTMLInputElement | HTMLTextAreaElement };

function WebhookEditor({
  workspaceId,
  projectId,
  summary,
  onBack,
}: {
  workspaceId: string | undefined;
  projectId: string;
  summary: InboundWebhook;
  onBack: () => void;
}) {
  const { data: detail } = useInboundWebhook(workspaceId, projectId, summary.id);
  const webhook: InboundWebhook = detail ?? summary;
  const recent = detail?.recent ?? [];
  const update = useUpdateInboundWebhook(workspaceId, projectId, summary.id);
  const reset = useResetInboundWebhookUrl(workspaceId, projectId, summary.id);
  const remove = useDeleteInboundWebhook(workspaceId, projectId);
  const { data: project } = useProject(workspaceId, projectId);
  const { data: metadata } = useFieldMetadata(workspaceId, projectId);

  // Drafts start from the webhook once: polling must not overwrite typing.
  const [drafts, setDrafts] = useState({
    name: summary.name,
    titleTemplate: summary.titleTemplate,
    descriptionTemplate: summary.descriptionTemplate ?? '',
    keyTemplate: summary.keyTemplate ?? '',
    dueInDays: summary.dueInDays === null ? '' : String(summary.dueInDays),
  });
  const lastField = useRef<{ field: TemplateField; caret: number } | null>(null);

  const save = (payload: UpdateInboundWebhookPayload) => update.mutate(payload);

  const saveName = () => {
    const name = drafts.name.trim();
    if (!name) setDrafts((value) => ({ ...value, name: webhook.name }));
    else if (name !== webhook.name) save({ name });
  };
  const saveTemplate = (field: TemplateField) => {
    const value = drafts[field].trim();
    if (value === (webhook[field] ?? '').trim()) return;
    save({ [field]: field === 'titleTemplate' ? value : value || null });
  };
  const saveDue = () => {
    const text = drafts.dueInDays.trim();
    const days = text === '' ? null : Number(text);
    if (days !== null && (!Number.isInteger(days) || days < 0)) return;
    if (days !== webhook.dueInDays) save({ dueInDays: days });
  };

  const remember = (field: TemplateField) => (event: Caret) => {
    lastField.current = { field, caret: event.currentTarget.selectionStart ?? 0 };
  };
  const templateProps = (field: TemplateField) => ({
    value: drafts[field],
    onChange: (event: { target: { value: string } }) =>
      setDrafts((value) => ({ ...value, [field]: event.target.value })),
    onSelect: remember(field),
    onBlur: (event: Caret) => {
      remember(field)(event);
      saveTemplate(field);
    },
  });

  /** Drops a field's placeholder where the cursor last was, and saves it. */
  const insert = (path: string) => {
    const target = lastField.current ?? {
      field: 'titleTemplate' as const,
      caret: drafts.titleTemplate.length,
    };
    const current = drafts[target.field];
    const caret = Math.min(target.caret, current.length);
    const placeholder = inboundPlaceholder(path);
    const before = current.slice(0, caret);
    const spaced = before && !/\s$/.test(before) ? `${before} ` : before;
    const next = `${spaced}${placeholder}${current.slice(caret)}`;
    setDrafts((value) => ({ ...value, [target.field]: next }));
    lastField.current = { field: target.field, caret: spaced.length + placeholder.length };
    save({ [target.field]: next });
  };

  const sample = recent.find((request) => isRecord(request.payload))?.payload;
  const fields = sample ? listInboundFields(sample, PICKABLE_FIELDS) : [];
  const preview = sample
    ? renderInboundTemplate(drafts.titleTemplate || INBOUND_WEBHOOK_DEFAULT_TITLE, sample).trim() ||
      `Request from ${webhook.name}`
    : null;

  // The people the List and Board offer, which the API holds a webhook to as
  // well. Whoever is set already stays listed, with why they get nothing.
  const assignee = metadata?.members.find((person) => person.id === webhook.assigneeId);
  const assigneeRefused =
    metadata !== undefined &&
    webhook.assigneeId !== null &&
    !metadata.assignees.some((person) => person.id === webhook.assigneeId);

  return (
    <div className="space-y-5">
      <Button variant="ghost" size="sm" className="-ml-2" onClick={onBack}>
        <ArrowLeft />
        All webhooks
      </Button>

      <section className="space-y-2" aria-labelledby="webhook-url">
        <div className="flex items-center justify-between gap-3">
          <h3 id="webhook-url" className="truncate text-sm font-semibold">
            {webhook.name}
          </h3>
          <label className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
            {webhook.isActive ? 'On' : 'Off'}
            <Switch
              checked={webhook.isActive}
              disabled={update.isPending}
              aria-label="Take requests at this URL"
              onCheckedChange={(isActive) => save({ isActive })}
            />
          </label>
        </div>
        <div className="flex items-center gap-2">
          <Input
            readOnly
            value={webhook.url}
            aria-label="Webhook URL"
            className="h-8 font-mono text-xs"
            onFocus={(event) => event.currentTarget.select()}
          />
          <CopyButton
            value={webhook.url}
            label="Copy the webhook URL"
            successMessage="Webhook URL copied"
            size="sm"
          />
        </div>
        <p className="text-xs text-muted-foreground">
          Anyone with this URL can add tasks to this project. In GoHighLevel, add a{' '}
          <span className="font-medium text-foreground">Webhook</span> action to a workflow, paste
          the URL, and send a test: the fields it sends show up below, ready to use.
        </p>
      </section>

      <section className="space-y-3" aria-labelledby="webhook-task">
        <h3 id="webhook-task" className="text-xs font-medium text-muted-foreground">
          Each request makes a task
        </h3>

        <Field id="webhook-name" label="Webhook name">
          <Input
            id="webhook-name"
            value={drafts.name}
            maxLength={80}
            className="h-8"
            onChange={(event) => setDrafts((value) => ({ ...value, name: event.target.value }))}
            onBlur={saveName}
          />
        </Field>

        <Field
          id="webhook-title"
          label="Task name"
          hint={
            preview === null ? (
              'Use {{ field }} for a field’s value, and || to try another when it is empty.'
            ) : (
              <>
                From the last request:{' '}
                <span className="font-medium text-foreground" data-testid="webhook-title-preview">
                  {preview}
                </span>
              </>
            )
          }
        >
          <Input
            id="webhook-title"
            maxLength={500}
            className="h-8 font-mono text-xs"
            placeholder={INBOUND_WEBHOOK_DEFAULT_TITLE}
            {...templateProps('titleTemplate')}
          />
        </Field>

        <Field
          id="webhook-description"
          label="Task description"
          hint="Leave it empty to list every field the request sends."
        >
          <Textarea
            id="webhook-description"
            maxLength={5000}
            rows={3}
            className="font-mono text-xs"
            placeholder={'Phone: {{ phone }}\nSource: {{ contact_source }}'}
            {...templateProps('descriptionTemplate')}
          />
        </Field>

        {fields.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-xs font-medium">Fields from the last request</p>
            <p className="text-xs text-muted-foreground">
              Click one to put it where the cursor was in the name, description or key.
            </p>
            <ul className="flex flex-wrap gap-1.5" aria-label="Fields from the last request">
              {fields.map((field) => (
                <li key={field.path} className="max-w-full">
                  <button
                    type="button"
                    title={field.text || '(empty)'}
                    aria-label={`Insert ${field.path}`}
                    className="max-w-full truncate rounded-md border bg-muted/40 px-2 py-0.5 font-mono text-xs hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    // Keeps the template field's focus, and so its cursor.
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => insert(field.path)}
                  >
                    {field.path}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <Field
          id="webhook-key"
          label="One task per"
          hint="A field that says what a request is about, like {{ contact_id }}. Leave it empty for a task per request."
        >
          <Input
            id="webhook-key"
            maxLength={200}
            className="h-8 font-mono text-xs"
            placeholder="{{ contact_id }}"
            {...templateProps('keyTemplate')}
          />
        </Field>

        {webhook.keyTemplate && (
          <Field id="webhook-repeat" label="When the same one comes again">
            <Select
              value={webhook.onRepeat}
              onValueChange={(next) => {
                if (next && next !== webhook.onRepeat) {
                  save({ onRepeat: next as InboundWebhookRepeat });
                }
              }}
            >
              <SelectTrigger id="webhook-repeat" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {INBOUND_WEBHOOK_REPEATS.map((repeat) => (
                  <SelectItem key={repeat} value={repeat}>
                    {INBOUND_WEBHOOK_REPEAT_LABEL[repeat]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )}

        <Field id="webhook-section" label="Add new tasks to">
          <Select
            value={webhook.sectionId ?? FIRST_SECTION}
            onValueChange={(next) => {
              // '' arrives while the project's sections load; keep what was chosen.
              if (!next) return;
              const sectionId = next === FIRST_SECTION ? null : next;
              if (sectionId !== webhook.sectionId) save({ sectionId });
            }}
          >
            <SelectTrigger id="webhook-section" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={FIRST_SECTION}>The first section</SelectItem>
              {(project?.sections ?? []).map((section) => (
                <SelectItem key={section.id} value={section.id}>
                  {section.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>

        <div className="grid grid-cols-2 gap-3">
          <Field id="webhook-assignee" label="Assign to">
            <Select
              value={webhook.assigneeId ?? NOBODY}
              onValueChange={(next) => {
                if (!next) return;
                const assigneeId = next === NOBODY ? null : next;
                if (assigneeId !== webhook.assigneeId) save({ assigneeId });
              }}
            >
              <SelectTrigger
                id="webhook-assignee"
                className="w-full"
                aria-invalid={assigneeRefused || undefined}
                aria-describedby={assigneeRefused ? 'webhook-assignee-refused' : undefined}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NOBODY}>No one</SelectItem>
                {assignablePeople(metadata?.assignees, metadata?.members, assignee).map(
                  (person) => (
                    <SelectItem key={person.id} value={person.id}>
                      {person.name}
                    </SelectItem>
                  ),
                )}
                {/* Gone from the workspace, so there is no name to show. */}
                {assigneeRefused && !assignee && webhook.assigneeId && (
                  <SelectItem value={webhook.assigneeId}>Former member</SelectItem>
                )}
              </SelectContent>
            </Select>
          </Field>

          <Field id="webhook-due" label="Due after (days)">
            <Input
              id="webhook-due"
              type="number"
              inputMode="numeric"
              min={0}
              max={INBOUND_WEBHOOK_MAX_DUE_DAYS}
              value={drafts.dueInDays}
              placeholder="No due date"
              className="h-8"
              onChange={(event) =>
                setDrafts((value) => ({ ...value, dueInDays: event.target.value }))
              }
              onBlur={saveDue}
            />
          </Field>
        </div>
        {assigneeRefused && (
          <p id="webhook-assignee-refused" className="text-xs text-destructive">
            {assignee
              ? `${assignee.name} is not a member of this project, so new tasks arrive unassigned. Add them to the project, or choose someone else.`
              : 'This person is no longer in the workspace, so new tasks arrive unassigned. Choose someone else.'}
          </p>
        )}
      </section>

      <section className="space-y-2" aria-labelledby="webhook-recent">
        <div className="flex items-baseline justify-between">
          <h3 id="webhook-recent" className="text-xs font-medium text-muted-foreground">
            Recent requests
          </h3>
          {webhook.receivedCount > 0 && (
            <span className="text-xs tabular-nums text-muted-foreground">
              {webhook.receivedCount} received
            </span>
          )}
        </div>
        {recent.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-6 text-center">
            <Webhook className="size-5 text-muted-foreground" aria-hidden="true" />
            <p className="text-sm text-muted-foreground">
              Nothing has arrived yet. Send a test from your tool.
            </p>
          </div>
        ) : (
          <ul className="space-y-1.5">
            {recent.map((request) => (
              <RecentRequest
                key={request.id}
                projectId={projectId}
                request={request}
                title={titleOf(webhook, request)}
              />
            ))}
          </ul>
        )}
      </section>

      <section className="flex flex-wrap gap-2" aria-label="Webhook actions">
        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button variant="outline" size="sm" disabled={reset.isPending}>
              <RefreshCw />
              Get a new URL
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Give this webhook a new URL?</AlertDialogTitle>
              <AlertDialogDescription>
                The current URL stops working at once. Every tool that posts to it will need the new
                one.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={() => reset.mutate()}>Get a new URL</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>

        <AlertDialog>
          <AlertDialogTrigger asChild>
            <Button variant="outline" size="sm" disabled={remove.isPending}>
              <Trash2 />
              Delete
            </Button>
          </AlertDialogTrigger>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete “{webhook.name}”?</AlertDialogTitle>
              <AlertDialogDescription>
                Its URL stops working and its requests are forgotten. The tasks it made stay.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction onClick={() => remove.mutate(webhook.id, { onSuccess: onBack })}>
                Delete
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </section>
    </div>
  );
}

function Field({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

const OUTCOME = {
  [InboundWebhookOutcome.TASK_CREATED]: {
    icon: CircleCheck,
    label: 'Task created',
    tone: 'text-emerald-600 dark:text-emerald-400',
  },
  [InboundWebhookOutcome.COMMENTED]: {
    icon: MessageSquare,
    label: 'Commented on its task',
    tone: 'text-sky-600 dark:text-sky-400',
  },
  [InboundWebhookOutcome.DUPLICATE]: {
    icon: CircleCheck,
    label: 'Already a task',
    tone: 'text-muted-foreground',
  },
  [InboundWebhookOutcome.REJECTED]: {
    icon: CircleSlash,
    label: 'Turned away',
    tone: 'text-muted-foreground',
  },
} as const;

function RecentRequest({
  projectId,
  request,
  title,
}: {
  projectId: string;
  request: InboundWebhookRequestRecord;
  title: string;
}) {
  const navigate = useNavigate();
  const outcome = OUTCOME[request.outcome] ?? OUTCOME.REJECTED;
  const Icon = outcome.icon;

  return (
    <li className="flex items-start gap-2 rounded-md border px-2.5 py-2">
      <Icon className={`mt-0.5 size-4 shrink-0 ${outcome.tone}`} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{title}</p>
        <p className="truncate text-xs text-muted-foreground">
          {outcome.label} · {formatRelativeTime(request.receivedAt)}
        </p>
        {request.reason && <p className="text-xs text-muted-foreground">{request.reason}</p>}
      </div>
      {request.taskId && (
        <Button
          variant="ghost"
          size="sm"
          className="h-7 shrink-0 px-2"
          aria-label={`Open the task from “${title}”`}
          onClick={() =>
            void navigate({
              to: '/projects/$projectId/list',
              params: { projectId },
              search: { task: request.taskId as string },
            })
          }
        >
          Open
        </Button>
      )}
    </li>
  );
}

/** A request named as the webhook's title would name its task now. */
function titleOf(webhook: InboundWebhook, request: InboundWebhookRequestRecord): string {
  if (!isRecord(request.payload)) return 'Not a JSON object';
  return (
    renderInboundTemplate(webhook.titleTemplate, request.payload).trim() ||
    `Request from ${webhook.name}`
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
