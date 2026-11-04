import { CustomFieldAccess, CustomFieldMemberLevel, FieldValueEditing } from '@coretask/contracts';
import type { CustomField, UserRef } from '@coretask/types';
import { X } from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Separator } from '@/components/ui/separator';
import { Skeleton } from '@/components/ui/skeleton';

import {
  useFieldAccess,
  useSetFieldAccess,
  useSetValueEditing,
} from '../../hooks/use-field-access';

const LEVELS: { value: CustomFieldMemberLevel; label: string }[] = [
  { value: CustomFieldMemberLevel.ADMIN, label: 'Field admin' },
  { value: CustomFieldMemberLevel.EDITOR, label: 'Editor' },
];

/**
 * Asana's "Field access and permissions": who may change the field itself,
 * wherever it is used, and who may set its values on this project's tasks.
 * Each part is shown to everyone and saved by whoever may change it.
 */
export function FieldAccessDialog({
  workspaceId,
  projectId,
  field,
  people,
  onOpenChange,
}: {
  workspaceId: string | undefined;
  projectId: string;
  field: CustomField;
  /** Who can be given access: the workspace's people. */
  people: UserRef[];
  onOpenChange: (open: boolean) => void;
}) {
  const { data: access, isLoading } = useFieldAccess(workspaceId, field.id);
  const setAccess = useSetFieldAccess(workspaceId, projectId, field.id);
  const setValueEditing = useSetValueEditing(workspaceId, projectId, field.id);

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Field access and permissions</DialogTitle>
          <DialogDescription>“{field.name}”</DialogDescription>
        </DialogHeader>

        {isLoading || !access ? (
          <Skeleton className="h-32 w-full" />
        ) : (
          <AccessSection
            key={`${access.access}:${access.members.length}`}
            access={access}
            people={people}
            pending={setAccess.isPending}
            onSave={(payload) => setAccess.mutate(payload)}
          />
        )}

        <Separator />

        <fieldset
          className="space-y-2"
          disabled={!field.permissions?.setValueEditing || setValueEditing.isPending}
        >
          <legend className="text-sm font-medium">Who can edit its values in this project</legend>
          {(
            [
              {
                value: FieldValueEditing.EDITORS,
                label: 'Project admins and editors',
                hint: 'Anyone who can edit a task here.',
              },
              {
                value: FieldValueEditing.ADMINS,
                label: 'Project admins only',
                hint: 'Everyone else sees its values, and cannot change them.',
              },
            ] as const
          ).map((option) => (
            <label key={option.value} className="flex cursor-pointer items-start gap-2.5 text-sm">
              <input
                type="radio"
                name="value-editing"
                checked={field.valueEditing === option.value}
                onChange={() => setValueEditing.mutate(option.value)}
                className="mt-0.5 accent-primary"
              />
              <span>
                <span className="font-medium">{option.label}</span>
                <span className="block text-xs text-muted-foreground">{option.hint}</span>
              </span>
            </label>
          ))}
          {!field.permissions?.setValueEditing && (
            <p className="text-xs text-muted-foreground">
              Only this project’s admins can change this.
            </p>
          )}
          <p className="text-xs text-muted-foreground">
            Rules, forms and the Asana import still set its values.
          </p>
        </fieldset>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AccessSection({
  access,
  people,
  pending,
  onSave,
}: {
  access: NonNullable<ReturnType<typeof useFieldAccess>['data']>;
  people: UserRef[];
  pending: boolean;
  onSave: (payload: {
    access: CustomFieldAccess;
    members: { userId: string; level: CustomFieldMemberLevel }[];
  }) => void;
}) {
  const [mode, setMode] = useState<CustomFieldAccess>(access.access);
  const [members, setMembers] = useState(() =>
    access.members.map((member) => ({ user: member.user, level: member.level })),
  );
  const [adding, setAdding] = useState('');
  const editable = access.canChangeAccess && !pending;
  const listed = new Set(members.map((member) => member.user.id));
  const addable = people.filter((person) => !listed.has(person.id));
  const dirty =
    mode !== access.access ||
    members.length !== access.members.length ||
    members.some(
      (member, index) =>
        member.user.id !== access.members[index]?.user.id ||
        member.level !== access.members[index]?.level,
    );

  return (
    <section aria-labelledby="field-access-heading" className="space-y-3">
      <h3 id="field-access-heading" className="text-sm font-medium">
        Who can change this field
      </h3>
      <fieldset className="space-y-2" disabled={!editable}>
        <legend className="sr-only">Who can change this field</legend>
        {(
          [
            {
              value: CustomFieldAccess.MANAGERS,
              label: 'Any workspace manager',
              hint: 'Rename it, change its options, or delete it, in every project using it.',
            },
            {
              value: CustomFieldAccess.MEMBERS,
              label: 'Only its admins and editors',
              hint: 'Field admins change everything and who has access; editors, its options.',
            },
          ] as const
        ).map((option) => (
          <label key={option.value} className="flex cursor-pointer items-start gap-2.5 text-sm">
            <input
              type="radio"
              name="field-access"
              checked={mode === option.value}
              onChange={() => setMode(option.value)}
              className="mt-0.5 accent-primary"
            />
            <span>
              <span className="font-medium">{option.label}</span>
              <span className="block text-xs text-muted-foreground">{option.hint}</span>
            </span>
          </label>
        ))}
      </fieldset>

      {mode === CustomFieldAccess.MEMBERS && (
        <div className="space-y-2">
          <ul
            className="divide-y divide-border rounded-lg border border-border"
            aria-label="Field members"
          >
            {members.length === 0 && (
              <li className="p-2 text-xs text-muted-foreground">
                You become its admin when you save.
              </li>
            )}
            {members.map((member, index) => (
              <li key={member.user.id} className="flex items-center gap-2 p-2 text-sm">
                <span className="min-w-0 flex-1 truncate">{member.user.name}</span>
                <Select
                  value={member.level}
                  disabled={!editable}
                  onValueChange={(level) =>
                    setMembers(
                      members.map((entry, at) =>
                        at === index ? { ...entry, level: level as CustomFieldMemberLevel } : entry,
                      ),
                    )
                  }
                >
                  <SelectTrigger className="h-8 w-32" aria-label={`${member.user.name}’s access`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {LEVELS.map((level) => (
                      <SelectItem key={level.value} value={level.value}>
                        {level.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {editable && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-8"
                    aria-label={`Remove ${member.user.name}`}
                    onClick={() => setMembers(members.filter((_, at) => at !== index))}
                  >
                    <X />
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {editable && addable.length > 0 && (
            <Select
              value={adding}
              onValueChange={(userId) => {
                const user = people.find((person) => person.id === userId);
                if (user) setMembers([...members, { user, level: CustomFieldMemberLevel.EDITOR }]);
                setAdding('');
              }}
            >
              <SelectTrigger className="w-full" aria-label="Add someone">
                <SelectValue placeholder="Add someone…" />
              </SelectTrigger>
              <SelectContent>
                {addable.map((person) => (
                  <SelectItem key={person.id} value={person.id}>
                    {person.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
      )}

      {access.canChangeAccess ? (
        dirty && (
          <Button
            type="button"
            size="sm"
            disabled={pending}
            onClick={() =>
              onSave({
                access: mode,
                members: members.map((member) => ({ userId: member.user.id, level: member.level })),
              })
            }
          >
            Save field access
          </Button>
        )
      ) : (
        <p className="text-xs text-muted-foreground">
          Only this field’s admins, or a workspace admin, can change who has access.
        </p>
      )}
    </section>
  );
}
