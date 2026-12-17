import { WorkspaceRole, hasAtLeastRole } from '@coretask/contracts';
import type { ResendInvitesPayload, WorkspaceInvitation, WorkspaceMember } from '@coretask/types';
import { useNavigate } from '@tanstack/react-router';
import { MailPlus, Send, Users, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';

import { PageHeader } from '@/components/common/page-header';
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
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Skeleton } from '@/components/ui/skeleton';
import {
  useActiveWorkspace,
  useWorkspaceMembers,
} from '@/features/workspaces/hooks/use-workspaces';
import { queryClient, queryKeys } from '@/lib/api/query-client';
import { formatRelativeTime, humanizeEnum } from '@/lib/utils';
import { useCurrentUser } from '@/stores/auth.store';
import { useWorkspaceStore } from '@/stores/workspace.store';

import { InviteMemberDialog } from '../components/invite-member-dialog';
import { MemberRow } from '../components/member-row';
import {
  useInvitations,
  useMembersAwaitingSignIn,
  useResendInvites,
  useRevokeInvitation,
} from '../hooks/use-invitations';
import { useLeaveWorkspace } from '../hooks/use-members';

const NO_IDS: ReadonlySet<string> = new Set();

export function MembersPage() {
  const { workspace, isLoading: workspaceLoading } = useActiveWorkspace();
  const workspaceId = workspace?.id;
  const currentUser = useCurrentUser();

  const role = (workspace?.role ?? WorkspaceRole.GUEST) as WorkspaceRole;
  const canInvite = hasAtLeastRole(role, WorkspaceRole.ADMIN);

  const { data: members, isLoading: membersLoading } = useWorkspaceMembers(workspaceId);
  // Listing invitations is an administrator's view; asking as anyone else would
  // be a guaranteed 403, so the query is not even started. The same goes for
  // who has never signed in.
  const { data: invitations, isLoading: invitationsLoading } = useInvitations(
    workspaceId,
    canInvite,
  );
  const { data: awaitingSignIn } = useMembersAwaitingSignIn(workspaceId, canInvite);

  const [inviting, setInviting] = useState(false);
  const [leaving, setLeaving] = useState<WorkspaceMember | null>(null);

  const resend = useResendInvites(workspaceId);
  const [pickedMembers, setPickedMembers] = useState<ReadonlySet<string>>(NO_IDS);
  const [pickedInvitations, setPickedInvitations] = useState<ReadonlySet<string>>(NO_IDS);

  /*
   * Who can be sent something, and who of them is ticked. A tick on someone
   * who has since signed in, or an invitation since accepted, simply stops
   * counting: the selection is read through what is still on offer.
   */
  const awaiting = useMemo(
    () => new Map((awaitingSignIn ?? []).map((entry) => [entry.memberId, entry])),
    [awaitingSignIn],
  );
  const awaitingIds = useMemo(
    () => (members ?? []).map((member) => member.id).filter((id) => awaiting.has(id)),
    [members, awaiting],
  );
  const invitationIds = useMemo(
    () => (invitations ?? []).map((invitation) => invitation.id),
    [invitations],
  );
  const chosenMembers = awaitingIds.filter((id) => pickedMembers.has(id));
  const chosenInvitations = invitationIds.filter((id) => pickedInvitations.has(id));
  const chosenCount = chosenMembers.length + chosenInvitations.length;

  const clearSelection = () => {
    setPickedMembers(NO_IDS);
    setPickedInvitations(NO_IDS);
  };

  const send = (payload: ResendInvitesPayload, afterwards?: () => void) =>
    resend.mutate(payload, { onSuccess: afterwards });

  const leaveWorkspace = useLeaveWorkspace(workspaceId);
  const navigate = useNavigate();
  const setActiveWorkspaceId = useWorkspaceStore((state) => state.setActiveWorkspaceId);

  const confirmLeave = () => {
    if (!leaving) return;

    leaveWorkspace.mutate(leaving.id, {
      onSuccess: async () => {
        setLeaving(null);
        // Nothing here is readable any more, so clear the selection and let the
        // workspace switcher pick whatever is left.
        setActiveWorkspaceId(null);
        await queryClient.invalidateQueries({ queryKey: queryKeys.workspaces.all });
        await navigate({ to: '/' });
        toast.success('You left the workspace');
      },
    });
  };

  if (workspaceLoading) return <MembersSkeleton />;

  if (!workspace) {
    return (
      <EmptyState
        icon={Users}
        title="No workspace yet"
        description="Create a workspace before inviting anyone to it."
        className="mt-10"
      />
    );
  }

  const memberCount = members?.length ?? 0;
  const selectColumn = canInvite && awaitingIds.length > 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title="Members"
        description={`People with access to ${workspace.name}.`}
        actions={
          canInvite ? (
            <Button onClick={() => setInviting(true)}>
              <MailPlus className="size-4" aria-hidden="true" />
              Invite
            </Button>
          ) : undefined
        }
      />

      <Card>
        <CardHeader>
          <CardTitle>Members</CardTitle>
          <CardDescription>
            {memberCount} {memberCount === 1 ? 'person' : 'people'}
            {selectColumn && ` · ${awaitingIds.length} not signed in yet`}
          </CardDescription>
          {selectColumn && (
            <CardAction>
              <SelectAll
                label="Select everyone who has not signed in"
                text="Select all not signed in"
                ids={awaitingIds}
                picked={pickedMembers}
                onChange={setPickedMembers}
              />
            </CardAction>
          )}
        </CardHeader>
        <CardContent className="px-0 pt-0">
          {membersLoading ? (
            <div className="space-y-3 px-5 pb-4">
              {Array.from({ length: 3 }).map((_, index) => (
                <Skeleton key={index} className="h-9 w-full" />
              ))}
            </div>
          ) : (
            <ul aria-label="Workspace members" className="divide-y">
              {(members ?? []).map((member) => {
                const pending = canInvite ? awaiting.get(member.id) : undefined;
                return (
                  <MemberRow
                    key={member.id}
                    member={member}
                    workspaceId={workspaceId}
                    actorRole={role}
                    isSelf={member.user.id === currentUser?.id}
                    onLeave={setLeaving}
                    selectColumn={selectColumn}
                    invite={
                      pending && {
                        lastSentAt: pending.lastSentAt,
                        selected: pickedMembers.has(member.id),
                        onSelectedChange: (on) =>
                          setPickedMembers((picked) => toggled(picked, member.id, on)),
                        onResend: () => send({ memberIds: [member.id] }),
                        busy: resend.isPending,
                      }
                    }
                  />
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      {canInvite && (
        <Card>
          <CardHeader>
            <CardTitle>Pending invitations</CardTitle>
            <CardDescription>
              Links expire a week after they are sent. Resending makes a new one; revoking one stops
              it working immediately.
            </CardDescription>
            {invitationIds.length > 0 && (
              <CardAction>
                <SelectAll
                  label="Select every pending invitation"
                  text="Select all"
                  ids={invitationIds}
                  picked={pickedInvitations}
                  onChange={setPickedInvitations}
                />
              </CardAction>
            )}
          </CardHeader>
          <CardContent className="px-0 pt-0">
            {invitationsLoading ? (
              <div className="space-y-3 px-5 pb-4">
                {Array.from({ length: 2 }).map((_, index) => (
                  <Skeleton key={index} className="h-9 w-full" />
                ))}
              </div>
            ) : (invitations ?? []).length === 0 ? (
              <p className="px-5 pb-5 text-sm text-muted-foreground">
                Nobody is waiting on an invitation.
              </p>
            ) : (
              <ul aria-label="Pending invitations" className="divide-y">
                {(invitations ?? []).map((invitation) => (
                  <InvitationRow
                    key={invitation.id}
                    invitation={invitation}
                    workspaceId={workspaceId}
                    selected={pickedInvitations.has(invitation.id)}
                    onSelectedChange={(on) =>
                      setPickedInvitations((picked) => toggled(picked, invitation.id, on))
                    }
                    onResend={() => send({ invitationIds: [invitation.id] })}
                    resending={resend.isPending}
                  />
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      )}

      {canInvite && chosenCount > 0 && (
        <ResendBar
          count={chosenCount}
          pending={resend.isPending}
          onResend={() =>
            send(
              {
                ...(chosenMembers.length > 0 && { memberIds: chosenMembers }),
                ...(chosenInvitations.length > 0 && { invitationIds: chosenInvitations }),
              },
              clearSelection,
            )
          }
          onClear={clearSelection}
        />
      )}

      <InviteMemberDialog
        open={inviting}
        onOpenChange={setInviting}
        workspaceId={workspaceId}
        actorRole={role}
      />

      {/* Leaving is handled here rather than in the row: it navigates away, and
          the row it belongs to stops existing the moment it succeeds. */}
      <AlertDialog open={leaving !== null} onOpenChange={(open) => !open && setLeaving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Leave {workspace.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              You lose access immediately, and your open tasks and tickets are unassigned. You will
              need a fresh invitation to come back.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirmLeave}>Leave</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function toggled(picked: ReadonlySet<string>, id: string, on: boolean): ReadonlySet<string> {
  const next = new Set(picked);
  if (on) next.add(id);
  else next.delete(id);
  return next;
}

/** A card's "tick them all": ticked, partly ticked, or not, from what is picked. */
function SelectAll({
  label,
  text,
  ids,
  picked,
  onChange,
}: {
  label: string;
  text: string;
  ids: string[];
  picked: ReadonlySet<string>;
  onChange: (picked: ReadonlySet<string>) => void;
}) {
  const count = ids.filter((id) => picked.has(id)).length;
  const checked = count === 0 ? false : count === ids.length ? true : 'indeterminate';

  return (
    <label className="flex cursor-pointer items-center gap-2 text-sm text-muted-foreground">
      <Checkbox
        checked={checked}
        onCheckedChange={() => onChange(checked === true ? NO_IDS : new Set(ids))}
        aria-label={label}
      />
      {text}
    </label>
  );
}

/** Floats over the page while anyone is ticked, like the bulk bar on a project. */
function ResendBar({
  count,
  pending,
  onResend,
  onClear,
}: {
  count: number;
  pending: boolean;
  onResend: () => void;
  onClear: () => void;
}) {
  return createPortal(
    <div
      role="toolbar"
      aria-label="Selected people"
      className="fixed bottom-6 left-1/2 z-[35] flex -translate-x-1/2 items-center gap-2 rounded-full border bg-popover px-3 py-1.5 text-popover-foreground shadow-lg"
    >
      <span className="mx-1 whitespace-nowrap text-sm font-medium tabular-nums">
        {count} selected
      </span>
      <Button size="sm" className="rounded-full" loading={pending} onClick={onResend}>
        <Send className="size-4" aria-hidden="true" />
        {count === 1 ? 'Resend invite' : `Resend ${count} invites`}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        className="rounded-full"
        disabled={pending}
        onClick={onClear}
        aria-label="Clear the selection"
      >
        <X className="size-4" aria-hidden="true" />
      </Button>
    </div>,
    document.body,
  );
}

function InvitationRow({
  invitation,
  workspaceId,
  selected,
  onSelectedChange,
  onResend,
  resending,
}: {
  invitation: WorkspaceInvitation;
  workspaceId: string | undefined;
  selected: boolean;
  onSelectedChange: (selected: boolean) => void;
  onResend: () => void;
  resending: boolean;
}) {
  const revoke = useRevokeInvitation(workspaceId);

  return (
    <li className="flex flex-wrap items-center gap-3 px-5 py-3">
      <div className="flex w-4 shrink-0 justify-center">
        <Checkbox
          checked={selected}
          onCheckedChange={(checked) => onSelectedChange(checked === true)}
          aria-label={`Select the invitation to ${invitation.email}`}
        />
      </div>

      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">{invitation.email}</p>
        <p className="truncate text-xs text-muted-foreground">
          {invitation.invitedBy ? `Invited by ${invitation.invitedBy.name} · ` : ''}
          {invitation.expired ? 'Expired' : `Expires ${formatRelativeTime(invitation.expiresAt)}`}
        </p>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {invitation.project && (
          <Badge variant="outline" title={`Joins the ${invitation.project.name} project`}>
            {invitation.project.name}
          </Badge>
        )}
        {invitation.team && (
          <Badge variant="outline" className="gap-1">
            <span
              aria-hidden="true"
              className="size-2 rounded-full"
              style={{ backgroundColor: invitation.team.color }}
            />
            {invitation.team.name}
          </Badge>
        )}
        <Badge variant={invitation.expired ? 'muted' : 'secondary'}>
          {humanizeEnum(invitation.role)}
        </Badge>
        <Button
          variant="outline"
          size="sm"
          disabled={resending}
          onClick={onResend}
          aria-label={`Resend the invitation to ${invitation.email}`}
        >
          <Send className="size-4" aria-hidden="true" />
          Resend
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="text-muted-foreground hover:text-destructive"
          disabled={revoke.isPending}
          onClick={() => revoke.mutate(invitation.id)}
          aria-label={`Revoke the invitation to ${invitation.email}`}
        >
          <X className="size-4" aria-hidden="true" />
          Revoke
        </Button>
      </div>
    </li>
  );
}

function MembersSkeleton() {
  return (
    <div role="status" aria-live="polite" className="space-y-6">
      <span className="sr-only">Loading members</span>
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-56 w-full" />
    </div>
  );
}
