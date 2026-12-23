import {
  ACTION_LABEL,
  AUTOMATION_EMAIL_RECIPIENT_LABEL,
  contactFieldOf,
  emailRecipientsOf,
  fieldVariablesToNames,
  EXECUTION_SCOPE_LABEL,
  NODE_CATEGORY_LABEL,
  TRIGGER_LABEL,
  AUTOMATION_VALUE_TOKEN_LABEL,
  approachingDays,
  describeSchedule,
  isApproachingTrigger,
  isFallbackBranch,
  readSchedule,
  isTokenValue,
  operatorNeedsValue,
  subtaskProblems,
  aiDecidesSubtasks,
  subtaskTitles,
  toFilterOperator,
  type AutomationAction,
  type AutomationNodeType,
  type AutomationTrigger,
  type ConditionOperator,
  type FilterOperator,
  delayLength,
  delayProblem,
  describeDelay,
  AI_CHECK_FIELD,
  aiActionProblem,
  aiDraftUpdateProblem,
  aiCheckProblem,
  checklistOf,
  conditionGroupProblems,
  conditionLeaves,
  groupMatch,
  isConditionGroup,
  ConditionMatch,
  isWeekday,
  WEEKDAY_LABEL,
} from '@coretask/contracts';
import type { AutomationMetadata } from '@coretask/types';

import { customFieldSetVerb } from '../configuration/condition-value';
import { readTriggerSections } from '../configuration/trigger-forms';

import { isUnansweredRow, type CanvasNode } from './graph-edits';
import { humanizeEnum } from '@/lib/utils';

/**
 * How each trigger shape reads on a card.
 *
 * An em dash for the plain "moved into this one", because there is no verb to
 * say and "— Backlog" reads as a caption. The others need their verb or the
 * card claims the opposite of the rule.
 */
const TRIGGER_FORM_VERB: Readonly<Record<string, string>> = {
  SECTION_CHANGED_TO: '—',
  SECTION_CHANGED_TO_NOT: '— not',
  SECTION_CHANGED_TO_ANY_OF: '— one of',
};

/**
 * What a node says on the canvas.
 *
 * Resolved against the project's own metadata rather than printed from the
 * configuration: a node reading "Assign 019fc8d5-…" is a node nobody can read,
 * and one reading "Move to 019fce6b-…" is worse, because it looks like data
 * rather than a mistake.
 *
 * A reference that no longer resolves says so in words. Falling back to the raw
 * id would make a broken rule look merely technical, when what it needs is for
 * somebody to notice the section was deleted.
 */
export interface SummarySegment {
  text: string;
  /** Rendered as a token on the card: the value, not the sentence around it. */
  chip?: boolean;
  /** The value's own colour, where it has one — the chip tints to match the
      board rather than reading as a different value in grey. */
  colorToken?: string;
  /**
   * A chip standing in for an answer nobody has given — "Unspecified".
   *
   * Drawn dashed, because a solid chip says the rule holds this value and a
   * dashed one says the rule is waiting for it. The words alone cannot carry
   * that: a field really could be set to an option named "Unspecified".
   */
  placeholder?: boolean;
}

/**
 * The same sentence, in pieces.
 *
 * The card sets the value apart from the words describing it, which is what
 * makes a rule scannable at a glance rather than something to read. Splitting it
 * here rather than in the component keeps one place that knows what a step says
 * — the string below is these parts joined, so the label a screen reader hears
 * and the label somebody sees cannot drift apart.
 */
/**
 * Where a step sits, for the words that depend on it.
 *
 * A branch row reads differently depending on which row it is: the first is the
 * rule's own question — "Check if the section is Incoming" — and every one after
 * it is an alternative to that question. Nothing on the node itself says which,
 * because being first is a fact about the rule rather than about the step, so
 * whoever draws the canvas has to say.
 *
 * Stated as "alternative" rather than "primary" so that leaving it out is the
 * safe answer: a caller with no view of the whole rule gets the wording every
 * condition had before rows existed, rather than every card claiming to be an
 * afterthought.
 */
export interface NodePlace {
  /** True for a branch row after the first — one somebody added as "otherwise if". */
  alternative?: boolean;
}

/**
 * What kind of step this is — which, for a branch, is a matter of where it sits.
 *
 * Only the first branch is the rule's question; every one after it is an
 * alternative to that question, and the last may be the case where none of them
 * held. So "Check if" belongs to one row per rule, and a second one appearing
 * would say two branches lead with the same question rather than that the second
 * is what to do when the first did not hold.
 *
 * Positional rather than stored, because it *is* positional: duplicate the first
 * branch and the copy is an "otherwise if" by virtue of no longer being first,
 * with nothing about the node itself having changed.
 */
