import { describe, expect, it } from 'vitest';
import type { TaskList } from '../types';
import { MAX_LIST_DEPTH, orderListsByHierarchy, isFolder } from '../types';
import {
  listDepth,
  ancestorIds,
  descendantIds,
  descendantListIds,
  subtreeHeight,
  listPathLabel,
  validateParent,
  validParentOptions,
  pickerOptions,
  canArchiveFolder,
  canDeleteFolder,
  resolveListSelection,
  taskInListScope,
  groupByFolderPath,
} from './taskFolders';

// ── Helpers to build test data ──────────────────────────────────────────────

function mkList(overrides: Partial<TaskList> & { id: string }): TaskList {
  return {
    spaceId: 's1',
    name: overrides.id,
    order: 0,
    archived: false,
    defaultStatusSetId: null,
    parentListId: null,
    ...overrides,
  };
}

function mkFolder(overrides: Partial<TaskList> & { id: string }): TaskList {
  return mkList({ ...overrides, kind: 'folder', defaultStatusSetId: null });
}

// ── Legacy sub-list data (no kind field) ────────────────────────────────────

const legacyTop = mkList({ id: 'accounting', name: 'Accounting' });
const legacySub = mkList({ id: 'fom', name: 'FOM Activities', parentListId: 'accounting' });
const legacyLists: TaskList[] = [legacyTop, legacySub];

// ── 3-level chain: folder > subfolder > list ────────────────────────────────

const f1 = mkFolder({ id: 'ops', name: 'Operations' });
const f2 = mkFolder({ id: 'ins', name: 'Insurance', parentListId: 'ops' });
const l1 = mkList({ id: 'mkt', name: 'Marketing', parentListId: 'ins' });
const threeLevelChain: TaskList[] = [f1, f2, l1];

// ── Wider tree ──────────────────────────────────────────────────────────────

const wideFolder = mkFolder({ id: 'wf', name: 'Wide' });
const wChild1 = mkList({ id: 'wc1', name: 'Alpha', parentListId: 'wf' });
const wChild2 = mkFolder({ id: 'wc2', name: 'Beta', parentListId: 'wf' });
const wGrand = mkList({ id: 'wg', name: 'Gamma', parentListId: 'wc2' });
const wideTree: TaskList[] = [wideFolder, wChild1, wChild2, wGrand];

// ═════════════════════════════════════════════════════════════════════════════

describe('MAX_LIST_DEPTH', () => {
  it('is 3', () => {
    expect(MAX_LIST_DEPTH).toBe(3);
  });
});

describe('isFolder', () => {
  it('returns true for kind=folder', () => {
    expect(isFolder({ kind: 'folder' })).toBe(true);
  });
  it('returns false for kind=list', () => {
    expect(isFolder({ kind: 'list' })).toBe(false);
  });
  it('returns false when kind is absent (legacy)', () => {
    expect(isFolder({} as TaskList)).toBe(false);
    expect(isFolder({ kind: undefined })).toBe(false);
  });
});

// ── listDepth ───────────────────────────────────────────────────────────────

describe('listDepth', () => {
  it('returns 0 for top-level nodes', () => {
    expect(listDepth(threeLevelChain, 'ops')).toBe(0);
    expect(listDepth(legacyLists, 'accounting')).toBe(0);
  });

  it('returns correct depth in a chain', () => {
    expect(listDepth(threeLevelChain, 'ins')).toBe(1);
    expect(listDepth(threeLevelChain, 'mkt')).toBe(2);
  });

  it('handles legacy sub-list', () => {
    expect(listDepth(legacyLists, 'fom')).toBe(1);
  });

  it('terminates on a cycle', () => {
    const cycleA = mkList({ id: 'a', parentListId: 'b' });
    const cycleB = mkList({ id: 'b', parentListId: 'a' });
    // Should not hang; exact value is not critical, just that it terminates
    expect(listDepth([cycleA, cycleB], 'a')).toBeGreaterThanOrEqual(0);
  });

  it('returns 0 for unknown id', () => {
    expect(listDepth(threeLevelChain, 'nope')).toBe(0);
  });
});

