/**
 * Pure helpers for the folder/list hierarchy (no React, no Firestore).
 *
 * The hierarchy lives in `taskLists` documents.  A node with
 * `kind === 'folder'` organises other nodes but never holds tasks.
 * Absent `kind` (the historical default) means 'list'.
 */
import type { TaskList } from '../types';
import { MAX_LIST_DEPTH, isFolder, orderListsByHierarchy } from '../types';

// ── Traversal helpers ───────────────────────────────────────────────────────

/** 0 for a top-level node; cycle-safe (stops on revisit). */
export function listDepth(lists: TaskList[], id: string): number {
  const byId = new Map(lists.map((l) => [l.id, l]));
  let depth = 0;
  const visited = new Set<string>();
  let cur = byId.get(id);
  while (cur?.parentListId && byId.has(cur.parentListId)) {
    if (visited.has(cur.id)) break;
    visited.add(cur.id);
    cur = byId.get(cur.parentListId);
    depth++;
  }
  return depth;
}

/** Parent ids from nearest to farthest; cycle-safe. */
export function ancestorIds(lists: TaskList[], id: string): string[] {
  const byId = new Map(lists.map((l) => [l.id, l]));
  const result: string[] = [];
  const visited = new Set<string>([id]);
  let cur = byId.get(id);
  while (cur?.parentListId && byId.has(cur.parentListId)) {
    if (visited.has(cur.parentListId)) break;
    visited.add(cur.parentListId);
    result.push(cur.parentListId);
    cur = byId.get(cur.parentListId);
  }
  return result;
}

/** All node ids below `id` (any kind); cycle-safe; excludes `id` itself. */
export function descendantIds(lists: TaskList[], id: string): string[] {
  const childrenOf = new Map<string, TaskList[]>();
  for (const l of lists) {
    if (l.parentListId) {
      const bucket = childrenOf.get(l.parentListId) ?? [];
      bucket.push(l);
      childrenOf.set(l.parentListId, bucket);
    }
  }
  const result: string[] = [];
  const visited = new Set<string>();
  const stack = [id];
  for (let cur = stack.pop(); cur !== undefined; cur = stack.pop()) {
    for (const child of childrenOf.get(cur) ?? []) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      result.push(child.id);
      stack.push(child.id);
    }
  }
  return result;
}

/**
 * Only kind != 'folder' nodes below `id`, plus `id` itself if it is a list.
 * Useful for "which lists does this folder contain?" queries.
 */
export function descendantListIds(lists: TaskList[], id: string): string[] {
  const node = lists.find((l) => l.id === id);
  const descs = descendantIds(lists, id);
  const byId = new Map(lists.map((l) => [l.id, l]));
  const result: string[] = [];
  if (node && !isFolder(node)) result.push(id);
  for (const did of descs) {
    const d = byId.get(did);
    if (d && !isFolder(d)) result.push(did);
  }
  return result;
}

/** 0 for a leaf; max distance to any descendant leaf. */
export function subtreeHeight(lists: TaskList[], id: string): number {
  const childrenOf = new Map<string, string[]>();
  for (const l of lists) {
    if (l.parentListId) {
      const bucket = childrenOf.get(l.parentListId) ?? [];
      bucket.push(l.id);
      childrenOf.set(l.parentListId, bucket);
    }
  }
  const visited = new Set<string>();
  function height(nodeId: string): number {
    if (visited.has(nodeId)) return 0; // cycle guard
    visited.add(nodeId);
    const children = childrenOf.get(nodeId);
    if (!children || children.length === 0) return 0;
    let max = 0;
    for (const cid of children) {
      max = Math.max(max, 1 + height(cid));
    }
    return max;
  }
  return height(id);
}

/**
 * Human-readable path from root folder down to the node.
 * e.g. 'Operations / Insurance / Marketing'. Unknown id -> ''.
 */
export function listPathLabel(lists: TaskList[], id: string, sep = ' / '): string {
  const node = lists.find((l) => l.id === id);
  if (!node) return '';
  const ancestors = ancestorIds(lists, id);
  const byId = new Map(lists.map((l) => [l.id, l]));
  const names = ancestors.reverse().map((aid) => byId.get(aid)?.name ?? '');
  names.push(node.name);
  return names.join(sep);
}

// ── Validation ──────────────────────────────────────────────────────────────

type ValidationResult = { ok: true } | { ok: false; reason: string };