export function nodeCategory(node: CanvasNode, place: NodePlace = {}): string {
  if (node.type === 'CONDITION') {
    // Whatever position it holds. A fallback is the case where nothing matched,
    // which is not a thing that can be asked first or last differently.
    if (isFallbackBranch(node.configuration)) return 'Otherwise';
    if (place.alternative) return 'Otherwise if';
  }

  return NODE_CATEGORY_LABEL[node.type as AutomationNodeType] ?? 'Add a step';
}

/**
 * The category line as the card prints it.
 *
 * The same words, except on a branch nobody has answered: there the sentence is
 * "+ Otherwise if…", and a line above it saying "Otherwise if" is the same words
 * twice on a card whose whole job is to be one line and an offer.
 */
export function nodeHeading(node: CanvasNode, place: NodePlace = {}): string {
  if (place.alternative && isUnansweredRow(node)) return '';

  return nodeCategory(node, place);
}

export function summariseParts(
  node: CanvasNode,
  metadata: AutomationMetadata | undefined,
  place: NodePlace = {},
): SummarySegment[] {
  const config = node.configuration;

  const name = (
    list: { id: string; name: string }[] | undefined,
    id: unknown,
    missing: string,
  ): string => {
    if (typeof id !== 'string' || id === '') return missing;
    return list?.find((entry) => entry.id === id)?.name ?? 'something that no longer exists';
  };

  switch (node.type) {
    case 'TRIGGER': {
      // A new rule opens with the trigger already on the canvas and nothing
      // chosen in it. An empty card would read as a rendering fault; this reads
      // as the first thing to do.
      if (node.subtype === '') return [{ text: 'Choose what starts this rule' }];

      const label = TRIGGER_LABEL[node.subtype as AutomationTrigger] ?? node.subtype;

      // "When a ticket's status changes to Resolved" — or to anything.
      if (node.subtype === 'TICKET_STATUS_CHANGED') {
        const status = config['status'];
        return typeof status === 'string' && status !== ''
          ? [
              { text: 'When a ticket’s status changes to' },
              { text: humanizeEnum(status), chip: true },
            ]
          : [{ text: label }];
      }

      // The clock's triggers say when; a manual one says what the menu calls it.
      if (node.subtype === 'SCHEDULED_TIME') {
        const schedule = readSchedule(config);
        return [
          { text: describeSchedule(schedule), chip: true },
          { text: '·' },
          { text: EXECUTION_SCOPE_LABEL[schedule.scope], chip: true },
        ];
      }
      // A custom date trigger names its field: "When Lease ends is approaching".
      if (node.subtype === 'CUSTOM_DATE_APPROACHING' || node.subtype === 'CUSTOM_DATE_PASSED') {
        const field = name(metadata?.customFields, config['fieldId'], 'a date field');
        if (node.subtype === 'CUSTOM_DATE_PASSED') {
          return [{ text: 'When' }, { text: field, chip: true }, { text: 'has passed' }];
        }
        const days = approachingDays(config);
        return [
          { text: 'When' },
          { text: field, chip: true },
          { text: 'is approaching' },
          {
            text: days === 0 ? 'on the day' : `${days} day${days === 1 ? '' : 's'} before`,
            chip: true,
          },
        ];
      }
      if (isApproachingTrigger(node.subtype)) {
        const days = approachingDays(config);
        return [
          { text: label },
          {
            text: days === 0 ? 'on the day' : `${days} day${days === 1 ? '' : 's'} before`,
            chip: true,
          },
        ];
      }
      if (
        node.subtype === 'RUN_MANUALLY' &&
        typeof config['label'] === 'string' &&
        config['label']
      ) {
        return [{ text: 'When run from the menu as' }, { text: config['label'], chip: true }];
      }

      // Narrowed to one field, the card names it; unnarrowed, the generic
      // label already says "a custom field" and there is nothing to add.
      if (node.subtype === 'CUSTOM_FIELD_CHANGED' && config['fieldId']) {
        return [
          { text: 'When' },
          { text: name(metadata?.customFields, config['fieldId'], 'any custom field'), chip: true },
          { text: 'changes' },
        ];
      }

      /*
       * The card says what was chosen, not just what kind of trigger it is.
       *
       * The trigger grew four shapes — changed, is, is not, is one of — and this
       * read a single `sectionId`, so three of them showed nothing at all. Two
       * rules that fire on completely different moves looked identical on the
       * canvas, which is the one place somebody checks a rule without opening
       * it.
       */
      const sections = readTriggerSections(config);
      const form = typeof config['form'] === 'string' ? (config['form'] as string) : '';

      if (sections.length === 0) return [{ text: label }];

      const named = sections.map((id) => name(metadata?.sections, id, 'any section'));

      // The form's own words, so "is not" does not read as "is" with a list.
      const verb = TRIGGER_FORM_VERB[form] ?? '—';

      return [{ text: label }, { text: verb }, { text: named.join(', '), chip: true }];
    }

    case 'CONDITION': {
      /*
       * The fallback says what it is for, because it has nothing to check.
       *
       * "Choose what to check" on this card would be asking for a comparison
       * that must never exist — the whole of what it means is "none of the
       * above", and the sentence is the only place that can say so.
       */
      if (isFallbackBranch(config)) return [{ text: 'If all other conditions are not met' }];

      const parts = isConditionGroup(config)
        ? groupSummary(config, metadata)
        : conditionSummary(config, metadata);

      /*
       * A row nobody has answered yet reads as the offer it is.
       *
       * "Check if — choose what to check" is right for the rule's first
       * question and wrong for the rest: those were added by pressing
       * "Otherwise if…", and a card that forgets the word somebody clicked
       * makes the second branch look like a duplicate of the first.
       */
      return place.alternative && parts.length === 1 && parts[0]!.text === 'Choose what to check'
        ? [{ text: '+ Otherwise if…' }]
        : parts;
    }

    case 'ACTION':
      return actionSummary(node.subtype, config, metadata);

    case 'BRANCH': {
      // A split says what it splits on, or asks — "Split the path" tells
      // somebody nothing they cannot already see.
      const parts = conditionSummary(config, metadata);

      return parts.length === 1 && parts[0]!.text === 'Choose what to check'
        ? [{ text: 'Split on — choose what to check' }]
        : parts;
    }

    case 'DELAY': {
      const length = delayLength(config);
      return length
        ? [{ text: 'Wait' }, { text: length, chip: true }]
        : [{ text: describeDelay(config) }];
    }

    default:
      return [{ text: 'Choose a step' }];
  }
}