// ── ancestorIds ─────────────────────────────────────────────────────────────

describe('ancestorIds', () => {
  it('returns empty for top-level', () => {
    expect(ancestorIds(threeLevelChain, 'ops')).toEqual([]);
  });

  it('returns nearest-first', () => {
    expect(ancestorIds(threeLevelChain, 'mkt')).toEqual(['ins', 'ops']);
  });

  it('terminates on cycle', () => {
    const a = mkList({ id: 'a', parentListId: 'b' });
    const b = mkList({ id: 'b', parentListId: 'a' });
    const result = ancestorIds([a, b], 'a');
    expect(result.length).toBeLessThanOrEqual(2);
  });
});

// ── descendantIds ───────────────────────────────────────────────────────────

describe('descendantIds', () => {
  it('returns all descendants', () => {
    expect(descendantIds(threeLevelChain, 'ops').sort()).toEqual(['ins', 'mkt']);
  });

  it('excludes the node itself', () => {
    expect(descendantIds(threeLevelChain, 'ops')).not.toContain('ops');
  });

  it('returns empty for a leaf', () => {
    expect(descendantIds(threeLevelChain, 'mkt')).toEqual([]);
  });

  it('terminates on cycle', () => {
    const a = mkList({ id: 'a', parentListId: 'b' });
    const b = mkList({ id: 'b', parentListId: 'a' });
    const result = descendantIds([a, b], 'a');
    // Should only contain 'b' (and not loop infinitely)
    expect(result).toContain('b');
    expect(result.length).toBeLessThanOrEqual(2);
  });
});

// ── descendantListIds ───────────────────────────────────────────────────────

describe('descendantListIds', () => {
  it('returns only list-kind nodes from the subtree', () => {
    expect(descendantListIds(threeLevelChain, 'ops')).toEqual(['mkt']);
  });

  it('includes the node itself when it is a list', () => {
    expect(descendantListIds(threeLevelChain, 'mkt')).toEqual(['mkt']);
  });

  it('excludes the node itself when it is a folder', () => {
    const result = descendantListIds(threeLevelChain, 'ops');
    expect(result).not.toContain('ops');
  });

  it('works with the wider tree', () => {
    const result = descendantListIds(wideTree, 'wf');
    expect(result.sort()).toEqual(['wc1', 'wg']);
  });
});

// ── subtreeHeight ───────────────────────────────────────────────────────────

describe('subtreeHeight', () => {
  it('returns 0 for a leaf', () => {
    expect(subtreeHeight(threeLevelChain, 'mkt')).toBe(0);
  });

  it('returns correct height for a chain', () => {
    expect(subtreeHeight(threeLevelChain, 'ops')).toBe(2);
    expect(subtreeHeight(threeLevelChain, 'ins')).toBe(1);
  });

  it('returns correct height for a wider tree', () => {
    expect(subtreeHeight(wideTree, 'wf')).toBe(2);
  });
});

// ── listPathLabel ───────────────────────────────────────────────────────────

describe('listPathLabel', () => {
  it('returns full path with names', () => {
    expect(listPathLabel(threeLevelChain, 'mkt')).toBe('Operations / Insurance / Marketing');
  });

  it('returns just the name for top-level', () => {
    expect(listPathLabel(threeLevelChain, 'ops')).toBe('Operations');
  });

  it('returns empty for unknown id', () => {
    expect(listPathLabel(threeLevelChain, 'nope')).toBe('');
  });

  it('uses custom separator', () => {
    expect(listPathLabel(threeLevelChain, 'mkt', ' > ')).toBe('Operations > Insurance > Marketing');
  });
});

// ── orderListsByHierarchy ───────────────────────────────────────────────────

