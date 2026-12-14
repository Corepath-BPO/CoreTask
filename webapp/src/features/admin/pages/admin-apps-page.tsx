import type { AsanaSyncChange, AsanaSyncChangeStatus, AsanaSyncStatus } from '@coretask/types';
import { Link } from '@tanstack/react-router';
import { RefreshCw } from 'lucide-react';
import { useMemo, useState } from 'react';

import { EmptyState } from '@/components/feedback/empty-state';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { useActiveWorkspace } from '@/features/workspaces/hooks/use-workspaces';
import { formatRelativeTime } from '@/lib/utils/format';

import {
  useAsanaSync,
  useAsanaSyncChanges,
  useDiscardPendingAsanaChanges,
  useDismissAsanaChange,
  useRetryAsanaChange,
  useUpdateAsanaSync,
} from '../hooks/use-asana-sync';

/**
 * Admin console › Apps. For now one app: Asana, synced both ways until the
 * move — live sync in from Asana, and CoreTask's changes back out to it.
 */
export function AdminAppsPage() {
  const { workspace } = useActiveWorkspace();
  const { data: status, isLoading } = useAsanaSync(workspace?.id);

  if (isLoading || !workspace) {
    return (
      <Card>
        <CardContent className="space-y-3 py-6">
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-2/3" />
        </CardContent>
      </Card>
    );
  }

  if (!status?.available) {
    return (
      <EmptyState
        icon={RefreshCw}
        title="Asana sync is not set up here"
        description={
          status?.reason ?? 'Syncing happens in the workspace that holds the Asana import.'
        }
        action={
          <Button asChild>
            <Link to="/integrations/asana">Open Integrations › Asana</Link>
          </Button>
        }
      />
    );
  }

  return (
    <div className="space-y-6">
      <AsanaSyncCard workspaceId={workspace.id} status={status} />
      <AsanaChangesCard workspaceId={workspace.id} />
    </div>
  );
}

