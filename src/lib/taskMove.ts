import { collection, doc, getDocs, serverTimestamp, writeBatch } from 'firebase/firestore';
import { db } from './firebase';
import { getTask, TASKS, TASK_LISTS } from './tasks';
import { defaultStatusFor, getOrSeedStatusSets, statusDefOf } from './taskStatuses';
import { getSeriesForTask, TASK_SERIES } from './taskSeries';
import { isFolder } from '../types';
import type { Task, TaskList, TaskSeries, TaskStatusSet, TaskStatusType } from '../types';

/**
 * Moving a task from one list to another.
 *
 * The decision ("what would this move write, and is it allowed?") is a pure
 * function, `planTaskMove`, so it can be unit tested and so the page can
 * preview a move before committing to it. `moveTaskToList` is the thin
 * Firestore wrapper: fresh reads, the plan, one atomic batch.
 *
 * Only the task being moved changes list. Earlier occurrences of a recurring
 * task stay where they were (history is not rewritten); the series payload is
 * repointed so FUTURE occurrences are minted in the new list.
 */

export const RECURRING_MOVE_DENIED =
  "Only the person who set up this task's repeat schedule, or an admin, can move a recurring task. Ask them or an admin to move it.";

type StatusFields = Pick<Task, 'statusId' | 'statusName' | 'statusType'>;

const isDoneType = (t: TaskStatusType | null | undefined) => t === 'done' || t === 'closed';
const normName = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();

/**
 * The status a task should carry in a list that uses `targetSet`.
 *
 * In order: the same status id (untouched), the same name, the lowest-ordered
 * status of the same type, then the set's default. A set with no statuses (or
 * no set at all) leaves the task's status alone rather than guessing.
 */
export function remapStatusForList(
  task: StatusFields,
  targetSet: TaskStatusSet | null | undefined,
): StatusFields & { changed: boolean } {
  const keep = { statusId: task.statusId, statusName: task.statusName, statusType: task.statusType, changed: false };
  const statuses = [...(targetSet?.statuses ?? [])].sort((a, b) => a.order - b.order);
  if (statuses.length === 0) return keep;
  if (statusDefOf(statuses, task.statusId)) return keep;

  const wanted = normName(task.statusName);
  const def =
    (wanted ? statuses.find((s) => normName(s.name) === wanted) : undefined)
    ?? statuses.find((s) => s.type === task.statusType)
    ?? defaultStatusFor(statuses);
  if (!def) return keep;
  return { statusId: def.id, statusName: def.name, statusType: def.type, changed: true };
}

/** The status set a list draws from — the same fallback TaskDetailPage uses. */
function statusSetForList(list: TaskList, statusSets: TaskStatusSet[]): TaskStatusSet | null {
  return statusSets.find((s) => s.id === list.defaultStatusSetId) ?? statusSets[0] ?? null;
}

/** Plain task fields a move writes. `completedAt` is carried separately. */
export type TaskMovePatch = Pick<Task, 'listId' | 'spaceId'> & Partial<StatusFields>;

export type TaskMovePlan =
  | { ok: false; error: string }
  | { ok: true; noop: true }
  | {
      ok: true;
      noop?: false;
      taskPatch: TaskMovePatch;
      /**
       * Dotted-path update for `taskSeries/{seriesId}` (so untouched payload
       * fields are preserved), or null when there is no series to keep in sync.
       */
      seriesPatch: Record<string, unknown> | null;
      statusChanged: boolean;
      /** 'stamp' = set to now, 'clear' = set to null, 'keep' = don't write it. */
      completedAt: 'stamp' | 'clear' | 'keep';
      /** The task names a series whose document no longer exists; only the task moves. */
      seriesMissing: boolean;
    };

export interface PlanTaskMoveArgs {
  task: Task;
  targetListId: string;
  lists: TaskList[];
  statusSets: TaskStatusSet[];
  /** The task's series, or null when it has none / the document is gone. */
  series: TaskSeries | null;
  uid: string;
  isAdmin: boolean;
}

const hasValue = (v: unknown) => v !== undefined && v !== null;

/**
 * The series update for a move: always repoint the list, and fill in any
 * content key the payload is missing from the task being moved.
 *
 * Some series were saved with an empty payload, which would mint blank,
 * unassigned occurrences. A move is the moment we have the real task in hand,
 * so missing keys are backfilled — but a key that already has a value (an
 * empty string or empty array counts) is never overwritten.
 */
function buildSeriesPatch(task: Task, series: TaskSeries, target: TaskList): Record<string, unknown> {
  const payload = (series.payload ?? {}) as Record<string, unknown>;
  const patch: Record<string, unknown> = {
    'payload.listId': target.id,
    'payload.spaceId': target.spaceId,
  };
  const backfill: Record<string, unknown> = {
    title: task.title,
    description: task.description ?? '',
    assigneeIds: task.assigneeIds ?? [],
    watcherIds: task.watcherIds ?? [],
    priority: task.priority ?? null,
    tagIds: task.tagIds ?? [],
    subtaskTemplate: (task.subtasks ?? []).map((s, i) => ({ title: s.title, order: s.order ?? i * 100 })),
  };
  for (const [key, value] of Object.entries(backfill)) {
    // A null backfill over a missing key would be a no-op write; skip it.
    if (!hasValue(payload[key]) && hasValue(value)) patch[`payload.${key}`] = value;
  }
  return patch;
}