/**
 * Check whether `parentId` is a valid parent for a node of the given `kind`
 * in `spaceId`.  `nodeId` is the node being moved/created (null for new).
 */
export function validateParent(args: {
  lists: TaskList[];
  spaceId: string;
  parentId: string | null;
  kind: 'folder' | 'list';
  nodeId?: string | null;
}): ValidationResult {
  const { lists, spaceId, parentId, kind, nodeId } = args;
  if (!parentId) return { ok: true };

  const parent = lists.find((l) => l.id === parentId);
  if (!parent) return { ok: false, reason: 'Parent does not exist.' };
  if (parent.spaceId !== spaceId) return { ok: false, reason: 'Parent is in a different space.' };
  if (parent.archived) return { ok: false, reason: 'Parent is archived.' };

  // A plain list (kind != 'folder') can only be a parent when it is itself
  // top-level AND the child is a list — this preserves legacy sub-list behaviour.
  if (!isFolder(parent)) {
    if (parent.parentListId) {
      return { ok: false, reason: 'Cannot nest under a sub-list.' };
    }
    if (kind === 'folder') {
      return { ok: false, reason: 'Cannot place a folder inside a list.' };
    }
    // list under top-level list = legacy sub-list, allowed
  }

  // Self-reference
  if (nodeId && parentId === nodeId) {
    return { ok: false, reason: 'A node cannot be its own parent.' };
  }

  // Descendant check (cycle prevention)
  if (nodeId) {
    const descs = new Set(descendantIds(lists, nodeId));
    if (descs.has(parentId)) {
      return { ok: false, reason: 'Cannot move a node inside its own descendant.' };
    }
  }

  // Depth check
  const parentDepth = listDepth(lists, parentId);
  const newDepth = parentDepth + 1;
  const nodeHeight = nodeId ? subtreeHeight(lists, nodeId) : 0;

  if (newDepth + nodeHeight > MAX_LIST_DEPTH - 1) {
    return { ok: false, reason: `Would exceed the maximum nesting depth of ${MAX_LIST_DEPTH} levels.` };
  }

  // A folder must not sit at the deepest level (it could never hold a list)
  if (kind === 'folder' && newDepth > MAX_LIST_DEPTH - 2) {
    return { ok: false, reason: 'A folder at this depth could never contain a list.' };
  }

  return { ok: true };
}

/**
 * Nodes (hierarchy-ordered) that are valid parents for a node of the given
 * `kind` in `spaceId`. For use in "Inside folder" selects.
 */
export function validParentOptions(
  lists: TaskList[],
  opts: { spaceId: string; kind: 'folder' | 'list'; nodeId?: string | null },
): TaskList[] {
  const spaceLists = lists.filter((l) => l.spaceId === opts.spaceId);
  const ordered = orderListsByHierarchy(spaceLists, 'order');
  return ordered
    .map((r) => r.list)
    .filter((l) => {
      const v = validateParent({
        lists,
        spaceId: opts.spaceId,
        parentId: l.id,
        kind: opts.kind,
        nodeId: opts.nodeId,
      });
      return v.ok;
    });
}

// ── Picker helpers ──────────────────────────────────────────────────────────

export interface PickerOption {
  id: string;
  label: string;
  depth: number;
  isFolder: boolean;
  disabled: boolean;
}

/**
 * Hierarchy-ordered rows for native `<select>` elements.
 * Folders are `disabled: true` (a task cannot live in a folder).
 * Archived nodes are excluded unless `includeArchived`.
 * A non-archived list under an archived folder is still included.
 */
export function pickerOptions(
  lists: TaskList[],
  opts?: { spaceId?: string; includeArchived?: boolean; sortBy?: 'name' | 'order' },
): PickerOption[] {
  let filtered = opts?.spaceId ? lists.filter((l) => l.spaceId === opts.spaceId) : lists;
  if (!opts?.includeArchived) {
    filtered = filtered.filter((l) => !l.archived || !isFolder(l));
    // Also keep non-archived lists whose parent is archived (the filter above
    // already keeps them since they're not archived).
  }
  const ordered = orderListsByHierarchy(filtered, opts?.sortBy ?? 'name');
  const result: PickerOption[] = [];
  for (const { list, depth } of ordered) {
    if (!opts?.includeArchived && list.archived) continue;
    const isFolderNode = isFolder(list);
    const prefix = depth > 0 ? '\u2007\u2007'.repeat(depth) + '↳ ' : '';
    result.push({
      id: list.id,
      label: `${prefix}${list.name}`,
      depth,
      isFolder: isFolderNode,
      disabled: isFolderNode,
    });
  }
  return result;
}

