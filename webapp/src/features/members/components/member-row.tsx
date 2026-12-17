import { WorkspaceRole, canManageMember, grantableRoles } from '@coretask/contracts';
import type { WorkspaceMember } from '@coretask/types';
import { Crown, LogOut, MoreHorizontal, Send, UserMinus } from 'lucide-react';
import { useState } from 'react';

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
import { OutOfOfficeHint } from '@/components/data-display/out-of-office';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { formatDate, formatRelativeTime, humanizeEnum, initials } from '@/lib/utils';

import { useRemoveMember, useTransferOwnership, useUpdateMemberRole } from '../hooks/use-members';

/**
 * For someone who has never signed in, shown to an administrator: they can be
 * sent a link to set up their account, alone or with others.
 */
export interface MemberInvite {
  /** When the last link went to them; null when none has. */
  lastSentAt: string | null;
  selected: boolean;
  onSelectedChange: (selected: boolean) => void;
  onResend: () => void;
  busy: boolean;
}

interface MemberRowProps {
  member: WorkspaceMember;
  workspaceId: string | undefined;
  /** The viewer's role, which decides everything offered here. */
  actorRole: WorkspaceRole;
  isSelf: boolean;
  onLeave: (member: WorkspaceMember) => void;
  /** Keeps a column for the checkbox, so rows with one and rows without line up. */
  selectColumn?: boolean;
  invite?: MemberInvite;
}

type Confirmation = 'remove' | 'transfer' | null;

export function MemberRow({
  member,
  workspaceId,
  actorRole,
  isSelf,
  onLeave,
  selectColumn = false,
  invite,
}: MemberRowProps) {
  const updateRole = useUpdateMemberRole(workspaceId);
  const removeMember = useRemoveMember(workspaceId);
  const transferOwnership = useTransferOwnership(workspaceId);

  const [confirming, setConfirming] = useState<Confirmation>(null);

  /*
   * The same rules the API enforces, so nothing is offered that would be
   * refused. `canManageMember` is strictly-greater, which already rules out
   * peers, the owner, and acting on yourself — the UI does not restate any of
   * that, it just asks.
   */
  const canManage = canManageMember(actorRole, member.role);
  const roles = grantableRoles(actorRole);
  const canTransfer = actorRole === WorkspaceRole.OWNER && !isSelf;
  const canLeave = isSelf && member.role !== WorkspaceRole.OWNER;
  const busy = updateRole.isPending || removeMember.isPending || transferOwnership.isPending;

  return (
    <li className="flex flex-wrap items-center gap-3 px-5 py-3">
      {selectColumn && (
        <div className="flex w-4 shrink-0 justify-center">
          {invite && (
            <Checkbox
              checked={invite.selected}
              onCheckedChange={(checked) => invite.onSelectedChange(checked === true)}
              aria-label={`Select ${member.user.name}`}
            />
          )}
        </div>
      )}

      <Avatar className="size-8 shrink-0">
        {member.user.avatarUrl && <AvatarImage src={member.user.avatarUrl} alt="" />}
        <AvatarFallback className="text-[11px]">{initials(member.user.name)}</AvatarFallback>
      </Avatar>

      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">
          {member.user.name}
          {isSelf && <span className="ml-1.5 text-xs text-muted-foreground">(you)</span>}
        </p>
        <p className="truncate text-xs text-muted-foreground">
          {[member.user.jobTitle, member.user.pronouns, member.user.email]
            .filter(Boolean)
            .join(' · ')}
        </p>
        <OutOfOfficeHint period={member.user.outOfOffice} />
        {invite && (
          <p className="truncate text-xs text-amber-600 dark:text-amber-400">
            Has not signed in yet
            {invite.lastSentAt && ` · invite sent ${formatRelativeTime(invite.lastSentAt)}`}
          </p>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {invite && (
          <Button
            variant="outline"
            size="sm"
            disabled={invite.busy}
            onClick={invite.onResend}
            aria-label={`Resend the invite to ${member.user.name}`}
          >
            <Send className="size-4" aria-hidden="true" />
            Resend invite
          </Button>
        )}

        <span className="hidden text-xs text-muted-foreground sm:inline">
          Joined {formatDate(member.joinedAt)}
        </span>

        {canManage ? (
          <Select
            value={member.role}
            disabled={busy}
            onValueChange={(role) =>
              updateRole.mutate({ memberId: member.id, role: role as WorkspaceRole })
            }
          >
            <SelectTrigger aria-label={`Role for ${member.user.name}`} className="h-8 w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {roles.map((role) => (
                <SelectItem key={role} value={role}>
                  {humanizeEnum(role)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <Badge variant={member.role === WorkspaceRole.OWNER ? 'default' : 'secondary'}>
            {humanizeEnum(member.role)}
          </Badge>
        )}

        {(canManage || canTransfer || canLeave) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="size-8"
                disabled={busy}
                aria-label={`Actions for ${member.user.name}`}
              >
                <MoreHorizontal className="size-4" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {canTransfer && (
                <DropdownMenuItem onSelect={() => setConfirming('transfer')}>
                  <Crown className="size-4" aria-hidden="true" />
                  Make owner
                </DropdownMenuItem>
              )}
              {canManage && (
                <DropdownMenuItem variant="destructive" onSelect={() => setConfirming('remove')}>
                  <UserMinus className="size-4" aria-hidden="true" />
                  Remove from workspace
                </DropdownMenuItem>
              )}
              {canLeave && (
                <DropdownMenuItem variant="destructive" onSelect={() => onLeave(member)}>
                  <LogOut className="size-4" aria-hidden="true" />
                  Leave workspace
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      <AlertDialog open={confirming !== null} onOpenChange={(open) => !open && setConfirming(null)}>
        <AlertDialogContent>
          {confirming === 'remove' && (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>Remove {member.user.name}?</AlertDialogTitle>
                <AlertDialogDescription>
                  They lose access immediately, and any open tasks or tickets assigned to them are
                  unassigned. Work they have already finished stays attributed to them.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction
                  onClick={() =>
                    removeMember.mutate({ memberId: member.id, name: member.user.name })
                  }
                >
                  Remove
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          )}

          {confirming === 'transfer' && (
            <>
              <AlertDialogHeader>
                <AlertDialogTitle>Make {member.user.name} the owner?</AlertDialogTitle>
                <AlertDialogDescription>
                  You become a super admin, and only they will be able to transfer ownership again.
                  This cannot be undone on your own.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={() => transferOwnership.mutate(member.id)}>
                  Transfer ownership
                </AlertDialogAction>
              </AlertDialogFooter>
            </>
          )}
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}
