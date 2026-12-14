import { useEffect, useState } from 'react';
import { doc, setDoc, updateDoc, serverTimestamp, collection } from 'firebase/firestore';
import { Plus, Trash2, ChevronUp, ChevronDown } from 'lucide-react';
import { db } from '../../lib/firebase';
import { VENDORS, fetchVendors, deleteRows, orderBetween } from '../../lib/onboarding';
import type { OnboardingVendor } from '../../types';
import { PageSpinner } from '../PageSpinner';
import { ConfirmModal } from '../ConfirmModal';
import { EditableText } from './ChecklistTable';

type VendorField = 'fullName' | 'companyName' | 'email' | 'phone' | 'serviceType' | 'notes';

/** The editable columns, in display order. */
const COLUMNS: { key: VendorField; label: string; placeholder: string; textarea?: boolean; cell: string; text: string }[] = [
  { key: 'fullName', label: 'Full Name', placeholder: 'Full name', cell: 'min-w-[11rem]', text: 'text-gray-900' },
  { key: 'companyName', label: 'Company Name', placeholder: 'Company', cell: 'min-w-[15rem]', text: 'text-gray-900' },
  { key: 'email', label: 'Email', placeholder: 'name@company.com', cell: 'min-w-[15rem]', text: 'text-gray-700' },
  { key: 'phone', label: 'Phone Number', placeholder: '(555) 555-5555', cell: 'min-w-[9rem]', text: 'text-gray-700' },
  { key: 'serviceType', label: 'Type of Service', placeholder: 'e.g. Landscaping', cell: 'min-w-[10rem]', text: 'text-gray-700' },
  { key: 'notes', label: 'Notes', placeholder: '—', textarea: true, cell: 'min-w-[14rem]', text: 'text-gray-600' },
];

