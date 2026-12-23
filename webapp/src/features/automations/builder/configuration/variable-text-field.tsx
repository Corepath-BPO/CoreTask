import { AUTOMATION_TEXT_VARIABLES, fieldVariable, variableToken } from '@coretask/contracts';
import { Braces } from 'lucide-react';
import { useContext, useRef } from 'react';

import { Field } from '@/components/forms/field';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';

import { useVariableText, VariableFieldsContext } from './variable-fields';

/** The menu's rows: the built-in variables, then the project's fields. `onInsert` gets text to show. */
export function VariableMenuItems({ onInsert }: { onInsert: (token: string) => void }) {
  const fields = useContext(VariableFieldsContext);
  const { shown } = useVariableText();

  return (
    <>
      {AUTOMATION_TEXT_VARIABLES.map((variable) => (
        <DropdownMenuItem key={variable.key} onSelect={() => onInsert(variableToken(variable.key))}>
          {variable.label}
        </DropdownMenuItem>
      ))}
      {fields.length > 0 && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-xs">Fields on the task</DropdownMenuLabel>
          {fields.map((field) => (
            <DropdownMenuItem
              key={field.id}
              onSelect={() => onInsert(shown(variableToken(fieldVariable(field.id))))}
            >
              {field.name}
            </DropdownMenuItem>
          ))}
        </>
      )}
    </>
  );
}

/**
 * Text a rule writes, with a menu that inserts variables at the cursor.
 *
 * The variables are written as `{{task.name}}` so the text stays readable in
 * the box; the menu is there so nobody has to remember the spelling. A custom
 * field reads as its name here and is stored by its id.
 */
export function VariableTextField({
  id,
  label,
  value: stored,
  onChange: onStore,
  multiline = false,
  placeholder,
  hint,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  multiline?: boolean;
  placeholder?: string;
  hint?: string;
}) {
  const input = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  const text = useVariableText();
  const value = text.shown(stored);
  const onChange = (next: string) => onStore(text.stored(next));

  const insert = (token: string) => {
    const element = input.current;
    const start = element?.selectionStart ?? value.length;
    const end = element?.selectionEnd ?? value.length;
    onChange(value.slice(0, start) + token + value.slice(end));

    // Back to the box, just after what was inserted, once React has written it.
    requestAnimationFrame(() => {
      element?.focus();
      element?.setSelectionRange(start + token.length, start + token.length);
    });
  };

  const shared = {
    id,
    ref: input,
    value,
    placeholder,
    onChange: (event: React.ChangeEvent<HTMLInputElement & HTMLTextAreaElement>) =>
      onChange(event.target.value),
  };

  return (
    <Field label={label} htmlFor={id} {...(hint ? { hint } : {})}>
      <div className="space-y-1.5">
        {multiline ? <Textarea rows={4} {...shared} /> : <Input {...shared} />}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="sm" className="h-7 px-2 text-xs">
              <Braces className="mr-1 size-3.5" aria-hidden="true" />
              Insert variable
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuLabel className="text-xs">Filled in when the rule runs</DropdownMenuLabel>
            <VariableMenuItems onInsert={insert} />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </Field>
  );
}
