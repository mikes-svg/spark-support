import { collection, deleteDoc, doc, getDocs, query, setDoc, where, serverTimestamp } from 'firebase/firestore';
import { db } from './firebase';
import { TEMPLATE_META } from './checklistTemplates';
import { DEFAULT_DD_ITEMS } from './ddMaterialsDefaults';

/**
 * DD Materials templates: named request lists a property's DD Materials tab is
 * started from. They sit beside the checklist templates in `checklistTemplates`
 * under their own kind, but a request list is short and flat, so its rows live
 * on the template doc itself (in order) rather than in a rows collection.
 */
export const DD_TEMPLATE_KIND = 'dd';
export const DD_TEMPLATE_LABEL = 'DD Materials';

/** Fixed id of the "Standard" list, so two first visits seed the same doc. */
export const DEFAULT_DD_TEMPLATE_ID = 'dd-default';

export interface DdTemplateItem {
  id: string;
  item: string;
}

export interface DdTemplate {
  id: string;
  name: string;
  items: DdTemplateItem[];
}

export function newDdTemplateItem(item = ''): DdTemplateItem {
  return { id: crypto.randomUUID(), item };
}

function standardTemplate(): DdTemplate {
  return {
    id: DEFAULT_DD_TEMPLATE_ID,
    name: 'Standard',
    items: DEFAULT_DD_ITEMS.map((item, i) => ({ id: `std-${i + 1}`, item })),
  };
}

/**
 * Every DD Materials template, Standard first, then by name. When none exist
 * the Standard list is returned and saved; saving needs superadmin access, so
 * for everyone else it is simply used unsaved until a superadmin visits.
 */
export async function fetchDdTemplates(): Promise<DdTemplate[]> {
  if (!db) return [];
  const snap = await getDocs(query(collection(db, TEMPLATE_META), where('kind', '==', DD_TEMPLATE_KIND)));
  const templates = snap.docs.map((d) => {
    const data = d.data();
    return { id: d.id, name: data.name ?? '', items: Array.isArray(data.items) ? data.items : [] } as DdTemplate;
  });

  if (templates.length === 0) {
    const standard = standardTemplate();
    try {
      await writeTemplate(standard, true);
    } catch (err) {
      console.warn('Could not save the standard DD Materials template (superadmin required):', err);
    }
    templates.push(standard);
  }

  return templates.sort((a, b) =>
    a.id === DEFAULT_DD_TEMPLATE_ID ? -1 : b.id === DEFAULT_DD_TEMPLATE_ID ? 1 : a.name.localeCompare(b.name),
  );
}

async function writeTemplate(template: DdTemplate, isNew: boolean): Promise<void> {
  if (!db) throw new Error('Firestore is not configured.');
  await setDoc(
    doc(db, TEMPLATE_META, template.id),
    {
      kind: DD_TEMPLATE_KIND,
      name: template.name,
      items: template.items,
      ...(isNew ? { createdAt: serverTimestamp() } : { updatedAt: serverTimestamp() }),
    },
    { merge: true },
  );
}

/** Create a named template, empty or as a copy of another list's items. */
export async function createDdTemplate(name: string, copyFrom: { item: string }[] = []): Promise<DdTemplate> {
  if (!db) throw new Error('Firestore is not configured.');
  const template: DdTemplate = {
    id: doc(collection(db, TEMPLATE_META)).id,
    name,
    items: copyFrom.map((r) => newDdTemplateItem(r.item)),
  };
  await writeTemplate(template, true);
  return template;
}

/** Save a template's name and items. Properties already started from it are untouched. */
export async function saveDdTemplate(template: DdTemplate): Promise<void> {
  await writeTemplate(template, false);
}

export async function deleteDdTemplate(templateId: string): Promise<void> {
  if (!db) throw new Error('Firestore is not configured.');
  await deleteDoc(doc(db, TEMPLATE_META, templateId));
}