describe('orderListsByHierarchy', () => {
  it('preserves legacy sub-list behaviour (same relative order)', () => {
    const result = orderListsByHierarchy(legacyLists);
    expect(result).toHaveLength(2);
    expect(result[0].list.id).toBe('accounting');
    expect(result[0].depth).toBe(0);
    expect(result[1].list.id).toBe('fom');
    expect(result[1].depth).toBe(1);
  });

  it('handles 3-level chain correctly', () => {
    const result = orderListsByHierarchy(threeLevelChain);
    expect(result.map((r) => r.list.id)).toEqual(['ops', 'ins', 'mkt']);
    expect(result.map((r) => r.depth)).toEqual([0, 1, 2]);
  });

  it('sorts siblings by name', () => {
    const a = mkList({ id: 'z', name: 'Zulu' });
    const b = mkList({ id: 'a', name: 'Alpha' });
    const result = orderListsByHierarchy([a, b]);
    expect(result.map((r) => r.list.id)).toEqual(['a', 'z']);
  });

  it('every input id appears exactly once', () => {
    const result = orderListsByHierarchy(wideTree);
    const ids = result.map((r) => r.list.id);
    expect(ids.length).toBe(wideTree.length);
    expect(new Set(ids).size).toBe(wideTree.length);
  });

  it('orphan (missing parent) is treated as top-level', () => {
    const orphan = mkList({ id: 'orph', name: 'Orphan', parentListId: 'nonexistent' });
    const result = orderListsByHierarchy([orphan]);
    expect(result).toHaveLength(1);
    expect(result[0].depth).toBe(0);
  });

  it('terminates with cycle data and emits every node once', () => {
    const a = mkList({ id: 'a', name: 'A', parentListId: 'b' });
    const b = mkList({ id: 'b', name: 'B', parentListId: 'a' });
    const c = mkList({ id: 'c', name: 'C' });
    const result = orderListsByHierarchy([a, b, c]);
    const ids = result.map((r) => r.list.id).sort();
    expect(ids).toEqual(['a', 'b', 'c']);
  });

  it('nodes deeper than MAX_LIST_DEPTH still render with true depth', () => {
    // Build a chain of 5 levels (exceeds cap of 3)
    const deep0 = mkFolder({ id: 'd0', name: 'D0' });
    const deep1 = mkFolder({ id: 'd1', name: 'D1', parentListId: 'd0' });
    const deep2 = mkFolder({ id: 'd2', name: 'D2', parentListId: 'd1' });
    const deep3 = mkFolder({ id: 'd3', name: 'D3', parentListId: 'd2' });
    const deep4 = mkList({ id: 'd4', name: 'D4', parentListId: 'd3' });
    const result = orderListsByHierarchy([deep0, deep1, deep2, deep3, deep4]);
    expect(result).toHaveLength(5);
    expect(result[4].depth).toBe(4); // true depth, not capped
  });
});

// ── validateParent ──────────────────────────────────────────────────────────