/** The whole sentence, for an aria-label and anywhere plain text is wanted. */
export function summarise(
  node: CanvasNode,
  metadata: AutomationMetadata | undefined,
  place: NodePlace = {},
): string {
  return summariseParts(node, metadata, place)
    .map((part) => part.text)
    .join(' ');
}

function conditionSummary(
  config: Record<string, unknown>,
  metadata: AutomationMetadata | undefined,
): SummarySegment[] {
  const field = config['field'];
  const operator = config['operator'];

  if (typeof field !== 'string' || field === '') return [{ text: 'Choose what to check' }];

  // "AI: is it about a repair?" — the question is the value.
  if (field === AI_CHECK_FIELD) {
    const question = typeof config['question'] === 'string' ? config['question'].trim() : '';
    return question
      ? [{ text: 'AI:' }, { text: clipWords(question, 60), chip: true }]
      : [{ text: 'AI — ask a yes-or-no question' }];
  }

  const definition = metadata?.conditionFields.find((entry) => entry.field === field);

  /*
   * A name, never the stored key.
   *
   * The metadata arrives after the first paint, so for one frame `definition`
   * is undefined and the card read "sectionId is 019fc8d5-5370-…" — the rule
   * showing its plumbing to somebody who has just opened it. The fallbacks
   * cover the fields a rule can actually hold; anything else is humanised
   * rather than printed raw.
   */
  const label = definition?.label ?? SYSTEM_FIELD_LABEL[field] ?? humaniseEnum(field);

  if (typeof operator !== 'string' || operator === '') return [{ text: `${label} …` }];

  // An emptiness check reads as a sentence on its own; anything else needs the
  // value it is being compared against.
  if (operator === 'IS_EMPTY') return [{ text: `${label} is empty` }];
  if (operator === 'IS_NOT_EMPTY') return [{ text: `${label} is set` }];
  // So does a yes-or-no one: "Task is a subtask is not checked" has no value
  // to wait for, and an "Unspecified" chip after it would say it had.
  if (operator === 'IS_CHECKED') return [{ text: `${label} is checked` }];
  if (operator === 'IS_NOT_CHECKED') return [{ text: `${label} is not checked` }];

  const raw = config['value'];

  /*
   * "Is one of" holds a list, and the card has to name what is in it.
   *
   * Matched against the same options the panel chose from, so the card says
   * "Incoming Request" where the configuration holds an id. An unmatched entry
   * keeps its humanised token rather than being dropped: a chip missing from
   * the card is somebody believing their rule checks two sections when it
   * checks three.
   */
  // A select-type custom field reads "is set to", the words the panel offers
  // for it — one sentence, wherever it is printed.
  const verb = customFieldSetVerb(definition, operator) ?? conditionVerb(operator);

  /*
   * An answer nobody has given yet is a dashed "Unspecified" chip.
   *
   * The sentence keeps its shape — "Outcome is set to ⟨Unspecified⟩" — so the
   * card reads as the rule it will be rather than as a fragment, and the dash
   * marks the gap as a gap instead of as a value.
   */
  const unspecified: SummarySegment = { text: 'Unspecified', chip: true, placeholder: true };

  if (Array.isArray(raw)) {
    const chips = raw
      .filter((entry): entry is string => typeof entry === 'string' && entry !== '')
      .map((entry) => {
        const option = definition?.options?.find((candidate) => candidate.value === entry);

        return {
          text: option?.label ?? readableValue(entry),
          chip: true,
          ...(option?.colorToken ? { colorToken: option.colorToken } : {}),
        };
      });

    return [{ text: `${label} ${verb}` }, ...(chips.length > 0 ? chips : [unspecified])];
  }

  if (raw === undefined || raw === null || raw === '') {
    return [{ text: `${label} ${verb}` }, unspecified];
  }

  const option = definition?.options?.find((entry) => entry.value === raw);

  /*
   * A value that matches no option is not necessarily wrong.
   *
   * The metadata offers definition ids, but a condition may legitimately hold a
   * legacy enum — that is what the runner compares against for any task the
   * definition backfill has not reached. So an unmatched ALL_CAPS token is
   * humanised rather than printed, because "Priority is HIGH" is the card
   * shouting an implementation detail at somebody.
   */
  const value = option?.label ?? readableValue(raw);

  return [
    { text: `${label} ${verb}` },
    { text: value, chip: true, ...(option?.colorToken ? { colorToken: option.colorToken } : {}) },
  ];
}

