import {
  AutomationRuleStatus,
  type AutomationNodeType,
  isTicketTrigger,
  DELAY_SUBTYPE,
  DEFAULT_DELAY,
} from '@coretask/contracts';
import type {
  AutomationCatalogEntry,
  AutomationDraft,
  AutomationGraphNode,
  AutomationRuleGraph,
  AutomationRuleVersionSummary,
} from '@coretask/types';
import { deriveEdges, validateGraphStructure } from '@coretask/validation';
import { useNavigate } from '@tanstack/react-router';
import { AlertCircle, LockKeyhole } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { EmptyState } from '@/components/feedback/empty-state';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useProject } from '@/features/projects/hooks/use-projects';
import { useProjectAccess } from '@/features/projects/lib/project-access';
import { useActiveWorkspace } from '@/features/workspaces/hooks/use-workspaces';

import { RuleLibraryDialog } from '../../components/rule-library-dialog';
import { SaveToLibraryDialog, type LibraryTarget } from '../../components/save-to-library-dialog';
import { makeDraftNodes } from '../../lib/drafted-rule';
import { keepOpener } from '../../lib/rule-opener';
import { findStarter, makeStarterNodes } from '../../lib/starter-templates';
import { collectRuleReferences } from '../../lib/template-references';
import {
  useCreateRule,
  usePauseRule,
  usePublishRule,
  useRemoveRule,
  useRevertRule,
} from '../../hooks/use-automations';
import {
  useAutomationGraph,
  useAutomationMetadata,
  useSaveGraph,
} from '../hooks/use-automation-graph';

import { conditionFromCatalogueEntry } from '../configuration/condition-value';
import { NodeConfigRail, type RailMode } from '../configuration/node-config-rail';
import type { RuleSettings } from '../configuration/rule-settings-panel';
import { defaultTriggerConfiguration } from '../configuration/timed-triggers';
import {
  adoptChildren,
  applyEdits,
  branchRows,
  copyBranchRow,
  fallbackRow,
  FALLBACK_CONFIGURATION,
  hasEdits,
  isUnansweredRow,
  makeBranchRow,
  makeDefaultNodes,
  makeNodeUnder,
  moveBranchRow,
  NO_EDITS,
  readPlaceholderId,
  rebaseEdits,
  savedId,
  withDescendants,
  withPlaceholder,
  type CanvasNode,
  type GraphEdits,
} from '../lib/graph-edits';

import { RuleRunHistory } from '../../components/automation-run-history-dialog';

import {
  AutomationBuilderHeader,
  type BuilderView,
  type SaveState,
} from './automation-builder-header';
import { AutomationCanvas } from './automation-canvas';
import { VersionHistoryDialog } from './version-history-dialog';

/**
 * The rule a blank canvas starts from.
 *
 * Shaped as a fetched rule so the page has one kind of thing to render, with an
 * id of `''` that is never sent anywhere — `isNew` decides which request goes
 * out, not this value.
 *
 * A section turns the first step into a real question already answered: coming
 * from that section's menu means "when a task lands here" was the whole point of
 * the click, and asking again would be asking somebody to repeat themselves.
 */
function blankRule(
  projectId: string,
  sectionId: string | undefined,
  starterKey: string | undefined,
  drafted: AutomationDraft | undefined,
  fieldId?: string,
): AutomationRuleGraph {
  /*
   * A starter arrives already shaped — its trigger and steps drawn, its blanks
   * unanswered — and named, so the rule list can tell it from an untitled
   * draft. An unknown key is a blank canvas rather than an error: a stale link
   * to a starter that was renamed should still open something.
   *
   * A rule drafted from a sentence arrives the same way, with its blanks
   * answered as far as the sentence said.
   */
  const starter = drafted ? undefined : findStarter(starterKey);
  const nodes = drafted
    ? makeDraftNodes(drafted)
    : starter
      ? makeStarterNodes(starter, sectionId)
      : makeDefaultNodes(sectionId, fieldId);

  return {
    id: '',
    projectId,
    name: drafted?.name ?? starter?.name ?? '',
    description: drafted?.description ?? starter?.description ?? null,
    status: AutomationRuleStatus.DRAFT,
    version: 0,
    // Chaining allowed by default, matching the column: a new rule behaves the
    // same way every existing one does until somebody says otherwise.
    allowChaining: true,
    // Nobody owns it yet — the panel says so rather than showing a blank row.
    createdBy: null,
    publishedAt: null,
    // Never published, so nothing runs and there is nothing to differ from.
    publishedVersion: null,
    hasUnpublishedChanges: false,
    // The widening is the safe direction: a `CanvasNode` is a stored node plus
    // one type the database has no row for, and this one is a plain trigger.
    graph: { nodes: nodes as AutomationGraphNode[], edges: [] },
    createdAt: '',
    updatedAt: '',
  };
}

/**
 * The rule builder, on its own full-width page.
 *
 * A canvas needs room. The old builder lived inline on the rule list behind a
 * query parameter, which meant the workflow had the width of a settings form
 * and no address of its own — a rule could not be linked to, and Back went to
 * whatever the list was showing.
 */
/** How long after the last edit a saved rule is saved again. */
const AUTOSAVE_DELAY_MS = 1_500;