describe('validateParent', () => {
  it('allows null parent (top level)', () => {
    const r = validateParent({ lists: [], spaceId: 's1', parentId: null, kind: 'list' });
    expect(r.ok).toBe(true);
  });

  it('rejects nonexistent parent', () => {
    const r = validateParent({ lists: [], spaceId: 's1', parentId: 'nope', kind: 'list' });
    expect(r.ok).toBe(false);
  });

  it('rejects cross-space parent', () => {
    const p = mkFolder({ id: 'p', spaceId: 's2' });
    const r = validateParent({ lists: [p], spaceId: 's1', parentId: 'p', kind: 'list' });
    expect(r.ok).toBe(false);
  });

  it('rejects archived parent', () => {
    const p = mkFolder({ id: 'p', archived: true });
    const r = validateParent({ lists: [p], spaceId: 's1', parentId: 'p', kind: 'list' });
    expect(r.ok).toBe(false);
  });

  it('rejects self-parent', () => {
    const p = mkFolder({ id: 'p' });
    const r = validateParent({ lists: [p], spaceId: 's1', parentId: 'p', kind: 'folder', nodeId: 'p' });
    expect(r.ok).toBe(false);
  });

  it('rejects moving folder into own descendant', () => {
    const r = validateParent({
      lists: threeLevelChain,
      spaceId: 's1',
      parentId: 'ins',
      kind: 'folder',
      nodeId: 'ops',
    });
    expect(r.ok).toBe(false);
  });

  it('allows list under top-level list (legacy sub-list)', () => {
    const top = mkList({ id: 'top', name: 'Top' });
    const r = validateParent({ lists: [top], spaceId: 's1', parentId: 'top', kind: 'list' });
    expect(r.ok).toBe(true);
  });

  it('rejects folder under a list', () => {
    const top = mkList({ id: 'top', name: 'Top' });
    const r = validateParent({ lists: [top], spaceId: 's1', parentId: 'top', kind: 'folder' });
    expect(r.ok).toBe(false);
  });

  it('rejects list under a sub-list', () => {
    const top = mkList({ id: 'top', name: 'Top' });
    const sub = mkList({ id: 'sub', name: 'Sub', parentListId: 'top' });
    const r = validateParent({ lists: [top, sub], spaceId: 's1', parentId: 'sub', kind: 'list' });
    expect(r.ok).toBe(false);
  });

  it('rejects a 4th level (depth cap)', () => {
    // threeLevelChain: ops(0) > ins(1) > mkt(2). Adding a list under mkt would be depth 3.
    const r = validateParent({
      lists: threeLevelChain,
      spaceId: 's1',
      parentId: 'mkt',
      kind: 'list',
    });
    expect(r.ok).toBe(false);
  });

  it('rejects moving a subtree that would exceed the cap', () => {
    // f2(depth 1) has child l1(depth 2). Moving f2 under a depth-1 node would
    // put l1 at depth 3, exceeding MAX_LIST_DEPTH - 1 = 2.
    const otherFolder = mkFolder({ id: 'of', name: 'Other' });
    const subFolder = mkFolder({ id: 'sf', name: 'SubOther', parentListId: 'of' });
    const all = [...threeLevelChain, otherFolder, subFolder];
    const r = validateParent({
      lists: all,
      spaceId: 's1',
      parentId: 'sf',
      kind: 'folder',
      nodeId: 'ins', // ins has child mkt, so subtreeHeight=1
    });
    expect(r.ok).toBe(false);
  });

  it('rejects folder at deepest level', () => {
    // A folder at depth 2 (MAX_LIST_DEPTH-1) can never hold a list
    const r = validateParent({
      lists: threeLevelChain,
      spaceId: 's1',
      parentId: 'ins', // depth 1
      kind: 'folder',
    });
    // new folder would be at depth 2 = MAX_LIST_DEPTH - 1; not allowed for a folder
    expect(r.ok).toBe(false);
  });

  it('allows folder at depth 1 (can still hold lists)', () => {
    const r = validateParent({
      lists: [f1], // just the top-level folder
      spaceId: 's1',
      parentId: 'ops', // depth 0
      kind: 'folder',
    });
    expect(r.ok).toBe(true);
  });

  it('allows list under folder', () => {
    const r = validateParent({
      lists: [f1],
      spaceId: 's1',
      parentId: 'ops',
      kind: 'list',
    });
    expect(r.ok).toBe(true);
  });
});

// ── validParentOptions ──────────────────────────────────────────────────────

describe('validParentOptions', () => {
  it('returns valid parents for a new list', () => {
    const opts = validParentOptions(threeLevelChain, { spaceId: 's1', kind: 'list' });
    // ops (folder, depth 0) and ins (folder, depth 1) are valid parents for a list
    expect(opts.map((o) => o.id)).toContain('ops');
    expect(opts.map((o) => o.id)).toContain('ins');
  });

  it('excludes a node and its descendants when nodeId is set', () => {
    const opts = validParentOptions(threeLevelChain, { spaceId: 's1', kind: 'folder', nodeId: 'ops' });
    // ops is excluded (self), ins excluded (descendant), mkt excluded (descendant)
    expect(opts.map((o) => o.id)).not.toContain('ops');
    expect(opts.map((o) => o.id)).not.toContain('ins');
    expect(opts.map((o) => o.id)).not.toContain('mkt');
  });
});

// ── pickerOptions ───────────────────────────────────────────────────────────

