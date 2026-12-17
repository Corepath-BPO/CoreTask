import { WorkspaceRole, hasAtLeastRole } from '@coretask/contracts';
import { Link, Outlet, useLocation, useNavigate, useSearch } from '@tanstack/react-router';
import { ArrowLeft, FolderKanban } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';

import { EmptyState } from '@/components/feedback/empty-state';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { CalendarSyncDialog } from '@/features/calendar-sync/components/calendar-sync-dialog';
import { StatusUpdateComposer } from '@/features/portfolios/components/status-update-composer';
import { TaskDetailDialog } from '@/features/tasks/components/task-detail-dialog';
import { useProjectRealtime } from '@/features/work-items/hooks/use-project-realtime';
import { useActiveWorkspace } from '@/features/workspaces/hooks/use-workspaces';
import { ApiError } from '@/lib/api/api-error';
import { cn } from '@/lib/utils';
import { useCurrentUser } from '@/stores/auth.store';
import {
  useProjectStatusDraft,
  useProjectStatusUpdate,
  useRequestProjectStatus,
  type ProjectStatusUpdateValue,
} from '@/features/projects/hooks/use-project-updates';

import { CustomizePanel } from '../components/customize/customize-panel';
import { ProjectFormDialog } from '../components/project-form-dialog';
import { DuplicateProjectDialog, SaveTemplateDialog } from '../components/project-template-dialogs';
import { ProjectHeader } from '../components/project-header';
import { ProjectViewTabs } from '../components/project-view-tabs';
import { ShareProjectDialog } from '../components/sharing/share-project-dialog';
import { ViewToolbarProvider, ViewToolbarSlot } from '../components/view-toolbar-slot';
import { useFoldingHeader } from '../hooks/use-folding-header';
import { useOneRowFit } from '../hooks/use-one-row-fit';
import { useJoinProject, useLeaveProject } from '../hooks/use-project-members';
import { useArchiveProject, useProject } from '../hooks/use-projects';
import { downloadProjectCsv } from '../lib/download-project-csv';
import { useProjectAccess } from '../lib/project-access';

/**
 * The project shell, laid out the way Asana lays out a project: team
 * breadcrumb over an icon tile, the name with its actions caret, star and
 * "Set status", the view tabs, then whatever view is open. The old summary
 * strip is gone — progress and dates are the Overview tab's job — so the
 * views get the height back.
 *
 * All of that rides in a sticky header that folds to one slim bar — name,
 * status, tabs, Share and Customize, then the view's toolbar — once the view
 * is scrolled, and unfolds back at the top (`useFoldingHeader`). The tabs
 * join that bar only when every one of them fits (`useOneRowFit`); otherwise
 * they keep a row of their own under it.
 *
 * Everything below reads the reader's standing *in this project* off the
 * summary's `access`, never the workspace role: a viewer here gets a read-only
 * project whatever they may do elsewhere.
 */