export function AutomationBuilderPage({
  projectId,
  ruleId,
  sectionId,
  fieldId,
  starter,
  drafted,
  onDirtyChange,
  onClose,
}: {
  projectId: string;
  /** Null while the rule exists only on screen — see `blank` below. */
  ruleId: string | null;
  /** Set when this was started from a section's lightning menu. */
  sectionId?: string;
  /** Set when started from a field column's "Add automation to field". */
  fieldId?: string;
  /** A starter's key, when begun from the library's list of them. */
  starter?: string;
  /** A rule drafted from a sentence on the Add automation page. */
  drafted?: AutomationDraft;
  /** Reported outward so the wrapper can ask before discarding unsaved work. */
  onDirtyChange?: (dirty: boolean) => void;
  onClose: () => void;
}) {
  const { workspace } = useActiveWorkspace();
  const workspaceId = workspace?.id;
  /* The same query the project pages use, so the name in the header comes from
     the cache they have already filled rather than from a request of its own —
     and the reader's standing in this project comes with it. */
  const { data: project } = useProject(workspaceId, projectId);
  const canManage = useProjectAccess(project).canManage;
  const navigate = useNavigate();

  const {
    data: fetched,
    isLoading: graphLoading,
    isError: graphError,
    refetch: refetchGraph,
  } = useAutomationGraph(workspaceId, projectId, ruleId);
  const {
    data: metadata,
    isLoading: metadataLoading,
    isError: metadataError,
    refetch: refetchMetadata,
  } = useAutomationMetadata(workspaceId, projectId);
  const saveGraph = useSaveGraph(workspaceId, projectId);
  const createRule = useCreateRule(workspaceId, projectId);
  const publishRule = usePublishRule(workspaceId, projectId);
  const pauseRule = usePauseRule(workspaceId, projectId);
  const removeRule = useRemoveRule(workspaceId, projectId);
  const revertRule = useRevertRule(workspaceId, projectId);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  /** Build | Activity: the rule to edit, or what it has done. */
  const [view, setView] = useState<BuilderView>('build');
  const [libraryTarget, setLibraryTarget] = useState<LibraryTarget | null>(null);
  const [libraryOpen, setLibraryOpen] = useState(false);

  /*
   * A rule that does not exist yet, held here rather than written first.
   *
   * Creating a row the moment somebody clicks "New rule" would litter the list
   * with untitled drafts every time they changed their mind, so nothing is sent
   * until the first save. The draft is shaped exactly like a fetched rule so
   * everything downstream — the canvas, the edits, the validator — cannot tell
   * the difference and needs no branch of its own.
   *
   * Built once, in the initialiser: recomputing it would throw away whatever
   * had been drawn on it the moment anything else on the page changed.
   */
  const [blank] = useState<AutomationRuleGraph | null>(() =>
    ruleId === null ? blankRule(projectId, sectionId, starter, drafted, fieldId) : null,
  );

  const rule = fetched ?? blank;
  const isNew = ruleId === null;

  /*
   * The rule's own settings, overlaid on the stored ones.
   *
   * The same shape as the node edits below and for the same reason: what
   * somebody typed lives apart from what was saved, so closing without saving
   * leaves nothing behind. Only the keys they touched are here, so a field they
   * never opened cannot be written back as an empty string.
   */
  const [settingsEdits, setSettingsEdits] = useState<Partial<RuleSettings>>({});
  const [selectedId, setSelectedId] = useState<string | null>(null);

  /*
   * Everything changed but not saved, in one place.
   *
   * Held apart from the server's copy rather than merged into it: cancelling
   * leaves nothing behind, and one save writes the whole canvas. A drag also
   * has to land immediately — waiting for a round trip makes the node spring
   * back under the cursor — and it is not worth a request on its own.
   */
  const [edits, setEdits] = useState<GraphEdits>(NO_EDITS);
  /** Where a chosen action will land: the end of the rule, or one arm of a split. */
  const [addingAt, setAddingAt] = useState<{
    parentId: string;
    arm: string | null;
    /** Whether what already follows the parent should move after the new step. */
    insert?: boolean;
  } | null>(null);
  /**
   * Which branch row a chosen condition answers.
   *
   * The mirror of `addingAt`, and separate from it for the same reason: the
   * rail is handed a list of entries and nothing else, so what a click on one
   * of them *means* is a property of what opened the panel. A row already
   * exists here — an unanswered branch — where an action does not exist until
   * it is chosen, so this is an id rather than a place to put one.
   */
  const [answering, setAnswering] = useState<string | null>(null);

  /*
   * What the rail is showing.
   *
   * One piece of state rather than three booleans, because the panel can only
   * ever be doing one of these things and separate flags made states that
   * cannot exist representable — a trigger list open behind an action form.
   */
  const [rail, setRail] = useState<RailMode>({ kind: 'closed' });

  /*
   * A name for a rule started from a section.
   *
   * Derived rather than written into state: the section's *name* is not in the
   * URL — only its id — so there is nothing to suggest until the metadata that
   * resolves ids to names arrives, and an effect that filled the field in
   * afterwards could land on top of what somebody had already typed.
   *
   * Only with a section to name it after. "Untitled rule" is a name nobody
   * chose, which then has to be found again in a list, so an empty field that
   * asks is the better default.
   */
  const suggestedName =
    isNew && sectionId
      ? (metadata?.sections.find((entry) => entry.id === sectionId)?.name ?? '')
      : '';

  const settings: RuleSettings = {
    /*
     * `||` on the stored name, not `??`.
     *
     * A blank rule carries `''`, which is not nullish, so `??` stopped there and
     * the suggestion below was never reached. A saved rule cannot have an empty
     * name — the endpoint requires one — so falling through on empty only ever
     * affects the rule that has not been saved yet.
     */
    name:
      settingsEdits.name ?? (rule?.name || (suggestedName ? `When moved to ${suggestedName}` : '')),
    description: settingsEdits.description ?? rule?.description ?? '',
    allowChaining: settingsEdits.allowChaining ?? rule?.allowChaining ?? true,
  };

  const currentName = settings.name;

  const graph = useMemo(() => {
    if (!rule) return { nodes: [], edges: [] };

    // The placeholder is derived last and never saved: it is the *absence* of
    // an action, and the API refuses the type for exactly that reason.
    const nodes = withPlaceholder(applyEdits(rule.graph.nodes, edits));

    /*
     * Edges are re-derived here rather than taken from the response.
     *
     * The server's list describes the stored rule, which knows nothing about a
     * step added a moment ago or a placeholder that exists only on screen — so
     * using it left every unsaved node floating, connected to nothing. Deriving
     * from the nodes actually being drawn is the only version that can be
     * right, and it is the same function the API uses.
     */
    return { nodes, edges: deriveEdges(nodes) };
  }, [rule, edits]);

  /** What the canvas can actually save — the placeholders are not among them. */
  const realNodes = useMemo(
    () => graph.nodes.filter((node) => node.type !== 'PLACEHOLDER'),
    [graph.nodes],
  );

  const lastNodeId = useMemo(() => {
    const hasChild = new Set(realNodes.map((node) => node.parentId).filter(Boolean));
    return realNodes.filter((node) => !hasChild.has(node.id)).at(-1)?.id ?? null;
  }, [realNodes]);

  /** Answers with the step it added, so the caller can go on to set it up. */
  const addAction = (subtype: string, configuration: Record<string, unknown> = {}): CanvasNode => {
    const target = addingAt ?? { parentId: lastNodeId ?? '', arm: null };
    // "Wait…" is a step of its own kind, not an action, and starts at a day.
    const wait = subtype === DELAY_SUBTYPE;
    const node = {
      ...makeNodeUnder(
        wait ? 'DELAY' : 'ACTION',
        subtype,
        target.parentId || null,
        target.arm,
        realNodes,
      ),
      configuration:
        wait && Object.keys(configuration).length === 0 ? { ...DEFAULT_DELAY } : configuration,
    };

    setEdits((previous) => ({
      ...previous,
      added: [...previous.added, node],
      /*
       * Inserting is decided here rather than when the picker opened.
       *
       * Creating the step first and asking afterwards left a blank card behind
       * whenever somebody closed the list without choosing — a step that is
       * nothing, which forks the rule and refuses to publish. A step nobody has
       * chosen is not a step, so now nothing exists until one is.
       */
      ...(target.insert
        ? { reparented: { ...previous.reparented, ...adoptChildren(node, realNodes) } }
        : {}),
    }));

    return node;
  };

  /** Whether this step is one of the rule's branches rather than a step on one. */
  const isBranchRow = (nodeId: string) => branchRows(realNodes).some((row) => row.id === nodeId);

  /**
   * A copy of a step, running immediately after the one it came from.
   *
   * After rather than beside it: two steps sharing a parent are two paths from
   * the same point, which is a branch — and duplicating an action is almost
   * always "do that again with one thing changed", not "fork the rule here".
   *
   * Its settings come along. A copy that arrived empty would be a new step with
   * extra steps, and the reason to duplicate is that most of the answers are
   * already right.
   *
   * A branch is the exception, and has to be: it is a question *and* the actions
   * answering it, so the same treatment would hand the copy the original's
   * actions and leave the original with none — see `copyBranchRow`.
   */
  const duplicateNode = (nodeId: string) => {
    const original = realNodes.find((node) => node.id === nodeId);
    if (!original) return;

    if (isBranchRow(nodeId)) {
      const copies = copyBranchRow(realNodes, nodeId);
      const [row] = copies;
      if (!row) return;

      setEdits((previous) => ({ ...previous, added: [...previous.added, ...copies] }));

      setSelectedId(row.id);
      setRail({ kind: 'configure', nodeId: row.id });
      return;
    }

    const copy: CanvasNode = {
      ...makeNodeUnder(
        original.type as AutomationNodeType,
        original.subtype,
        original.id,
        null,
        realNodes,
      ),
      configuration: { ...original.configuration },
    };

    setEdits((previous) => ({
      ...previous,
      added: [...previous.added, copy],
      reparented: { ...previous.reparented, ...adoptChildren(copy, realNodes) },
    }));

    setSelectedId(copy.id);
    setRail({ kind: 'configure', nodeId: copy.id });
  };

  /**
   * Removing a step, and closing the gap it leaves.
   *
   * Whatever followed attaches to whatever came before, so deleting the third of
   * five steps does not take the last two with it.
   *
   * A branch again goes as a piece. Its actions exist because of its question,
   * so re-parenting them onto the trigger would turn "assign Maya when the
   * priority is high" into "assign Maya" — a rule nobody wrote, arrived at by
   * removing something. Deciding it here rather than in each control means every
   * route to it agrees: the × on the card, the connector's menu, the panel.
   */
  const deleteNode = (nodeId: string) => {
    const removed = isBranchRow(nodeId) ? withDescendants(realNodes, nodeId) : [nodeId];

    setEdits((previous) => ({ ...previous, removed: [...previous.removed, ...removed] }));
    setRail((previous) =>
      previous.kind === 'configure' && removed.includes(previous.nodeId)
        ? { kind: 'closed' }
        : previous,
    );
  };

  /**
   * A branch row put somewhere else among the rows.
   *
   * The rows are tried top to bottom and the first that holds wins, so this
   * changes which question is asked first — and nothing else: each row keeps
   * its own actions. Held as an edit to the rows' order and saved with the
   * rest, so a live rule takes the new order when it is published.
   */
  const moveRow = (rowId: string, toIndex: number) => {
    const reordered = moveBranchRow(realNodes, rowId, toIndex);
    if (Object.keys(reordered).length === 0) return;

    setEdits((previous) => ({
      ...previous,
      reordered: { ...previous.reordered, ...reordered },
    }));
  };

  /**
   * The fallback: what runs when nothing else matched.
   *
   * A row like any other — a condition hanging off the trigger — marked as the
   * one with no question. That mark is the whole difference: the runner takes
   * the first row whose condition holds and this one always does, so it needs no
   * comparison and the canvas must not ask for one.
   *
   * So this opens the action list straight away, where "Otherwise if…" opens the
   * condition form. That is exactly the distinction the two words draw: one adds
   * another question, the other adds the answer for when none of them held.
   */
  const addOtherwise = () => {
    if (!triggerNode) return;

    const inserted = makeBranchRow(realNodes, triggerNode.id, FALLBACK_CONFIGURATION);

    setEdits((previous) => ({ ...previous, added: [...previous.added, inserted] }));

    // Straight to the actions, because that is the whole of what somebody
    // chose — there is no question to answer first.
    openActionPicker({ parentId: inserted.id, arm: null });
  };

  /**
   * Another question, on its own row under the trigger.
   *
   * A sibling of the rows already there rather than something nested inside the
   * last one. Nesting is what made an else-if a split with two arms — a "Split
   * on" card carrying placeholders for paths nobody asked for — where what
   * somebody wants is one more line: a question, and what to do when it holds.
   *
   * The runner reads the siblings in order and takes the first that holds, which
   * is what makes a list of these behave like the if/else-if chain it reads as.
   */
  const addElseIf = () => {
    if (!triggerNode) return;

    const inserted = makeBranchRow(realNodes, triggerNode.id);

    setEdits((previous) => ({ ...previous, added: [...previous.added, inserted] }));

    /*
     * Straight into the catalogue: an unanswered question is not a step yet,
     * and the first thing it is missing is what it checks. It used to open the
     * comparison form instead, which asked "is / is not / is one of" about a
     * field nobody had named — the catalogue existed on the server all along
     * and nothing routed a condition to it.
     */
    setSelectedId(inserted.id);
    openConditionPicker(inserted.id, [...realNodes, inserted]);
  };

  /*
   * Adding a step in the middle of a rule rather than at the end.
   *
   * Whatever used to follow `parentId` now follows the new step, so the rule
   * gains a stage instead of growing a second tail. `adoptChildren` works out
   * which nodes that is — only the ones on the same arm, so inserting into one
   * side of a split leaves the other side where it was.
   *
   * Nothing exists until the action is chosen. Creating the step first left a
   * blank card behind whenever somebody closed the list without picking — a step
   * that is nothing, which forks the rule and refuses to publish.
   */
  const insertStepAfter = (parentId: string) => {
    const parent = realNodes.find((node) => node.id === parentId);
    if (!parent) return;

    openActionPicker({ parentId, arm: null, insert: true });
  };

  const triggerNode = realNodes.find((node) => node.type === 'TRIGGER') ?? null;

  /** The one section a section-scoped trigger watches, for the library to carry over. */
  const watchedSectionId =
    triggerNode?.subtype === 'TASK_MOVED_TO_SECTION' &&
    typeof triggerNode.configuration['sectionId'] === 'string' &&
    triggerNode.configuration['sectionId'] !== ''
      ? (triggerNode.configuration['sectionId'] as string)
      : undefined;
  const watchedSectionName = watchedSectionId
    ? metadata?.sections.find((entry) => entry.id === watchedSectionId)?.name
    : undefined;

  /*
   * A ticket rule works on the ticket, a task rule on the task. Steps for the
   * other kind stay in the list, greyed with the reason — this panel's habit —
   * rather than vanishing when the trigger changes.
   */
  const subject = isTicketTrigger(triggerNode?.subtype) ? 'TICKET' : 'TASK';
  const forSubject = (entries: readonly AutomationCatalogEntry[]): AutomationCatalogEntry[] =>
    entries.map((entry) =>
      (entry.subjects ?? ['TASK']).includes(subject) || !entry.available
        ? entry
        : {
            ...entry,
            available: false,
            reason:
              subject === 'TICKET'
                ? 'A ticket rule cannot do this — it works on tasks.'
                : 'For ticket rules. Choose a ticket trigger to use it.',
          },
    );

  const openActionPicker = (target: { parentId: string; arm: string | null; insert?: boolean }) => {
    setAnswering(null);
    setAddingAt(target);
    setRail({
      kind: 'choose',
      catalogue: 'actions',
      title: 'Do this…',
      description: 'Add an action that happens as a result of the rule.',
      entries: forSubject(metadata?.actions ?? []),
    });
  };

  const openTriggerPicker = () => {
    setAnswering(null);
    setAddingAt(null);
    setRail({
      kind: 'choose',
      catalogue: 'triggers',
      title: 'When…',
      description: 'Add a trigger that sets the rule in motion.',
      entries: metadata?.triggers ?? [],
    });
  };

  /**
   * What a branch checks, chosen from the catalogue rather than assumed.
   *
   * The rule's first row and every "Otherwise if…" after it come here while
   * they are still unanswered, because the question they are asking is which
   * check — not which comparison, which is the next one. The panel this opens
   * is the same grouped, searchable one the actions use, and the same
   * convention runs through it: a check the engine cannot make is shown greyed
   * with the reason rather than removed.
   *
   * Named for where it sits, so the panel and the card that opened it agree.
   * Only the first row is the rule's own "Check if".
   *
   * `nodes` is a parameter because a row added a moment ago is not in
   * `realNodes` yet — that is a render behind — and a fresh "Otherwise if…"
   * asked about the saved canvas comes back as index -1, which would title its
   * own panel "Check if…".
   */
  const openConditionPicker = (nodeId: string, nodes: readonly CanvasNode[] = realNodes) => {
    const alternative = branchRows(nodes).findIndex((row) => row.id === nodeId) > 0;

    setAddingAt(null);
    setAnswering(nodeId);
    setRail({
      kind: 'choose',
      catalogue: 'conditions',
      title: alternative ? 'Otherwise if…' : 'Check if…',
      description: 'Choose what this branch checks.',
      entries: forSubject(metadata?.conditions ?? []),
    });
  };

  /*
   * One list, three meanings, decided by where it was opened from.
   *
   * The rail does not know whether it is offering triggers, conditions or
   * actions — it was handed a list of entries. What a chosen one means is a
   * property of the click that opened it, which is exactly what `answering` and
   * `addingAt` record.
   */
  const chooseFromRail = (entry: AutomationCatalogEntry) => {
    if (answering) {
      answerBranch(answering, entry);
      return;
    }

    if (!addingAt) {
      // "[Field] is changed" (and a date field's "is approaching") is one
      // subtype per field only in its label; the field itself rides in the
      // configuration, exactly as the generated action rows below carry theirs.
      setTrigger(entry.subtype, {
        ...defaultTriggerConfiguration(entry.subtype),
        ...(entry.fieldId ? { fieldId: entry.fieldId } : {}),
      });
      return;
    }

    /*
     * Straight on to setting it up.
     *
     * Choosing "add a comment" and being handed a closed panel leaves somebody
     * with a step that says "write what it says" and no obvious way to. The
     * choice and the settings are two halves of one act, so the panel carries
     * on into the second.
     */
    /*
     * A generated row already knows its field, so the form does not ask again.
     *
     * Every "Change ⟨field⟩ to…" shares one subtype and differs only by the
     * field it names — without carrying that across, choosing one landed on a
     * form with an empty field picker, which is the click being thrown away.
     */
    const added = addAction(entry.subtype, entry.fieldId ? { fieldId: entry.fieldId } : {});
    setAddingAt(null);
    setSelectedId(added.id);
    setRail({ kind: 'configure', nodeId: added.id });
  };

  /**
   * Answering a branch with the check somebody picked.
   *
   * The whole configuration is replaced rather than merged into. A row reaching
   * the catalogue is one nothing has been chosen for, and the value a previous
   * answer left behind belongs to the field it was chosen from — a section id
   * means nothing to "assignee is", and keeping it would leave the form looking
   * answered while holding something the runner cannot use. The same reasoning
   * as retyping the trigger below.
   *
   * Then straight on to the comparison and the value, which is the rest of the
   * same act: a step chosen and left unconfigured is one somebody has to find
   * their way back to.
   */
  const answerBranch = (nodeId: string, entry: AutomationCatalogEntry) => {
    setEdits((previous) => ({
      ...previous,
      configured: { ...previous.configured, [nodeId]: conditionFromCatalogueEntry(entry) },
    }));

    setAnswering(null);
    setSelectedId(nodeId);
    setRail({ kind: 'configure', nodeId });
  };

  /**
   * Choosing what starts the rule.
   *
   * The old settings go with it: a section id means nothing to "when a task is
   * created", and carrying it across would leave a rule configured for a trigger
   * it no longer has. Whoever picks again picks the details again — except what
   * the chosen row itself already said, which is the `configuration` handed in.
   */
  const setTrigger = (subtype: string, configuration: Record<string, unknown> = {}) => {
    if (!triggerNode) return;

    setEdits((previous) => ({
      ...previous,
      retyped: { ...previous.retyped, [triggerNode.id]: subtype },
      configured: { ...previous.configured, [triggerNode.id]: configuration },
    }));

    setRail({ kind: 'configure', nodeId: triggerNode.id });
  };

  /*
   * Checked locally as you type; the server checks again on save and publish.
   *
   * This half is the structural one — a missing name, no action, a step nothing
   * connects to — and it runs from the same function the API calls, so the
   * builder cannot disagree with the endpoint about what is wrong.
   */
  const issues = useMemo(
    () =>
      validateGraphStructure(
        realNodes.map((node) => ({
          id: node.id,
          type: node.type,
          subtype: node.subtype,
          configuration: node.configuration,
          parentId: node.parentId,
          branchKey: node.branchKey,
          // Carried because "the fallback has to come last" is a fact about
          // this number: a rule that reads correctly down the canvas can still
          // have a row ordered after the one that catches everything.
          order: node.order,
        })),
        currentName,
      ),
    [realNodes, currentName],
  );

  const blocking = issues.filter((issue) => issue.level === 'ERROR');
  /*
   * A drafted rule is unsaved work from the first moment, unlike a starter:
   * its blanks are answered, so Save is offered before anything is touched,
   * and closing asks before throwing away what the sentence produced.
   */
  const dirty =
    Object.keys(settingsEdits).length > 0 || hasEdits(edits) || (isNew && drafted !== undefined);
  const saving = saveGraph.isPending || createRule.isPending;

  useEffect(() => onDirtyChange?.(dirty), [dirty, onDirtyChange]);

  /*
   * A rule cannot be created without a name — the endpoint requires one, and
   * "Untitled rule" is a name nobody chose that then has to be found again in a
   * list. The validator reports it as a problem of its own, so the count beside
   * Publish says why rather than a save being allowed to fail.
   */
  const unnamed = currentName.trim() === '';
  /** Running now: the switch is on, and Save puts edits live. */
  const live = rule?.status === AutomationRuleStatus.ACTIVE;
  /** Whether publishing would be accepted: named, a trigger, nothing blocking. */
  const canPublishNow =
    blocking.length === 0 && !unnamed && Boolean(triggerNode?.subtype) && !saving;

  /*
   * Autosave, for every rule that exists.
   *
   * A save writes the draft. A live rule runs the version it was published
   * with, so a half-finished step saved as somebody types reaches no task until
   * they publish — which is what lets a running rule save itself too. A
   * brand-new rule waits for its first explicit save, which is what creates
   * it; autosaving would leave a draft behind every builder anyone opened.
   */
  const autosaves = !isNew;

  /*
   * What the header reports about the last write.
   *
   * Derived from the mutations rather than tracked: they already know whether a
   * request is in flight, whether it landed and whether it failed, and a second
   * copy of that in state is a second thing that can disagree with the first.
   *
   * "Saved" needs `!dirty` as well as success — otherwise a rule edited straight
   * after a save would go on claiming to be written while it no longer was.
   */
  const saveState: SaveState = saving
    ? 'saving'
    : saveGraph.isError || createRule.isError
      ? 'error'
      : dirty
        ? 'unsaved'
        : saveGraph.isSuccess || createRule.isSuccess
          ? 'saved'
          : 'idle';

  /**
   * Writes the canvas and answers with the rule's real id.
   *
   * Creating and updating differ only in which request is sent — the payload is
   * the same canvas either way — so the callers below do not have to know which
   * happened. Navigation deliberately is not done here: publishing saves first,
   * and moving off the page mid-way would unmount the component before the
   * second request had been sent.
   */
  const persist = async (): Promise<string | null> => {
    if (!rule) return null;

    // What this save sends. Edits made while it is in flight are newer than
    // what lands, so only these are cleared afterwards — see below.
    const sentEdits = edits;
    const sentSettings = settingsEdits;

    const nodes = realNodes.map((node) => ({
      id: node.id,
      nodeType: node.type,
      subtype: node.subtype,
      configuration: node.configuration,
      position: node.position,
      parentId: node.parentId,
      branchKey: node.branchKey,
      order: node.order,
    }));

    const saved = isNew
      ? (
          await createRule.mutateAsync({
            name: currentName.trim(),
            description: settings.description,
            // The row's own trigger columns; the server keeps them in step with
            // the trigger node from here on, but a create has to state them.
            triggerType: triggerNode?.subtype ?? '',
            triggerConfig: triggerNode?.configuration ?? {},
            nodes,
          })
        ).id
      : (await saveGraph.mutateAsync({
          ruleId: rule.id,
          name: currentName,
          description: settings.description,
          allowChaining: settings.allowChaining,
          nodes,
        }),
        rule.id);

    /*
     * What the save carried is cleared; what changed while it was out stays.
     *
     * With autosave somebody is usually still typing when a save lands. The
     * edits it sent are on the server now, and keeping them would add every
     * new step a second time; the ones made since are not, and dropping them
     * would lose the keystrokes after the snapshot. The steps the save created
     * keep their uuid on the server (`new-<uuid>` becomes the uuid), so the
     * panel open on one, and the selection, follow it rather than pointing at
     * an id the rule no longer has.
     */
    const created = new Set(sentEdits.added.map((node) => node.id));
    const follow = (id: string) => (created.has(id) ? savedId(id) : id);

    setSettingsEdits((current) =>
      current === sentSettings
        ? {}
        : (Object.fromEntries(
            Object.entries(current).filter(
              ([key, value]) => sentSettings[key as keyof RuleSettings] !== value,
            ),
          ) as Partial<RuleSettings>),
    );
    setEdits((current) => rebaseEdits(current, sentEdits));
    setSelectedId((id) => (id ? follow(id) : id));
    setRail((mode) =>
      mode.kind === 'configure' ? { ...mode, nodeId: follow(mode.nodeId) } : mode,
    );
    setAddingAt((target) => (target ? { ...target, parentId: follow(target.parentId) } : target));
    setAnswering((id) => (id ? follow(id) : id));

    return saved;
  };

  /*
   * `replace`, not a push: a rule that has just been saved is no longer new, and
   * leaving the blank page in the history sends Back to an empty canvas that
   * would create a second rule.
   */
  const goToSaved = (savedId: string) =>
    navigate({
      to: '/projects/$projectId/automations/$ruleId',
      params: { projectId, ruleId: savedId },
      replace: true,
      // A rule started from a section's lightning still closes back to that
      // board once it has been saved; a replace starts the entry's state afresh.
      state: keepOpener,
    });

  const saveDraft = async () => {
    try {
      const savedId = await persist();
      if (savedId && isNew) await goToSaved(savedId);
    } catch {
      // The mutation reports the API error. Keeping the builder open preserves
      // the unsaved canvas so the user can correct it and retry.
    }
  };

  /**
   * Publishing saves first.
   *
   * The endpoint validates what is *stored*, so publishing without saving would
   * check a rule nobody is looking at — and could make live a version different
   * from the one on screen.
   */
  const publish = async () => {
    let savedId: string | null = null;

    try {
      savedId = await persist();
      if (!savedId) return;
      await publishRule.mutateAsync(savedId);
    } catch {
      // Both mutations already surface their own errors. A newly created draft
      // still needs its real URL even when publishing fails, otherwise another
      // click would create a duplicate rule.
    } finally {
      if (savedId && isNew) await goToSaved(savedId);
    }
  };

  /**
   * An earlier version back in the draft — or the running one, which is how
   * unpublished changes are discarded.
   *
   * The server's draft is replaced, so the edits on screen are let go of with
   * it: the dialog asked first whenever there was anything to lose. The panel
   * closes too, since the step it was open on may not be in what came back.
   */
  const restoreVersion = async (version: AutomationRuleVersionSummary) => {
    if (!rule || isNew) return;

    try {
      await revertRule.mutateAsync({
        ruleId: rule.id,
        versionId: version.id,
        version: version.version,
        running: version.isPublished,
      });
    } catch {
      return; // The mutation says what went wrong.
    }

    setEdits(NO_EDITS);
    setSelectedId(null);
    setRail({ kind: 'closed' });
    setHistoryOpen(false);
  };

  /**
   * Into the library, as it stands on screen.
   *
   * Saved first when there is anything to save: the endpoint snapshots the
   * stored rule, and a template of the version before the last edit is a
   * template of a rule nobody meant. A rule that has never been written gets
   * its real id here too, and moves to it, so the builder is not left on a
   * blank address holding a rule that now exists.
   */
  const saveToLibrary = async () => {
    if (!rule) return;

    try {
      const savedId = dirty || isNew ? await persist() : rule.id;
      if (!savedId) return;
      if (isNew) await goToSaved(savedId);

      setLibraryTarget({
        kind: 'rule',
        projectId,
        ruleId: savedId,
        name: currentName.trim(),
        description: settings.description || null,
        references: collectRuleReferences(
          realNodes.map((node) => ({ type: node.type, configuration: node.configuration })),
          triggerNode?.configuration,
          metadata,
        ),
      });
    } catch {
      // The save reports its own failure; there is nothing to put in the
      // library until it succeeds.
    }
  };

  /*
   * Ctrl/⌘+S, and the autosave below, both land here.
   *
   * Held in a ref rather than closed over: the handler depends on the whole
   * canvas, so naming it as a dependency would tear down and re-attach a
   * window listener (or restart the autosave timer) on every keystroke.
   */
  const requestSave = useRef<() => void>(() => {});

  useEffect(() => {
    requestSave.current = () => {
      if (!dirty || saving || unnamed || !triggerNode?.subtype) return;
      void saveDraft();
    };
  });

  /*
   * A moment after the last edit, not on every one: typing into a step is an
   * edit per keystroke. A failed save is not retried on its own — the header
   * says so and keeps Save — but the next edit tries again.
   */
  useEffect(() => {
    if (!autosaves || !dirty) return;
    const timer = window.setTimeout(() => requestSave.current(), AUTOSAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [autosaves, dirty, edits, settingsEdits]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 's' || !(event.metaKey || event.ctrlKey)) return;

      // Always, even when there is nothing to write: otherwise the browser's own
      // "save this page" dialog opens over the builder.
      event.preventDefault();
      requestSave.current();
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  if ((ruleId !== null && graphError) || metadataError) {
    return (
      <div className="flex h-full items-center justify-center p-8">
        <EmptyState
          icon={AlertCircle}
          title="The rule builder could not load"
          description="Your rule has not been changed. Retry the definition and project options, or return to the rule list."
          action={
            <div className="flex gap-2">
              <Button onClick={() => void Promise.all([refetchGraph(), refetchMetadata()])}>
                Try again
              </Button>
              <Button variant="outline" onClick={onClose}>
                Back to automations
              </Button>
            </div>
          }
        />
      </div>
    );
  }

  if (graphLoading || metadataLoading || !rule) {
    return <Skeleton className="h-[70vh] w-full" />;
  }

  if (!canManage) {
    return (
      <div className="flex h-full items-center justify-center p-8">
        <EmptyState
          icon={LockKeyhole}
          title="Manager access required"
          description="Only workspace managers and admins can edit or publish automation rules."
          action={<Button onClick={onClose}>Back to automations</Button>}
        />
      </div>
    );
  }

  return (
    // `h-full` and `min-h-0`: the canvas below grows into whatever is left, and
    // without the minimum a flex child refuses to shrink past its content.
    <div className="flex h-full min-h-0 w-full flex-col">
      {/*
        One bar, and then the canvas.

        The row of Change trigger / Add action / Add branch that used to sit
        under this is gone: each of those is on the drawing itself, so the row
        was a second route to things somebody was already pointing at, and it
        cost the rule a strip of the only screen it has.
      */}
      <AutomationBuilderHeader
        projectName={project?.name}
        status={rule.status}
        publishedVersion={rule.publishedVersion?.version ?? null}
        hasUnpublishedChanges={rule.hasUnpublishedChanges}
        {...(rule.publishedVersion ? { onShowHistory: () => setHistoryOpen(true) } : {})}
        name={currentName}
        onNameChange={(name) => setSettingsEdits((previous) => ({ ...previous, name }))}
        view={view}
        onViewChange={setView}
        activityAvailable={!isNew}
        canTurnOn={canPublishNow}
        toggling={publishRule.isPending || pauseRule.isPending}
        onToggleLive={(next) => {
          if (next) void publish();
          else if (ruleId !== null) void pauseRule.mutateAsync(ruleId).catch(() => undefined);
        }}
        settingsOpen={rail.kind === 'settings'}
        onToggleSettings={() =>
          setRail((previous) =>
            previous.kind === 'settings' ? { kind: 'closed' } : { kind: 'settings' },
          )
        }
        save={saveState}
        /*
         * Save on a running rule puts the edits live, as Asana's does; on a rule
         * that is off it keeps the draft and the rule stays off. Turning a rule
         * on is the switch's job.
         */
        saving={live ? saving || publishRule.isPending : saving}
        canSave={
          live
            ? canPublishNow && (rule.hasUnpublishedChanges || dirty)
            : dirty && !unnamed && Boolean(triggerNode?.subtype)
        }
        onSave={() => void (live ? publish() : saveDraft())}
        issues={issues}
        onFocusIssue={(nodeId) => {
          setView('build');
          setSelectedId(nodeId);
        }}
        /*
         * Only a saved rule can be taken away; a brand-new canvas has nothing
         * behind it, and closing the builder already discards it.
         */
        {...(ruleId !== null ? { onDelete: () => setConfirmingDelete(true) } : {})}
        onSaveToLibrary={() => void saveToLibrary()}
        canSaveToLibrary={!unnamed && Boolean(triggerNode?.subtype) && !saving}
        onBrowseLibrary={() => setLibraryOpen(true)}
        canBrowseLibrary={!dirty && !saving}
        onClose={onClose}
      />

      {ruleId !== null && (
        <VersionHistoryDialog
          open={historyOpen}
          onOpenChange={setHistoryOpen}
          workspaceId={workspaceId}
          projectId={projectId}
          ruleId={ruleId}
          ruleName={currentName}
          hasUnpublishedChanges={rule.hasUnpublishedChanges || dirty}
          restoring={revertRule.isPending}
          onRestore={restoreVersion}
        />
      )}

      <SaveToLibraryDialog
        workspaceId={workspaceId}
        target={libraryTarget}
        onOpenChange={(open) => !open && setLibraryTarget(null)}
      />

      {/*
        The library, from the canvas. A template applied here becomes a draft
        of its own and the builder moves to it — which is why the button is off
        while this canvas has unsaved work. The section this rule watches, if it
        watches one, goes with it, so a section-scoped template lands on the
        same column. So does the page this rule was opened from: the new draft
        still closes back to the board, not to the rule list.
      */}
      <RuleLibraryDialog
        open={libraryOpen}
        onOpenChange={setLibraryOpen}
        workspaceId={workspaceId}
        projectId={projectId}
        canManage={canManage}
        openedFrom={keepOpener}
        {...(watchedSectionId ? { sectionId: watchedSectionId } : {})}
        {...(watchedSectionName ? { sectionName: watchedSectionName } : {})}
      />

      <AlertDialog open={confirmingDelete} onOpenChange={setConfirmingDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {rule.status === AutomationRuleStatus.DRAFT ? 'Delete' : 'Archive'} “
              {currentName || 'this rule'}”?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {rule.status === AutomationRuleStatus.DRAFT
                ? 'This draft has never been published, so nothing else is affected.'
                : 'It stops running, and its history stays so you can still see what it changed.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                setConfirmingDelete(false);
                if (ruleId === null) return;
                removeRule.mutate(ruleId, { onSuccess: () => onClose() });
              }}
            >
              {rule.status === AutomationRuleStatus.DRAFT ? 'Delete rule' : 'Archive rule'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/*
        `flex-1`, now that there is a flex line to grow along.

        React Flow measures its container to place nodes and hides every node
        until it has, so a container of indefinite height shows an empty canvas
        rather than a broken one — no error, just nothing. This used to need an
        explicit `100vh` minus a guess at the chrome above it, because the page
        rendered inside a block-level wrapper on the Automations tab. In a
        dialog that fills the screen the column has a real height to divide, so
        the canvas can simply take the remainder — and it is right at every
        window size rather than at the one the guess was tuned for.
      */}
      {/* A row: the canvas takes what the rail does not. */}
      {view === 'activity' && ruleId !== null ? (
        /* What the rule has done, in place of the drawing: Asana's Activity tab. */
        <div className="min-h-0 w-full flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-3xl px-6 py-6">
            <h2 className="mb-4 text-sm font-semibold">Runs, newest first</h2>
            <RuleRunHistory workspaceId={workspaceId} projectId={projectId} ruleId={ruleId} />
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 w-full flex-1">
          <AutomationCanvas
            graph={graph}
            metadata={metadata}
            {...(project?.name ? { projectName: project.name } : {})}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onOpenNode={(nodeId) => {
              setSelectedId(nodeId);

              /*
               * A placeholder is not a step to configure — it is the invitation
               * to choose one. Its id carries where it sits, so the action lands
               * on the right arm without tracking a separate selection.
               */
              const target = readPlaceholderId(nodeId);

              if (target) {
                openActionPicker(target);
                return;
              }

              /*
               * An unchosen trigger has no settings to show — opening its form
               * would present an empty sheet. The question it is actually asking
               * is which trigger, so that is the list that opens.
               */
              if (nodeId === triggerNode?.id && triggerNode.subtype === '') {
                openTriggerPicker();
                return;
              }

              /*
               * The fallback opens nothing, because there is nothing to set.
               *
               * Its form would be the condition form, which offers to give
               * "otherwise" a comparison — and a fallback with one is a row that
               * is neither the fallback nor a question.
               */
              if (fallbackRow(realNodes)?.id === nodeId) return;

              /*
               * A branch nobody has answered opens the catalogue, not the form.
               *
               * The card reads "+ Otherwise if…" or "Check if — choose what to
               * check", and both are asking the same thing: which check. The
               * comparison form cannot answer that — it asks how to compare a
               * field, and there is no field yet — so this is the one route to
               * the seven groups of checks the endpoint has always sent.
               */
              const row = realNodes.find((node) => node.id === nodeId);

              if (row && isUnansweredRow(row)) {
                openConditionPicker(nodeId);
                return;
              }

              setRail({ kind: 'configure', nodeId });
            }}
            onAddElseIf={addElseIf}
            onAddOtherwise={addOtherwise}
            onChangeTrigger={openTriggerPicker}
            onDuplicateNode={duplicateNode}
            onDeleteNode={deleteNode}
            onInsertStep={insertStepAfter}
            onMoveRow={moveRow}
          />

          {/*
          Beside the canvas rather than over it.
          
          A step only makes sense in the shape it sits in, so covering the rule
          to configure one takes away the thing that explains what is being
          edited. The canvas is a flex sibling, so opening the panel narrows the
          drawing rather than hiding part of it.
        */}
          <NodeConfigRail
            mode={rail}
            nodes={graph.nodes}
            metadata={metadata}
            onClose={() => {
              setRail({ kind: 'closed' });
              setAddingAt(null);
              /* Closing the catalogue leaves the row unanswered rather than
               half-answered — the card goes on offering, and the × on it is
               still the way to take a mis-clicked branch back off. */
              setAnswering(null);
            }}
            onChange={(nodeId, configuration) =>
              setEdits((previous) => ({
                ...previous,
                configured: { ...previous.configured, [nodeId]: configuration },
              }))
            }
            onDelete={deleteNode}
            onChoose={chooseFromRail}
            /*
             * The breadcrumb's way back to the list a step was chosen from.
             *
             * A rule started from a section's lightning menu arrives with its
             * trigger already set, and the card's hover menu was the only route
             * back to the trigger list — which reads as no route at all. The
             * pickers this opens replace in place: a trigger chosen again
             * retypes the same node, a branch row chosen again asks a different
             * question of the same row.
             */
            onReopenCatalogue={(nodeId) => {
              const node = realNodes.find((entry) => entry.id === nodeId);
              if (!node) return;

              if (node.type === 'TRIGGER') openTriggerPicker();
              else openConditionPicker(nodeId);
            }}
            rule={rule}
            settings={settings}
            onSettingsChange={(next) => setSettingsEdits((previous) => ({ ...previous, ...next }))}
          />
        </div>
      )}
    </div>
  );
}
