import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCorners,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  horizontalListSortingStrategy,
  sortableKeyboardCoordinates,
} from '@dnd-kit/sortable';
import {
  BOARD_TASK_LIMIT,
  MAX_SECTIONS_PER_PROJECT,
  type CreatableWorkItemType,
} from '@coretask/contracts';
import type { ProjectFieldMetadata, Section, Task } from '@coretask/types';
import { Plus } from 'lucide-react';
import { useMemo, useState } from 'react';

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
import { Button, buttonVariants } from '@/components/ui/button';
import { TaskCardPreview } from '@/features/tasks/components/task-card';
import { groupTasksBySection } from '@/features/tasks/hooks/use-tasks';
import { useProject } from '../hooks/use-projects';
import {
  useCreateProjectWorkItem,
  useMoveProjectWorkItem,
} from '@/features/work-items/hooks/use-project-work-items';
import { resolveTaskDrop, type TaskDropTarget } from '@/features/tasks/lib/resolve-task-drop';
import { cn } from '@/lib/utils';

import { useFitToWindow } from '../hooks/use-fit-to-window';
import { useDeleteSection, useMoveSection, useRenameSection } from '../hooks/use-projects';
import { resolveDropPlan } from '../lib/resolve-drop';

import { SectionColumn } from './section-column';

interface SectionBoardProps {
  workspaceId: string | undefined;
  projectId: string;
  sections: Section[];
  tasks: Task[];
  totalTaskCount: number;
  canEdit: boolean;
  canDelete: boolean;
  /** False while a sort owns the order: dragging within a column does nothing. */
  manualOrder?: boolean;
  /** The view's card fields, drawn under each card's meta row. */
  cardFields?: string[];
  metadata?: ProjectFieldMetadata | undefined;
  onOpenTask: (taskId: string) => void;
  /** Opens the shared section dialog. Omitted hides the trailing column. */
  onAddSection?: (() => void) | undefined;
  /** The section named in the URL, if any; clicking a column header selects it. */
  selectedSectionId?: string | null;
  onSelectSection?: ((sectionId: string) => void) | undefined;
}

