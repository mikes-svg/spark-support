import { useEffect, useState } from 'react';
import { doc, setDoc, updateDoc, serverTimestamp, collection } from 'firebase/firestore';
import { Plus, Trash2, ChevronUp, ChevronDown, LayoutTemplate } from 'lucide-react';
import { db } from '../../lib/firebase';
import { DD_ITEMS, fetchDdItems, seedDdItems, deleteRows, orderBetween, isTaskDone } from '../../lib/onboarding';
import { DD_STATUSES } from '../../types';
import type { DdStatus, OnboardingDdItem } from '../../types';
import { createDdTemplate, newDdTemplateItem, saveDdTemplate, DD_TEMPLATE_LABEL, type DdTemplate } from '../../lib/ddTemplates';
import { PageSpinner } from '../PageSpinner';
import { ConfirmModal } from '../ConfirmModal';
import { Modal } from '../Modal';
import { EditableText } from './ChecklistTable';

const STATUS_STYLES: Record<DdStatus, string> = {
  Outstanding: 'bg-gray-100 text-gray-700 border-gray-200',
  'To Review': 'bg-amber-100 text-amber-800 border-amber-200',
  Complete: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  'N/A': 'bg-gray-700 text-white border-gray-700',
};

/**
 * The seller's due-diligence request list for one property: each document
 * asked for, whether it has come in, and notes on it. A property with no list
 * yet offers to start one from a DD Materials template.
 */
