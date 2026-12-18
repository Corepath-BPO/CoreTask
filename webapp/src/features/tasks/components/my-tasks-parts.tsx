import { MY_TASKS_BUCKETS, MY_TASKS_BUCKET_LABEL, type MyTasksBucket } from '@coretask/contracts';
import { MoreHorizontal } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

/** A task's own "Move to", for the table's rows and the Board's cards. */
export function MoveToSectionMenu({
  title,
  bucket,
  onMove,
}: {
  title: string;
  bucket: MyTasksBucket;
  onMove: (bucket: MyTasksBucket) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className="size-7 shrink-0 opacity-0 focus-visible:opacity-100 group-hover:opacity-100 data-[state=open]:opacity-100"
          aria-label={`Move "${title}" to another section`}
        >
          <MoreHorizontal />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-48">
        <DropdownMenuLabel>Move to</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={bucket}
          onValueChange={(value) => onMove(value as MyTasksBucket)}
        >
          {MY_TASKS_BUCKETS.map((option) => (
            <DropdownMenuRadioItem key={option} value={option}>
              {MY_TASKS_BUCKET_LABEL[option]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * Asana's "‹ Parent" beside a subtask: which of fifty properties a step like
 * "Edit the custom field" is for. Read aloud as ", subtask of …".
 */
export function ParentNote({ title, className }: { title: string; className?: string }) {
  return (
    <span className={cn('truncate text-xs font-normal text-muted-foreground', className)}>
      <span aria-hidden="true">‹</span>
      <span className="sr-only">, subtask of</span> {title}
    </span>
  );
}
