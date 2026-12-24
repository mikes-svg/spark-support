import { describe, expect, it } from 'vitest';
import type { Task, TaskList, TaskSeries, TaskStatusSet } from '../types';
import { RECURRING_MOVE_DENIED, applySeriesPatch, planTaskMove, remapStatusForList } from './taskMove';
import { seriesSettingsPatch } from './taskSeries';

// ── Fixtures ────────────────────────────────────────────────────────────────

const SET_A: TaskStatusSet = {
  id: 'setA',
  name: 'Default',
  statuses: [
    { id: 'todo', name: 'To Do', color: '#000', order: 0, type: 'todo' },
    { id: 'in-progress', name: 'In Progress', color: '#000', order: 1, type: 'active' },
    { id: 'waiting', name: 'Waiting On', color: '#000', order: 2, type: 'waiting' },
    { id: 'complete', name: 'Complete', color: '#000', order: 3, type: 'done' },
  ],
};

/** Different ids throughout; shares one NAME ("In Progress") with SET_A. */
const SET_B: TaskStatusSet = {
  id: 'setB',
  name: 'Year End',
  statuses: [
    { id: 'b-filed', name: 'Filed', color: '#000', order: 5, type: 'done' },
    { id: 'b-review', name: 'Review', color: '#000', order: 2, type: 'active' },
    { id: 'b-open', name: 'Open', color: '#000', order: 0, type: 'todo' },
    { id: 'b-wip', name: '  in progress ', color: '#000', order: 3, type: 'active' },
    { id: 'b-done', name: 'Done', color: '#000', order: 4, type: 'done' },
  ],
};

function mkList(overrides: Partial<TaskList> & { id: string }): TaskList {
  return {
    spaceId: 's1',
    name: overrides.id,
    order: 0,
    archived: false,
    defaultStatusSetId: 'setA',
    parentListId: null,
    ...overrides,
  };
}

const LISTS: TaskList[] = [
  mkList({ id: 'source' }),
  mkList({ id: 'same-set' }),
  mkList({ id: 'year-end', spaceId: 's2', defaultStatusSetId: 'setB' }),
  mkList({ id: 'folder', kind: 'folder', defaultStatusSetId: null }),
  mkList({ id: 'archived', archived: true }),
];

function mkTask(overrides: Partial<Task> = {}): Task {
  return {
    id: 't1',
    listId: 'source',
    spaceId: 's1',
    title: 'Beltline - BPP Return',
    description: '{"type":"doc"}',
    statusId: 'todo',
    statusName: 'To Do',
    statusType: 'todo',
    priority: 'High',
    assigneeIds: ['greg'],
    creatorId: 'greg',
    watcherIds: ['ann'],
    participants: ['greg', 'ann'],
    startDate: null,
    dueDate: '2027-01-15',
    tagIds: ['tag1'],
    subtasks: [
      { id: 'a', title: 'Gather assets', done: true, order: 0 },
      { id: 'b', title: 'File return', done: false },
    ] as Task['subtasks'],
    ...overrides,
  };
}

function mkSeries(overrides: Partial<TaskSeries> = {}): TaskSeries {
  return {
    id: 'series1',
    name: 'Beltline - BPP Return',
    payload: {
      listId: 'source',
      spaceId: 's1',
      title: 'Series title',
      description: '',
      priority: 'Low',
      assigneeIds: [],
      watcherIds: ['zed'],
      tagIds: [],
      subtaskTemplate: [{ title: 'Existing', order: 0 }],
    },
    recurrence: { freq: 'yearly', interval: 1 },
    trigger: 'on-completion',
    resetStatusTo: 'todo',
    skipWeekends: true,
    weekendShift: 'next',
    startOffsetDays: 0,
    copyOnRecur: {} as TaskSeries['copyOnRecur'],
    missedPolicy: 'skip-to-next',
    active: true,
    timezone: 'America/Chicago',
    creatorId: 'greg',
    ...overrides,
  } as TaskSeries;
}

const base = { lists: LISTS, statusSets: [SET_A, SET_B], series: null, uid: 'greg', isAdmin: false };

