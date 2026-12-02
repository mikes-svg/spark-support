import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applySelectAll,
  describeBulkScope,
  readStoredSpaceId,
  resolveStoredSpace,
  selectAllState,
  selectableTaskIds,
  writeStoredSpaceId,
} from './taskBulkScope';
import type { Task } from '../types';

/** Minimal task stub — only fields the helpers touch. */
const task = (id: string, extra: Partial<Task> = {}): Task =>
  ({
    id,
    listId: 'l1',
    spaceId: 's1',
    title: id,
    statusId: 'open',
    statusName: 'Open',
    statusType: 'todo',
    priority: null,
    assigneeIds: [],
    creatorId: 'u1',
    watcherIds: [],
    participants: ['u1'],
    startDate: null,
    dueDate: null,
    tagIds: [],
    subtasks: [],
    order: 0,
    seriesId: null,
    occurrenceKey: null,
    gcalEventId: null,
    gcalSyncedAt: null,
    completedAt: null,
    ...extra,
  }) as Task;

// ── selectableTaskIds ──────────────────────────────────────────────────────

describe('selectableTaskIds', () => {
  it('returns ids of tasks with no reason', () => {
    const tasks = [task('a'), task('b'), task('c')];
    const reason = (t: Task) => (t.id === 'b' ? 'nope' : undefined);
    expect(selectableTaskIds(tasks, reason)).toEqual(['a', 'c']);
  });

  it('returns empty for an empty list', () => {
    expect(selectableTaskIds([], vi.fn())).toEqual([]);
  });

  it('returns empty when nothing is selectable', () => {
    expect(selectableTaskIds([task('a')], () => 'blocked')).toEqual([]);
  });
});

// ── selectAllState ─────────────────────────────────────────────────────────

describe('selectAllState', () => {
  it('checked when all selectable ids are selected', () => {
    const result = selectAllState(['a', 'b'], new Set(['a', 'b', 'x']));
    expect(result).toEqual({ checked: true, indeterminate: false, pickedCount: 2 });
  });

  it('indeterminate when partially selected', () => {
    const result = selectAllState(['a', 'b', 'c'], new Set(['a']));
    expect(result).toEqual({ checked: false, indeterminate: true, pickedCount: 1 });
  });

  it('unchecked when none selected', () => {
    const result = selectAllState(['a', 'b'], new Set());
    expect(result).toEqual({ checked: false, indeterminate: false, pickedCount: 0 });
  });

  it('unchecked and not indeterminate when selectable list is empty', () => {
    const result = selectAllState([], new Set(['x']));
    expect(result).toEqual({ checked: false, indeterminate: false, pickedCount: 0 });
  });
});

// ── applySelectAll ─────────────────────────────────────────────────────────

describe('applySelectAll', () => {
  it('adds all selectable ids when checked', () => {
    const result = applySelectAll(new Set(['x']), ['a', 'b'], true);
    expect(result).toEqual(new Set(['x', 'a', 'b']));
  });

  it('removes exactly the selectable ids when unchecked', () => {
    const result = applySelectAll(new Set(['a', 'b', 'x']), ['a', 'b'], false);
    expect(result).toEqual(new Set(['x']));
  });

  it('returns a new set even with no-op', () => {
    const original = new Set(['a']);
    const result = applySelectAll(original, [], true);
    expect(result).not.toBe(original);
    expect(result).toEqual(new Set(['a']));
  });
});

// ── describeBulkScope ──────────────────────────────────────────────────────

describe('describeBulkScope', () => {
  const names: Record<string, string> = { s1: 'Human Resources', s2: 'Accounting' };

  it('shows space name when filtered', () => {
    expect(describeBulkScope(12, 's1', names)).toBe('12 tasks in Human Resources');
  });

  it('uses singular for 1 task', () => {
    expect(describeBulkScope(1, 's1', names)).toBe('1 task in Human Resources');
  });

  it('shows "all spaces" when no space filter', () => {
    expect(describeBulkScope(5, null, names)).toBe('5 tasks in all spaces');
  });

  it('shows "all spaces" when spaceId is undefined', () => {
    expect(describeBulkScope(3, undefined, names)).toBe('3 tasks in all spaces');
  });

  it('falls back to "the selected space" for unknown id', () => {
    expect(describeBulkScope(2, 'unknown', names)).toBe('2 tasks in the selected space');
  });
});

// ── localStorage helpers ───────────────────────────────────────────────────

describe('readStoredSpaceId / writeStoredSpaceId', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubStorage() {
    const store: Record<string, string> = {};
    const mock = {
      getItem: vi.fn((k: string) => store[k] ?? null),
      setItem: vi.fn((k: string, v: string) => { store[k] = v; }),
      removeItem: vi.fn((k: string) => { delete store[k]; }),
    };
    vi.stubGlobal('localStorage', mock);
    return mock;
  }

  it('round-trips a space id', () => {
    stubStorage();
    writeStoredSpaceId('s1');
    expect(readStoredSpaceId()).toBe('s1');
  });

  it('removes the key when spaceId is null', () => {
    const mock = stubStorage();
    writeStoredSpaceId('s1');
    writeStoredSpaceId(null);
    expect(mock.removeItem).toHaveBeenCalled();
    expect(readStoredSpaceId()).toBeNull();
  });

  it('removes the key when spaceId is undefined', () => {
    const mock = stubStorage();
    writeStoredSpaceId('s1');
    writeStoredSpaceId(undefined);
    expect(mock.removeItem).toHaveBeenCalled();
    expect(readStoredSpaceId()).toBeNull();
  });

  it('returns null when localStorage throws', () => {
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(() => { throw new Error('blocked'); }),
      setItem: vi.fn(() => { throw new Error('blocked'); }),
      removeItem: vi.fn(() => { throw new Error('blocked'); }),
    });
    expect(readStoredSpaceId()).toBeNull();
    // Should not throw
    expect(() => writeStoredSpaceId('x')).not.toThrow();
  });
});

// ── resolveStoredSpace ─────────────────────────────────────────────────────

describe('resolveStoredSpace', () => {
  it('returns id when it exists and there are multiple spaces', () => {
    expect(resolveStoredSpace('s1', { s1: 'HR', s2: 'Acct' })).toBe('s1');
  });

  it('returns null for a stale id', () => {
    expect(resolveStoredSpace('gone', { s1: 'HR', s2: 'Acct' })).toBeNull();
  });

  it('returns null when only one space exists', () => {
    expect(resolveStoredSpace('s1', { s1: 'HR' })).toBeNull();
  });

  it('returns null when spaceNames is empty', () => {
    expect(resolveStoredSpace('s1', {})).toBeNull();
  });

  it('returns null when storedId is null', () => {
    expect(resolveStoredSpace(null, { s1: 'HR', s2: 'Acct' })).toBeNull();
  });
});