/** How many of a group's entries a card names before it counts the rest. */
const GROUP_ENTRIES_SHOWN = 3;

/**
 * A group, read as the sentence it is.
 *
 * "Status is Done or Priority is High" — each entry in its own words, joined by
 * the word the group's mode means, and a group inside a group in parentheses,
 * because "A and B or C" without them is the ambiguity groups exist to avoid.
 * A long group names its first few and counts the rest: the card is a summary,
 * and the panel beside it lists every one.
 */
function groupSummary(
  config: Record<string, unknown>,
  metadata: AutomationMetadata | undefined,
  depth = 0,
): SummarySegment[] {
  const entries = Array.isArray(config['conditions'])
    ? (config['conditions'] as Record<string, unknown>[])
    : [];
  if (entries.length === 0) return [{ text: 'Choose what to check' }];

  const joiner = groupMatch(config) === ConditionMatch.ANY ? 'or' : 'and';
  const shown = entries.slice(0, GROUP_ENTRIES_SHOWN);
  const parts: SummarySegment[] = [];

  shown.forEach((entry, index) => {
    if (index > 0) parts.push({ text: joiner });

    if (isConditionGroup(entry)) {
      const inner = depth < 2 ? groupSummary(entry, metadata, depth + 1) : [{ text: '…' }];
      parts.push({ text: '(' }, ...inner, { text: ')' });
      return;
    }

    const summary = conditionSummary(entry, metadata);
    // An entry still being filled in reads as a gap, not as an instruction.
    parts.push(
      ...(summary.length === 1 && summary[0]!.text === 'Choose what to check'
        ? [{ text: 'Unspecified', chip: true, placeholder: true }]
        : summary),
    );
  });

  const rest = entries.length - shown.length;
  if (rest > 0) parts.push({ text: `${joiner} ${rest} more` });

  return parts;
}

/**
 * How an operator reads on a card, in either vocabulary.
 *
 * The builder writes `IS_ONE_OF` and older rules hold `IN`; both are one verb.
 * Keyed on the comparison rather than the spelling so a card never falls back
 * to printing the key — "Section is_one_of" is the card showing its wiring.
 */
function conditionVerb(operator: string): string {
  const verb: Partial<Record<FilterOperator, string>> = {
    EQUALS: 'is',
    NOT_EQUALS: 'is not',
    CONTAINS: 'contains',
    NOT_CONTAINS: 'does not contain',
    IN: 'is one of',
    NOT_IN: 'is not one of',
    GREATER_THAN: 'is more than',
    LESS_THAN: 'is less than',
    BEFORE: 'is before',
    AFTER: 'is after',
  };

  const comparison = toFilterOperator(operator);

  return (comparison && verb[comparison]) ?? operator.toLowerCase().replace(/_/g, ' ');
}

/**
 * What the fields a rule can hold are called, before the metadata says.
 *
 * Only the ones a condition is written against. Anything outside this list is
 * humanised instead, which is still a word rather than a key.
 */
