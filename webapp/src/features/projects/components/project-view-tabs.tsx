import { Link, useLocation } from '@tanstack/react-router';
import { useLayoutEffect, useRef } from 'react';

import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

interface ProjectTab {
  label: string;
  segment: string;
  /** Routed and honest about being unbuilt, rather than a fake working screen. */
  comingSoon?: boolean;
}

/** Bare labels, as Asana draws its project tabs — the words carry it. */
const TABS: ProjectTab[] = [
  { label: 'Overview', segment: 'overview' },
  { label: 'Note', segment: 'note' },
  { label: 'List', segment: 'list' },
  { label: 'Board', segment: 'board' },
  { label: 'Timeline', segment: 'timeline' },
  { label: 'Calendar', segment: 'calendar' },
  { label: 'Dashboard', segment: 'dashboard' },
  { label: 'Workload', segment: 'workload' },
  { label: 'Messages', segment: 'messages' },
  { label: 'Files', segment: 'files' },
  { label: 'Automations', segment: 'automations' },
  { label: 'Activity', segment: 'activity' },
  { label: 'Settings', segment: 'settings' },
];

/**
 * Which representation of the project is on screen.
 *
 * Links rather than buttons over local state, so the choice lives in the URL:
 * it survives a refresh, works with back and forward, and can be pasted to a
 * colleague. A project is not a board — the board is one of these.
 *
 * `folded` packs the tabs tighter, for the slim header where they share a row
 * with the project's name.
 */
export function ProjectViewTabs({
  projectId,
  folded = false,
}: {
  projectId: string;
  folded?: boolean;
}) {
  const { pathname } = useLocation();
  const listRef = useRef<HTMLDivElement>(null);

  /*
   * Keep the open tab in sight. The row scrolls sideways when it runs out of
   * width — folded, it shares that width with the name and actions — and a
   * row scrolled to its start can hide the very tab you are on. Set on the
   * row itself, not with `scrollIntoView`, which would scroll the page too.
   */
  useLayoutEffect(() => {
    const list = listRef.current;
    const active = list?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!list || !active) return;

    const start = active.offsetLeft;
    const end = start + active.offsetWidth;
    if (start < list.scrollLeft) list.scrollLeft = start;
    else if (end > list.scrollLeft + list.clientWidth) list.scrollLeft = end - list.clientWidth;
  }, [pathname, folded]);

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label="Project views"
      // Scrolls rather than wraps on a narrow screen: a wrapped tab row pushes
      // the content down unpredictably as the label lengths change. Relative,
      // so each tab's offsetLeft is measured from the row.
      className={cn('relative -mx-1 flex overflow-x-auto px-1 pb-px', folded ? 'gap-0.5' : 'gap-1')}
    >
      {TABS.map((tab) => {
        const to = `/projects/${projectId}/${tab.segment}`;
        const isActive = pathname === to || pathname.startsWith(`${to}/`);

        return (
          <Link
            key={tab.segment}
            to={to}
            // Carry the open task panel and the Customize panel across views —
            // both belong to the project, not to one tab. Everything else (the
            // automations tab's ?sectionId, for instance) still resets, which
            // is what a tab switch means.
            search={(previous) => ({
              task: (previous as { task?: string }).task,
              customize: (previous as { customize?: boolean }).customize,
            })}
            role="tab"
            aria-selected={isActive}
            className={cn(
              'inline-flex shrink-0 items-center gap-1.5 rounded-md py-1 text-sm transition-colors',
              folded ? 'px-2' : 'px-2.5',
              'focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40',
              isActive
                ? 'bg-primary/10 font-medium text-primary-strong'
                : 'text-muted-foreground hover:bg-muted hover:text-foreground',
            )}
          >
            {tab.label}
            {tab.comingSoon && (
              // Named as well as styled: "Soon" has to be readable, not merely
              // a dimmer shade of the other tabs.
              <Badge variant="muted" className="ml-0.5 text-[10px]">
                Soon
              </Badge>
            )}
          </Link>
        );
      })}
    </div>
  );
}