// ── Archive / Delete guards ─────────────────────────────────────────────────

/**
 * A folder can only be archived when every descendant is already archived.
 * Plain lists are unaffected (this is only for folders).
 */
export function canArchiveFolder(
  lists: TaskList[],
  id: string,
): ValidationResult {
  const node = lists.find((l) => l.id === id);
  if (!node) return { ok: false, reason: 'Node not found.' };
  if (!isFolder(node)) return { ok: true }; // plain lists always ok

  const descs = descendantIds(lists, id);
  const byId = new Map(lists.map((l) => [l.id, l]));
  const liveCount = descs.filter((did) => {
    const d = byId.get(did);
    return d && !d.archived;
  }).length;

  if (liveCount > 0) {
    return {
      ok: false,
      reason: `Archive or move the ${liveCount} item(s) inside this folder first.`,
    };
  }
  return { ok: true };
}

/**
 * A folder (or list) cannot be deleted while it has ANY descendant.
 */
export function canDeleteFolder(
  lists: TaskList[],
  id: string,
): ValidationResult {
  const descs = descendantIds(lists, id);
  if (descs.length > 0) {
    return {
      ok: false,
      reason: `Move or delete the ${descs.length} item(s) inside first.`,
    };
  }
  return { ok: true };
}

// ── Selection / filtering helpers ──────────────────────────────────────────

/**
 * Resolve a user's list/folder selection into a shape that callers can pass
 * straight to TaskFilter.
 *
 * - `''` or unknown id  → all lists (no constraint).
 * - A plain list with no children → single-list mode (today's exact behaviour).
 * - A folder, or a list that has sub-lists → folder mode: `listIds` is every
 *   descendant list (may be `[]` for an empty folder, which means "match nothing").
 */
export function resolveListSelection(
  lists: TaskList[],
  selectedId: string,
): { listId: string | null; folderId: string | null; listIds: string[] | undefined } {
  if (!selectedId) return { listId: null, folderId: null, listIds: undefined };

  const node = lists.find((l) => l.id === selectedId);
  if (!node) return { listId: null, folderId: null, listIds: undefined };

  const hasChildren = lists.some((l) => l.parentListId === selectedId);
  if (isFolder(node) || hasChildren) {
    return { listId: null, folderId: selectedId, listIds: descendantListIds(lists, selectedId) };
  }

  return { listId: selectedId, folderId: null, listIds: undefined };
}

/**
 * Does a task's listId fall within the resolved scope?
 * - `undefined` → no constraint, always true.
 * - An array → `listIds.includes(taskListId)` (empty array = match nothing).
 */
export function taskInListScope(listIds: string[] | undefined, taskListId: string): boolean {
  if (listIds === undefined) return true;
  return listIds.includes(taskListId);
}

/**
 * Group items by the folder path of their associated list.
 *
 * The group key/label is the ancestor chain of the list (excluding the list
 * itself) joined with ' / '.  Items whose list has no ancestors, or whose
 * list id is unknown, land in a 'No folder' group (key `'__none__'`).
 *
 * Groups are sorted alphabetically by label, with 'No folder' last.
 * Item order within a group is preserved.
 */
export function groupByFolderPath<T>(
  items: T[],
  getListId: (item: T) => string | null | undefined,
  lists: TaskList[],
): { key: string; label: string; items: T[] }[] {
  const byId = new Map(lists.map((l) => [l.id, l]));
  const groups = new Map<string, { key: string; label: string; items: T[] }>();

  for (const item of items) {
    const lid = getListId(item);
    let key = '__none__';
    let label = 'No folder';

    if (lid && byId.has(lid)) {
      const ancestors = ancestorIds(lists, lid);
      if (ancestors.length > 0) {
        const names = ancestors.reverse().map((aid) => byId.get(aid)?.name ?? '?');
        label = names.join(' / ');
        key = ancestors.join('/');
      }
    }

    let group = groups.get(key);
    if (!group) {
      group = { key, label, items: [] };
      groups.set(key, group);
    }
    group.items.push(item);
  }

  return [...groups.values()].sort((a, b) => {
    if (a.key === '__none__') return 1;
    if (b.key === '__none__') return -1;
    return a.label.localeCompare(b.label);
  });
}