describe('pickerOptions', () => {
  it('folders are disabled, lists are not', () => {
    const opts = pickerOptions(threeLevelChain);
    const opsOpt = opts.find((o) => o.id === 'ops');
    const mktOpt = opts.find((o) => o.id === 'mkt');
    expect(opsOpt?.disabled).toBe(true);
    expect(opsOpt?.isFolder).toBe(true);
    expect(mktOpt?.disabled).toBe(false);
    expect(mktOpt?.isFolder).toBe(false);
  });

  it('archived nodes are excluded by default', () => {
    const archived = mkList({ id: 'arc', name: 'Archived', archived: true });
    const opts = pickerOptions([...threeLevelChain, archived]);
    expect(opts.find((o) => o.id === 'arc')).toBeUndefined();
  });

  it('archived nodes are included when includeArchived', () => {
    const archived = mkList({ id: 'arc', name: 'Archived', archived: true });
    const opts = pickerOptions([...threeLevelChain, archived], { includeArchived: true });
    expect(opts.find((o) => o.id === 'arc')).toBeDefined();
  });

  it('applies indentation prefix', () => {
    const opts = pickerOptions(threeLevelChain);
    const insOpt = opts.find((o) => o.id === 'ins');
    const mktOpt = opts.find((o) => o.id === 'mkt');
    expect(insOpt?.label).toContain('↳');
    expect(insOpt?.depth).toBe(1);
    expect(mktOpt?.label).toContain('↳');
    expect(mktOpt?.depth).toBe(2);
    // Top-level has no prefix
    const opsOpt = opts.find((o) => o.id === 'ops');
    expect(opsOpt?.label).toBe('Operations');
  });

  it('filters by spaceId', () => {
    const other = mkList({ id: 'x', name: 'X', spaceId: 's2' });
    const opts = pickerOptions([...threeLevelChain, other], { spaceId: 's1' });
    expect(opts.find((o) => o.id === 'x')).toBeUndefined();
  });

  it('non-archived list under archived folder is included', () => {
    const af = mkFolder({ id: 'af', name: 'ArchivedFolder', archived: true });
    const liveChild = mkList({ id: 'lc', name: 'LiveChild', parentListId: 'af' });
    const opts = pickerOptions([af, liveChild]);
    expect(opts.find((o) => o.id === 'lc')).toBeDefined();
    expect(opts.find((o) => o.id === 'af')).toBeUndefined();
  });
});

// ── canArchiveFolder ────────────────────────────────────────────────────────

describe('canArchiveFolder', () => {
  it('allows archiving a folder with all-archived descendants', () => {
    const f = mkFolder({ id: 'f' });
    const c = mkList({ id: 'c', parentListId: 'f', archived: true });
    expect(canArchiveFolder([f, c], 'f').ok).toBe(true);
  });

  it('blocks archiving when a descendant is live', () => {
    const f = mkFolder({ id: 'f' });
    const c = mkList({ id: 'c', parentListId: 'f', archived: false });
    const result = canArchiveFolder([f, c], 'f');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('1 item');
  });

  it('always allows archiving a plain list', () => {
    const l = mkList({ id: 'l' });
    expect(canArchiveFolder([l], 'l').ok).toBe(true);
  });

  it('allows archiving an empty folder', () => {
    const f = mkFolder({ id: 'f' });
    expect(canArchiveFolder([f], 'f').ok).toBe(true);
  });
});

// ── canDeleteFolder ─────────────────────────────────────────────────────────

describe('canDeleteFolder', () => {
  it('allows deleting a node with no children', () => {
    const f = mkFolder({ id: 'f' });
    expect(canDeleteFolder([f], 'f').ok).toBe(true);
  });

  it('blocks deleting when descendants exist', () => {
    const f = mkFolder({ id: 'f' });
    const c = mkList({ id: 'c', parentListId: 'f' });
    const result = canDeleteFolder([f, c], 'f');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('1 item');
  });

  it('blocks deleting a plain list that has sub-lists', () => {
    const result = canDeleteFolder(legacyLists, 'accounting');
    expect(result.ok).toBe(false);
  });
});

