import type { Task } from '../types';

/**
 * Sort tasks by due date ascending. Undated tasks sort last; ties broken by
 * order (missing = 0) then title.
 */
export function sortTasksByDue(tasks: Task[]): Task[] {
  return [...tasks].sort((a, b) => {
    const aDue = a.dueDate || '';
    const bDue = b.dueDate || '';
    // Both have dates: lexicographic compare (YYYY-MM-DD)
    if (aDue && bDue) {
      if (aDue !== bDue) return aDue < bDue ? -1 : 1;
    } else if (aDue && !bDue) {
      return -1;
    } else if (!aDue && bDue) {
      return 1;
    }
    // Tie-break: order ascending (missing = 0)
    const aOrd = a.order ?? 0;
    const bOrd = b.order ?? 0;
    if (aOrd !== bOrd) return aOrd - bOrd;
    // Tie-break: title
    return a.title.localeCompare(b.title);
  });
}

/**
 * Returns a single-element group array for the "by due date" view,
 * or [] when there are no tasks.
 */
export function buildDueDateGroup(tasks: Task[]): { key: string; label: string; tasks: Task[] }[] {
  if (tasks.length === 0) return [];
  return [{ key: 'by-due', label: 'By due date', tasks: sortTasksByDue(tasks) }];
}

/**
 * Read a user's persisted choice from localStorage, falling back when the
 * stored value is absent or not in the allowed set.
 */
export function readStoredChoice<T extends string>(
  key: string,
  allowed: readonly T[],
  fallback: T,
): T {
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const stored = localStorage.getItem(key);
    if (stored !== null && (allowed as readonly string[]).includes(stored)) return stored as T;
  } catch {
    // localStorage can throw (e.g. private browsing, storage full)
  }
  return fallback;
}

/** Persist a choice to localStorage, silently ignoring errors. */
export function writeStoredChoice(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, value);
    }
  } catch {
    // ignore
  }
}
