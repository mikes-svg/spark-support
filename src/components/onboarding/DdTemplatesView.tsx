import { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { ChevronDown, ChevronUp, ClipboardList, Plus, Trash2 } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { isSuperadminRole } from '../../types';
import { CHECKLISTS, CHECKLIST_KINDS } from '../../lib/onboarding';
import {
  DD_TEMPLATE_KIND,
  DD_TEMPLATE_LABEL,
  createDdTemplate,
  deleteDdTemplate,
  fetchDdTemplates,
  newDdTemplateItem,
  saveDdTemplate,
  type DdTemplate,
  type DdTemplateItem,
} from '../../lib/ddTemplates';
import { PageSpinner } from '../PageSpinner';
import { Modal } from '../Modal';
import { ConfirmModal } from '../ConfirmModal';
import { EditableText } from './ChecklistTable';

const KIND_TABS = [
  ...CHECKLIST_KINDS.map((k) => ({ key: k as string, label: CHECKLISTS[k].label })),
  { key: DD_TEMPLATE_KIND, label: DD_TEMPLATE_LABEL },
];

/** The Templates page's switch between the lists that have templates. */
export function TemplateKindTabs({ active }: { active: string }) {
  const navigate = useNavigate();
  return (
    <div className="inline-flex rounded-lg border border-gray-200 bg-gray-50 p-1">
      {KIND_TABS.map(({ key, label }) => (
        <button
          key={key}
          onClick={() => navigate(`/onboarding/templates/${key}`)}
          className={`px-4 py-1.5 text-sm font-medium rounded-md transition-colors ${
            active === key ? 'bg-brand-dark text-white shadow-sm' : 'text-gray-600 hover:text-gray-900'
          }`}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

const BASE = `/onboarding/templates/${DD_TEMPLATE_KIND}`;

/**
 * The DD Materials templates: named seller request lists, each an ordered set
 * of documents to ask for. Linkable as /onboarding/templates/dd/:templateId.
 */
export function DdTemplatesView() {
  const { user } = useAuth();
  const canEdit = isSuperadminRole(user?.role);
  const navigate = useNavigate();
  const params = useParams<{ templateId?: string }>();

  const [templates, setTemplates] = useState<DdTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);

  const [nameDraft, setNameDraft] = useState('');
  const [showNew, setShowNew] = useState(false);
  const [newName, setNewName] = useState('');
  const [copyFromId, setCopyFromId] = useState('');
  const [creating, setCreating] = useState(false);
  const [deleteItemTarget, setDeleteItemTarget] = useState<DdTemplateItem | null>(null);
  const [deleteTemplateTarget, setDeleteTemplateTarget] = useState<DdTemplate | null>(null);

  const template = templates.find((t) => t.id === params.templateId) ?? null;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    (async () => {
      try {
        const list = await fetchDdTemplates();
        if (!cancelled) setTemplates(list);
      } catch (err) {
        console.error('Failed to load DD Materials templates:', err);
        if (!cancelled) setLoadError('Could not load the templates.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [reloadKey]);

  // Land on a template: the URL is the source of truth, like the checklist templates.
  useEffect(() => {
    if (loading || template || templates.length === 0) return;
    navigate(`${BASE}/${templates[0].id}`, { replace: true });
  }, [loading, template, templates, navigate]);

  useEffect(() => {
    if (template) setNameDraft(template.name);
    // Only a different template resets the draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [template?.id]);

  /** Optimistically replace a template, rolling back if the save fails. */
  const save = async (next: DdTemplate, failure: string) => {
    const previous = templates;
    setActionError('');
    setTemplates((prev) => prev.map((t) => (t.id === next.id ? next : t)));
    try {
      await saveDdTemplate(next);
    } catch (err) {
      console.error('Failed to save DD Materials template:', err);
      setTemplates(previous);
      setActionError(failure);
    }
  };

  const setItems = (items: DdTemplateItem[], failure = 'Could not save that change. Please try again.') => {
    if (template) save({ ...template, items }, failure);
  };

  const moveItem = (index: number, direction: -1 | 1) => {
    if (!template) return;
    const items = [...template.items];
    const target = index + direction;
    if (target < 0 || target >= items.length) return;
    [items[index], items[target]] = [items[target], items[index]];
    setItems(items, 'Could not reorder the items. Please try again.');
  };

  const commitRename = () => {
    if (!template) return;
    const name = nameDraft.trim();
    if (!name || name === template.name) { setNameDraft(template.name); return; }
    save({ ...template, name }, 'Could not rename the template. Please try again.');
  };

  const openNew = () => {
    setNewName('');
    setCopyFromId(template?.id ?? '');
    setShowNew(true);
  };

  const handleCreate = async () => {
    const name = newName.trim();
    if (!name) return;
    setCreating(true);
    setActionError('');
    try {
      const source = templates.find((t) => t.id === copyFromId)?.items ?? [];
      const created = await createDdTemplate(name, source);
      setTemplates((prev) => [...prev, created]);
      setShowNew(false);
      navigate(`${BASE}/${created.id}`);
    } catch (err) {
      console.error('Failed to create DD Materials template:', err);
      setActionError('Could not create the template. Please try again.');
    } finally {
      setCreating(false);
    }
  };

  const confirmDeleteTemplate = async () => {
    const target = deleteTemplateTarget;
    setDeleteTemplateTarget(null);
    if (!target) return;
    const previous = templates;
    setActionError('');
    setTemplates((prev) => prev.filter((t) => t.id !== target.id));
    try {
      await deleteDdTemplate(target.id);
      const next = previous.find((t) => t.id !== target.id);
      navigate(next ? `${BASE}/${next.id}` : BASE, { replace: true });
    } catch (err) {
      console.error('Failed to delete DD Materials template:', err);
      setTemplates(previous);
      setActionError('Could not delete the template. Please try again.');
    }
  };

  const confirmDeleteItem = () => {
    const target = deleteItemTarget;
    setDeleteItemTarget(null);
    if (!target || !template) return;
    setItems(template.items.filter((i) => i.id !== target.id), 'Could not delete that item. Please try again.');
  };

  return (
    <div className="space-y-6">
      {loadError && (
        <div
          className="flex flex-wrap items-center justify-between gap-3 text-sm text-red-700 bg-red-50 border border-red-200 px-4 py-3 rounded-md"
          role="alert"
        >
          <span>{loadError}</span>
          <button
            type="button"
            onClick={() => setReloadKey((k) => k + 1)}
            className="inline-flex items-center px-3 py-1.5 text-sm font-medium rounded-md border border-red-300 bg-white text-red-700 hover:bg-red-100 transition-colors"
          >
            Retry
          </button>
        </div>
      )}
      {actionError && (
        <p className="text-sm text-red-700 bg-red-50 border border-red-200 px-4 py-3 rounded-md" role="alert">{actionError}</p>
      )}

      <TemplateKindTabs active={DD_TEMPLATE_KIND} />

      {loading ? (
        <PageSpinner />
      ) : (
        <>
          {/* Template tabs */}
          <div className="flex items-end gap-2 border-b border-gray-200 overflow-x-auto pb-px">
            {templates.map((t) => {
              const active = t.id === template?.id;
              return (
                <button
                  key={t.id}
                  onClick={() => navigate(`${BASE}/${t.id}`)}
                  className={`px-4 py-2 text-sm font-medium rounded-t-lg border border-b-0 whitespace-nowrap transition-colors ${
                    active
                      ? 'bg-white border-gray-200 text-brand-dark -mb-px'
                      : 'bg-gray-50 border-transparent text-gray-500 hover:text-gray-800 hover:bg-gray-100'
                  }`}
                >
                  {t.name}
                </button>
              );
            })}
            {canEdit && (
              <button
                onClick={openNew}
                className="px-3 py-2 text-sm font-medium text-gray-600 hover:text-brand-dark whitespace-nowrap"
              >
                <Plus className="h-4 w-4 inline -mt-0.5 mr-1" />New Template
              </button>
            )}
          </div>

          {template && (
            <>
              <div className="bg-white shadow-sm rounded-xl border border-gray-200 p-6 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="min-w-0 flex-1">
                    <label htmlFor="dd-template-name" className="block text-xs font-medium text-gray-500 uppercase tracking-wider mb-1">
                      {DD_TEMPLATE_LABEL} template
                    </label>
                    <input
                      id="dd-template-name"
                      value={nameDraft}
                      disabled={!canEdit}
                      onChange={(e) => setNameDraft(e.target.value)}
                      onBlur={commitRename}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                        if (e.key === 'Escape') setNameDraft(template.name);
                      }}
                      className="w-full max-w-md text-2xl font-serif font-semibold text-gray-900 bg-transparent border border-transparent rounded px-1 -mx-1 hover:border-gray-300 focus:border-brand-dark focus:bg-white focus:outline-none focus:ring-1 focus:ring-brand-dark disabled:hover:border-transparent"
                    />
                  </div>
                  {canEdit && (
                    <button
                      onClick={() => setDeleteTemplateTarget(template)}
                      aria-label={`Delete template ${template.name}`}
                      title="Delete template"
                      className="p-2 text-red-400 hover:text-red-600 transition-colors"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
                <p className="text-sm text-gray-500">
                  Pick this template when creating a property, or apply it to a property whose {DD_TEMPLATE_LABEL} list is empty.
                  Edits only affect properties set up afterwards — existing lists are never changed.
                </p>
                <p className="text-xs text-gray-600">
                  {template.items.length} {template.items.length === 1 ? 'item' : 'items'}
                </p>
              </div>

              <div className="bg-white shadow-sm rounded-xl border border-gray-200 overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="min-w-full divide-y divide-gray-200">
                    <thead className="bg-white">
                      <tr>
                        <th scope="col" className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider w-px">#</th>
                        <th scope="col" className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider">Item</th>
                        {canEdit && <th scope="col" className="px-4 py-3 w-px"><span className="sr-only">Actions</span></th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gray-100">
                      {template.items.length === 0 && (
                        <tr>
                          <td colSpan={canEdit ? 3 : 2} className="px-6 py-12 text-center text-sm text-gray-500">
                            <ClipboardList className="h-10 w-10 mx-auto text-gray-300 mb-3" />
                            {canEdit ? 'No items yet. Add the first document to request.' : 'This template is empty.'}
                          </td>
                        </tr>
                      )}
                      {template.items.map((item, index) => {
                        const number = index + 1;
                        return (
                          <tr key={item.id} className="group hover:bg-gray-50/60">
                            <td className="px-3 py-1.5 align-top">
                              <span className="inline-block px-2 py-1 text-xs tabular-nums text-gray-500">{number}</span>
                            </td>
                            <td className="px-4 py-1.5 align-top">
                              <EditableText
                                value={item.item}
                                disabled={!canEdit}
                                textarea
                                placeholder="Document requested"
                                ariaLabel={`Template item ${number}`}
                                onCommit={(next) =>
                                  setItems(template.items.map((i) => (i.id === item.id ? { ...i, item: next } : i)))
                                }
                                className="text-gray-900"
                              />
                            </td>
                            {canEdit && (
                              <td className="px-2 py-1.5 align-top whitespace-nowrap">
                                <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                                  <button
                                    onClick={() => moveItem(index, -1)}
                                    disabled={index === 0}
                                    title="Move up"
                                    aria-label={`Move template item ${number} up`}
                                    className="p-1 text-gray-400 hover:text-brand-dark disabled:opacity-30 disabled:hover:text-gray-400"
                                  >
                                    <ChevronUp className="h-4 w-4" />
                                  </button>
                                  <button
                                    onClick={() => moveItem(index, 1)}
                                    disabled={index === template.items.length - 1}
                                    title="Move down"
                                    aria-label={`Move template item ${number} down`}
                                    className="p-1 text-gray-400 hover:text-brand-dark disabled:opacity-30 disabled:hover:text-gray-400"
                                  >
                                    <ChevronDown className="h-4 w-4" />
                                  </button>
                                  <button
                                    onClick={() => setDeleteItemTarget(item)}
                                    title="Delete item"
                                    aria-label={`Delete template item ${number}`}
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
                      onClick={() => setItems([...template.items, newDdTemplateItem()], 'Could not add that item. Please try again.')}
                      className="inline-flex items-center px-2 py-1 text-sm font-medium text-gray-600 hover:text-brand-dark"
                    >
                      <Plus className="h-4 w-4 mr-1" />Add item
                    </button>
                  </div>
                )}
              </div>
            </>
          )}
        </>
      )}

      {/* New template */}
      <Modal open={showNew} onClose={() => setShowNew(false)} labelledBy="new-dd-template-title" widthClass="max-w-md">
        <div className="px-6 py-5 border-b border-gray-200">
          <h3 id="new-dd-template-title" className="text-lg font-serif font-semibold text-gray-900">New {DD_TEMPLATE_LABEL} Template</h3>
        </div>
        <div className="p-6 space-y-4">
          <div>
            <label htmlFor="new-dd-template-name" className="block text-sm font-medium text-gray-700 mb-1">Template name</label>
            <input
              id="new-dd-template-name"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') handleCreate(); }}
              placeholder="e.g. LIHTC, Market-rate"
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-dark"
            />
          </div>
          <div>
            <label htmlFor="new-dd-template-source" className="block text-sm font-medium text-gray-700 mb-1">Start from</label>
            <select
              id="new-dd-template-source"
              value={copyFromId}
              onChange={(e) => setCopyFromId(e.target.value)}
              className="w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand-dark"
            >
              <option value="">Blank</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>Copy of {t.name}</option>
              ))}
            </select>
          </div>
        </div>
        <div className="px-6 py-4 border-t border-gray-200 flex justify-end gap-3 bg-gray-50/50">
          <button onClick={() => setShowNew(false)} className="px-4 py-2 text-sm font-medium text-gray-700 hover:text-gray-900">Cancel</button>
          <button
            onClick={handleCreate}
            disabled={creating || !newName.trim()}
            className="px-5 py-2 text-sm font-medium rounded-lg bg-brand-dark text-white hover:bg-[#05391B] disabled:opacity-50 transition-colors"
          >
            {creating ? 'Creating…' : 'Create Template'}
          </button>
        </div>
      </Modal>

      <ConfirmModal
        open={!!deleteTemplateTarget}
        title="Delete Template"
        message={
          deleteTemplateTarget
            ? `Delete the “${deleteTemplateTarget.name}” template and all ${deleteTemplateTarget.items.length} of its items? Properties already set up from it keep their lists. This can't be undone.`
            : ''
        }
        confirmLabel="Delete Template"
        danger
        onConfirm={confirmDeleteTemplate}
        onCancel={() => setDeleteTemplateTarget(null)}
      />
      <ConfirmModal
        open={!!deleteItemTarget}
        title="Delete Item"
        message={`Delete “${deleteItemTarget?.item.slice(0, 80) || 'this item'}${(deleteItemTarget?.item.length ?? 0) > 80 ? '…' : ''}” from the template?`}
        confirmLabel="Delete"
        danger
        onConfirm={confirmDeleteItem}
        onCancel={() => setDeleteItemTarget(null)}
      />
    </div>
  );
}