export function ProjectDetailPage({ projectId }: { projectId: string }) {
  const { workspace, isLoading: workspaceLoading } = useActiveWorkspace();
  const workspaceId = workspace?.id;

  const { data: project, isLoading, isError, error } = useProject(workspaceId, projectId);
  const access = useProjectAccess(project);

  // Keyed on the path, so every tab opens under the whole header.
  const { pathname } = useLocation();
  const { folded, stuck, headerRef, regionRef } = useFoldingHeader(pathname);
  const { oneRow, gridRef } = useOneRowFit(folded);

  /*
   * Mounted on the page that owns the project rather than in each view, so
   * switching between List and Board does not leave and rejoin the room — and
   * so a change that arrives mid-switch is not missed by both.
   */
  useProjectRealtime(workspaceId, projectId);
  const archiveProject = useArchiveProject(workspaceId);
  const joinProject = useJoinProject(workspaceId);
  const leaveProject = useLeaveProject(workspaceId);
  const requestStatus = useRequestProjectStatus(workspaceId);
  const currentUser = useCurrentUser();
  const [editOpen, setEditOpen] = useState(false);
  const [duplicateOpen, setDuplicateOpen] = useState(false);
  const [saveTemplateOpen, setSaveTemplateOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);

  /** Non-null while the status composer is open — the same one portfolios use. */
  const [composeStatus, setComposeStatus] = useState<ProjectStatusUpdateValue | null>(null);
  /** Whether the open composer starts from the AI draft rather than blank. */
  const [composeFromDraft, setComposeFromDraft] = useState(false);
  const statusUpdate = useProjectStatusUpdate(projectId);
  // Only someone who may post an update is shown the draft a rule wrote.
  const { data: statusDraft } = useProjectStatusDraft(workspaceId, projectId, access.canEdit);

  /*
   * The Customize panel lives in the URL like the open task does: it survives
   * a tab switch and a reload, and Back puts it away. Opening pushes and
   * drops `?task=` — the two panels share the right edge, so one at a time.
   */
  const navigate = useNavigate();
  const routeSearch: Partial<{ customize: boolean }> = useSearch({ strict: false });
  const customizeOpen = routeSearch.customize === true;

  const openCustomize = () =>
    void navigate({
      to: '.',
      search: (previous) => ({ ...previous, customize: true, task: undefined }),
      resetScroll: false,
    });

  const closeCustomize = () =>
    void navigate({
      to: '.',
      search: (previous) => ({ ...previous, customize: undefined }),
      replace: true,
      resetScroll: false,
    });

  /** A private project 404s on the next refetch once the reader has left it, so leave the route first. */
  const leftPrivateProject = () => void navigate({ to: '/projects' });

  if (workspaceLoading || isLoading) return <ProjectDetailSkeleton />;

  if (isError) {
    const notFound = error instanceof ApiError && error.status === 404;

    return (
      <div className="space-y-6">
        <BackLink />
        <EmptyState
          icon={FolderKanban}
          title={notFound ? 'Project not found' : 'Could not load this project'}
          description={
            notFound
              ? // The API does not say which: an invisible private project must
                // look exactly like one that does not exist.
                'It may have been deleted, it may be private to its members, or it belongs to a different workspace.'
              : error instanceof Error
                ? error.message
                : 'Please try again.'
          }
          action={
            <Button asChild variant="outline">
              <Link to="/projects">Back to projects</Link>
            </Button>
          }
        />
      </div>
    );
  }

  if (!project) return null;

  const archived = project.archivedAt !== null;
  const role = access.effectiveRole;

  return (
    <div>
      {/*
        The provider spans the header and the view below it, because the slot is
        up here and whatever fills it renders down there — see
        `view-toolbar-slot`. Tabs and toolbar are separate rows, as in Asana.
      */}
      <ViewToolbarProvider>
        {/*
          Sticky to the top of the page, so the views that scroll the page
          (board, overview, messages…) keep their header in reach; the list
          scrolls a pane of its own beneath it. Full-bleed across the layout's
          gutters, so what scrolls under it is covered edge to edge, with a
          rule drawn only while something is.

          Folded, it rises into the layout's top padding (AppLayout's `py-6`)
          and trims its gaps: the slim bar is about half the height.
        */}
        <header
          ref={headerRef}
          data-folded={folded || undefined}
          data-stuck={stuck || undefined}
          className={cn(
            'sticky top-0 z-30 -mx-4 border-b border-transparent bg-background px-4 sm:-mx-6 sm:px-6',
            'data-[stuck]:border-border',
            folded ? '-mt-4 space-y-2 py-2' : 'space-y-3',
          )}
        >
          <div ref={gridRef} data-one-row={oneRow || undefined} className="project-head-grid">
            <ProjectHeader
              folded={folded}
              project={project}
              access={access}
              statusUpdate={statusUpdate}
              customizeOpen={customizeOpen}
              joinPending={joinProject.isPending}
              onEdit={() => setEditOpen(true)}
              canStartProjects={hasAtLeastRole(
                workspace?.role ?? WorkspaceRole.GUEST,
                WorkspaceRole.MEMBER,
              )}
              onDuplicate={() => setDuplicateOpen(true)}
              onSyncCalendar={() => setCalendarOpen(true)}
              onRequestStatus={
                project.lead && project.lead.id !== currentUser?.id
                  ? () => requestStatus.mutate(project.id)
                  : undefined
              }
              onExportCsv={() =>
                workspaceId &&
                downloadProjectCsv(workspaceId, project.id).catch(() =>
                  toast.error('Could not export the project.'),
                )
              }
              onSaveTemplate={() => setSaveTemplateOpen(true)}
              onArchive={() => archiveProject.mutate({ projectId: project.id, archived })}
              onShare={() => setShareOpen(true)}
              onJoin={() => joinProject.mutate({ projectId: project.id, name: project.name })}
              onLeave={() =>
                access.isPrivate
                  ? setShareOpen(true)
                  : leaveProject.mutate({ projectId: project.id, name: project.name })
              }
              onSetStatus={(status) => {
                setComposeFromDraft(false);
                setComposeStatus(status);
              }}
              onReviewDraft={
                statusDraft
                  ? () => {
                      setComposeFromDraft(true);
                      setComposeStatus(
                        statusDraft.status.toLowerCase() as ProjectStatusUpdateValue,
                      );
                    }
                  : undefined
              }
              onCustomize={openCustomize}
            />

            <div className="project-head-tabs [grid-area:tabs]">
              <ProjectViewTabs projectId={project.id} folded={folded} />
            </div>
          </div>

          <ViewToolbarSlot />
        </header>

        {/*
          Each tab renders here. The board is one representation of the project,
          not the project itself — which is why it lives on its own route rather
          than being the page. Scrolling anything in here folds the header.
        */}
        <div ref={regionRef} className={folded ? 'mt-1' : 'mt-3'}>
          <Outlet />
        </div>
      </ViewToolbarProvider>

      <ProjectFormDialog
        open={editOpen}
        onOpenChange={setEditOpen}
        workspaceId={workspaceId}
        project={project}
      />

      <DuplicateProjectDialog
        workspaceId={workspaceId}
        project={project}
        open={duplicateOpen}
        onOpenChange={setDuplicateOpen}
      />

      <SaveTemplateDialog
        workspaceId={workspaceId}
        project={project}
        open={saveTemplateOpen}
        onOpenChange={setSaveTemplateOpen}
      />

      {workspaceId && (
        <CalendarSyncDialog
          workspaceId={workspaceId}
          projectId={project.id}
          label={project.name}
          open={calendarOpen}
          onOpenChange={setCalendarOpen}
        />
      )}

      <ShareProjectDialog
        open={shareOpen}
        onOpenChange={setShareOpen}
        workspaceId={workspaceId}
        project={project}
        access={access}
        onLeft={leftPrivateProject}
      />

      <TaskDetailDialog
        workspaceId={workspaceId}
        taskId={openTaskId}
        onClose={() => setOpenTaskId(null)}
        role={role}
      />

      {composeStatus && (
        <StatusUpdateComposer
          project={project}
          initialStatus={composeStatus}
          draft={composeFromDraft ? statusDraft : null}
          onClose={() => setComposeStatus(null)}
        />
      )}

      <CustomizePanel
        workspaceId={workspaceId}
        projectId={project.id}
        role={role}
        open={customizeOpen}
        onClose={closeCustomize}
      />
    </div>
  );
}

function BackLink() {
  return (
    <Link
      to="/projects"
      className="inline-flex items-center gap-1.5 text-sm text-muted-foreground transition-colors hover:text-foreground"
    >
      <ArrowLeft className="size-4" aria-hidden="true" />
      Projects
    </Link>
  );
}

function ProjectDetailSkeleton() {
  return (
    <div role="status" aria-live="polite" className="space-y-4">
      <span className="sr-only">Loading project</span>
      <Skeleton className="h-3 w-24" />
      <div className="flex items-center gap-3">
        <Skeleton className="size-9 rounded-lg" />
        <Skeleton className="h-7 w-72" />
      </div>
      <Skeleton className="h-8 w-full max-w-md" />
      <div className="space-y-2 pt-2">
        {Array.from({ length: 8 }).map((_, index) => (
          <Skeleton key={index} className="h-10 w-full" />
        ))}
      </div>
    </div>
  );
}