function AsanaSyncCard({ workspaceId, status }: { workspaceId: string; status: AsanaSyncStatus }) {
  const update = useUpdateAsanaSync(workspaceId);
  const discard = useDiscardPendingAsanaChanges(workspaceId);
  const { fromAsana, toAsana } = status;

  // The choice being made, until it is saved or cancelled; the server's otherwise.
  const [draft, setDraft] = useState<{ allProjects: boolean; chosen: Set<string> } | null>(null);
  const [confirming, setConfirming] = useState(false);
  const saved = useMemo(() => new Set(toAsana.projectIds), [toAsana.projectIds]);
  const allProjects = draft?.allProjects ?? toAsana.allProjects;
  const chosen = draft?.chosen ?? saved;

  const dirty =
    draft !== null &&
    (allProjects !== toAsana.allProjects ||
      chosen.size !== saved.size ||
      [...saved].some((id) => !chosen.has(id)));
  const scope = { allProjects, projectIds: [...chosen] };
  const nothingChosen = !allProjects && chosen.size === 0;
  // Archived ones last: an old project is often the one kept for testing.
  const projects = [
    ...status.projects.filter((project) => !project.archived),
    ...status.projects.filter((project) => project.archived),
  ];
  const save = (input: Parameters<typeof update.mutate>[0]) =>
    update.mutate(input, { onSuccess: () => setDraft(null) });

  const setAllProjects = (value: boolean) => setDraft({ allProjects: value, chosen });
  const toggle = (projectId: string, on: boolean) => {
    const next = new Set(chosen);
    if (on) next.add(projectId);
    else next.delete(projectId);
    setDraft({ allProjects, chosen: next });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Asana sync</CardTitle>
        <CardDescription>
          CoreTask and Asana kept in step until the move. Super admins only.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <section aria-labelledby="from-asana" className="space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 id="from-asana" className="font-medium">
              Changes from Asana
            </h3>
            <Badge variant={fromAsana.enabled ? 'success' : 'muted'}>
              {fromAsana.enabled ? 'On' : 'Off'}
            </Badge>
          </div>
          <p className="text-sm text-muted-foreground">
            {fromAsana.enabled
              ? liveState(fromAsana)
              : 'Live sync is off, so Asana’s changes wait for the next full sync.'}{' '}
            <Link
              to="/integrations/asana"
              className="text-foreground underline-offset-4 hover:underline"
            >
              Switched on and off on Integrations › Asana
            </Link>
          </p>
          {fromAsana.lastError && (
            <p className="text-sm text-destructive">Last problem: {fromAsana.lastError}</p>
          )}
        </section>

        <section aria-labelledby="to-asana" className="space-y-4 border-t border-border pt-6">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0 space-y-1">
              <label id="to-asana" htmlFor="asana-write-back" className="font-medium">
                Send changes made here to Asana
              </label>
              <p className="text-sm text-muted-foreground">
                Tasks and subtasks made, renamed, described, completed, assigned, dated or moved in
                the projects below, their custom fields and tags, comments and files, go to Asana
                within seconds. Asana shows them as made by the account its token belongs to. While
                a project sends, CoreTask’s rules there stand down and Asana’s run instead. Deleting
                here leaves Asana alone.
              </p>
            </div>
            <Switch
              id="asana-write-back"
              checked={toAsana.enabled}
              disabled={
                update.isPending || (!toAsana.enabled && (!fromAsana.enabled || nothingChosen))
              }
              onCheckedChange={(on) =>
                on ? setConfirming(true) : update.mutate({ enabled: false })
              }
            />
          </div>
          {!toAsana.enabled && !fromAsana.enabled && (
            <p className="text-sm text-muted-foreground">Switch live sync on first.</p>
          )}

          <fieldset className="space-y-2" disabled={update.isPending}>
            <legend className="text-sm font-medium">Which projects send</legend>
            <label className="flex cursor-pointer items-start gap-2.5 text-sm">
              <input
                type="radio"
                name="asana-scope"
                checked={!allProjects}
                onChange={() => setAllProjects(false)}
                className="mt-0.5 accent-primary"
              />
              <span>
                <span className="font-medium">Only these projects</span>
                <span className="block text-xs text-muted-foreground">
                  Start with a project kept for testing.
                </span>
              </span>
            </label>
            {!allProjects && (
              <ul className="ml-6 max-h-64 space-y-1.5 overflow-y-auto rounded-lg border border-border p-3">
                {projects.map((project) => (
                  <li key={project.id}>
                    <label className="flex cursor-pointer items-center gap-2 text-sm">
                      <Checkbox
                        checked={chosen.has(project.id)}
                        onCheckedChange={(on) => toggle(project.id, on === true)}
                        aria-label={project.name}
                      />
                      <span className="truncate">{project.name}</span>
                      {project.archived && <Badge variant="muted">Archived</Badge>}
                    </label>
                  </li>
                ))}
              </ul>
            )}
            <label className="flex cursor-pointer items-start gap-2.5 text-sm">
              <input
                type="radio"
                name="asana-scope"
                checked={allProjects}
                onChange={() => setAllProjects(true)}
                className="mt-0.5 accent-primary"
              />
              <span>
                <span className="font-medium">Every project from Asana</span>
                <span className="block text-xs text-muted-foreground">
                  All {status.projects.length} of them, and any that come across later.
                </span>
              </span>
            </label>
          </fieldset>
          {dirty && (
            <div className="flex gap-2">
              <Button
                size="sm"
                disabled={update.isPending || (toAsana.enabled && nothingChosen)}
                onClick={() => save(scope)}
              >
                Save projects
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
                Cancel
              </Button>
            </div>
          )}

          <ul className="space-y-1 text-sm text-muted-foreground">
            {toAsana.enabled && <li>{sendState(toAsana)}</li>}
            {toAsana.enabled && toAsana.enabledBy && toAsana.enabledAt && (
              <li>
                Switched on by {toAsana.enabledBy.name} {formatRelativeTime(toAsana.enabledAt)}
              </li>
            )}
            {toAsana.lastError && toAsana.lastErrorAt && (
              <li className="text-destructive">
                Last refused {formatRelativeTime(toAsana.lastErrorAt)}: {toAsana.lastError}
              </li>
            )}
          </ul>
          {!toAsana.enabled && toAsana.counts.pending > 0 && (
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border p-3 text-sm">
              <span>
                {toAsana.counts.pending}{' '}
                {toAsana.counts.pending === 1 ? 'change is' : 'changes are'} held while sending is
                off. They go when it is back on.
              </span>
              <Button
                size="sm"
                variant="outline"
                disabled={discard.isPending}
                onClick={() => discard.mutate()}
              >
                Discard them
              </Button>
            </div>
          )}
        </section>
      </CardContent>

      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Send changes made here to Asana?</AlertDialogTitle>
            <AlertDialogDescription>
              {allProjects
                ? `Every project from Asana (${status.projects.length})`
                : `${chosen.size} ${chosen.size === 1 ? 'project' : 'projects'}`}{' '}
              will change in Asana as people work here, and Asana will notify people as it usually
              does. CoreTask’s rules in {allProjects || chosen.size !== 1 ? 'them' : 'it'} stand
              down, and Asana’s run instead.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => save({ enabled: true, ...scope })}>
              Start sending
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

function AsanaChangesCard({ workspaceId }: { workspaceId: string }) {
  const { data: changes, isLoading } = useAsanaSyncChanges(workspaceId);
  const retry = useRetryAsanaChange(workspaceId);
  const dismiss = useDismissAsanaChange(workspaceId);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Changes for Asana</CardTitle>
        <CardDescription>
          Waiting to go, or kept back: refused by Asana, changed there first, or not something Asana
          has. Each also says so on its task.
        </CardDescription>
      </CardHeader>
      <CardContent className="pt-0">
        {isLoading ? (
          <Skeleton className="h-16 w-full" />
        ) : (changes ?? []).length === 0 ? (
          <p className="text-sm text-muted-foreground">
            Nothing waiting, and nothing needs a look.
          </p>
        ) : (
          <ul
            className="divide-y divide-border rounded-lg border border-border"
            aria-label="Changes for Asana"
          >
            {(changes ?? []).map((change) => (
              <li key={change.id} className="flex flex-wrap items-start gap-3 p-3 text-sm">
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge status={change.status} />
                    {change.project ? (
                      <Link
                        to="/projects/$projectId/list"
                        params={{ projectId: change.project.id }}
                        search={{ task: change.task.id }}
                        className="truncate font-medium hover:underline"
                      >
                        {change.task.title}
                      </Link>
                    ) : (
                      <span className="truncate font-medium">{change.task.title}</span>
                    )}
                  </div>
                  <p className="text-muted-foreground">
                    {describeChange(change)}
                    {change.actor ? ` by ${change.actor.name}` : ''} ·{' '}
                    {formatRelativeTime(change.createdAt)}
                    {change.project ? ` · ${change.project.name}` : ''}
                  </p>
                  {change.reason && <p className="text-muted-foreground">{change.reason}</p>}
                </div>
                {(change.status === 'FAILED' ||
                  change.status === 'CONFLICT' ||
                  change.status === 'SKIPPED' ||
                  change.status === 'PENDING') && (
                  <div className="flex gap-2">
                    {change.status !== 'PENDING' && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={retry.isPending}
                        onClick={() => retry.mutate(change.id)}
                      >
                        Try again
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={dismiss.isPending}
                      onClick={() => dismiss.mutate(change.id)}
                    >
                      Dismiss
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

const STATUS: Record<
  AsanaSyncChangeStatus,
  { label: string; variant: 'muted' | 'destructive' | 'warning' | 'secondary' | 'success' }
> = {
  PENDING: { label: 'Waiting', variant: 'muted' },
  SENDING: { label: 'Sending', variant: 'muted' },
  SENT: { label: 'Sent', variant: 'success' },
  SKIPPED: { label: 'Skipped', variant: 'secondary' },
  CONFLICT: { label: 'Changed in Asana first', variant: 'warning' },
  FAILED: { label: 'Refused', variant: 'destructive' },
  DISMISSED: { label: 'Dismissed', variant: 'muted' },
};

function StatusBadge({ status }: { status: AsanaSyncChangeStatus }) {
  const { label, variant } = STATUS[status];
  return <Badge variant={variant}>{label}</Badge>;
}

const FIELD: Record<string, string> = {
  name: 'name',
  notes: 'description',
  completed: 'completion',
  assignee: 'assignee',
  due: 'due date',
  start: 'start date',
  section: 'section',
  tags: 'tags',
};

/** A change's field in words; custom fields go by `custom:<field id>`. */
function fieldLabel(field: string): string {
  return field.startsWith('custom:') ? 'custom fields' : (FIELD[field] ?? field);
}

function describeChange(change: AsanaSyncChange): string {
  switch (change.kind) {
    case 'CREATE_TASK':
      return 'Made the task';
    case 'MOVE_TASK':
      return 'Moved it';
    case 'ADD_COMMENT':
      return 'Commented';
    case 'ADD_ATTACHMENT':
      return 'Attached a file';
    case 'ARCHIVE_TASK':
      return 'Archived it (deleted in Asana)';
    default:
      return `Changed the ${[...new Set(change.fields.map(fieldLabel))].join(', ')}`;
  }
}

function liveState(fromAsana: AsanaSyncStatus['fromAsana']): string {
  const parts = [
    fromAsana.lastPolledAt
      ? `Checked Asana ${formatRelativeTime(fromAsana.lastPolledAt)}`
      : 'Waiting for the first check',
    `${fromAsana.changesToday} ${fromAsana.changesToday === 1 ? 'task' : 'tasks'} updated today.`,
  ];
  return parts.join(' · ');
}

function sendState(toAsana: AsanaSyncStatus['toAsana']): string {
  const parts = [
    toAsana.lastSentAt ? `Last sent ${formatRelativeTime(toAsana.lastSentAt)}` : 'Nothing sent yet',
    `${toAsana.sentToday} today`,
  ];
  if (toAsana.counts.pending > 0) parts.push(`${toAsana.counts.pending} waiting`);
  return parts.join(' · ');
}