/** Narrow a plan to the "will write" shape, failing the test otherwise. */
function expectMove(plan: ReturnType<typeof planTaskMove>) {
  if (!plan.ok) throw new Error(`expected ok, got error: ${plan.error}`);
  if (plan.noop) throw new Error('expected a move, got a noop');
  return plan;
}

// ── remapStatusForList ──────────────────────────────────────────────────────

describe('remapStatusForList', () => {
  it('keeps the status untouched when the target set has the same id', () => {
    // Stale denormalized name: left alone rather than "refreshed".
    const r = remapStatusForList({ statusId: 'todo', statusName: 'Old Name', statusType: 'todo' }, SET_A);
    expect(r).toEqual({ statusId: 'todo', statusName: 'Old Name', statusType: 'todo', changed: false });
  });

  it('matches by name across sets, ignoring case and surrounding space', () => {
    const r = remapStatusForList({ statusId: 'in-progress', statusName: 'In Progress', statusType: 'active' }, SET_B);
    expect(r).toEqual({ statusId: 'b-wip', statusName: '  in progress ', statusType: 'active', changed: true });
  });

  it('falls back to the lowest-ordered status of the same type', () => {
    const r = remapStatusForList({ statusId: 'complete', statusName: 'Complete', statusType: 'done' }, SET_B);
    // b-done (order 4) beats b-filed (order 5) despite coming later in the array.
    expect(r).toMatchObject({ statusId: 'b-done', statusType: 'done', changed: true });
  });

  it('falls back to the set default when neither name nor type match', () => {
    const r = remapStatusForList({ statusId: 'waiting', statusName: 'Waiting On', statusType: 'waiting' }, SET_B);
    expect(r).toMatchObject({ statusId: 'b-open', statusName: 'Open', statusType: 'todo', changed: true });
  });

  it('keeps the status when the target set is empty or absent', () => {
    const status = { statusId: 'todo', statusName: 'To Do', statusType: 'todo' as const };
    expect(remapStatusForList(status, { id: 'e', name: 'Empty', statuses: [] })).toEqual({ ...status, changed: false });
    expect(remapStatusForList(status, null)).toEqual({ ...status, changed: false });
  });
});

// ── planTaskMove: plain tasks ───────────────────────────────────────────────

describe('planTaskMove — non-recurring', () => {
  it('writes the new listId and the target list’s spaceId, keeping a status the target has', () => {
    const plan = expectMove(planTaskMove({ ...base, task: mkTask(), targetListId: 'same-set' }));
    expect(plan.taskPatch).toEqual({ listId: 'same-set', spaceId: 's1' });
    expect(plan.statusChanged).toBe(false);
    expect(plan.completedAt).toBe('keep');
    expect(plan.seriesPatch).toBeNull();
    expect(plan.seriesMissing).toBe(false);
  });

  it('takes spaceId from the target when moving across spaces, and remaps the status', () => {
    const plan = expectMove(planTaskMove({ ...base, task: mkTask(), targetListId: 'year-end' }));
    expect(plan.taskPatch).toEqual({
      listId: 'year-end', spaceId: 's2', statusId: 'b-open', statusName: 'Open', statusType: 'todo',
    });
    expect(plan.statusChanged).toBe(true);
    // todo -> todo: completion is not touched.
    expect(plan.completedAt).toBe('keep');
  });

  it('keeps the status when no status sets are loaded', () => {
    const plan = expectMove(planTaskMove({ ...base, statusSets: [], task: mkTask(), targetListId: 'year-end' }));
    expect(plan.taskPatch).toEqual({ listId: 'year-end', spaceId: 's2' });
    expect(plan.statusChanged).toBe(false);
  });

  it('clears completedAt when the remap leaves done, and stamps it when it enters done', () => {
    // 'complete' (done) -> a set with no done status and no name match -> default todo.
    const noDone: TaskStatusSet = { id: 'setC', name: 'C', statuses: [{ id: 'c-open', name: 'Open', color: '#000', order: 0, type: 'todo' }] };
    const lists = [...LISTS, mkList({ id: 'c-list', defaultStatusSetId: 'setC' })];
    const done = mkTask({ statusId: 'complete', statusName: 'Complete', statusType: 'done' });
    const leaving = expectMove(planTaskMove({ ...base, lists, statusSets: [SET_A, noDone], task: done, targetListId: 'c-list' }));
    expect(leaving.completedAt).toBe('clear');

    // A not-done status whose NAME matches a done status in the target.
    const named: TaskStatusSet = { id: 'setD', name: 'D', statuses: [{ id: 'd-wait', name: 'Waiting On', color: '#000', order: 0, type: 'done' }] };
    const lists2 = [...LISTS, mkList({ id: 'd-list', defaultStatusSetId: 'setD' })];
    const waiting = mkTask({ statusId: 'waiting', statusName: 'Waiting On', statusType: 'waiting' });
    const entering = expectMove(planTaskMove({ ...base, lists: lists2, statusSets: [SET_A, named], task: waiting, targetListId: 'd-list' }));
    expect(entering.completedAt).toBe('stamp');
  });
});

