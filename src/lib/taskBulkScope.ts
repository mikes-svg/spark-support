import type { Task } from '../types';

const STORAGE_KEY = 'tasks.teamTasks.spaceId';

/** Ids of tasks the user is allowed to select (selectableReason returns undefined). */
export function selectableTaskIds(
  tasks: Task[],
  reasonFor: (t: Task) => string | undefined,
): string[] {
  return tasks.filter((t) => !reasonFor(t)).map((t) => t.id);
}

/** Tri-state for a "select all" checkbox. */
export function selectAllState(
  selectableIds: string[],
  selected: ReadonlySet<string>,
): { checked: boolean; indeterminate: boolean; pickedCount: number } {
  if (selectableIds.length === 0) {
    return { checked: false, indeterminate: false, pickedCount: 0 };
  }
  const pickedCount = selectableIds.filter((id) => selected.has(id)).length;
  const checked = pickedCount === selectableIds.length;
  const indeterminate = pickedCount > 0 && !checked;
  return { checked, indeterminate, pickedCount };
}

/**
 * Returns a NEW set with all selectable ids added (checked=true) or removed
 * (checked=false). Other ids in the set are left untouched.
 */
export function applySelectAll(
  selected: ReadonlySet<string>,
  selectableIds: string[],
  checked: boolean,
): Set<string> {
  const next = new Set(selected);
  if (checked) {
    for (const id of selectableIds) next.add(id);
  } else {
    for (const id of selectableIds) next.delete(id);
  }
  return next;
}

/** Human-readable scope string for the bulk bar, e.g. '3 tasks in Human Resources'. */
export function describeBulkScope(
  count: number,
  spaceId: string | null | undefined,
  spaceNames: Record<string, string>,
): string {
  const noun = count === 1 ? 'task' : 'tasks';
  if (!spaceId) return `${count} ${noun} in all spaces`;
  const name = spaceNames[spaceId];
  return `${count} ${noun} in ${name ?? 'the selected space'}`;
}

/** Read the persisted space filter from localStorage (safe; returns null on error). */
export function readStoredSpaceId(): string | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

/** Persist (or clear) the space filter in localStorage. */
export function writeStoredSpaceId(spaceId: string | null | undefined): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (spaceId) {
      localStorage.setItem(STORAGE_KEY, spaceId);
    } else {
      localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // Storage full or blocked — silently ignore.
  }
}

/**
 * Returns storedId only if it still exists in spaceNames AND there are >1
 * spaces, so a stale or single-space id never hides tasks.
 */
export function resolveStoredSpace(
  storedId: string | null,
  spaceNames: Record<string, string>,
): string | null {
  if (!storedId) return null;
  const keys = Object.keys(spaceNames);
  if (keys.length <= 1) return null;
  return keys.includes(storedId) ? storedId : null;
}
