import type { TaskFilter } from '../types';

/**
 * The list filter only applies inside a space. When the space picker is on
 * screen and no space is chosen, the list picker is locked ("Pick a space
 * first"). With a single space (picker hidden) there is nothing to pick, so
 * the list picker stays usable.
 */
export function isListFilterLocked(spacePickerShown: boolean, spaceId: string | null | undefined): boolean {
  return spacePickerShown && !spaceId;
}

/** True when any list/folder selection is set on the filter. */
export function hasListSelection(filter: TaskFilter): boolean {
  return Boolean(filter.listId) || Boolean(filter.folderId) || filter.listIds !== undefined;
}

/** The same filter with the list/folder selection cleared. Returns the input unchanged when nothing is set. */
export function clearListSelection(filter: TaskFilter): TaskFilter {
  if (!hasListSelection(filter)) return filter;
  return { ...filter, listId: null, folderId: null, listIds: undefined };
}

/** A space change (including back to All) always resets the list to All lists. */
export function withSpace(filter: TaskFilter, spaceId: string | null): TaskFilter {
  return { ...filter, spaceId, listId: null, folderId: null, listIds: undefined };
}
