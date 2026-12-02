import { describe, it, expect, vi, afterEach } from 'vitest';
import { sortTasksByDue, buildDueDateGroup, readStoredChoice, writeStoredChoice } from './taskGrouping';
import type { Task } from '../types';

/** Minimal task stub — only the fields the sorting code touches. */
function makeTask(overrides: Partial<Task> & { id: string; title: string }): Task {
  return {
    listId: 'list-1',
    spaceId: 'space-1',
    description: '',
    statusId: 's1',
    statusName: 'To Do',
    statusType: 'todo',
    priority: null,
    assigneeIds: [],
    creatorId: 'u1',
    watcherIds: [],
    participants: [],
    startDate: null,
    dueDate: null,
    tagIds: [],
    subtasks: [],
    attachmentCount: 0,
    createdAt: null as unknown as import('firebase/firestore').Timestamp,
    updatedAt: null as unknown as import('firebase/firestore').Timestamp,
    ...overrides,
  } as Task;
}

describe('sortTasksByDue', () => {
  it('sorts overdue before future before undated', () => {
    const tasks = [
      makeTask({ id: '1', title: 'Undated', dueDate: null }),
      makeTask({ id: '2', title: 'Future', dueDate: '2099-01-15' }),
      makeTask({ id: '3', title: 'Overdue', dueDate: '2020-01-01' }),
    ];
    const sorted = sortTasksByDue(tasks);
    expect(sorted.map((t) => t.id)).toEqual(['3', '2', '1']);
  });

  it('puts undated tasks last', () => {
    const tasks = [
      makeTask({ id: 'a', title: 'No date 1', dueDate: null }),
      makeTask({ id: 'b', title: 'No date 2', dueDate: '' as string | null }),
      makeTask({ id: 'c', title: 'Has date', dueDate: '2025-06-01' }),
    ];
    const sorted = sortTasksByDue(tasks);
    expect(sorted[0].id).toBe('c');
    expect(sorted.slice(1).map((t) => t.id).sort()).toEqual(['a', 'b']);
  });

  it('breaks ties by order then title', () => {
    const tasks = [
      makeTask({ id: '1', title: 'Zebra', dueDate: '2025-06-01', order: 2 }),
      makeTask({ id: '2', title: 'Alpha', dueDate: '2025-06-01', order: 2 }),
      makeTask({ id: '3', title: 'Mango', dueDate: '2025-06-01', order: 1 }),
    ];
    const sorted = sortTasksByDue(tasks);
    expect(sorted.map((t) => t.id)).toEqual(['3', '2', '1']);
  });

  it('treats missing order as 0', () => {
    const tasks = [
      makeTask({ id: '1', title: 'Has order', dueDate: '2025-06-01', order: 1 }),
      makeTask({ id: '2', title: 'No order', dueDate: '2025-06-01' }),
    ];
    const sorted = sortTasksByDue(tasks);
    expect(sorted.map((t) => t.id)).toEqual(['2', '1']);
  });

  it('does not mutate the input array', () => {
    const tasks = [
      makeTask({ id: '2', title: 'B', dueDate: '2025-12-01' }),
      makeTask({ id: '1', title: 'A', dueDate: '2025-01-01' }),
    ];
    const original = [...tasks];
    sortTasksByDue(tasks);
    expect(tasks.map((t) => t.id)).toEqual(original.map((t) => t.id));
  });

  it('returns empty array for empty input', () => {
    expect(sortTasksByDue([])).toEqual([]);
  });
});

describe('buildDueDateGroup', () => {
  it('returns empty array for no tasks', () => {
    expect(buildDueDateGroup([])).toEqual([]);
  });

  it('returns a single group with correct shape', () => {
    const tasks = [
      makeTask({ id: '1', title: 'A', dueDate: '2025-06-01' }),
      makeTask({ id: '2', title: 'B', dueDate: null }),
    ];
    const groups = buildDueDateGroup(tasks);
    expect(groups).toHaveLength(1);
    expect(groups[0].key).toBe('by-due');
    expect(groups[0].label).toBe('By due date');
    expect(groups[0].tasks).toHaveLength(2);
    expect(groups[0].tasks[0].id).toBe('1');
    expect(groups[0].tasks[1].id).toBe('2');
  });
});

describe('readStoredChoice', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('returns stored value when it is in the allowed list', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => 'due',
      setItem: vi.fn(),
    });
    expect(readStoredChoice('key', ['status', 'due'] as const, 'status')).toBe('due');
  });

  it('returns fallback when stored value is not allowed', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => 'bogus',
      setItem: vi.fn(),
    });
    expect(readStoredChoice('key', ['status', 'due'] as const, 'status')).toBe('status');
  });

  it('returns fallback when localStorage has no entry', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: vi.fn(),
    });
    expect(readStoredChoice('key', ['status', 'due'] as const, 'status')).toBe('status');
  });

  it('returns fallback when localStorage throws', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => { throw new Error('blocked'); },
      setItem: vi.fn(),
    });
    expect(readStoredChoice('key', ['status', 'due'] as const, 'status')).toBe('status');
  });
});

describe('writeStoredChoice', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('writes to localStorage', () => {
    const setItem = vi.fn();
    vi.stubGlobal('localStorage', { getItem: () => null, setItem });
    writeStoredChoice('myKey', 'myVal');
    expect(setItem).toHaveBeenCalledWith('myKey', 'myVal');
  });

  it('does not throw when localStorage throws', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => null,
      setItem: () => { throw new Error('full'); },
    });
    expect(() => writeStoredChoice('k', 'v')).not.toThrow();
  });
});