export function DdMaterialsPanel({ propertyId, propertyName, canEdit, canManageTemplates, templates, onTemplatesChange }: {
  propertyId: string;
  propertyName: string;
  canEdit: boolean;
  /** Superadmins may save this list as a DD Materials template. */
  canManageTemplates: boolean;
  templates: DdTemplate[];
  onTemplatesChange: (next: DdTemplate[]) => void;
}) {
  const [items, setItems] = useState<OnboardingDdItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<OnboardingDdItem | null>(null);
  const [applyTemplateId, setApplyTemplateId] = useState('');
  const [applying, setApplying] = useState(false);
  const [showSave, setShowSave] = useState(false);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [saveMode, setSaveMode] = useState<'new' | 'replace'>('new');
  const [saveName, setSaveName] = useState('');
  const [replaceId, setReplaceId] = useState('');
  const [successNotice, setSuccessNotice] = useState('');
  const applyTemplate = templates.find((t) => t.id === applyTemplateId) ?? templates[0] ?? null;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    (async () => {
      try {
        const rows = await fetchDdItems(propertyId);
        if (!cancelled) setItems(rows);
      } catch (err) {
        console.error('Failed to load DD materials:', err);
        if (!cancelled) setError('Could not load the DD materials list. Please refresh.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [propertyId]);

  /** Fill the empty list from the chosen template. */
  const handleApplyTemplate = async () => {
    if (!applyTemplate) return;
    setApplying(true);
    setError('');
    try {
      setItems(await seedDdItems(propertyId, applyTemplate.items));
    } catch (err) {
      console.error('Failed to apply DD template:', err);
      setError('Could not apply that template. Please try again.');
    } finally {
      setApplying(false);
    }
  };

  const openSaveTemplate = () => {
    setSuccessNotice('');
    setSaveMode('new');
    setSaveName(propertyName);
    setReplaceId(templates[0]?.id ?? '');
    setShowSave(true);
  };

  /** Save this list's items as a new template, or over an existing one. */
  const confirmSaveTemplate = async () => {
    if (saveMode === 'new' && !saveName.trim()) return;
    const replaced = templates.find((t) => t.id === replaceId);
    if (saveMode === 'replace' && !replaced) return;
    setShowSave(false);
    setSavingTemplate(true);
    setError('');
    setSuccessNotice('');
    try {
      if (saveMode === 'new') {
        const created = await createDdTemplate(saveName.trim(), items);
        onTemplatesChange([...templates, created]);
        setSuccessNotice(`Saved “${propertyName}” as a new ${DD_TEMPLATE_LABEL} template, “${created.name}”.`);
      } else if (replaced) {
        const next = { ...replaced, items: items.map((i) => newDdTemplateItem(i.item)) };
        await saveDdTemplate(next);
        onTemplatesChange(templates.map((t) => (t.id === next.id ? next : t)));
        setSuccessNotice(`The “${replaced.name}” ${DD_TEMPLATE_LABEL} template was replaced with “${propertyName}”'s list. Existing properties are unchanged.`);
      }
    } catch (err) {
      console.error('Failed to save DD list as template:', err);
      setError('Could not save this list as a template. Please try again.');
    } finally {
      setSavingTemplate(false);
    }
  };

  /** Optimistically apply a patch, rolling back if the write fails. */
  const patchItem = async (item: OnboardingDdItem, patch: Partial<OnboardingDdItem>) => {
    if (!db) return;
    setError('');
    setItems((prev) => prev.map((i) => (i.id === item.id ? { ...i, ...patch } : i)));
    try {
      await updateDoc(doc(db, DD_ITEMS, item.id), { ...patch, updatedAt: serverTimestamp() });
    } catch (err) {
      console.error('Failed to update DD item:', err);
      setItems((prev) => prev.map((i) => (i.id === item.id ? item : i)));
      setError('Could not save that change. Please try again.');
    }
  };

  const addItem = async () => {
    if (!db) return;
    setError('');
    const last = items[items.length - 1];
    const ref = doc(collection(db, DD_ITEMS));
    const item: OnboardingDdItem = {
      id: ref.id,
      propertyId,
      order: orderBetween(last?.order ?? null, null),
      item: '',
      status: 'Outstanding',
      notes: '',
    };
    setItems((prev) => [...prev, item]);
    try {
      const { id: _id, ...data } = item;
      await setDoc(ref, { ...data, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
    } catch (err) {
      console.error('Failed to add DD item:', err);
      setItems((prev) => prev.filter((i) => i.id !== item.id));
      setError('Could not add that item. Please try again.');
    }
  };

  const moveItem = async (index: number, direction: -1 | 1) => {
    const a = items[index];
    const b = items[index + direction];
    if (!a || !b) return;
    // Swap the two sort keys; both writes go through patchItem's rollback.
    setItems((prev) => {
      const next = [...prev];
      next[index] = { ...b, order: a.order };
      next[index + direction] = { ...a, order: b.order };
      return next;
    });
    await Promise.all([patchItem(a, { order: b.order }), patchItem(b, { order: a.order })]);
    setItems((prev) => [...prev].sort((x, y) => x.order - y.order));
  };

  const confirmDelete = async () => {
    const target = deleteTarget;
    setDeleteTarget(null);
    if (!target) return;
    const before = items;
    setItems((prev) => prev.filter((i) => i.id !== target.id));
    try {
      await deleteRows(DD_ITEMS, [target]);
    } catch (err) {
      console.error('Failed to delete DD item:', err);
      setItems(before);
      setError('Could not delete that item. Please try again.');
    }
  };

  if (loading) return <PageSpinner />;

  const doneCount = items.filter(isTaskDone).length;
  const counts = DD_STATUSES.map((s) => ({ status: s, count: items.filter((i) => i.status === s).length }));

  return (
    <div className="space-y-6">
      {successNotice && (
        <p className="text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 px-4 py-3 rounded-md" role="status">{successNotice}</p>
      )}
      {error && (
        <p className="text-sm text-red-700 bg-red-50 border border-red-200 px-4 py-3 rounded-md" role="alert">{error}</p>
      )}

      <div className="bg-white shadow-sm rounded-xl border border-gray-200 p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h1 className="text-2xl font-serif font-semibold text-gray-900">{propertyName}</h1>
            <p className="mt-1 text-sm text-gray-500">
              DD request list · {doneCount} of {items.length} items complete or N/A
            </p>
          </div>
          {canManageTemplates && (
            <button
              onClick={openSaveTemplate}
              disabled={savingTemplate || items.length === 0}
              title={`Save this list as a ${DD_TEMPLATE_LABEL} template`}
              className="inline-flex items-center px-3 py-2 border border-gray-300 text-sm font-medium rounded-md text-gray-700 bg-white hover:bg-gray-50 shadow-sm transition-colors disabled:opacity-50"
            >
              <LayoutTemplate className="h-4 w-4 mr-2" />
              {savingTemplate ? 'Saving…' : 'Save as Template'}
            </button>
          )}
        </div>
        <div className="w-full bg-gray-100 rounded-full h-2 overflow-hidden">
          <div
            className="bg-brand-dark h-2 rounded-full transition-all"
            style={{ width: items.length ? `${Math.round((doneCount / items.length) * 100)}%` : '0%' }}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          {counts.map(({ status, count }) => (
            <span key={status} className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium ${STATUS_STYLES[status]}`}>
              {status}<span className="tabular-nums">{count}</span>
            </span>
          ))}
        </div>
      </div>

      {items.length === 0 && canEdit && applyTemplate && (
        <div className="bg-white shadow-sm rounded-xl border border-gray-200 p-6 flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-[14rem]">
            <label htmlFor="apply-dd-template" className="block text-sm font-medium text-gray-700 mb-1">
              Start this DD Materials list from a template
            </label>
            <select
              id="apply-dd-template"
              value={applyTemplate.id}
              onChange={(e) => setApplyTemplateId(e.target.value)}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-dark"
            >
              {templates.map((t) => (
                <option key={t.id} value={t.id}>{t.name}</option>
              ))}
            </select>
          </div>
          <button
            onClick={handleApplyTemplate}
            disabled={applying}
            className="px-5 py-2 text-sm font-medium rounded-lg bg-brand-dark text-white hover:bg-[#05391B] disabled:opacity-50 transition-colors"
          >
            {applying ? 'Applying…' : 'Apply Template'}
          </button>
        </div>
      )}

      <div className="bg-white shadow-sm rounded-xl border border-gray-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200">
            <thead className="bg-white">
              <tr>
                {['#', 'Item', 'Status', 'Notes'].map((h) => (
                  <th key={h} scope="col" className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider whitespace-nowrap">
                    {h}
                  </th>
                ))}
                {canEdit && <th scope="col" className="px-4 py-3 w-px"><span className="sr-only">Actions</span></th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {items.length === 0 && (
                <tr>
                  <td colSpan={canEdit ? 5 : 4} className="px-6 py-12 text-center text-sm text-gray-500">
                    No DD materials list has been set up for this property yet.
                  </td>
                </tr>
              )}
              {items.map((item, index) => {
                // Numbers come from position, like the onboarding checklist, so
                // they stay sequential through adds, deletes and moves.
                const number = index + 1;
                return (
                  <tr key={item.id} className="group hover:bg-gray-50/60">
                    <td className="px-3 py-1.5 align-top">
                      <span className="inline-block px-2 py-1 text-xs tabular-nums text-gray-500">{number}</span>
                    </td>
                    <td className="px-4 py-1.5 align-top min-w-[24rem] w-1/2">
                      <EditableText
                        value={item.item}
                        disabled={!canEdit}
                        textarea
                        placeholder="Document requested"
                        ariaLabel={`DD item ${number}`}
                        onCommit={(next) => patchItem(item, { item: next })}
                        className="text-gray-900"
                      />
                    </td>
                    <td className="px-4 py-1.5 align-top">
                      <select
                        value={item.status}
                        disabled={!canEdit}
                        aria-label={`Status for DD item ${number}`}
                        onChange={(e) => patchItem(item, { status: e.target.value as DdStatus })}
                        className={`rounded-full border px-2.5 py-1 text-xs font-medium focus:outline-none focus:ring-2 focus:ring-brand-dark ${STATUS_STYLES[item.status]}`}
                      >
                        {DD_STATUSES.map((s) => (
                          <option key={s} value={s}>{s}</option>
                        ))}
                      </select>
                    </td>
                    <td className="px-4 py-1.5 align-top min-w-[14rem]">
                      <EditableText
                        value={item.notes}
                        disabled={!canEdit}
                        textarea
                        placeholder="—"
                        ariaLabel={`Notes for DD item ${number}`}
                        onCommit={(notes) => patchItem(item, { notes })}
                        className="text-gray-600"
                      />
                    </td>
                    {canEdit && (
                      <td className="px-2 py-1.5 align-top whitespace-nowrap">
                        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                          <button
                            onClick={() => moveItem(index, -1)}
                            disabled={index === 0}
                            title="Move up"
                            aria-label={`Move DD item ${number} up`}
                            className="p-1 text-gray-400 hover:text-brand-dark disabled:opacity-30 disabled:hover:text-gray-400"
                          >
                            <ChevronUp className="h-4 w-4" />
                          </button>
                          <button
                            onClick={() => moveItem(index, 1)}
                            disabled={index === items.length - 1}
                            title="Move down"
                            aria-label={`Move DD item ${number} down`}
                            className="p-1 text-gray-400 hover:text-brand-dark disabled:opacity-30 disabled:hover:text-gray-400"
                          >
                            <ChevronDown className="h-4 w-4" />
                          </button>
                          <button
                            onClick={() => setDeleteTarget(item)}
                            title="Delete item"
                            aria-label={`Delete DD item ${number}`}
                            className="p-1 text-red-400 hover:text-red-600"
                          >
                            <Trash2 className="h-4 w-4" />
                          </button>
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {canEdit && (
          <div className="border-t border-gray-100 px-4 py-2">
            <button
              onClick={addItem}
              className="inline-flex items-center px-2 py-1 text-sm font-medium text-gray-600 hover:text-brand-dark"
            >
              <Plus className="h-4 w-4 mr-1" />Add item
            </button>
          </div>
        )}
      </div>

      <Modal open={showSave} onClose={() => setShowSave(false)} labelledBy="save-dd-template-title" widthClass="max-w-md">
        <div className="px-6 py-5 border-b border-gray-200">
          <h3 id="save-dd-template-title" className="text-lg font-serif font-semibold text-gray-900">Save as {DD_TEMPLATE_LABEL} Template</h3>
          <p className="mt-1 text-sm text-gray-500">
            The {items.length} items carry over in order; statuses and notes don't. Existing properties keep their lists.
          </p>
        </div>
        <div className="p-6 space-y-4">
          <label className="flex items-start gap-2 text-sm text-gray-700">
            <input type="radio" name="save-dd-mode" checked={saveMode === 'new'} onChange={() => setSaveMode('new')} className="mt-1" />
            <span className="flex-1">
              Save as a new template
              <input
                aria-label="New template name"
                value={saveName}
                onFocus={() => setSaveMode('new')}
                onChange={(e) => setSaveName(e.target.value)}
                className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-dark"
              />
            </span>
          </label>
          {templates.length > 0 && (
            <label className="flex items-start gap-2 text-sm text-gray-700">
              <input type="radio" name="save-dd-mode" checked={saveMode === 'replace'} onChange={() => setSaveMode('replace')} className="mt-1" />
              <span className="flex-1">
                Replace an existing template
                <select
                  aria-label="Template to replace"
                  value={replaceId}
                  onFocus={() => setSaveMode('replace')}
                  onChange={(e) => setReplaceId(e.target.value)}
                  className="mt-1 w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-dark"
                >
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>{t.name}</option>
                  ))}
                </select>
              </span>
            </label>
          )}
        </div>
        <div className="px-6 py-4 border-t border-gray-200 flex justify-end gap-3 bg-gray-50/50">
          <button onClick={() => setShowSave(false)} className="px-4 py-2 text-sm font-medium text-gray-700 hover:text-gray-900">Cancel</button>
          <button
            onClick={confirmSaveTemplate}
            disabled={saveMode === 'new' ? !saveName.trim() : !replaceId}
            className="px-5 py-2 text-sm font-medium rounded-lg bg-brand-dark text-white hover:bg-[#05391B] disabled:opacity-50 transition-colors"
          >
            {saveMode === 'new' ? 'Create Template' : 'Replace Template'}
          </button>
        </div>
      </Modal>

      <ConfirmModal
        open={deleteTarget !== null}
        title="Delete DD item"
        message={`Delete “${deleteTarget?.item.slice(0, 80) || 'this item'}${(deleteTarget?.item.length ?? 0) > 80 ? '…' : ''}”?`}
        confirmLabel="Delete"
        danger
        onConfirm={confirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
