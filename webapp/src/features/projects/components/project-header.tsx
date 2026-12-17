import { WorkItemType } from '@coretask/contracts';
import type { ProjectSummary } from '@coretask/types';
import { Link } from '@tanstack/react-router';
import {
  Archive,
  ArchiveRestore,
  CalendarSync,
  ChevronDown,
  Circle,
  Copy,
  FileDown,
  LayoutGrid,
  LayoutTemplate,
  List,
  LogOut,
  Pencil,
  Sparkles,
  Ticket,
  UserPlus,
  Users,
} from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { StatusUpdateChip, StatusUpdateMenu } from '@/features/portfolios/components/status-update';
import type { ProjectStatusUpdateValue } from '@/features/projects/hooks/use-project-updates';
import { cn } from '@/lib/utils';

import type { ProjectAccess } from '../lib/project-access';

import { ProjectNotificationsButton } from './project-notifications-button';
import { ProjectStarButton } from './project-star-button';
import { ProjectMembersStack } from './sharing/project-members-stack';
import { ProjectPrivacyBadge } from './sharing/project-privacy-badge';

interface ProjectHeaderProps {
  project: ProjectSummary;
  access: ProjectAccess;
  statusUpdate: { status: ProjectStatusUpdateValue } | null | undefined;
  customizeOpen: boolean;
  joinPending?: boolean;
  onEdit: () => void;
  onArchive: () => void;
  onShare: () => void;
  onJoin: () => void;
  onLeave: () => void;
  onSetStatus: (status: ProjectStatusUpdateValue) => void;
  onCustomize: () => void;
  /** Whether the reader may start projects — and so duplicate this one, or keep it as a template. */
  canStartProjects?: boolean;
  onDuplicate?: () => void;
  onSaveTemplate?: () => void;
  /** Open "Sync to calendar" — anyone who can see the project may. */
  onSyncCalendar?: () => void;
  /** Download the project as CSV — a read, open to anyone who can see it. */
  onExportCsv?: () => void;
  /** Ask the project's owner for a status update; left out for the owner. */
  onRequestStatus?: () => void;
  /** Open the update a rule's AI step drafted; present only while one waits. */
  onReviewDraft?: () => void;
  /**
   * The slim form shown while the view is scrolled: the name, its status and
   * the actions caret on the left; Join, Share and Customize on the right.
   * The breadcrumb, star, bell, members and badges step aside until the view
   * is back at the top.
   */
  folded?: boolean;
}

/**
 * The project's title row, laid out the way Asana lays it out: team
 * breadcrumb over an icon tile, the name with its padlock and actions caret,
 * star and "Set status", then on the right the members, Join or Share, and
 * Customize.
 *
 * Three pieces — breadcrumb, title, actions — each naming its area of the
 * page header's grid (`.project-head-grid`), which places them and the view
 * tabs differently folded and unfolded. Outside that grid they simply stack.
 *
 * Folding hides with the `hidden` attribute rather than unmounting, so the
 * star and bell keep their state and nothing refetches as the list scrolls.
 * The attribute, not a class: Tailwind's preflight makes it win over the
 * wrappers' `contents`, and it hides them from screen readers as well.
 *
 * Everything gated here reads the reader's standing *in this project*, not
 * their workspace role — a workspace manager who is a viewer here gets a
 * read-only row.
 */
