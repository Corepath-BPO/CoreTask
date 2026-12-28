import { MAX_FILTERS_PER_VIEW } from '@coretask/contracts';
import type { ProjectFieldMetadata, ViewFilterCondition, ViewSettings } from '@coretask/types';
import { ListFilter, Plus } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

import { startCondition } from '../../lib/filter-conditions';
import {
  QUICK_FILTERS,
  QUICK_FILTER_LABEL,
  isQuickFilterActive,
  toggleQuickFilter,
} from '../../lib/quick-filters';
import { filterableFields } from '../../lib/view-fields';

import { FilterRow } from './filter-row';
import { useFilterRows } from './use-filter-rows';

/**
 * Asana's Filter menu: the quick chips, then one row per condition.
 *
 * Every change goes straight to `onChange` and the rows refetch; there is no
 * Apply button, because a filter you have to confirm is a filter you cannot
 * try. A row with no value yet is not a filter, so it stays in the menu until
 * it has one. The button shows how many conditions hold, so a narrowed list
 * never looks like a short project.
 */
export function FilterPopover({
  settings,
  metadata,
  meId,
  onChange,
  open,
  onOpenChange,
  startWith,
}: {
  settings: ViewSettings;
  metadata: ProjectFieldMetadata | undefined;
  meId: string | undefined;
  onChange: (patch: Partial<ViewSettings>) => void;
  /** Open from elsewhere — a column's "Filter" — when given; its own otherwise. */
  open?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  /** A row to begin with, for a menu opened from a column. A new object adds a new row. */
  startWith?: ViewFilterCondition | undefined;
}) {
  const conditions = settings.filters.conditions;
  const active = conditions.length + (settings.showCompleted === false ? 1 : 0);
  const fields = filterableFields(metadata);
  const first = fields[0];

  const { rows, add, change, remove, reset, clear } = useFilterRows({
    conditions,
    startWith,
    onChange: (next) => onChange({ filters: { ...settings.filters, conditions: next } }),
  });

  return (
    <Popover
      {...(open === undefined ? {} : { open })}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange?.(next);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant={active > 0 ? 'secondary' : 'ghost'}
          size="sm"
          aria-label={active > 0 ? `Filter, ${active} active` : 'Filter'}
        >
          <ListFilter />
          Filter
          {active > 0 && <span className="tabular-nums">{active}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[32rem] max-w-[calc(100vw-2rem)] space-y-3">
        <div className="flex items-center justify-between">
          <p className="text-sm font-medium">Filters</p>
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-xs"
            disabled={active === 0 && rows.length === 0}
            onClick={() => {
              clear();
              if (active === 0) return;
              onChange({ filters: { ...settings.filters, conditions: [] }, showCompleted: true });
            }}
          >
            Clear all
          </Button>
        </div>

        {/* Asana's one-click chips. Each is an ordinary condition underneath,
            so the row list below shows what a chip did. */}
        <div className="flex flex-wrap gap-1.5">
          {QUICK_FILTERS.map((quick) => {
            const on = isQuickFilterActive(settings, quick, meId ?? '');
            return (
              <button
                key={quick}
                type="button"
                aria-pressed={on}
                disabled={quick === 'MINE' && !meId}
                onClick={() => onChange(toggleQuickFilter(settings, quick, meId ?? ''))}
                className={cn(
                  'cursor-pointer rounded-full border px-2.5 py-1 text-xs transition-colors',
                  on
                    ? 'border-primary bg-primary/10 text-primary'
                    : 'border-border text-muted-foreground hover:bg-muted',
                )}
              >
                {QUICK_FILTER_LABEL[quick]}
              </button>
            );
          })}
        </div>

        <div className="space-y-2">
          {rows.map(({ id, condition }) => (
            <FilterRow
              key={id}
              condition={condition}
              metadata={metadata}
              meId={meId}
              onChange={(next) => change(id, next)}
              onRemove={() => remove(id)}
            />
          ))}
        </div>

        <Button
          variant="ghost"
          size="sm"
          className="h-7 text-xs"
          disabled={rows.length >= MAX_FILTERS_PER_VIEW || !first}
          onClick={() => first && add(startCondition(first))}
        >
          <Plus className="size-3.5" aria-hidden="true" />
          Add filter
        </Button>
      </PopoverContent>
    </Popover>
  );
}
