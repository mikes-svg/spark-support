import { describe, expect, it } from 'vitest';
import { clearListSelection, hasListSelection, isListFilterLocked, withSpace } from './taskFilterScope';

describe('isListFilterLocked', () => {
  it('locks the list picker when the space picker is shown and no space is picked', () => {
    expect(isListFilterLocked(true, null)).toBe(true);
    expect(isListFilterLocked(true, undefined)).toBe(true);
    expect(isListFilterLocked(true, '')).toBe(true);
  });
  it('unlocks once a space is picked', () => {
    expect(isListFilterLocked(true, 's1')).toBe(false);
  });
  it('never locks when there is no space picker (single space or hidden)', () => {
    expect(isListFilterLocked(false, null)).toBe(false);
  });
});

describe('clearListSelection', () => {
  it('clears listId, folderId and listIds and keeps the rest', () => {
    const out = clearListSelection({ listId: 'l1', folderId: 'f1', listIds: ['l1'], search: 'x', assigneeIds: ['u1'] });
    expect(out).toEqual({ listId: null, folderId: null, listIds: undefined, search: 'x', assigneeIds: ['u1'] });
  });
  it('treats an empty-folder selection (listIds: []) as a selection', () => {
    expect(hasListSelection({ listIds: [] })).toBe(true);
    expect(clearListSelection({ listIds: [] }).listIds).toBeUndefined();
  });
  it('returns the same object when nothing is selected (no re-render loop)', () => {
    const f = { search: 'x', listId: null };
    expect(clearListSelection(f)).toBe(f);
  });
});

describe('withSpace', () => {
  it('resets the list when switching to a different space', () => {
    expect(withSpace({ spaceId: 's1', listId: 'l1', folderId: null, listIds: undefined }, 's2'))
      .toEqual({ spaceId: 's2', listId: null, folderId: null, listIds: undefined });
  });
  it('resets the list when going back to All spaces', () => {
    const out = withSpace({ spaceId: 's1', folderId: 'f1', listIds: ['l1', 'l2'], search: 'q' }, null);
    expect(out).toEqual({ spaceId: null, listId: null, folderId: null, listIds: undefined, search: 'q' });
  });
});