// ── Regressions found in PM review ──────────────────────────────────────────

describe('validateParent: moving a populated folder', () => {
  const top = mkFolder({ id: 'top' });
  const other = mkFolder({ id: 'other' });
  const sub = mkFolder({ id: 'sub', parentListId: 'other' });
  const leaf = mkList({ id: 'leaf', parentListId: 'sub' });
  const lists = [top, other, sub, leaf];

  it('allows moving a subfolder (holding a list) under a top-level folder', () => {
    // sub moves under `top`: top(0) > sub(1) > leaf(2) is exactly the allowed shape.
    expect(validateParent({ lists, spaceId: 's1', parentId: 'top', kind: 'folder', nodeId: 'sub' })).toEqual({ ok: true });
  });

  it('rejects moving a top-level folder (with subfolder + list) under another folder', () => {
    const r = validateParent({ lists, spaceId: 's1', parentId: 'top', kind: 'folder', nodeId: 'other' });
    expect(r.ok).toBe(false);
  });
});

describe('orderListsByHierarchy: parent in another space', () => {
  it('treats a node whose parent is in a different space as top-level, once', () => {
    const a = mkFolder({ id: 'a', spaceId: 's1' });
    const b = mkList({ id: 'b', spaceId: 's2', parentListId: 'a' });
    const out = orderListsByHierarchy([a, b]);
    expect(out.map((o) => o.list.id).sort()).toEqual(['a', 'b']);
    expect(out.find((o) => o.list.id === 'b')?.depth).toBe(0);
  });
});

// ── resolveListSelection ───────────────────────────────────────────────────

describe('resolveListSelection', () => {
  it('returns null/undefined for empty string', () => {
    const r = resolveListSelection(threeLevelChain, '');
    expect(r).toEqual({ listId: null, folderId: null, listIds: undefined });
  });

  it('returns null/undefined for unknown id', () => {
    const r = resolveListSelection(threeLevelChain, 'nope');
    expect(r).toEqual({ listId: null, folderId: null, listIds: undefined });
  });

  it('returns single-list mode for a plain list without children', () => {
    const r = resolveListSelection(threeLevelChain, 'mkt');
    expect(r).toEqual({ listId: 'mkt', folderId: null, listIds: undefined });
  });

  it('returns folder mode for a folder', () => {
    const r = resolveListSelection(threeLevelChain, 'ops');
    expect(r.listId).toBeNull();
    expect(r.folderId).toBe('ops');
    expect(r.listIds).toEqual(['mkt']);
  });

  it('returns folder mode for an empty folder', () => {
    const emptyFolder = mkFolder({ id: 'empty', name: 'Empty' });
    const r = resolveListSelection([emptyFolder], 'empty');
    expect(r).toEqual({ listId: null, folderId: 'empty', listIds: [] });
  });

  it('treats a legacy list with sub-lists as folder mode', () => {
    const r = resolveListSelection(legacyLists, 'accounting');
    expect(r.listId).toBeNull();
    expect(r.folderId).toBe('accounting');
    // descendantListIds includes accounting itself (a list) and fom
    expect(r.listIds).toContain('accounting');
    expect(r.listIds).toContain('fom');
  });

  it('treats a sub-folder as folder mode', () => {
    const r = resolveListSelection(threeLevelChain, 'ins');
    expect(r.folderId).toBe('ins');
    expect(r.listIds).toEqual(['mkt']);
  });

  it('nested folder returns all descendant lists', () => {
    const r = resolveListSelection(wideTree, 'wf');
    expect(r.folderId).toBe('wf');
    expect(r.listIds?.sort()).toEqual(['wc1', 'wg']);
  });
});

// ── taskInListScope ────────────────────────────────────────────────────────

describe('taskInListScope', () => {
  it('undefined means no constraint (always true)', () => {
    expect(taskInListScope(undefined, 'any')).toBe(true);
  });

  it('empty array means match nothing', () => {
    expect(taskInListScope([], 'any')).toBe(false);
  });

  it('matches when listId is in the array', () => {
    expect(taskInListScope(['a', 'b'], 'b')).toBe(true);
  });

  it('does not match when listId is absent', () => {
    expect(taskInListScope(['a', 'b'], 'c')).toBe(false);
  });
});

