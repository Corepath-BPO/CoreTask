import { useId, useState } from 'react';

import { cn } from '@/lib/utils';

export interface WeeklySeries {
  key: string;
  label: string;
  /** Classes for the mark: its fill in light and dark. */
  className: string;
  values: number[];
}

interface WeeklyBarsProps {
  title: string;
  /** Monday of each week, as a calendar date. */
  weeks: string[];
  series: WeeklySeries[];
  /**
   * `grouped` sets the series side by side, to compare them; `stacked` puts
   * them on one bar, when the later series is a part of the whole — the
   * failed share of automation runs.
   */
  layout?: 'grouped' | 'stacked';
}

const count = new Intl.NumberFormat();
const weekLabel = (iso: string) =>
  new Date(`${iso}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/**
 * Twelve weeks as columns, drawn like the Reports columns: thin marks with
 * rounded tops on a shared baseline, a hover readout per week, and the
 * numbers as a table for anyone who would rather read them.
 *
 * With two series there is a legend with each series' total, so identity is
 * never colour alone; stacked segments are split by a gap of the surface.
 */
export function WeeklyBars({ title, weeks, series, layout = 'grouped' }: WeeklyBarsProps) {
  const [hovered, setHovered] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);
  const tableId = useId();

  const perWeek = (index: number) => series.map((entry) => entry.values[index] ?? 0);
  const max = Math.max(
    1,
    ...weeks.map((_, index) =>
      layout === 'stacked'
        ? perWeek(index).reduce((sum, value) => sum + value, 0)
        : Math.max(...perWeek(index)),
    ),
  );
  const total = (entry: WeeklySeries) => entry.values.reduce((sum, value) => sum + value, 0);

  return (
    <figure className="space-y-3">
      <figcaption className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className="text-sm font-medium">{title}</span>
        {series.length > 1 && (
          <span className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {series.map((entry) => (
              <span key={entry.key} className="inline-flex items-center gap-1.5">
                <span aria-hidden="true" className={cn('size-2.5 rounded-sm', entry.className)} />
                {entry.label}
                <span className="tabular-nums text-foreground">{count.format(total(entry))}</span>
              </span>
            ))}
          </span>
        )}
      </figcaption>

      <div className="relative">
        <div className="flex h-36 items-end gap-1.5 border-b border-border" aria-hidden="true">
          {weeks.map((week, index) => (
            <div
              key={week}
              className="relative flex h-full min-w-0 flex-1 items-end justify-center gap-0.5 rounded-sm hover:bg-muted/50"
              onMouseEnter={() => setHovered(index)}
              onMouseLeave={() => setHovered((current) => (current === index ? null : current))}
            >
              {layout === 'stacked' ? (
                <span className="flex h-full w-full max-w-5 flex-col-reverse justify-start gap-0.5">
                  {series.map((entry) => {
                    const value = entry.values[index] ?? 0;
                    return value > 0 ? (
                      <span
                        key={entry.key}
                        className={cn(
                          'w-full first:rounded-b-none last:rounded-t',
                          entry.className,
                        )}
                        style={{ height: `${(value / max) * 100}%`, minHeight: 2 }}
                      />
                    ) : null;
                  })}
                </span>
              ) : (
                series.map((entry) => {
                  const value = entry.values[index] ?? 0;
                  return (
                    <span
                      key={entry.key}
                      className={cn('w-full max-w-3 rounded-t', entry.className)}
                      style={{ height: `${(value / max) * 100}%`, minHeight: value ? 2 : 0 }}
                    />
                  );
                })
              )}
            </div>
          ))}
        </div>

        {hovered !== null && (
          <div
            className="pointer-events-none absolute top-0 z-10 rounded-md border border-border bg-popover px-2.5 py-1.5 text-xs shadow-md"
            style={{
              left: `${((hovered + 0.5) / weeks.length) * 100}%`,
              transform: `translateX(${hovered > weeks.length / 2 ? '-100%' : '0'})`,
            }}
            aria-hidden="true"
          >
            <p className="font-medium">Week of {weekLabel(weeks[hovered] ?? '')}</p>
            {series.map((entry) => (
              <p key={entry.key} className="flex items-center gap-1.5 text-muted-foreground">
                <span className={cn('size-2 rounded-sm', entry.className)} />
                {entry.label}
                <span className="ml-auto pl-3 tabular-nums text-foreground">
                  {count.format(entry.values[hovered] ?? 0)}
                </span>
              </p>
            ))}
          </div>
        )}

        <div className="mt-1.5 flex gap-1.5" aria-hidden="true">
          {weeks.map((week, index) => (
            <span
              key={week}
              className="flex min-w-0 flex-1 justify-center overflow-visible whitespace-nowrap text-[10px] text-muted-foreground"
            >
              {/* Every other week, so twelve labels stay readable at card width. */}
              {index % 2 === 0 ? weekLabel(week) : ''}
            </span>
          ))}
        </div>
      </div>

      <button
        type="button"
        className="text-xs font-medium text-primary hover:underline"
        aria-expanded={showTable}
        aria-controls={tableId}
        onClick={() => setShowTable((value) => !value)}
      >
        {showTable ? 'Hide the numbers' : 'Show the numbers'}
      </button>
      <div id={tableId} className={showTable ? 'overflow-x-auto' : 'sr-only'}>
        <table className="w-full text-xs">
          <caption className="sr-only">{title}, by week</caption>
          <thead>
            <tr className="text-left text-muted-foreground">
              <th scope="col" className="py-1 pr-3 font-medium">
                Week of
              </th>
              {series.map((entry) => (
                <th key={entry.key} scope="col" className="py-1 pr-3 text-right font-medium">
                  {entry.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {weeks.map((week, index) => (
              <tr key={week} className="border-t border-border">
                <th scope="row" className="py-1 pr-3 text-left font-normal">
                  {weekLabel(week)}
                </th>
                {series.map((entry) => (
                  <td key={entry.key} className="py-1 pr-3 text-right tabular-nums">
                    {count.format(entry.values[index] ?? 0)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </figure>
  );
}