// ── planTaskMove: guards ────────────────────────────────────────────────────

describe('planTaskMove — guards', () => {
  it('is a noop when the target is the current list', () => {
    expect(planTaskMove({ ...base, task: mkTask(), targetListId: 'source' })).toEqual({ ok: true, noop: true });
  });

  it('rejects an unknown target', () => {
    const plan = planTaskMove({ ...base, task: mkTask(), targetListId: 'nope' });
    expect(plan).toMatchObject({ ok: false });
    expect(plan.ok === false && plan.error).toMatch(/no longer exists/i);
  });

  it('rejects a folder target', () => {
    const plan = planTaskMove({ ...base, task: mkTask(), targetListId: 'folder' });
    expect(plan.ok === false && plan.error).toMatch(/folder/i);
  });

  it('rejects an archived target', () => {
    const plan = planTaskMove({ ...base, task: mkTask(), targetListId: 'archived' });
    expect(plan.ok === false && plan.error).toMatch(/archived/i);
  });
});

// ── planTaskMove: recurring tasks ───────────────────────────────────────────

describe('planTaskMove — recurring', () => {
  const recurring = mkTask({ seriesId: 'series1' });

  it('lets the series creator move, repointing payload.listId and payload.spaceId', () => {
    const plan = expectMove(planTaskMove({ ...base, task: recurring, series: mkSeries(), targetListId: 'year-end' }));
    expect(plan.taskPatch).toMatchObject({ listId: 'year-end', spaceId: 's2' });
    expect(plan.seriesPatch).toEqual({ 'payload.listId': 'year-end', 'payload.spaceId': 's2' });
    expect(plan.seriesMissing).toBe(false);
  });

  it('lets an admin who is not the creator move', () => {
    const plan = expectMove(planTaskMove({
      ...base, uid: 'admin1', isAdmin: true, task: recurring, series: mkSeries(), targetListId: 'year-end',
    }));
    expect(plan.seriesPatch).toMatchObject({ 'payload.listId': 'year-end', 'payload.spaceId': 's2' });
  });

  it('refuses a participant who is neither the series creator nor an admin', () => {
    const plan = planTaskMove({
      ...base, uid: 'ann', isAdmin: false, task: recurring, series: mkSeries(), targetListId: 'year-end',
    });
    // No patch of any kind comes back, so the task cannot move without its series.
    expect(plan).toEqual({ ok: false, error: RECURRING_MOVE_DENIED });
    expect(RECURRING_MOVE_DENIED).toMatch(/repeat schedule, or an admin, can move a recurring task/);
  });

  it('moves only the task when its series document is missing', () => {
    const plan = expectMove(planTaskMove({
      ...base, uid: 'ann', task: recurring, series: null, targetListId: 'year-end',
    }));
    expect(plan.taskPatch).toMatchObject({ listId: 'year-end', spaceId: 's2' });
    expect(plan.seriesPatch).toBeNull();
    expect(plan.seriesMissing).toBe(true);
  });

  it('plans writes for this task and its series only — never other occurrences', () => {
    const plan = expectMove(planTaskMove({ ...base, task: recurring, series: mkSeries(), targetListId: 'year-end' }));
    // The whole plan: one task patch, one series patch, nothing addressed to other tasks.
    expect(Object.keys(plan).sort()).toEqual(
      ['completedAt', 'ok', 'seriesMissing', 'seriesPatch', 'statusChanged', 'taskPatch'],
    );
    expect(Object.keys(plan.seriesPatch!).every((k) => k.startsWith('payload.'))).toBe(true);
  });

  it('backfills an empty payload from the task, alongside listId/spaceId', () => {
    const plan = expectMove(planTaskMove({
      ...base, task: recurring, series: mkSeries({ payload: {} }), targetListId: 'year-end',
    }));
    expect(plan.seriesPatch).toEqual({
      'payload.listId': 'year-end',
      'payload.spaceId': 's2',
      'payload.title': 'Beltline - BPP Return',
      'payload.description': '{"type":"doc"}',
      'payload.assigneeIds': ['greg'],
      'payload.watcherIds': ['ann'],
      'payload.priority': 'High',
      'payload.tagIds': ['tag1'],
      'payload.subtaskTemplate': [
        { title: 'Gather assets', order: 0 },
        { title: 'File return', order: 100 },
      ],
    });
  });

  it('backfills when the payload is missing altogether, and treats null as missing', () => {
    const noPayload = mkSeries();
    delete (noPayload as Partial<TaskSeries>).payload;
    const a = expectMove(planTaskMove({ ...base, task: recurring, series: noPayload, targetListId: 'year-end' }));
    expect(a.seriesPatch).toMatchObject({ 'payload.listId': 'year-end', 'payload.title': 'Beltline - BPP Return' });

    const nulls = mkSeries({ payload: { title: null, assigneeIds: null } as unknown as TaskSeries['payload'] });
    const b = expectMove(planTaskMove({ ...base, task: recurring, series: nulls, targetListId: 'year-end' }));
    expect(b.seriesPatch).toMatchObject({ 'payload.title': 'Beltline - BPP Return', 'payload.assigneeIds': ['greg'] });
  });

  it('never overwrites payload keys that already have a value, including empty ones', () => {
    // mkSeries() carries '' / [] / differing values for every content key.
    const plan = expectMove(planTaskMove({ ...base, task: recurring, series: mkSeries(), targetListId: 'year-end' }));
    expect(plan.seriesPatch).toEqual({ 'payload.listId': 'year-end', 'payload.spaceId': 's2' });

    const applied = applySeriesPatch(mkSeries(), plan.seriesPatch!);
    expect(applied.payload).toEqual({ ...mkSeries().payload, listId: 'year-end', spaceId: 's2' });
  });
});

