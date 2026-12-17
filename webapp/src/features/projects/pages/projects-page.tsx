import {
  PROJECT_STATUSES,
  ProjectStatus,
  ProjectVisibility,
  WorkItemType,
  WorkspaceRole,
  hasAtLeastRole,
} from '@coretask/contracts';
import type { ProjectSummary, UserRef } from '@coretask/types';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type Announcements,
  type DragEndEvent,
  type UniqueIdentifier,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import {
  Archive,
  ArchiveRestore,
  ArrowUpDown,
  Check,
  ChevronDown,
  Folder,
  FolderKanban,
  GripVertical,
  LayoutTemplate,
  List,
  MoreHorizontal,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Ticket,
  Upload,
  Users,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';

import { PageHeader } from '@/components/common/page-header';
import { EmptyState } from '@/components/feedback/empty-state';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { ImportProjectDialog } from '@/features/import/components/import-project-dialog';
import { useTeams } from '@/features/teams/hooks/use-teams';
import { useActiveWorkspace } from '@/features/workspaces/hooks/use-workspaces';
import { cn, formatDate, humanizeEnum } from '@/lib/utils';
import { usePortfolios, type Portfolio } from '@/features/portfolios/hooks/use-portfolios';

import { ProjectFormDialog } from '../components/project-form-dialog';
import { UseTemplateDialog } from '../components/project-template-dialogs';
import { ProjectStarButton } from '../components/project-star-button';
import { ProjectMembersStack } from '../components/sharing/project-members-stack';
import { ProjectPrivacyBadge } from '../components/sharing/project-privacy-badge';
import { ShareProjectDialog } from '../components/sharing/share-project-dialog';
import { useJoinProject } from '../hooks/use-project-members';
import { useProjectOrder, useSetProjectOrder } from '../hooks/use-project-stars';
import { useArchiveProject, useProjects } from '../hooks/use-projects';
import { resolveProjectAccess } from '../lib/project-access';
import { reorderProjects, sortProjects, type ProjectSort } from '../lib/project-order';

/** The Members chip: everything, only what the reader is on, or only what is private. */
type MembershipFilter = 'me' | 'private';

/**
 * One page of everything: the API caps a page at 100, which comfortably holds
 * a workspace this size, so the browse list filters and sorts client-side the
 * way Asana's does. Search still round-trips so it can reach past the cap.
 */
const PAGE_CAP = 100;

const ROW_GRID = 'grid grid-cols-[minmax(0,2.2fr)_150px_minmax(0,1.6fr)_200px] items-center gap-3';

const SORT_LABEL: Record<ProjectSort, string> = {
  custom: 'My order',
  'updated-desc': 'Last modified',
  'updated-asc': 'Last modified, oldest first',
};

/** Asana's "Browse projects": one searchable list, not a wall of cards. */
export function ProjectsPage() {
  const { workspace, isLoading: workspaceLoading } = useActiveWorkspace();
  const workspaceId = workspace?.id;

  // The team filter lives in the URL, not in state: team cards link straight
  // here, and a shared link has to arrive filtered.
  const { teamId } = useSearch({ from: '/protected/projects' });
  const navigate = useNavigate();
  const { data: teams } = useTeams(workspaceId);
  const portfolios = usePortfolios(workspaceId);

  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [ownerId, setOwnerId] = useState<string | null>(null);
  const [membership, setMembership] = useState<MembershipFilter | null>(null);
  const [portfolioId, setPortfolioId] = useState<string | null>(null);
  // Null until the reader picks one: then the page opens in their own order
  // when they have one, and newest first when they do not.
  const [sortChoice, setSortChoice] = useState<ProjectSort | null>(null);
  const [editing, setEditing] = useState<ProjectSummary | null>(null);
  const [sharing, setSharing] = useState<ProjectSummary | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [templateOpen, setTemplateOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  // Debounced so typing does not fire a request per keystroke.
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);

  const params = useMemo(
    () => ({
      limit: PAGE_CAP,
      ...(status ? { status } : {}),
      // Archived projects stay hidden until someone asks for them by status.
      ...(status === ProjectStatus.ARCHIVED ? { includeArchived: true } : {}),
      ...(teamId ? { teamId } : {}),
      ...(debouncedSearch ? { search: debouncedSearch } : {}),
    }),
    [status, teamId, debouncedSearch],
  );

  const { data, isLoading: projectsLoading, isError, error } = useProjects(workspaceId, params);
  const { data: savedOrder, isLoading: orderLoading } = useProjectOrder(workspaceId);
  const setOrder = useSetProjectOrder(workspaceId);
  const archiveProject = useArchiveProject(workspaceId);
  const joinProject = useJoinProject(workspaceId);
  // Waits for the order too, so the list does not draw newest first and then
  // jump into the reader's own order a moment later.
  const isLoading = projectsLoading || orderLoading;

  const order = useMemo(() => savedOrder?.projectIds ?? [], [savedOrder]);
  const sort: ProjectSort = sortChoice ?? (order.length > 0 ? 'custom' : 'updated-desc');

  // Creating is a workspace-level act; everything on a row is judged per
  // project, from the `access` each summary carries.
  const role = (workspace?.role ?? WorkspaceRole.GUEST) as WorkspaceRole;
  const canCreate = hasAtLeastRole(role, WorkspaceRole.MEMBER);

  const items = useMemo(() => data?.items ?? [], [data]);
  const meta = data?.meta;

  const owners = useMemo(() => {
    const byId = new Map<string, UserRef>();
    for (const project of items) if (project.lead) byId.set(project.lead.id, project.lead);
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [items]);

  const portfoliosByProject = useMemo(() => {
    const byProject = new Map<string, Portfolio[]>();
    for (const portfolio of portfolios) {
      for (const projectId of portfolio.projectIds) {
        byProject.set(projectId, [...(byProject.get(projectId) ?? []), portfolio]);
      }
    }
    return byProject;
  }, [portfolios]);

  const visible = useMemo(() => {
    let list = items;
    if (ownerId) list = list.filter((project) => project.lead?.id === ownerId);
    if (membership === 'me') list = list.filter((project) => project.access?.isMember);
    if (membership === 'private') {
      list = list.filter((project) => project.visibility === ProjectVisibility.PRIVATE);
    }
    if (portfolioId) {
      const chosen = new Set(
        portfolios.find((portfolio) => portfolio.id === portfolioId)?.projectIds ?? [],
      );
      list = list.filter((project) => chosen.has(project.id));
    }
    return sortProjects(list, sort, order);
  }, [items, ownerId, membership, portfolioId, portfolios, sort, order]);

  const visibleIds = useMemo(() => visible.map((project) => project.id), [visible]);

  const sensors = useSensors(
    // The handle is the only thing that drags, but a few pixels of travel
    // still keeps a plain click on it from counting as a move.
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  // dnd-kit's own announcements read out raw ids; these say the project's name
  // and where it now sits among the rows on screen.
  const announcements = useMemo<Announcements>(() => {
    const nameOf = (id: UniqueIdentifier) =>
      items.find((project) => project.id === String(id))?.name ?? 'Project';
    const place = (id: UniqueIdentifier) =>
      `position ${visibleIds.indexOf(String(id)) + 1} of ${visibleIds.length}`;
    return {
      onDragStart: ({ active }) => `Picked up ${nameOf(active.id)}, ${place(active.id)}.`,
      onDragOver: ({ active, over }) =>
        over ? `${nameOf(active.id)} is at ${place(over.id)}.` : undefined,
      onDragEnd: ({ active, over }) =>
        over
          ? `${nameOf(active.id)} was moved to ${place(over.id)}.`
          : `${nameOf(active.id)} was dropped where it was.`,
      onDragCancel: ({ active }) => `Moving ${nameOf(active.id)} was cancelled.`,
    };
  }, [items, visibleIds]);

  // Dragging is always allowed, filtered or not: the move is placed against
  // the whole saved order, and switches the page to it.
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over) return;
    const next = reorderProjects({
      projects: items,
      visibleIds,
      sort,
      order,
      activeId: String(active.id),
      overId: String(over.id),
    });
    if (!next) return;
    setSortChoice('custom');
    setOrder.mutate(next);
  };

  const resetOrder = () => {
    const previous = order;
    setSortChoice(null);
    setOrder.mutate([]);
    toast('Your project order was reset', {
      description: 'Projects show newest first again.',
      action: {
        label: 'Undo',
        onClick: () => {
          setSortChoice('custom');
          setOrder.mutate(previous);
        },
      },
    });
  };

  const filtered =
    debouncedSearch !== '' ||
    status !== null ||
    ownerId !== null ||
    membership !== null ||
    portfolioId !== null ||
    Boolean(teamId);

  const clearFilters = () => {
    setSearch('');
    setStatus(null);
    setOwnerId(null);
    setMembership(null);
    setPortfolioId(null);
    void navigate({ to: '/projects', search: {}, replace: true });
  };

  const openCreate = () => {
    setEditing(null);
    setFormOpen(true);
  };

  const openEdit = (project: ProjectSummary) => {
    setEditing(project);
    setFormOpen(true);
  };

  if (workspaceLoading) return <BrowseSkeleton />;

  if (!workspace) {
    return (
      <EmptyState
        icon={FolderKanban}
        title="No workspace yet"
        description="Create a workspace before adding projects."
        className="mt-10"
      />
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader
        title="Browse projects"
        actions={
          canCreate && (
            <>
              {/* Same permission as creating by hand — an import is just a
                  lot of creates. */}
              <Button variant="outline" onClick={() => setImportOpen(true)}>
                <Upload />
                Import CSV
              </Button>
              <Button variant="outline" onClick={() => setTemplateOpen(true)}>
                <LayoutTemplate />
                Use a template
              </Button>
              <Button onClick={openCreate}>
                <Plus />
                Create project
              </Button>
            </>
          )
        }
      />

      <div className="relative">
        <Search
          className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Find a project"
          aria-label="Find a project"
          className="h-10 rounded-lg pl-9"
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <FilterChip
          label="Owner"
          allLabel="All owners"
          value={ownerId}
          options={owners.map((owner) => ({ value: owner.id, label: owner.name }))}
          onSelect={setOwnerId}
        />
        <FilterChip
          label="Members"
          allLabel="Anyone"
          value={membership}
          options={[
            { value: 'me', label: 'I’m a member' },
            { value: 'private', label: 'Private to members' },
          ]}
          onSelect={(value) => setMembership(value as MembershipFilter | null)}
        />
        <FilterChip
          label="Teams"
          allLabel="All teams"
          value={teamId ?? null}
          options={(teams ?? []).map((team) => ({ value: team.id, label: team.name }))}
          onSelect={(value) => {
            void navigate({
              to: '/projects',
              search: value ? { teamId: value } : {},
              replace: true,
            });
          }}
        />
        <FilterChip
          label="Portfolios"
          allLabel="All portfolios"
          value={portfolioId}
          options={portfolios.map((portfolio) => ({
            value: portfolio.id,
            label: portfolio.name,
          }))}
          onSelect={setPortfolioId}
        />
        <FilterChip
          label="Status"
          allLabel="All statuses"
          value={status}
          options={PROJECT_STATUSES.map((value) => ({ value, label: humanizeEnum(value) }))}
          onSelect={setStatus}
        />
        <div className="ml-auto">
          <SortMenu
            sort={sort}
            hasOrder={order.length > 0}
            onSort={setSortChoice}
            onReset={resetOrder}
          />
        </div>
      </div>

      {isError && (
        <Card>
          <CardContent className="py-6 text-sm text-destructive">
            {error instanceof Error ? error.message : 'Could not load projects.'}
          </CardContent>
        </Card>
      )}

      {isLoading && <BrowseRowsSkeleton />}

      {!isLoading && !isError && visible.length === 0 && (
        <EmptyState
          icon={FolderKanban}
          title={filtered ? 'No projects match those filters' : 'No projects yet'}
          description={
            filtered
              ? 'Try a different search term, or clear the filters.'
              : 'A project groups work into sections and gives its tickets a key like CORE-1001.'
          }
          action={
            filtered ? (
              <Button variant="outline" onClick={clearFilters}>
                Clear filters
              </Button>
            ) : canCreate ? (
              <Button onClick={openCreate}>
                <Plus />
                Create your first project
              </Button>
            ) : undefined
          }
        />
      )}

      {!isLoading && !isError && visible.length > 0 && (
        <div className="overflow-x-auto">
          <div className="min-w-[56rem]">
            <div
              className={cn(
                ROW_GRID,
                'border-b px-2 pb-2 text-xs font-medium text-muted-foreground',
              )}
            >
              {/* Indented past the rows' drag handles, so it sits over the names. */}
              <span className="pl-[1.125rem]">Name</span>
              <span>Members</span>
              <span>Portfolios</span>
              <button
                type="button"
                onClick={() =>
                  setSortChoice(sort === 'updated-desc' ? 'updated-asc' : 'updated-desc')
                }
                aria-label={`Sort by last modified, ${sort === 'updated-desc' ? 'oldest' : 'newest'} first`}
                className={cn(
                  'inline-flex items-center justify-end gap-1 rounded-sm font-medium transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40',
                  sort !== 'custom' && 'text-foreground',
                )}
              >
                <ArrowUpDown className="size-3.5" aria-hidden="true" />
                Last modified
              </button>
            </div>

            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              accessibility={{ announcements }}
              onDragEnd={onDragEnd}
            >
              <SortableContext items={visibleIds} strategy={verticalListSortingStrategy}>
                {visible.map((project) => {
                  const access = resolveProjectAccess(project, role);

                  return (
                    <ProjectRow
                      key={project.id}
                      project={project}
                      portfolios={portfoliosByProject.get(project.id) ?? []}
                      canEdit={access.canEdit}
                      canArchive={access.canManage}
                      canJoin={access.canJoin}
                      joinPending={
                        joinProject.isPending && joinProject.variables?.projectId === project.id
                      }
                      onEdit={openEdit}
                      onShare={setSharing}
                      onJoin={(target) =>
                        joinProject.mutate({ projectId: target.id, name: target.name })
                      }
                      onToggleArchive={(target) =>
                        archiveProject.mutate({
                          projectId: target.id,
                          archived: target.archivedAt !== null,
                        })
                      }
                    />
                  );
                })}
              </SortableContext>
            </DndContext>
          </div>
        </div>
      )}

      {meta && meta.total > items.length && (
        <p className="text-xs text-muted-foreground">
          Showing the first {items.length} of {meta.total} projects. Search to find the rest.
        </p>
      )}

      <UseTemplateDialog
        workspaceId={workspaceId}
        open={templateOpen}
        onOpenChange={setTemplateOpen}
      />

      <ProjectFormDialog
        open={formOpen}
        onOpenChange={setFormOpen}
        workspaceId={workspaceId}
        project={editing}
      />

      <ImportProjectDialog
        open={importOpen}
        onOpenChange={setImportOpen}
        workspaceId={workspaceId}
      />

      <ShareProjectDialog
        open={sharing !== null}
        onOpenChange={(open) => {
          if (!open) setSharing(null);
        }}
        workspaceId={workspaceId}
        // The list refetches after every change, so the open dialog reads the
        // row as it now is rather than as it was when the menu was clicked.
        project={sharing ? (items.find((item) => item.id === sharing.id) ?? sharing) : null}
        access={resolveProjectAccess(
          sharing ? (items.find((item) => item.id === sharing.id) ?? sharing) : null,
          role,
        )}
      />
    </div>
  );
}

interface FilterChipProps {
  label: string;
  allLabel: string;
  value: string | null;
  options: { value: string; label: string }[];
  onSelect: (value: string | null) => void;
}

/** Asana's rounded filter pill: the label alone until a choice narrows it. */
function FilterChip({ label, allLabel, value, options, onSelect }: FilterChipProps) {
  const selected = options.find((option) => option.value === value);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className={cn(
            'rounded-full font-normal',
            selected && 'border-primary/40 bg-primary/5 font-medium',
          )}
        >
          {selected ? `${label}: ${selected.label}` : label}
          <ChevronDown className="text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-72 min-w-44 overflow-y-auto">
        <DropdownMenuItem onSelect={() => onSelect(null)}>
          <Check className={cn(value === null ? 'opacity-100' : 'opacity-0')} />
          {allLabel}
        </DropdownMenuItem>
        {options.map((option) => (
          <DropdownMenuItem key={option.value} onSelect={() => onSelect(option.value)}>
            <Check className={cn(option.value === value ? 'opacity-100' : 'opacity-0')} />
            {option.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** How the list is ordered: the reader's own drag order, or last modified. */
function SortMenu({
  sort,
  hasOrder,
  onSort,
  onReset,
}: {
  sort: ProjectSort;
  hasOrder: boolean;
  onSort: (sort: ProjectSort) => void;
  onReset: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="rounded-full font-normal">
          <ArrowUpDown className="text-muted-foreground" />
          Sort: {SORT_LABEL[sort]}
          <ChevronDown className="text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
          Drag a project by its handle to put it in your own order. Only you see it.
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={sort}
          onValueChange={(value) => onSort(value as ProjectSort)}
        >
          <DropdownMenuRadioItem value="custom">My order</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="updated-desc">
            Last modified, newest first
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="updated-asc">
            Last modified, oldest first
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        {hasOrder && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={onReset}>
              <RotateCcw />
              Reset my order
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function ProjectRow({
  project,
  portfolios,
  canEdit,
  canArchive,
  canJoin,
  joinPending,
  onEdit,
  onShare,
  onJoin,
  onToggleArchive,
}: {
  project: ProjectSummary;
  portfolios: Portfolio[];
  canEdit: boolean;
  canArchive: boolean;
  canJoin: boolean;
  joinPending: boolean;
  onEdit: (project: ProjectSummary) => void;
  onShare: (project: ProjectSummary) => void;
  onJoin: (project: ProjectSummary) => void;
  onToggleArchive: (project: ProjectSummary) => void;
}) {
  const archived = project.archivedAt !== null;
  const TileIcon = project.defaultWorkItemType === WorkItemType.TICKET ? Ticket : List;
  const extraPortfolios = portfolios.length - 1;
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: project.id });

  return (
    <div
      ref={setNodeRef}
      // Up and down only: the list has one column, so sideways travel would
      // only drag the row off its own grid.
      style={{
        transform: CSS.Translate.toString(transform ? { ...transform, x: 0 } : null),
        transition,
      }}
      className={cn(
        ROW_GRID,
        'group relative border-b border-border/40 px-2 py-2 transition-colors hover:bg-muted/50',
        archived && 'opacity-70',
        isDragging && 'z-20 rounded-md bg-background opacity-100 shadow-lg ring-1 ring-border',
      )}
    >
      <div className="flex min-w-0 items-center gap-1">
        {/* The only thing that drags, so a click anywhere else still opens
            the project. Above the stretched link, like the other controls. */}
        <button
          type="button"
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          aria-label={`Reorder ${project.name}`}
          title="Drag to reorder"
          className={cn(
            'relative z-10 -ml-1.5 flex h-9 w-5 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40 group-hover:opacity-100 active:cursor-grabbing',
            isDragging && 'opacity-100',
          )}
        >
          <GripVertical className="size-4" aria-hidden="true" />
        </button>
        <div className="flex min-w-0 items-center gap-3">
          <span
            aria-hidden="true"
            className="flex size-9 shrink-0 items-center justify-center rounded-lg text-white"
            style={{ backgroundColor: project.color }}
          >
            <TileIcon className="size-4" />
          </span>
          <div className="min-w-0">
            {/* The whole row is clickable via this stretched link; interactive
              cells below sit above it with their own z-index. */}
            <div className="flex items-center gap-1.5">
              <Link
                to="/projects/$projectId"
                params={{ projectId: project.id }}
                className="min-w-0 after:absolute after:inset-0 focus-visible:outline-none"
              >
                <span className="block truncate text-sm font-medium group-hover:underline">
                  {project.name}
                </span>
              </Link>
              {project.visibility === ProjectVisibility.PRIVATE && (
                <ProjectPrivacyBadge size="sm" />
              )}
            </div>
            {archived && <span className="text-xs text-muted-foreground">Archived</span>}
          </div>
        </div>
      </div>

      {/* From the summary's preview — the row's stretched link owns the click,
          so the stack here is not a button. */}
      <div className="flex items-center">
        <ProjectMembersStack
          members={project.members}
          memberCount={project.memberCount}
          leadId={project.leadId}
          size="sm"
        />
      </div>

      <div className="flex min-w-0 items-center gap-1.5">
        {portfolios.length === 0 && <span className="text-sm text-muted-foreground">-</span>}
        {portfolios.slice(0, 1).map((portfolio) => (
          <Link
            key={portfolio.id}
            to="/portfolios/$portfolioId/list"
            params={{ portfolioId: portfolio.id }}
            className="relative z-10 flex min-w-0 items-center gap-1.5 rounded-md bg-muted px-2 py-1 text-xs font-medium transition-colors hover:bg-accent"
          >
            <Folder
              aria-hidden="true"
              className="size-3.5 shrink-0"
              fill="currentColor"
              style={{ color: portfolio.color }}
            />
            <span className="truncate">{portfolio.name}</span>
          </Link>
        ))}
        {extraPortfolios > 0 && (
          <span className="rounded-md bg-muted px-1.5 py-1 text-xs text-muted-foreground">
            +{extraPortfolios}
          </span>
        )}
      </div>

      <div className="flex items-center justify-end gap-1">
        <div className="relative z-10 flex items-center opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
          <ProjectStarButton
            workspaceId={project.workspaceId}
            projectId={project.id}
            projectName={project.name}
          />
          {canJoin && (
            <Button
              variant="ghost"
              size="sm"
              loading={joinPending}
              onClick={() => onJoin(project)}
              aria-label={`Join ${project.name}`}
            >
              Join
            </Button>
          )}
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${project.name}`}>
                <MoreHorizontal />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuItem onSelect={() => onShare(project)}>
                <Users />
                Share
              </DropdownMenuItem>
              {canEdit && (
                <DropdownMenuItem onSelect={() => onEdit(project)}>
                  <Pencil />
                  Edit project
                </DropdownMenuItem>
              )}
              {canArchive && <DropdownMenuSeparator />}
              {canArchive && (
                <DropdownMenuItem
                  variant={archived ? 'default' : 'destructive'}
                  onSelect={() => onToggleArchive(project)}
                >
                  {archived ? <ArchiveRestore /> : <Archive />}
                  {archived ? 'Restore project' : 'Archive project'}
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
        <span className="text-xs tabular-nums text-muted-foreground">
          {formatDate(project.updatedAt)}
        </span>
      </div>
    </div>
  );
}

function BrowseSkeleton() {
  return (
    <div role="status" aria-live="polite" className="space-y-5">
      <span className="sr-only">Loading projects</span>
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-10 w-full" />
      <BrowseRowsSkeleton />
    </div>
  );
}

function BrowseRowsSkeleton() {
  return (
    <div className="space-y-2">
      {Array.from({ length: 8 }).map((_, index) => (
        <div key={index} className="flex items-center gap-3">
          <Skeleton className="size-9 rounded-lg" />
          <Skeleton className="h-4 flex-1" />
        </div>
      ))}
    </div>
  );
}