const SYSTEM_FIELD_LABEL: Record<string, string> = {
  sectionId: 'Section',
  status: 'Status',
  priority: 'Priority',
  assigneeId: 'Assignee',
  dueDate: 'Due date',
  startDate: 'Start date',
  title: 'Title',
  IS_SUBTASK: 'Task is a subtask',
};

/**
 * A value somebody can read, or an ellipsis promising one.
 *
 * An id is never shown. Until the metadata arrives there is nothing to match it
 * against, and "Section is 019fc8d5-5370-7593" is a card that has told somebody
 * nothing and looks broken doing it — the ellipsis at least reads as loading.
 */
function readableValue(raw: unknown): string {
  // A number stored as one, as the API and a drafted rule may write it, is
  // shown as written. The panel stores the text the box holds; both are rules.
  if (typeof raw === 'number') return Number.isFinite(raw) ? String(raw) : '…';
  if (typeof raw !== 'string' || raw === '') return '…';

  return /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(raw) ? '…' : humaniseEnum(raw);
}

/** `IN_PROGRESS` -> `In progress`. Left alone when it is not an enum token. */
function humaniseEnum(value: string): string {
  if (!/^[A-Z][A-Z0-9_]*$/.test(value)) return value;

  const words = value.toLowerCase().replace(/_/g, ' ');

  return words.charAt(0).toUpperCase() + words.slice(1);
}

