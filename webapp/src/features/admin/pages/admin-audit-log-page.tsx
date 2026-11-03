import { ACTIVITY_ACTIONS, AdminAuditCategory, type ActivityAction } from '@coretask/contracts';
import type { AdminAuditEntry } from '@coretask/types';
import { ChevronDown, ChevronRight, Download, ScrollText } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';

import { EmptyState } from '@/components/feedback/empty-state';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { describeUserAgent } from '@/features/settings/lib/user-agent';
import { useActiveWorkspace } from '@/features/workspaces/hooks/use-workspaces';
import { ApiError } from '@/lib/api/api-error';
import { cn, formatRelativeTime, humanizeEnum, initials } from '@/lib/utils';

import { adminApi, type AuditFilter } from '../api/admin.api';
import { useAdminAuditLog, useAdminMembers, useAdminSignIns } from '../hooks/use-admin';

type View = 'changes' | 'sign-ins';
const ANYONE = 'ANYONE';
const ANY_ACTION = 'ANY';

const exact = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/**
 * The audit log: the workspace's administrative changes, or every change,
 * filterable by person, kind and date, with the members' recent sign-ins
 * alongside, as in Asana's console.
 */
export function AdminAuditLogPage() {
  const [view, setView] = useState<View>('changes');

  return (
    <div className="space-y-4">
      <div
        role="tablist"
        aria-label="Audit log view"
        className="inline-flex rounded-lg border p-0.5"
      >
        {(
          [
            ['changes', 'Changes'],
            ['sign-ins', 'Sign-ins'],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={view === value}
            onClick={() => setView(value)}
            className={cn(
              'rounded-md px-3 py-1 text-sm transition-colors',
              'focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40',
              view === value
                ? 'bg-primary/10 font-medium text-primary'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {label}
          </button>
        ))}
      </div>
      {view === 'changes' ? <ChangesView /> : <SignInsView />}
    </div>
  );
}

function ChangesView() {
  const { workspace } = useActiveWorkspace();
  const workspaceId = workspace?.id;
  const { data: members } = useAdminMembers(workspaceId);
  const [filter, setFilter] = useState<AuditFilter>({ category: AdminAuditCategory.ADMIN });
  const [exporting, setExporting] = useState(false);
  const log = useAdminAuditLog(workspaceId, filter);
  const entries = useMemo(() => log.data?.pages.flatMap((page) => page.items) ?? [], [log.data]);

  const set = (patch: Partial<AuditFilter>) => setFilter((current) => ({ ...current, ...patch }));

  const exportCsv = async () => {
    if (!workspaceId) return;
    setExporting(true);
    try {
      const { blob, filename, truncated } = await adminApi.auditLogCsv(workspaceId, filter);
      const href = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = href;
      link.download = filename;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(href), 1000);
      if (truncated) {
        toast.message(
          'The export stopped at the newest 10,000 lines. Narrow the dates for the rest.',
        );
      }
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : 'Could not export the audit log.');
    } finally {
      setExporting(false);
    }
  };

  return (
    <Card>
      <CardHeader className="gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1.5">
          <CardTitle>Changes</CardTitle>
          <CardDescription>
            {filter.category === AdminAuditCategory.ADMIN
              ? 'People, teams, keys, webhooks, workspace settings and project membership.'
              : 'Every change recorded in this workspace, private projects included.'}
          </CardDescription>
        </div>
        <Button variant="outline" onClick={() => void exportCsv()} disabled={exporting}>
          <Download className="size-4" aria-hidden="true" />
          Export CSV
        </Button>
      </CardHeader>
      <CardContent className="space-y-4 pt-0">
        <div className="flex flex-wrap gap-2">
          <Select
            value={filter.category}
            onValueChange={(value) => set({ category: value as AdminAuditCategory })}
          >
            <SelectTrigger aria-label="What to show" className="w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={AdminAuditCategory.ADMIN}>Admin and security</SelectItem>
              <SelectItem value={AdminAuditCategory.ALL}>Everything</SelectItem>
            </SelectContent>
          </Select>
          <Select
            value={filter.actorId ?? ANYONE}
            onValueChange={(value) => set({ actorId: value === ANYONE ? undefined : value })}
          >
            <SelectTrigger aria-label="Filter by person" className="w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ANYONE}>Anyone</SelectItem>
              {(members ?? []).map((member) => (
                <SelectItem key={member.user.id} value={member.user.id}>
                  {member.user.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={filter.action ?? ANY_ACTION}
            onValueChange={(value) =>
              set({ action: value === ANY_ACTION ? undefined : (value as ActivityAction) })
            }
          >
            <SelectTrigger aria-label="Filter by kind of change" className="w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ANY_ACTION}>Any kind of change</SelectItem>
              {ACTIVITY_ACTIONS.map((action) => (
                <SelectItem key={action} value={action}>
                  {humanizeEnum(action)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Input
            type="date"
            aria-label="From"
            className="w-40"
            value={filter.from ?? ''}
            max={filter.to}
            onChange={(event) => set({ from: event.target.value || undefined })}
          />
          <Input
            type="date"
            aria-label="To"
            className="w-40"
            value={filter.to ?? ''}
            min={filter.from}
            onChange={(event) => set({ to: event.target.value || undefined })}
          />
        </div>

        {log.isLoading ? (
          <div className="space-y-3">
            {Array.from({ length: 5 }).map((_, index) => (
              <Skeleton key={index} className="h-10 w-full" />
            ))}
          </div>
        ) : entries.length === 0 ? (
          <EmptyState
            icon={ScrollText}
            title="Nothing recorded"
            description="No change matches these filters."
          />
        ) : (
          <ol aria-label="Audit log" className="divide-y rounded-lg border">
            {entries.map((entry) => (
              <AuditRow key={entry.id} entry={entry} />
            ))}
          </ol>
        )}

        {log.hasNextPage && (
          <Button
            variant="outline"
            className="w-full"
            disabled={log.isFetchingNextPage}
            onClick={() => void log.fetchNextPage()}
          >
            {log.isFetchingNextPage ? 'Loading…' : 'Load more'}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

function AuditRow({ entry }: { entry: AdminAuditEntry }) {
  const [open, setOpen] = useState(false);
  const details = entry.metadata && Object.keys(entry.metadata).length > 0 ? entry.metadata : null;

  return (
    <li className="px-4 py-3">
      <div className="flex flex-wrap items-start gap-3">
        <Avatar className="size-7 shrink-0">
          {entry.actor?.avatarUrl && <AvatarImage src={entry.actor.avatarUrl} alt="" />}
          <AvatarFallback className="text-[10px]">
            {entry.actor ? initials(entry.actor.name) : 'CT'}
          </AvatarFallback>
        </Avatar>
        <div className="min-w-0 flex-1">
          <p className="text-sm">
            <span className="font-medium">{entry.actor?.name ?? 'CoreTask'}</span>{' '}
            <span className="text-muted-foreground">{lowerFirst(entry.summary)}</span>
          </p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <time dateTime={entry.createdAt} title={exact(entry.createdAt)}>
              {formatRelativeTime(entry.createdAt)}
            </time>
            <Badge variant="secondary" className="text-[10px]">
              {humanizeEnum(entry.action)}
            </Badge>
            <span>{humanizeEnum(entry.entity)}</span>
            {entry.subject && <span>· {entry.subject.name}</span>}
            {entry.project && <span>· {entry.project.name}</span>}
          </p>
        </div>
        {details && (
          <Button
            variant="ghost"
            size="sm"
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
          >
            {open ? (
              <ChevronDown className="size-4" aria-hidden="true" />
            ) : (
              <ChevronRight className="size-4" aria-hidden="true" />
            )}
            Details
          </Button>
        )}
      </div>
      {open && details && (
        <pre className="mt-2 max-h-64 overflow-auto rounded-md bg-muted p-3 text-xs">
          {JSON.stringify(details, null, 2)}
        </pre>
      )}
    </li>
  );
}

function SignInsView() {
  const { workspace } = useActiveWorkspace();
  const { data: signIns, isLoading } = useAdminSignIns(workspace?.id);

  return (
    <Card>
      <CardHeader>
        <CardTitle>Sign-ins</CardTitle>
        <CardDescription>
          The latest sessions of this workspace’s people, anywhere in CoreTask. Failed sign-ins are
          not recorded.
        </CardDescription>
      </CardHeader>
      <CardContent className="pt-0">
        {isLoading ? (
          <Skeleton className="h-40 w-full" />
        ) : (signIns ?? []).length === 0 ? (
          <EmptyState
            icon={ScrollText}
            title="No sign-ins yet"
            description="Nobody in this workspace has signed in."
          />
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border">
            <table className="w-full min-w-[760px] text-sm" aria-label="Sign-ins">
              <thead>
                <tr className="border-b border-border bg-muted/40 text-left">
                  {['Person', 'How', 'Signed in', 'Last active', 'Device', 'IP address', ''].map(
                    (header, index) => (
                      <th
                        key={index}
                        scope="col"
                        className="px-3 py-2 text-xs font-medium text-muted-foreground"
                      >
                        {header || <span className="sr-only">Status</span>}
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {(signIns ?? []).map((signIn) => (
                  <tr key={signIn.sessionId} className="border-b border-border last:border-0">
                    <td className="px-3 py-2.5">
                      <p className="font-medium">{signIn.user.name}</p>
                      <p className="text-xs text-muted-foreground">{signIn.user.email}</p>
                    </td>
                    <td className="px-3 py-2.5 text-muted-foreground">
                      {humanizeEnum(signIn.method)}
                    </td>
                    <td className="px-3 py-2.5 tabular-nums text-muted-foreground">
                      <time dateTime={signIn.startedAt} title={exact(signIn.startedAt)}>
                        {formatRelativeTime(signIn.startedAt)}
                      </time>
                    </td>
                    <td className="px-3 py-2.5 tabular-nums text-muted-foreground">
                      <time dateTime={signIn.lastSeenAt} title={exact(signIn.lastSeenAt)}>
                        {formatRelativeTime(signIn.lastSeenAt)}
                      </time>
                    </td>
                    <td className="px-3 py-2.5 text-muted-foreground">
                      {describeUserAgent(signIn.userAgent)}
                    </td>
                    <td className="px-3 py-2.5 font-mono text-xs text-muted-foreground">
                      {signIn.ipAddress ?? '—'}
                    </td>
                    <td className="px-3 py-2.5">
                      <Badge variant={signIn.active ? 'success' : 'muted'}>
                        {signIn.active ? 'Signed in' : 'Ended'}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * "Deactivated a member" reads as "Ernie deactivated a member" after a name.
 * Left alone when it starts with an acronym, so "SAML" stays "SAML".
 */
function lowerFirst(text: string): string {
  return /^[A-Z][a-z]/.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}
