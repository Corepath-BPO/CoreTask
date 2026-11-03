import type { AdminInsights } from '@coretask/types';
import { Link } from '@tanstack/react-router';
import { AlertTriangle } from 'lucide-react';

import { StatCard } from '@/components/data-display/stat-card';
import { EmptyState } from '@/components/feedback/empty-state';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useActiveWorkspace } from '@/features/workspaces/hooks/use-workspaces';
import { initials } from '@/lib/utils';

import { WeeklyBars } from '../components/weekly-bars';
import { useAdminInsights } from '../hooks/use-admin';

const count = new Intl.NumberFormat();

/*
 * Series colours, checked with the colour validator against the card surface
 * in both themes: indigo for work created, the brand green for work finished
 * (a step deeper in dark mode, where the brand step is too light for a mark),
 * and the destructive red for failed runs, a status that never stands in for
 * a series.
 */
const CREATED = 'bg-chart-2';
const COMPLETED = 'bg-chart-1 dark:bg-[oklch(0.66_0.16_134)]';
const ACTIVE = 'bg-chart-2';
const SUCCEEDED = 'bg-chart-1 dark:bg-[oklch(0.66_0.16_134)]';
const FAILED = 'bg-destructive';

/** How the workspace is being used, week by week, and where the work is. */
export function AdminInsightsPage() {
  const { workspace } = useActiveWorkspace();
  const { data: insights, isLoading, isError } = useAdminInsights(workspace?.id);

  if (isLoading) {
    return (
      <div role="status" aria-live="polite" className="grid gap-4 lg:grid-cols-2">
        <span className="sr-only">Loading insights</span>
        {Array.from({ length: 4 }).map((_, index) => (
          <Skeleton key={index} className="h-56 w-full" />
        ))}
      </div>
    );
  }

  if (isError || !insights) {
    return (
      <EmptyState
        icon={AlertTriangle}
        title="Insights did not load"
        description="Refresh the page to try again."
      />
    );
  }

  const weeks = insights.weeks.map((week) => week.weekStart);
  const sum = (pick: (week: AdminInsights['weeks'][number]) => number) =>
    insights.weeks.reduce((total, week) => total + pick(week), 0);

  return (
    <div className="space-y-6">
      <section aria-label="The last twelve weeks" className="grid gap-4 sm:grid-cols-3">
        <StatCard
          label="Tasks completed, 12 weeks"
          value={count.format(sum((week) => week.tasksCompleted))}
          hint={`${count.format(sum((week) => week.tasksCreated))} created`}
        />
        <StatCard
          label="Open and overdue"
          value={count.format(insights.overdueOpen)}
          hint="Top-level tasks past their due date"
        />
        <StatCard
          label="Automation runs, 12 weeks"
          value={count.format(sum((week) => week.automationRuns))}
          hint={`${count.format(sum((week) => week.automationFailures))} failed`}
        />
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardContent className="pt-5">
            <WeeklyBars
              title="Tasks created and completed"
              weeks={weeks}
              series={[
                {
                  key: 'created',
                  label: 'Created',
                  className: CREATED,
                  values: insights.weeks.map((week) => week.tasksCreated),
                },
                {
                  key: 'completed',
                  label: 'Completed',
                  className: COMPLETED,
                  values: insights.weeks.map((week) => week.tasksCompleted),
                },
              ]}
            />
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-5">
            <WeeklyBars
              title="Active people"
              weeks={weeks}
              series={[
                {
                  key: 'active',
                  label: 'People',
                  className: ACTIVE,
                  values: insights.weeks.map((week) => week.activePeople),
                },
              ]}
            />
          </CardContent>
        </Card>
        <Card className="lg:col-span-2">
          <CardContent className="pt-5">
            <WeeklyBars
              title="Automation runs"
              weeks={weeks}
              layout="stacked"
              series={[
                {
                  key: 'succeeded',
                  label: 'Succeeded',
                  className: SUCCEEDED,
                  values: insights.weeks.map(
                    (week) => week.automationRuns - week.automationFailures,
                  ),
                },
                {
                  key: 'failed',
                  label: 'Failed',
                  className: FAILED,
                  values: insights.weeks.map((week) => week.automationFailures),
                },
              ]}
            />
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Busiest projects</CardTitle>
            <CardDescription>By tasks completed in the last 30 days.</CardDescription>
          </CardHeader>
          <CardContent className="pt-0">
            {insights.projects.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No project has open or finished work yet.
              </p>
            ) : (
              <table className="w-full text-sm" aria-label="Busiest projects">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    <th scope="col" className="py-1.5 font-medium">
                      Project
                    </th>
                    <th scope="col" className="w-20 py-1.5 text-right font-medium">
                      Completed
                    </th>
                    <th scope="col" className="w-20 py-1.5 text-right font-medium">
                      Open
                    </th>
                    <th scope="col" className="w-20 py-1.5 text-right font-medium">
                      Overdue
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {insights.projects.map((project) => (
                    <tr key={project.id} className="border-t border-border">
                      <td className="max-w-0 py-2 pr-3">
                        <Link
                          to="/projects/$projectId"
                          params={{ projectId: project.id }}
                          className="flex items-center gap-2 truncate hover:underline"
                        >
                          <span
                            aria-hidden="true"
                            className="size-2.5 shrink-0 rounded-sm"
                            style={{ backgroundColor: project.color }}
                          />
                          <span className="truncate">{project.name}</span>
                        </Link>
                      </td>
                      <td className="py-2 text-right tabular-nums">
                        {count.format(project.completed)}
                      </td>
                      <td className="py-2 text-right tabular-nums">{count.format(project.open)}</td>
                      <td className="py-2 text-right tabular-nums text-muted-foreground">
                        {count.format(project.overdue)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Most active people</CardTitle>
            <CardDescription>
              By changes recorded in the last 30 days, with the tasks they completed.
            </CardDescription>
          </CardHeader>
          <CardContent className="pt-0">
            {insights.people.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nobody has done anything here yet.</p>
            ) : (
              <table className="w-full text-sm" aria-label="Most active people">
                <thead>
                  <tr className="text-left text-xs text-muted-foreground">
                    <th scope="col" className="py-1.5 font-medium">
                      Person
                    </th>
                    <th scope="col" className="w-20 py-1.5 text-right font-medium">
                      Changes
                    </th>
                    <th scope="col" className="w-20 py-1.5 text-right font-medium">
                      Completed
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {insights.people.map((person) => (
                    <tr key={person.id} className="border-t border-border">
                      <td className="max-w-0 py-2 pr-3">
                        <span className="flex items-center gap-2">
                          <Avatar className="size-6 shrink-0">
                            {person.avatarUrl && <AvatarImage src={person.avatarUrl} alt="" />}
                            <AvatarFallback className="text-[10px]">
                              {initials(person.name)}
                            </AvatarFallback>
                          </Avatar>
                          <span className="truncate">{person.name}</span>
                        </span>
                      </td>
                      <td className="py-2 text-right tabular-nums">
                        {count.format(person.actions)}
                      </td>
                      <td className="py-2 text-right tabular-nums">
                        {count.format(person.completed)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