// ── seriesSettingsPatch (the payload-wipe guard) ────────────────────────────

describe('seriesSettingsPatch', () => {
  it('drops payload and identity fields from a whole-series edit object', () => {
    // What RecurrenceEditor emits: the entire series with one setting changed.
    const emitted = { ...mkSeries({ payload: {} }), skipWeekends: false, createdAt: { seconds: 1 }, updatedAt: { seconds: 2 } };
    const patch = seriesSettingsPatch(emitted);

    expect(patch).not.toHaveProperty('payload');
    for (const key of ['id', 'name', 'creatorId', 'createdAt', 'updatedAt']) {
      expect(patch).not.toHaveProperty(key);
    }
    expect(Object.keys(patch).sort()).toEqual([
      'active', 'copyOnRecur', 'missedPolicy', 'recurrence', 'resetStatusTo',
      'skipWeekends', 'startOffsetDays', 'timezone', 'trigger', 'weekendShift',
    ]);
    expect(patch.skipWeekends).toBe(false);
  });

  it('passes a partial settings update through unchanged, including nulls', () => {
    expect(seriesSettingsPatch({ active: false })).toEqual({ active: false });
    expect(seriesSettingsPatch({ endDate: null, occurrenceLimit: null, payload: {} }))
      .toEqual({ endDate: null, occurrenceLimit: null });
  });

  it('omits undefined values, which Firestore would reject', () => {
    expect(seriesSettingsPatch({ endDate: undefined, active: true })).toEqual({ active: true });
  });
});