// ── groupByFolderPath ──────────────────────────────────────────────────────

describe('groupByFolderPath', () => {
  const items = [
    { id: '1', listId: 'mkt' },   // list inside ops/ins
    { id: '2', listId: 'wc1' },   // list inside wf
    { id: '3', listId: 'wg' },    // list inside wf/wc2
    { id: '4', listId: null },     // no list
    { id: '5', listId: 'nope' },   // unknown list
  ];
  const allLists = [...threeLevelChain, ...wideTree];

  it('groups items by ancestor path', () => {
    const groups = groupByFolderPath(items, (i) => i.listId, allLists);
    // 'mkt' ancestors: ins, ops -> label 'Operations / Insurance'
    const mktGroup = groups.find((g) => g.items.some((i) => i.id === '1'));
    expect(mktGroup?.label).toBe('Operations / Insurance');
  });

  it('puts items with no ancestors into "No folder"', () => {
    const topList = mkList({ id: 'top', name: 'TopLevel' });
    const groups = groupByFolderPath(
      [{ id: 'x', listId: 'top' }],
      (i) => i.listId,
      [topList],
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].key).toBe('__none__');
    expect(groups[0].label).toBe('No folder');
  });

  it('puts null/unknown list ids into "No folder"', () => {
    const groups = groupByFolderPath(items, (i) => i.listId, allLists);
    const noneGroup = groups.find((g) => g.key === '__none__');
    expect(noneGroup).toBeDefined();
    expect(noneGroup?.items.map((i) => i.id).sort()).toEqual(['4', '5']);
  });

  it('sorts "No folder" last', () => {
    const groups = groupByFolderPath(items, (i) => i.listId, allLists);
    expect(groups[groups.length - 1].key).toBe('__none__');
  });

  it('preserves item order within a group', () => {
    const ordered = [
      { id: 'a', listId: 'mkt' },
      { id: 'b', listId: 'mkt' },
    ];
    const groups = groupByFolderPath(ordered, (i) => i.listId, threeLevelChain);
    expect(groups[0].items.map((i) => i.id)).toEqual(['a', 'b']);
  });

  it('sorts groups alphabetically by label', () => {
    const groups = groupByFolderPath(items, (i) => i.listId, allLists);
    const labels = groups.filter((g) => g.key !== '__none__').map((g) => g.label);
    const sorted = [...labels].sort();
    expect(labels).toEqual(sorted);
  });

  it('handles empty items', () => {
    const groups = groupByFolderPath([], (i: { listId: string }) => i.listId, allLists);
    expect(groups).toEqual([]);
  });

  it('tolerates archived ancestors', () => {
    const archivedFolder = mkFolder({ id: 'af', name: 'ArchivedF', archived: true });
    const child = mkList({ id: 'cl', name: 'Child', parentListId: 'af' });
    const groups = groupByFolderPath(
      [{ id: '1', listId: 'cl' }],
      (i) => i.listId,
      [archivedFolder, child],
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].label).toBe('ArchivedF');
  });
});

describe('sibling ordering option', () => {
  const b = mkList({ id: 'b', name: 'Bravo', order: 0 });
  const a = mkList({ id: 'a', name: 'Alpha', order: 1 });
  const lists = [a, b];

  it("defaults to name order", () => {
    expect(orderListsByHierarchy(lists).map((o) => o.list.id)).toEqual(['a', 'b']);
  });

  it("'order' keeps the admin-defined sequence (what the create picker used before folders)", () => {
    expect(orderListsByHierarchy(lists, 'order').map((o) => o.list.id)).toEqual(['b', 'a']);
    expect(pickerOptions(lists, { sortBy: 'order' }).map((o) => o.id)).toEqual(['b', 'a']);
    expect(pickerOptions(lists).map((o) => o.id)).toEqual(['a', 'b']);
  });
});