/** The vendor contacts for one property: who they are, how to reach them, and what they do. */
export function VendorsPanel({ propertyId, propertyName, canEdit }: {
  propertyId: string;
  propertyName: string;
  canEdit: boolean;
}) {
  const [vendors, setVendors] = useState<OnboardingVendor[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<OnboardingVendor | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError('');
    (async () => {
      try {
        const rows = await fetchVendors(propertyId);
        if (!cancelled) setVendors(rows);
      } catch (err) {
        console.error('Failed to load vendors:', err);
        if (!cancelled) setError('Could not load the vendor list. Please refresh.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, [propertyId]);

  /** Optimistically apply a patch, rolling back if the write fails. */
  const patchVendor = async (vendor: OnboardingVendor, patch: Partial<OnboardingVendor>) => {
    if (!db) return;
    setError('');
    setVendors((prev) => prev.map((v) => (v.id === vendor.id ? { ...v, ...patch } : v)));
    try {
      await updateDoc(doc(db, VENDORS, vendor.id), { ...patch, updatedAt: serverTimestamp() });
    } catch (err) {
      console.error('Failed to update vendor:', err);
      setVendors((prev) => prev.map((v) => (v.id === vendor.id ? vendor : v)));
      setError('Could not save that change. Please try again.');
    }
  };

  const addVendor = async () => {
    if (!db) return;
    setError('');
    const last = vendors[vendors.length - 1];
    const ref = doc(collection(db, VENDORS));
    const vendor: OnboardingVendor = {
      id: ref.id,
      propertyId,
      order: orderBetween(last?.order ?? null, null),
      fullName: '',
      companyName: '',
      email: '',
      phone: '',
      serviceType: '',
      notes: '',
    };
    setVendors((prev) => [...prev, vendor]);
    try {
      const { id: _id, ...data } = vendor;
      await setDoc(ref, { ...data, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
    } catch (err) {
      console.error('Failed to add vendor:', err);
      setVendors((prev) => prev.filter((v) => v.id !== vendor.id));
      setError('Could not add that vendor. Please try again.');
    }
  };

  const moveVendor = async (index: number, direction: -1 | 1) => {
    const a = vendors[index];
    const b = vendors[index + direction];
    if (!a || !b) return;
    // Swap the two sort keys; both writes go through patchVendor's rollback.
    await Promise.all([patchVendor(a, { order: b.order }), patchVendor(b, { order: a.order })]);
    setVendors((prev) => [...prev].sort((x, y) => x.order - y.order));
  };

  const confirmDelete = async () => {
    const target = deleteTarget;
    setDeleteTarget(null);
    if (!target) return;
    const before = vendors;
    setVendors((prev) => prev.filter((v) => v.id !== target.id));
    try {
      await deleteRows(VENDORS, [target]);
    } catch (err) {
      console.error('Failed to delete vendor:', err);
      setVendors(before);
      setError('Could not delete that vendor. Please try again.');
    }
  };

  if (loading) return <PageSpinner />;

  const columnCount = COLUMNS.length + (canEdit ? 1 : 0);

  return (
    <div className="space-y-6">
      {error && (
        <p className="text-sm text-red-700 bg-red-50 border border-red-200 px-4 py-3 rounded-md" role="alert">{error}</p>
      )}

      <div className="bg-white shadow-sm rounded-xl border border-gray-200 p-6">
        <h1 className="text-2xl font-serif font-semibold text-gray-900">{propertyName}</h1>
        <p className="mt-1 text-sm text-gray-500">
          Vendors · {vendors.length} {vendors.length === 1 ? 'vendor' : 'vendors'}
        </p>
      </div>

      <div className="bg-white shadow-sm rounded-xl border border-gray-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-gray-200">
            <thead className="bg-white">
              <tr>
                {COLUMNS.map((c) => (
                  <th key={c.key} scope="col" className="px-4 py-3 text-left text-xs font-medium text-gray-500 uppercase tracking-wider whitespace-nowrap">
                    {c.label}
                  </th>
                ))}
                {canEdit && <th scope="col" className="px-4 py-3 w-px"><span className="sr-only">Actions</span></th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {vendors.length === 0 && (
                <tr>
                  <td colSpan={columnCount} className="px-6 py-12 text-center text-sm text-gray-500">
                    No vendors have been added for this property yet.
                  </td>
                </tr>
              )}
              {vendors.map((vendor, index) => {
                const who = vendor.fullName || vendor.companyName || `vendor ${index + 1}`;
                return (
                  <tr key={vendor.id} className="group hover:bg-gray-50/60">
                    {COLUMNS.map((c) => (
                      <td key={c.key} className={`px-3 py-1.5 align-top ${c.cell}`}>
                        <EditableText
                          value={vendor[c.key] ?? ''}
                          disabled={!canEdit}
                          textarea={c.textarea}
                          placeholder={canEdit ? c.placeholder : '—'}
                          ariaLabel={`${c.label} for ${who}`}
                          onCommit={(next) => patchVendor(vendor, { [c.key]: next })}
                          className={c.text}
                        />
                      </td>
                    ))}
                    {canEdit && (
                      <td className="px-2 py-1.5 align-top whitespace-nowrap">
                        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                          <button
                            onClick={() => moveVendor(index, -1)}
                            disabled={index === 0}
                            title="Move up"
                            aria-label={`Move ${who} up`}
                            className="p-1 text-gray-400 hover:text-brand-dark disabled:opacity-30 disabled:hover:text-gray-400"
                          >
                            <ChevronUp className="h-4 w-4" />
                          </button>
                          <button
                            onClick={() => moveVendor(index, 1)}
                            disabled={index === vendors.length - 1}
                            title="Move down"
                            aria-label={`Move ${who} down`}
                            className="p-1 text-gray-400 hover:text-brand-dark disabled:opacity-30 disabled:hover:text-gray-400"
                          >
                            <ChevronDown className="h-4 w-4" />
                          </button>
                          <button
                            onClick={() => setDeleteTarget(vendor)}
                            title="Delete vendor"
                            aria-label={`Delete ${who}`}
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
              onClick={addVendor}
              className="inline-flex items-center px-2 py-1 text-sm font-medium text-gray-600 hover:text-brand-dark"
            >
              <Plus className="h-4 w-4 mr-1" />Add vendor
            </button>
          </div>
        )}
      </div>

      <ConfirmModal
        open={deleteTarget !== null}
        title="Delete vendor"
        message={`Delete “${deleteTarget?.fullName || deleteTarget?.companyName || 'this vendor'}” from ${propertyName}?`}
        confirmLabel="Delete"
        danger
        onConfirm={confirmDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