function actionSummary(
  subtype: string,
  config: Record<string, unknown>,
  metadata: AutomationMetadata | undefined,
): SummarySegment[] {
  const label = ACTION_LABEL[subtype as AutomationAction] ?? subtype;

  const person = (id: unknown) => {
    if (typeof id !== 'string' || id === '') return null;
    return metadata?.members.find((member) => member.id === id)?.name ?? 'somebody who has left';
  };

  const section = (id: unknown) => {
    if (typeof id !== 'string' || id === '') return null;
    return (
      metadata?.sections.find((entry) => entry.id === id)?.name ?? 'a section that was removed'
    );
  };

  switch (subtype) {
    case 'ASSIGN_TEAM': {
      if (config['clear'] === true) return [{ text: 'Clear the team' }];
      const teamId = config['teamId'];
      if (typeof teamId !== 'string' || teamId === '')
        return [{ text: 'Assign a team — choose one' }];
      const team =
        metadata?.teams?.find((entry) => entry.id === teamId)?.name ?? 'a team that was removed';
      return [{ text: 'Assign team' }, { text: team, chip: true }];
    }

    case 'CREATE_CHECKLIST': {
      // The name, and how many items: a card listing them would be a paragraph.
      const { name, items } = checklistOf(config);
      if (!name) return [{ text: 'Add a checklist — name it' }];
      return [
        { text: 'Add checklist' },
        { text: name, chip: true },
        { text: '·' },
        {
          text:
            items.length === 0
              ? 'no items yet'
              : `${items.length} item${items.length === 1 ? '' : 's'}`,
          chip: true,
          ...(items.length === 0 ? { placeholder: true } : {}),
        },
      ];
    }

    case 'ASSIGN_USER': {
      const who = person(config['userId']);
      return who
        ? [{ text: 'Assign to' }, { text: who, chip: true }]
        : [{ text: 'Assign — choose somebody' }];
    }

    case 'MOVE_TO_SECTION': {
      const where = section(config['sectionId']);
      return where
        ? [{ text: 'Move to' }, { text: where, chip: true }]
        : [{ text: 'Move — choose a section' }];
    }

    // The project, and the section within it when one was chosen. The
    // section is looked up in *that* project's list, not this one's.
    case 'MOVE_TO_PROJECT': {
      // "Add" keeps the task here as well; the words say which.
      const verb = config['mode'] === 'ADD' ? 'Add' : 'Move';
      const projectId = config['projectId'];
      if (typeof projectId !== 'string' || projectId === '') {
        return [{ text: `${verb} — choose a project` }];
      }

      const project = (metadata?.projects ?? []).find((entry) => entry.id === projectId);
      if (!project)
        return [{ text: `${verb} to` }, { text: 'a project that was removed', chip: true }];

      const where = project.sections.find((entry) => entry.id === config['targetSectionId']);
      return [
        { text: `${verb} to` },
        { text: project.name, chip: true },
        ...(where ? [{ text: '›' }, { text: where.name, chip: true }] : []),
      ];
    }

    // A day count reads as one; the card says when, not that a date is set.
    case 'SET_DUE_DATE':
    case 'SET_START_DATE': {
      const days = Number(config['daysFromNow'] ?? 0);
      const weekday = config['weekdayNextWeek'];
      const what = subtype === 'SET_DUE_DATE' ? 'due date' : 'start date';
      const when =
        subtype === 'SET_DUE_DATE' && isWeekday(weekday)
          ? `${WEEKDAY_LABEL[weekday]} next week`
          : days === 0
            ? 'today'
            : `in ${days} day${days === 1 ? '' : 's'}`;
      return [{ text: `Set ${what} to` }, { text: when, chip: true }];
    }

    case 'SET_ESTIMATE': {
      const minutes = config['minutes'];
      return typeof minutes === 'number' || (typeof minutes === 'string' && minutes !== '')
        ? [{ text: 'Set estimate to' }, { text: `${minutes} min`, chip: true }]
        : [{ text: 'Set estimate — enter the minutes' }];
    }

    case 'UPDATE_STATUS': {
      // Canonical first, then the name this used to be written under, so a
      // rule saved before the two sides agreed still reads as itself.
      const status = config['status'] ?? config['statusDefinitionId'];
      const found = metadata?.statuses.find((entry) => entry.id === status);
      return found
        ? [
            { text: 'Set status to' },
            { text: found.name, chip: true, colorToken: found.colorToken },
          ]
        : [{ text: 'Set status — choose one' }];
    }

    case 'SET_TICKET_STATUS':
    case 'SET_TICKET_PRIORITY': {
      const what = subtype === 'SET_TICKET_STATUS' ? 'status' : 'priority';
      const value = config[what];
      return typeof value === 'string' && value !== ''
        ? [{ text: `Set ticket ${what} to` }, { text: humanizeEnum(value), chip: true }]
        : [{ text: `Set ticket ${what} — choose one` }];
    }

    case 'UPDATE_PRIORITY': {
      const priority = config['priority'] ?? config['priorityDefinitionId'];
      const found = metadata?.priorities.find((entry) => entry.id === priority);
      return found
        ? [
            { text: 'Set priority to' },
            { text: found.name, chip: true, colorToken: found.colorToken },
          ]
        : [{ text: 'Set priority — choose one' }];
    }

    case 'SET_CUSTOM_FIELD': {
      /*
       * Which field, and what to — not "set a custom field".
       *
       * Every one of these actions shares a subtype, so the generic label made
       * three of them on one rule indistinguishable. The field's own name is
       * the only thing that tells them apart, and the value is what somebody
       * came to the card to check.
       */
      const fieldId = config['fieldId'] ?? config['customFieldId'];
      const field = metadata?.customFields.find((entry) => entry.id === fieldId);

      if (!field) return [{ text: 'Set a field — choose one' }];

      const raw = config['value'];

      /*
       * A computed value reads as the sentence it is.
       *
       * `String({ token: 'TRIGGER_DATE' })` is "[object Object]", so without
       * this the card announced the shape of the configuration instead of what
       * the rule does.
       */
      if (isTokenValue(raw)) {
        return [
          { text: `Set ${field.name} to` },
          { text: AUTOMATION_VALUE_TOKEN_LABEL[raw.token], chip: true },
        ];
      }

      const chosen = Array.isArray(raw) ? raw.map(String) : raw === undefined ? [] : [String(raw)];

      // Options resolve to their labels; everything else is already readable.
      const shown = chosen.map(
        (value) => field.options?.find((option) => option.id === value)?.label ?? value,
      );

      if (shown.length === 0) return [{ text: `Set ${field.name} — choose a value` }];

      // One chosen option carries its own colour; a joined list of several does
      // not, because one chip cannot honestly wear three colours.
      const single =
        chosen.length === 1 ? field.options?.find((option) => option.id === chosen[0]) : undefined;

      return [
        { text: `Set ${field.name} to` },
        {
          text: shown.join(', '),
          chip: true,
          ...(single?.colorToken ? { colorToken: single.colorToken } : {}),
        },
      ];
    }

    case 'ADD_COMMENT': {
      const body = config['body'];
      return typeof body === 'string' && body.trim() !== ''
        ? [{ text: 'Comment:' }, { text: quoted(body, metadata), chip: true }]
        : [{ text: 'Comment — write what it says' }];
    }

    case 'AI_DRAFT_UPDATE': {
      const instructions =
        typeof config['instructions'] === 'string' ? config['instructions'].trim() : '';
      return instructions
        ? [{ text: 'Draft an update with AI:' }, { text: clipWords(instructions, 60), chip: true }]
        : [{ text: 'Draft an update with AI' }];
    }

    // "Use AI: Triage the request…" — the instructions, cut to a card's width.
    case 'AI_ACTION': {
      const instructions =
        typeof config['instructions'] === 'string' ? config['instructions'].trim() : '';
      return instructions
        ? [{ text: 'Use AI:' }, { text: clipWords(instructions, 60), chip: true }]
        : [{ text: 'Use AI — write the instructions' }];
    }

    case 'SEND_EMAIL': {
      const contact = contactFieldOf(config);
      const who = [
        ...emailRecipientsOf(config).map((entry) =>
          AUTOMATION_EMAIL_RECIPIENT_LABEL[entry].toLowerCase(),
        ),
        ...(contact ? [contactFieldName(contact, metadata)] : []),
      ];
      if (who.length === 0) return [{ text: 'Email — choose who' }];
      return [{ text: 'Email' }, { text: who.join(', '), chip: true }];
    }

    case 'SEND_SMS': {
      const contact = contactFieldOf(config);
      return contact
        ? [{ text: 'Text' }, { text: contactFieldName(contact, metadata), chip: true }]
        : [{ text: 'Text message — choose the phone number' }];
    }

    case 'SEND_WEBHOOK': {
      const endpointId = config['endpointId'];
      const url = config['url'];

      if (typeof endpointId === 'string' && endpointId !== '') {
        const endpoint = (metadata?.webhookEndpoints ?? []).find(
          (entry) => entry.id === endpointId,
        );
        return [
          { text: 'Send a webhook to' },
          { text: endpoint?.name ?? 'an endpoint that was removed', chip: true },
        ];
      }
      if (typeof url === 'string' && url.trim() !== '') {
        // The host, not the whole URL: a path token is nobody's business on a card.
        return [{ text: 'Send a webhook to' }, { text: hostOf(url), chip: true }];
      }
      return [{ text: 'Send a webhook — choose where' }];
    }

    case 'SET_COMPLETION':
      return [{ text: config['completed'] === false ? 'Mark incomplete' : 'Mark complete' }];

    case 'CREATE_TASK': {
      const title = config['title'];
      return typeof title === 'string' && title.trim() !== ''
        ? [{ text: 'Create task' }, { text: quoted(title, metadata), chip: true }]
        : [{ text: 'Create a task — name it' }];
    }

    case 'SET_TASK_NAME': {
      const text = config['text'];
      return typeof text === 'string' && text.trim() !== ''
        ? [{ text: 'Rename to' }, { text: quoted(text, metadata), chip: true }]
        : [{ text: 'Rename — write the new name' }];
    }

    case 'SET_TASK_DESCRIPTION': {
      const text = config['text'];
      return typeof text === 'string' && text.trim() !== ''
        ? [{ text: 'Set description to' }, { text: quoted(text, metadata), chip: true }]
        : [{ text: 'Clear the description' }];
    }

    case 'ADD_REMOVE_COLLABORATORS': {
      const names = (key: string) =>
        Array.isArray(config[key])
          ? (config[key] as unknown[]).map(person).filter((name): name is string => name !== null)
          : [];
      const add = names('add');
      const remove = names('remove');

      if (add.length === 0 && remove.length === 0) {
        return [{ text: 'Collaborators — choose who' }];
      }
      return [
        ...(add.length ? [{ text: 'Add' }, { text: add.join(', '), chip: true }] : []),
        ...(remove.length
          ? [
              { text: add.length ? 'and remove' : 'Remove' },
              { text: remove.join(', '), chip: true },
            ]
          : []),
      ];
    }

    case 'CREATE_SUBTASK': {
      // The count rather than the titles: three titles on a card is a
      // paragraph, and the panel is one click away for anyone who wants them.
      const titles = subtaskTitles(config);
      return titles.length === 0
        ? [{ text: 'Create subtasks — add at least one' }]
        : [
            { text: 'Create subtasks' },
            {
              text: aiDecidesSubtasks(config)
                ? `AI picks from ${titles.length}`
                : `${titles.length} subtask${titles.length === 1 ? '' : 's'}`,
              chip: true,
            },
          ];
    }

    default:
      return [{ text: label }];
  }
}