export function ProjectHeader({
  project,
  access,
  statusUpdate,
  customizeOpen,
  joinPending = false,
  onEdit,
  onArchive,
  onShare,
  onJoin,
  onLeave,
  onSetStatus,
  onCustomize,
  canStartProjects = false,
  onDuplicate,
  onSaveTemplate,
  onSyncCalendar,
  onExportCsv,
  onRequestStatus,
  onReviewDraft,
  folded = false,
}: ProjectHeaderProps) {
  const archived = project.archivedAt !== null;
  const TileIcon = project.defaultWorkItemType === WorkItemType.TICKET ? Ticket : List;
  const showsMenu =
    access.canEdit ||
    access.canManage ||
    access.canLeave ||
    canStartProjects ||
    Boolean(onSyncCalendar) ||
    Boolean(onExportCsv);

  return (
    <>
      {/* Asana puts the team where a breadcrumb would go; it links back to the
          browse page already filtered to that team. */}
      <Link
        to="/projects"
        search={project.team ? { teamId: project.team.id } : {}}
        hidden={folded}
        className="inline-block justify-self-start text-[11px] font-medium uppercase tracking-wider text-muted-foreground transition-colors [grid-area:crumb] hover:text-foreground"
      >
        {project.team?.name ?? 'Projects'}
      </Link>

      <div
        data-head-area="title"
        className={cn(
          'flex min-w-0 items-center gap-2 [grid-area:title]',
          // Folded, one line: the name gives way before anything wraps.
          folded ? 'flex-nowrap' : 'flex-wrap',
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            'flex shrink-0 items-center justify-center text-white',
            folded ? 'size-7 rounded-md' : 'size-9 rounded-lg',
          )}
          style={{ backgroundColor: project.color }}
        >
          <TileIcon className={folded ? 'size-3.5' : 'size-4'} />
        </span>

        <h1
          className={cn(
            'min-w-0 truncate font-semibold tracking-tight',
            folded ? 'max-w-[16rem] text-base' : 'max-w-[40rem] text-xl',
          )}
        >
          {project.name}
        </h1>

        {access.isPrivate && <ProjectPrivacyBadge />}

        {showsMenu && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${project.name}`}>
                <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {access.canEdit && (
                <DropdownMenuItem onSelect={onEdit}>
                  <Pencil />
                  Edit project
                </DropdownMenuItem>
              )}
              {canStartProjects && onDuplicate && (
                <DropdownMenuItem onSelect={onDuplicate}>
                  <Copy />
                  Duplicate project
                </DropdownMenuItem>
              )}
              {canStartProjects && onSaveTemplate && (
                <DropdownMenuItem onSelect={onSaveTemplate}>
                  <LayoutTemplate />
                  Save as template
                </DropdownMenuItem>
              )}
              {onSyncCalendar && (
                <DropdownMenuItem onSelect={onSyncCalendar}>
                  <CalendarSync />
                  Sync to calendar
                </DropdownMenuItem>
              )}
              {onExportCsv && (
                <DropdownMenuItem onSelect={onExportCsv}>
                  <FileDown />
                  Export to CSV
                </DropdownMenuItem>
              )}
              {access.canLeave && (
                <DropdownMenuItem onSelect={onLeave}>
                  <LogOut />
                  Leave project
                </DropdownMenuItem>
              )}
              {(access.canEdit || access.canLeave) && access.canManage && <DropdownMenuSeparator />}
              {access.canManage && (
                <DropdownMenuItem
                  variant={archived ? 'default' : 'destructive'}
                  onSelect={onArchive}
                >
                  {archived ? <ArchiveRestore /> : <Archive />}
                  {archived ? 'Restore project' : 'Archive project'}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}

        {/* `contents` so the wrapper adds no box of its own. */}
        <span hidden={folded} className="contents">
          <ProjectStarButton
            workspaceId={project.workspaceId}
            projectId={project.id}
            projectName={project.name}
          />

          {/* Only members hear from a project, so only they choose what. */}
          {access.isMember && (
            <ProjectNotificationsButton
              workspaceId={project.workspaceId}
              projectId={project.id}
              projectName={project.name}
            />
          )}
        </span>

        {/* Asana's "Set status" — the portfolios status machinery, from the
            project itself. Picking a status opens the composer. */}
        <StatusUpdateMenu
          onPick={onSetStatus}
          onRequest={onRequestStatus}
          trigger={
            <Button variant="ghost" size="sm" className="text-muted-foreground">
              {statusUpdate ? (
                <StatusUpdateChip status={statusUpdate.status} />
              ) : (
                <>
                  <Circle className="size-3" aria-hidden="true" />
                  Set status
                </>
              )}
            </Button>
          }
        />

        {/* A draft waiting is worth keeping in reach folded; the label goes
            to screen readers only, so the button keeps its name. */}
        {onReviewDraft && (
          <Button variant="outline" size={folded ? 'icon-sm' : 'sm'} onClick={onReviewDraft}>
            <Sparkles className="text-primary-strong" />
            <span className={cn(folded && 'sr-only')}>Review AI draft</span>
          </Button>
        )}

        {archived && <Badge variant="muted">Archived</Badge>}

        {access.isAdminOverride && !folded && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Badge variant="muted" className="cursor-default">
                Admin access
              </Badge>
            </TooltipTrigger>
            <TooltipContent>
              You can see this private project as a workspace admin; you are not a member.
            </TooltipContent>
          </Tooltip>
        )}
      </div>

      <div
        data-head-area="actions"
        className="flex items-center gap-2 justify-self-end [grid-area:actions]"
      >
        <span hidden={folded} className="contents">
          <ProjectMembersStack
            members={project.members}
            memberCount={project.memberCount}
            leadId={project.leadId}
            onClick={onShare}
          />
        </span>
        {access.canJoin && (
          <Button variant="secondary" size="sm" loading={joinPending} onClick={onJoin}>
            <UserPlus />
            Join
          </Button>
        )}
        <Button size="sm" onClick={onShare}>
          <Users />
          Share
        </Button>
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="outline"
              size={folded ? 'icon-sm' : 'sm'}
              aria-expanded={customizeOpen}
              onClick={onCustomize}
              className="hidden sm:inline-flex"
            >
              <LayoutGrid />
              <span className={cn(folded && 'sr-only')}>Customize</span>
            </Button>
          </TooltipTrigger>
          {/* Folded, the icon stands alone, so it says what it is on hover. */}
          {folded && <TooltipContent>Customize</TooltipContent>}
        </Tooltip>
      </div>
    </>
  );
}
