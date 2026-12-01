import React, { useState, useEffect, useRef } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { doc, setDoc, runTransaction, serverTimestamp, Timestamp } from 'firebase/firestore';
import { db, storage } from '../lib/firebase';
import { useAuth } from '../context/AuthContext';
import { UploadCloud, X } from 'lucide-react';
import { getOrSeedRequestTypes } from '../lib/seedRequestTypes';
import { getDefaultAssigneeIds, isSuperadminRole } from '../types';
import type { RequestType } from '../types';
import { logTicketCreated } from '../lib/ticketEvents';
import { localDateTimeMin } from '../lib/dates';
import { partitionFiles, ATTACHMENT_HINT, uploadTicketAttachments } from '../lib/attachments';
import type { UploadResult } from '../lib/attachments';

export function SubmitRequestPage() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [requestTypes, setRequestTypes] = useState<RequestType[]>([]);
  const [submitError, setSubmitError] = useState('');
  const [fileError, setFileError] = useState('');
  const [attachmentNotice, setAttachmentNotice] = useState<{ ticketId: string; result: UploadResult; total: number } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    getOrSeedRequestTypes()
      .then((types) => setRequestTypes((types as RequestType[]).filter((t) => t.active)))
      .catch((err) => console.error('Failed to fetch request types:', err));
  }, []);

  const addFiles = (newFiles: FileList | File[]) => {
    const { accepted, rejected } = partitionFiles(Array.from(newFiles));
    setFileError(rejected.length ? `Skipped: ${rejected.join(', ')}. ${ATTACHMENT_HINT}` : '');
    if (accepted.length) setFiles((prev) => [...prev, ...accepted]);
  };

  const removeFile = (index: number) => {
    setFiles((prev) => prev.filter((_, i) => i !== index));
  };

  const handleFileDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (e.dataTransfer.files?.length) addFiles(e.dataTransfer.files);
  };

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!user || !db) return;
    setSubmitError('');
    setIsSubmitting(true);

    const form = e.currentTarget;
    const data = new FormData(form);
    const type = data.get('type') as string;
    const priority = data.get('priority') as string;
    const title = data.get('title') as string;
    const description = data.get('description') as string;

    const selectedType = requestTypes.find((rt) => rt.name === type);
    const assigneeIds = selectedType ? getDefaultAssigneeIds(selectedType) : [];

    // Admins may future-date a ticket so it goes live (and notifies assignees)
    // on the chosen date, exactly as if submitted then. A scheduled-date in the
    // past or absent falls through to an immediate submission.
    const canSchedule = isSuperadminRole(user.role);
    const scheduledRaw = canSchedule ? (data.get('scheduledFor') as string) : '';
    const scheduledDate = scheduledRaw ? new Date(scheduledRaw) : null;
    const isFutureScheduled = !!scheduledDate && scheduledDate.getTime() > Date.now();

    // Phase 1 — create the ticket. A failure here means nothing was saved, so
    // surface a clear error and let the user retry without minting a duplicate.
    let ticketId: string;
    try {
      const counterRef = doc(db, 'meta', 'ticketCounter');
      ticketId = await runTransaction(db, async (tx) => {
        const counterDoc = await tx.get(counterRef);
        const count = (counterDoc.data()?.count ?? 1048) + 1;
        tx.set(counterRef, { count }, { merge: true });
        return `TKT-${String(count).padStart(4, '0')}`;
      });

      // While scheduled, keep assignees OUT of participants so they don't see
      // (or get notified about) the ticket until it goes live. The activation
      // Cloud Function adds them back and emails them on the go-live date.
      const participants = isFutureScheduled
        ? [user.id]
        : [...new Set([user.id, ...assigneeIds])];

      await setDoc(doc(db, 'tickets', ticketId), {
        type, title, description, priority,
        status: isFutureScheduled ? 'Scheduled' : 'Open',
        assigneeIds, submitterId: user.id, participants,
        ...(isFutureScheduled ? { scheduledFor: Timestamp.fromDate(scheduledDate!) } : {}),
        createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
      });

      // For scheduled tickets the 'created' audit event is logged on activation
      // so analytics clock from the go-live date, not from when it was scheduled.
      if (!isFutureScheduled) await logTicketCreated(ticketId, user.id);
    } catch (err) {
      console.error('Failed to create ticket:', err);
      setSubmitError('Sorry, we could not submit your request. Please check your connection and try again.');
      setIsSubmitting(false);
      return;
    }

    // Phase 2 — attachments. The ticket already exists, so a failure here must
    // NOT look like a failed submission (which would prompt a duplicate).
    // Notifications (submitter confirmation + assignee emails) are sent
    // server-side by the onTicketCreated Cloud Function.
    if (storage && files.length > 0) {
      const result = await uploadTicketAttachments(storage, ticketId, files);
      if (result.failed.length > 0) {
        setAttachmentNotice({ ticketId, result, total: files.length });
        return; // keep isSubmitting true so the form stays disabled
      }
    }

    navigate('/');
  };

  const canSchedule = isSuperadminRole(user?.role);
  // Local-time min for the datetime-local input so admins can't pick the past.
  const nowLocalMin = localDateTimeMin();

  // max-h-full + internal scroll keeps the action bar on screen inside the
  // fixed-height app shell, even on short laptop viewports (e.g. 1440x900).
  return (
    <div className="max-w-2xl mx-auto max-h-full flex flex-col">
      <div className="bg-white shadow-sm rounded-xl border border-gray-200 overflow-hidden flex flex-col min-h-0">
        <div className="shrink-0 px-6 py-5 border-b border-gray-200 bg-gray-50/50">
          <h2 className="text-xl font-serif font-semibold text-gray-900">Submit New Request</h2>
          <p className="mt-1 text-sm text-gray-500">Please provide details about your request so we can route it correctly.</p>
        </div>

        {attachmentNotice ? (
          <div className="p-6 space-y-4">
            <p className="text-sm text-yellow-800 bg-yellow-50 border border-yellow-200 px-4 py-3 rounded-md" role="alert">
              Your ticket <span className="font-semibold">{attachmentNotice.ticketId}</span> was created, but{' '}
              {attachmentNotice.result.failed.length} of {attachmentNotice.total} attachment{attachmentNotice.total === 1 ? '' : 's'} failed to upload:
            </p>
            <ul className="text-sm text-gray-700 space-y-1 pl-4 list-disc">
              {attachmentNotice.result.failed.map((f, i) => (
                <li key={i}><span className="font-medium">{f.name}</span> &mdash; {f.reason}</li>
              ))}
            </ul>
            <p className="text-sm text-gray-600">Open the ticket to re-add the missing files.</p>
            <div className="flex items-center gap-4">
              <Link to={`/tickets/${attachmentNotice.ticketId}`} className="inline-flex justify-center py-2 px-5 border border-transparent shadow-sm text-sm font-medium rounded-md text-white bg-brand-dark hover:bg-[#05391B] transition-colors">
                Open Ticket
              </Link>
              <Link to="/" className="inline-flex items-center justify-center py-2 px-4 rounded-md text-sm font-medium text-gray-700 hover:text-gray-900">
                Go Home
              </Link>
            </div>
          </div>
        ) : (
        <form onSubmit={handleSubmit} className="flex flex-col min-h-0">
          <div className="min-h-0 overflow-y-auto p-6 space-y-6">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
              <div>
                <label htmlFor="type" className="block text-sm font-medium text-gray-700">Request Type <span className="text-red-500" aria-hidden="true">*</span></label>
                <select id="type" name="type" required aria-required="true" className="mt-1 block w-full pl-3 pr-10 py-2 text-base border-gray-300 focus:outline-none focus:ring-brand-dark focus:border-brand-dark sm:text-sm rounded-md border">
                  <option value="">Select a type…</option>
                  {requestTypes.map((rt) => <option key={rt.id} value={rt.name}>{rt.name}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="priority" className="block text-sm font-medium text-gray-700">Priority <span className="text-red-500" aria-hidden="true">*</span></label>
                <select id="priority" name="priority" required aria-required="true" className="mt-1 block w-full pl-3 pr-10 py-2 text-base border-gray-300 focus:outline-none focus:ring-brand-dark focus:border-brand-dark sm:text-sm rounded-md border">
                  <option value="Low">Low</option>
                  <option value="Medium">Medium</option>
                  <option value="High">High</option>
                  <option value="Urgent">Urgent</option>
                </select>
              </div>
            </div>

            <div>
              <label htmlFor="title" className="block text-sm font-medium text-gray-700">Title <span className="text-red-500" aria-hidden="true">*</span></label>
              <input type="text" name="title" id="title" required aria-required="true" placeholder="Brief summary of the issue" className="mt-1 block w-full border-gray-300 rounded-md shadow-sm focus:ring-brand-dark focus:border-brand-dark sm:text-sm border p-2" />
            </div>

            <div>
              <label htmlFor="description" className="block text-sm font-medium text-gray-700">Description <span className="text-red-500" aria-hidden="true">*</span></label>
              <textarea id="description" name="description" rows={5} required aria-required="true" placeholder="Provide as much detail as possible…" className="mt-1 block w-full border-gray-300 rounded-md shadow-sm focus:ring-brand-dark focus:border-brand-dark sm:text-sm border p-2" />
            </div>

            <div>
              <span className="block text-sm font-medium text-gray-700 mb-2">Attachments</span>
              <div className="mt-1 flex justify-center px-6 pt-5 pb-6 border-2 border-gray-300 border-dashed rounded-md hover:bg-gray-50 transition-colors cursor-pointer" onDragOver={(e) => e.preventDefault()} onDrop={handleFileDrop} onClick={() => fileInputRef.current?.click()}>
                <div className="space-y-1 text-center">
                  <UploadCloud className="mx-auto h-12 w-12 text-gray-400" />
                  <div className="flex text-sm text-gray-600 justify-center">
                    <span className="relative cursor-pointer bg-white rounded-md font-medium text-brand-dark hover:text-brand-gold">Upload files</span>
                    <p className="pl-1">or drag and drop</p>
                  </div>
                  <p className="text-xs text-gray-500">PNG, JPG, GIF, PDF, Word, Excel, PowerPoint, CSV or text up to 25MB</p>
                </div>
              </div>
              <input ref={fileInputRef} type="file" accept=".png,.jpg,.jpeg,.gif,image/png,image/jpeg,image/gif,text/*,.pdf,.doc,.docx,.xls,.xlsx,.xlsm,.ppt,.pptx,.csv,.txt,application/pdf,application/msword,application/vnd.ms-excel,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation" className="hidden" multiple onChange={(e) => { if (e.target.files && e.target.files.length > 0) addFiles(e.target.files); e.target.value = ''; }} />
              {fileError && <p className="mt-2 text-xs text-red-600" role="alert">{fileError}</p>}
              {files.length > 0 && (
                <ul className="mt-3 space-y-1">
                  {files.map((file, idx) => (
                    <li key={idx} className="text-sm text-gray-600 flex items-center justify-between group">
                      <span className="flex items-center">
                        <span className="w-2 h-2 bg-brand-gold rounded-full mr-2" />{file.name}
                      </span>
                      <button type="button" onClick={() => removeFile(idx)} className="text-gray-300 hover:text-red-500 transition-colors opacity-0 group-hover:opacity-100">
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {canSchedule && (
              <div>
                <label htmlFor="scheduledFor" className="block text-sm font-medium text-gray-700">
                  Schedule for later <span className="font-normal text-gray-500">(optional)</span>
                </label>
                <input
                  type="datetime-local"
                  name="scheduledFor"
                  id="scheduledFor"
                  min={nowLocalMin}
                  className="mt-1 block w-full border-gray-300 rounded-md shadow-sm focus:ring-brand-dark focus:border-brand-dark sm:text-sm border p-2"
                />
                <p className="mt-1 text-xs text-gray-500">
                  Leave blank to submit now. If set to a future date, the ticket stays hidden until then, and goes live — notifying assignees — on that date.
                </p>
              </div>
            )}

            {submitError && (
              <p className="text-sm text-red-700 bg-red-50 border border-red-200 px-4 py-3 rounded-md" role="alert">{submitError}</p>
            )}
          </div>

          <div className="shrink-0 px-6 py-4 flex items-center justify-end gap-4 border-t border-gray-200 bg-white">
            <Link to="/" className="inline-flex items-center justify-center py-2 px-4 rounded-md text-sm font-medium text-gray-700 hover:text-gray-900">Cancel</Link>
            <button type="submit" disabled={isSubmitting} className="inline-flex justify-center py-2 px-6 border border-transparent shadow-sm text-sm font-medium rounded-md text-white bg-brand-dark hover:bg-[#05391B] focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-brand-dark disabled:opacity-50 transition-colors">
              {isSubmitting ? 'Submitting…' : 'Submit Request'}
            </button>
          </div>
        </form>
        )}
      </div>
    </div>
  );
}