/** Whether one comparison is missing its field, its operator or its value. */
export function isComparisonIncomplete(config: Record<string, unknown>): boolean {
  const has = (key: string) => typeof config[key] === 'string' && config[key] !== '';

  if (!has('field') || !has('operator')) return true;

  const value = config['value'];

  if (!operatorNeedsValue(config['operator'] as ConditionOperator)) return false;

  /*
   * An empty list counts as unanswered.
   *
   * "Is one of" writes `[]` when somebody opens the picker and chooses
   * nothing, which is not `undefined` — so the card read as complete and the
   * rule published a comparison against no sections, matching nothing for
   * ever without a word.
   */
  if (Array.isArray(value)) return value.length === 0;

  return value === undefined || value === null || value === '';
}

/** Whether a node is missing something it needs, for the badge on the card. */
export function isNodeIncomplete(node: CanvasNode): boolean {
  const config = node.configuration;
  const has = (key: string) => typeof config[key] === 'string' && config[key] !== '';

  /*
   * Category first, subtype second.
   *
   * Switching on subtype alone judged a condition by an action's rule whenever
   * the two happened to share a name — the check has to know what kind of step
   * it is looking at before it can know what that step needs.
   */
  // The trigger a new rule starts with, before anybody has said what it is.
  if (node.type === 'TRIGGER') return node.subtype === '';

  if (node.type === 'CONDITION') {
    /*
     * The fallback has nothing to answer, so it can never be unanswered.
     *
     * Flagged, it would put a red border and a warning on the one row that is
     * complete by definition — and the count beside Publish would insist on a
     * comparison that must never be set.
     */
    if (isFallbackBranch(config)) return false;

    // An AI check needs its question, and no comparison.
    if (config['field'] === AI_CHECK_FIELD) return aiCheckProblem(config) !== null;

    // A group is incomplete when its shape is wrong or any comparison in it is.
    if (isConditionGroup(config)) {
      return (
        conditionGroupProblems(config).length > 0 ||
        conditionLeaves(config).some((leaf) => isComparisonIncomplete(leaf.configuration))
      );
    }

    return isComparisonIncomplete(config);
  }

  // A Wait step needs to know how long.
  if (node.type === 'DELAY') return delayProblem(config) !== null;

  if (node.type !== 'ACTION') return false;

  switch (node.subtype) {
    case 'ASSIGN_USER':
      return !has('userId');
    case 'ASSIGN_TEAM':
      return !has('teamId') && config['clear'] !== true;
    case 'CREATE_CHECKLIST': {
      const checklist = checklistOf(config);
      return checklist.name === '' || checklist.items.length === 0;
    }
    case 'MOVE_TO_SECTION':
      return !has('sectionId');
    // The section is optional — the project's first stands in — so the
    // project alone decides whether the step is answered.
    case 'MOVE_TO_PROJECT':
      return !has('projectId');
    case 'UPDATE_STATUS':
      return !has('statusDefinitionId') && !has('status');
    case 'UPDATE_PRIORITY':
      return !has('priorityDefinitionId') && !has('priority');
    case 'ADD_COMMENT':
      return !has('body');
    case 'SEND_WEBHOOK':
      // Either destination will do; a step naming neither has nowhere to send.
      return !has('endpointId') && !has('url');
    case 'SEND_EMAIL':
      // Somebody outside the workspace gets the message and nothing else, so
      // to them it has to say something.
      return contactFieldOf(config)
        ? !has('subject') || !has('body')
        : emailRecipientsOf(config).length === 0 || !has('subject');
    case 'SEND_SMS':
      return !contactFieldOf(config) || !has('body');
    case 'AI_ACTION':
      return aiActionProblem(config) !== null;
    case 'AI_DRAFT_UPDATE':
      return aiDraftUpdateProblem(config) !== null;
    case 'SET_TICKET_STATUS':
      return !has('status');
    case 'SET_TICKET_PRIORITY':
      return !has('priority');
    case 'CREATE_SUBTASK':
      // No titles, or a row still waiting for its date: a step that reads as
      // ready and would create something other than what it says.
      return subtaskTitles(config).length === 0 || subtaskProblems(config).length > 0;
    case 'CREATE_TASK':
      return !has('title');
    case 'SET_TASK_NAME':
      return !has('text');
    case 'ADD_REMOVE_COLLABORATORS':
      return ![config['add'], config['remove']].some(
        (list) => Array.isArray(list) && list.length > 0,
      );
    default:
      return false;
  }
}

/** Text on a card: quoted, and short enough to stay one line. */
function quoted(stored: string, metadata: AutomationMetadata | undefined): string {
  const text = fieldVariablesToNames(stored, metadata?.customFields ?? []);
  return `“${text.slice(0, 40)}${text.length > 40 ? '…' : ''}”`;
}

/** The field a message is sent to, by name. */
function contactFieldName(fieldId: string, metadata: AutomationMetadata | undefined): string {
  return (
    metadata?.customFields.find((field) => field.id === fieldId)?.name ?? 'a field that was removed'
  );
}

/** The host of a URL, or the text itself while somebody is still typing it. */
function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** The first `max` characters, ending on a whole word, with an ellipsis if cut. */
function clipWords(value: string, max: number): string {
  if (value.length <= max) return value;
  const cut = value.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
