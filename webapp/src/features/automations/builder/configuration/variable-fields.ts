import { fieldNamesToVariables, fieldVariablesToNames } from '@coretask/contracts';
import { createContext, useContext, useMemo } from 'react';

interface VariableField {
  id: string;
  name: string;
}

const NO_FIELDS: readonly VariableField[] = [];

/**
 * The task's custom fields, for every box in the panel that takes variables.
 *
 * A context because those boxes sit at different depths in a dozen forms, and
 * all of them mean the same project. Empty for a ticket rule: a ticket has no
 * custom fields.
 */
export const VariableFieldsContext = createContext<readonly VariableField[]>(NO_FIELDS);

/**
 * Text as it is stored — a field by its id — and as a person reads it, by its
 * name. The box shows the name; renaming the field changes what it shows and
 * breaks nothing.
 */
export function useVariableText() {
  const fields = useContext(VariableFieldsContext);
  return useMemo(
    () => ({
      shown: (stored: string) => fieldVariablesToNames(stored, fields),
      stored: (shown: string) => fieldNamesToVariables(shown, fields),
    }),
    [fields],
  );
}
