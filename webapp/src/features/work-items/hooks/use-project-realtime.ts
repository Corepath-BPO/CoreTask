import { ServerEvent, type WorkItemEventPayload } from '@coretask/contracts';
import { useEffect } from 'react';

import { queryClient, queryKeys } from '@/lib/api/query-client';
import { projectWorkFilters, refreshSoon, taskFilters } from '@/lib/api/work-refresh';
import {
  getSocket,
  isReconnect,
  joinProjectRoom,
  leaveProjectRoom,
} from '@/lib/socket/socket-client';

import { isOwnChange } from '../lib/correlation';

/**
 * Makes somebody else's change show up without a refresh.
 *
 * The socket has been connected since the app shell was built, and the server
 * has been emitting task and ticket events all along — but nothing on the
 * client ever listened, so "real-time" meant "real-time for the person who did
 * it". Two people on the same board saw different projects until one of them
 * reloaded.
 *
 * Scoped to a project room rather than the workspace: a tab looking at one
 * project should not do work every time a different one changes.
 *
 * Events carrying this client's own correlation id are ignored. The mutation
 * already updated the cache; refetching on the echo would make every edit cost
 * two requests and flicker the grid between the two answers.
 */
export function useProjectRealtime(workspaceId: string | undefined, projectId: string): void {
  useEffect(() => {
    const socket = getSocket();
    if (!socket || !workspaceId || !projectId) return;

    /*
     * Invalidated, not patched.
     *
     * The payload carries the item, and writing it straight into the cache
     * would be faster — but the List and Board also show counts, section
     * rollups and a progress bar derived from the whole set, and none of
     * those can be recomputed from one row. Refetching is the honest answer
     * to "something over there changed" — once per burst, and only what rows
     * feed: see `projectWorkFilters` and `refreshSoon`.
     */
    const refreshProject = () => refreshSoon(projectWorkFilters(workspaceId, projectId));

    const refresh = () =>
      refreshSoon([...projectWorkFilters(workspaceId, projectId), ...taskFilters(workspaceId)]);

    /*
     * Joined on every connect, not once on mount.
     *
     * Two reasons, and the second is the one that bites. A socket.io room is
     * per-connection: a reconnect after a dropped network silently leaves every
     * room, and a tab that joined once would go quiet for the rest of its life
     * while looking perfectly healthy. And on a cold load the socket may still
     * be connecting when this mounts, so joining only here would miss it
     * entirely.
     *
     * Rejoining an already-joined room is a no-op server-side, so the duplicate
     * on a normal mount costs nothing.
     */
    const join = () => joinProjectRoom(projectId);

    /*
     * A reconnect also refetches. Events that arrived while the socket was down
     * are gone for good, so the cache is of unknown age — rejoining the room
     * only restores *future* events. The first connection is not one: on a
     * cold load it comes a moment after the page's own reads.
     */
    const rejoin = () => {
      join();
      if (isReconnect()) refresh();
    };

    join();
    socket.on('connect', rejoin);

    const onWorkItem = (payload: WorkItemEventPayload) => {
      // Guarded on the project too: the room is scoped, but a socket that has
      // joined several is one broadcast away from refetching the wrong one.
      if (payload.projectId !== projectId) return;
      if (isOwnChange(payload.correlationId)) return;

      // A rule's change, or one from Asana, reaches every screen, not just this one, and
      // `useAutomationRealtime` refreshes the task, its comments, collaborators
      // and history wherever it is open. Doing it here as well would fetch the
      // open panel twice.
      if (payload.source === 'automation' || payload.source === 'asana') {
        refreshProject();
        return;
      }

      refresh();
    };

    /*
     * Sections come over the *workspace* room, because they predate the project
     * room and other screens listen for them. Filtering by project here is what
     * keeps a section added elsewhere from refetching this one.
     */
    const onSection = (payload: { projectId?: string }) => {
      if (payload?.projectId !== projectId) return;

      refresh();
    };

    /*
     * The project itself — its name, privacy, roster — changed. Narrower than
     * `refresh`: only the detail and the roster are stale, not every row.
     * Project mutations carry no correlation id, so the echo of one's own
     * change costs one extra refetch of the detail; acceptable.
     */
    const onProject = (payload: { projectId?: string; id?: string }) => {
      if ((payload?.projectId ?? payload?.id) !== projectId) return;

      void queryClient.invalidateQueries({
        queryKey: queryKeys.projects.detail(workspaceId, projectId),
      });
      void queryClient.invalidateQueries({
        queryKey: queryKeys.projects.members(workspaceId, projectId),
      });
      // Its fields and their options, which the List's columns and cells read.
      void queryClient.invalidateQueries({
        queryKey: queryKeys.projectViews.metadata(workspaceId, projectId),
      });
    };

    const workItemEvents = [
      ServerEvent.WORK_ITEM_CREATED,
      ServerEvent.WORK_ITEM_UPDATED,
      ServerEvent.WORK_ITEM_MOVED,
      ServerEvent.WORK_ITEM_DELETED,
    ];

    const sectionEvents = [
      ServerEvent.SECTION_CREATED,
      ServerEvent.SECTION_UPDATED,
      ServerEvent.SECTION_DELETED,
      ServerEvent.SECTION_MOVED,
    ];

    const projectEvents = [
      ServerEvent.PROJECT_UPDATED,
      ServerEvent.PROJECT_ARCHIVED,
      ServerEvent.PROJECT_RESTORED,
      ServerEvent.PROJECT_MEMBER_ADDED,
      ServerEvent.PROJECT_MEMBER_REMOVED,
      ServerEvent.PROJECT_MEMBER_ROLE_CHANGED,
    ];

    for (const event of workItemEvents) socket.on(event, onWorkItem);
    for (const event of sectionEvents) socket.on(event, onSection);
    for (const event of projectEvents) socket.on(event, onProject);

    return () => {
      socket.off('connect', rejoin);
      for (const event of workItemEvents) socket.off(event, onWorkItem);
      for (const event of sectionEvents) socket.off(event, onSection);
      for (const event of projectEvents) socket.off(event, onProject);

      // Left on unmount so a tab that navigates away stops being woken by a
      // project it is no longer showing.
      leaveProjectRoom(projectId);
    };
  }, [workspaceId, projectId]);
}