export function planTaskMove(args: PlanTaskMoveArgs): TaskMovePlan {
  const { task, targetListId, lists, statusSets, series, uid, isAdmin } = args;

  const target = lists.find((l) => l.id === targetListId);
  if (!target) return { ok: false, error: 'That list no longer exists. Refresh the page and try again.' };
  if (isFolder(target)) return { ok: false, error: 'A task cannot be moved into a folder. Pick a list inside it.' };
  if (target.archived) return { ok: false, error: 'That list is archived. Pick an active list.' };
  if (target.id === task.listId) return { ok: true, noop: true };

  // Checked before anything is written: the rules only let the series creator
  // or an admin update a series, and a task that moved while its series did not
  // would keep spawning occurrences in the old list.
  const hasSeries = Boolean(task.seriesId) && Boolean(series);
  if (hasSeries && uid !== series!.creatorId && !isAdmin) {
    return { ok: false, error: RECURRING_MOVE_DENIED };
  }

  const status = remapStatusForList(task, statusSetForList(target, statusSets));
  const taskPatch: TaskMovePatch = { listId: target.id, spaceId: target.spaceId };
  let completedAt: 'stamp' | 'clear' | 'keep' = 'keep';
  if (status.changed) {
    taskPatch.statusId = status.statusId;
    taskPatch.statusName = status.statusName;
    taskPatch.statusType = status.statusType;
    const wasDone = isDoneType(task.statusType);
    const nowDone = isDoneType(status.statusType);
    if (nowDone && !wasDone) completedAt = 'stamp';
    else if (!nowDone && wasDone) completedAt = 'clear';
  }

  return {
    ok: true,
    taskPatch,
    seriesPatch: hasSeries ? buildSeriesPatch(task, series!, target) : null,
    statusChanged: status.changed,
    completedAt,
    seriesMissing: Boolean(task.seriesId) && !series,
  };
}

/** Apply a dotted-path series patch to a series object (for local state). */
export function applySeriesPatch(series: TaskSeries, patch: Record<string, unknown>): TaskSeries {
  const payload: Record<string, unknown> = { ...(series.payload ?? {}) };
  for (const [path, value] of Object.entries(patch)) {
    if (path.startsWith('payload.')) payload[path.slice('payload.'.length)] = value;
  }
  return { ...series, payload: payload as TaskSeries['payload'] };
}

export type MoveTaskResult =
  | { moved: false }
  | {
      moved: true;
      taskPatch: TaskMovePatch;
      seriesPatch: Record<string, unknown> | null;
      statusChanged: boolean;
      completedAt: 'stamp' | 'clear' | 'keep';
      seriesMissing: boolean;
    };

/**
 * Move a task to another list, keeping its recurring series in step.
 *
 * Reads everything fresh (the page's copy may be stale), then writes the task
 * and — when there is one — its series in a single batch, so the two can never
 * end up pointing at different lists. Throws an Error with a message fit to
 * show a person when the move is not allowed.
 */
export async function moveTaskToList(
  taskId: string,
  targetListId: string,
  actor: { uid: string; isAdmin: boolean },
): Promise<MoveTaskResult> {
  if (!db) throw new Error('Firestore is not configured.');
  const task = await getTask(taskId);
  if (!task) throw new Error('That task no longer exists.');

  const [listsSnap, statusSets, series] = await Promise.all([
    getDocs(collection(db, TASK_LISTS)),
    getOrSeedStatusSets(),
    // A read failure propagates (nothing is written); only a series document
    // that genuinely does not exist comes back null.
    getSeriesForTask(task),
  ]);
  const lists = listsSnap.docs.map((d) => ({ id: d.id, ...d.data() } as TaskList));

  const plan = planTaskMove({ task, targetListId, lists, statusSets, series, uid: actor.uid, isAdmin: actor.isAdmin });
  if (!plan.ok) throw new Error(plan.error);
  if (plan.noop) return { moved: false };

  const batch = writeBatch(db);
  batch.update(doc(db, TASKS, task.id), {
    ...plan.taskPatch,
    ...(plan.completedAt === 'stamp' ? { completedAt: serverTimestamp() } : {}),
    ...(plan.completedAt === 'clear' ? { completedAt: null } : {}),
    updatedAt: serverTimestamp(),
  });
  if (plan.seriesPatch && task.seriesId) {
    batch.update(doc(db, TASK_SERIES, task.seriesId), {
      ...plan.seriesPatch,
      updatedAt: serverTimestamp(),
    });
  }
  await batch.commit();

  return {
    moved: true,
    taskPatch: plan.taskPatch,
    seriesPatch: plan.seriesPatch,
    statusChanged: plan.statusChanged,
    completedAt: plan.completedAt,
    seriesMissing: plan.seriesMissing,
  };
}