export function SectionBoard({
  workspaceId,
  projectId,
  sections,
  tasks,
  totalTaskCount,
  canEdit,
  canDelete,
  manualOrder = true,
  cardFields = [],
  metadata,
  onOpenTask,
  onAddSection,
  selectedSectionId = null,
  onSelectSection,
}: SectionBoardProps) {
  const renameSection = useRenameSection(workspaceId, projectId);
  const moveSection = useMoveSection(workspaceId, projectId);
  const deleteSection = useDeleteSection(workspaceId, projectId);
  const createWorkItem = useCreateProjectWorkItem(workspaceId, projectId);
  const { data: project } = useProject(workspaceId, projectId);

  const defaultType: CreatableWorkItemType = project?.defaultWorkItemType ?? 'TASK';
  const moveWorkItem = useMoveProjectWorkItem(workspaceId, projectId);

  const [pendingDelete, setPendingDelete] = useState<Section | null>(null);
  const [dragging, setDragging] = useState<Task | null>(null);
  const boardRef = useFitToWindow('height');

  const groups = useMemo(
    () =>
      groupTasksBySection(
        tasks,
        sections.map((section) => section.id),
      ),
    [tasks, sections],
  );

  const sensors = useSensors(
    // A small activation distance keeps a click on a card or the rename button
    // from being swallowed as the start of a drag.
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const handleDragStart = (event: DragStartEvent) => {
    if (event.active.data.current?.['type'] !== 'task') return;
    setDragging(tasks.find((task) => task.id === event.active.id) ?? null);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    setDragging(null);

    const { active, over } = event;
    if (!over) return;

    // One DndContext drives both levels, so the payload says which is moving.
    const activeType = active.data.current?.['type'];

    if (activeType === 'section') {
      const plan = resolveDropPlan(sections, String(active.id), String(over.id));
      if (!plan) return;

      moveSection.mutate({
        sectionId: String(active.id),
        afterSectionId: plan.afterSectionId,
        optimistic: plan.reordered,
      });
      return;
    }

    if (activeType !== 'task') return;

    const overData = over.data.current;
    const target: TaskDropTarget =
      overData?.['type'] === 'column'
        ? { id: String(over.id), type: 'column', sectionId: String(overData['sectionId']) }
        : { id: String(over.id), type: 'task' };

    const plan = resolveTaskDrop(groups, String(active.id), target);
    if (!plan) return;

    // While a sort holds, a drop within the same column is not a reorder —
    // the sort decides the order. Across columns it is still a move.
    const stayed = groups[plan.sectionId]?.some((task) => task.id === active.id);
    if (!manualOrder && stayed) return;

    /*
     * The shared move, so a card dragged here lands exactly where a row dragged
     * in the List would. The plan itself still comes from `resolveTaskDrop` —
     * both views have always shared that arithmetic, and duplicating it is how
     * "dropped onto the third card" comes to mean two different positions.
     */
    moveWorkItem.mutate({
      workItemId: String(active.id),
      payload: { targetSectionId: plan.sectionId, afterId: plan.afterTaskId },
    });
  };

  const atLimit = sections.length >= MAX_SECTIONS_PER_PROJECT;
  const withheld = Math.max(0, totalTaskCount - tasks.length);

  return (
    <>
      <DndContext
        sensors={sensors}
        // closestCorners handles mixed vertical/horizontal lists far better than
        // closestCenter, which tends to pick the wrong column mid-drag.
        collisionDetection={closestCorners}
        onDragStart={handleDragStart}
        onDragEnd={handleDragEnd}
        onDragCancel={() => setDragging(null)}
      >
        {/*
          The row is sized to the bottom of the window, so each column's
          `max-h-full` has a height to measure against: a long column scrolls
          its cards between a header and footer that stay put, and the
          sideways scrollbar sits at the foot of the screen instead of under
          the longest column — see `useFitToWindow`.
        */}
        <div ref={boardRef} className="flex items-start gap-4 overflow-x-auto pb-4">
          <SortableContext
            items={sections.map((section) => section.id)}
            strategy={horizontalListSortingStrategy}
          >
            {sections.map((section) => (
              <SectionColumn
                key={section.id}
                section={section}
                tasks={groups[section.id] ?? []}
                canEdit={canEdit}
                canDelete={canDelete}
                manualOrder={manualOrder}
                cardFields={cardFields}
                metadata={metadata}
                onRename={(sectionId, name) => renameSection.mutate({ sectionId, name })}
                onRequestDelete={setPendingDelete}
                onOpenTask={onOpenTask}
                selected={selectedSectionId === section.id}
                onSelect={onSelectSection ? () => onSelectSection(section.id) : undefined}
                defaultType={defaultType}
                creating={createWorkItem.isPending}
                onCreateWorkItem={(sectionId, type, title) =>
                  createWorkItem.mutateAsync({ type, title, sectionId })
                }
              />
            ))}
          </SortableContext>

          {canEdit && onAddSection && (
            <div className="w-72 shrink-0">
              {/*
                A column at the end of the row is the natural place to reach for
                one more, so the affordance stays. What went is the inline field
                behind it: it took a name and nothing else, while the same action
                from the split menu offered a default status and a position. Two
                entry points are fine; two behaviours are not.
              */}
              <Button
                variant="outline"
                onClick={onAddSection}
                disabled={atLimit}
                className="h-11 w-full cursor-pointer justify-start border-dashed text-muted-foreground"
              >
                <Plus />
                {atLimit ? `Limit of ${MAX_SECTIONS_PER_PROJECT} reached` : 'Add section'}
              </Button>
            </div>
          )}
        </div>

        {/* Follows the cursor across columns; without it the card would be
            clipped by the column's own overflow. */}
        <DragOverlay dropAnimation={null}>
          {dragging ? <TaskCardPreview task={dragging} /> : null}
        </DragOverlay>
      </DndContext>

      {withheld > 0 && (
        <p className="text-xs text-muted-foreground">
          Showing the first {BOARD_TASK_LIMIT} tasks · {withheld} more not displayed. Use My Tasks
          or the filters to reach them.
        </p>
      )}

      <AlertDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => !open && setPendingDelete(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{pendingDelete?.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              {pendingDelete && pendingDelete.taskCount > 0
                ? `Its ${pendingDelete.taskCount} task${pendingDelete.taskCount === 1 ? '' : 's'} will move to the first column rather than being deleted.`
                : 'This section is empty. Deleting it cannot be undone.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className={cn(buttonVariants({ variant: 'destructive' }))}
              onClick={() => {
                if (pendingDelete) deleteSection.mutate(pendingDelete.id);
                setPendingDelete(null);
              }}
            >
              Delete section
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
