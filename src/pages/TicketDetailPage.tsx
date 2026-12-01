import React, { useState, useEffect, useRef } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import { doc, getDoc, deleteDoc, updateDoc, collection, query, where, orderBy, onSnapshot, addDoc, serverTimestamp, getDocs, writeBatch, Timestamp } from 'firebase/firestore';
import { httpsCallable } from 'firebase/functions';
import { db, storage, functions } from '../lib/firebase';
import { StatusBadge, PriorityBadge } from '../components/Badges';
import { useAuth } from '../context/AuthContext';
import { Send, ArrowLeft, Clock, Trash2, UploadCloud, FileText, CalendarClock, Pencil, X, Check, ExternalLink, Download } from 'lucide-react';
import { ConfirmModal } from '../components/ConfirmModal';
import { AssigneeChips } from '../components/AssigneeChips';
import { MentionTextarea, renderCommentBody } from '../components/MentionTextarea';
import { PageSpinner } from '../components/PageSpinner';
import { Avatar } from '../components/Avatar';
import { getAssigneeIds, getDefaultAssigneeIds, isScheduled, isAdminRole, isSuperadminRole, ticketParticipants } from '../types';
import type { TicketStatus, TicketPriority, Ticket, Profile, RequestType } from '../types';
import { toDate, localDateTimeMin } from '../lib/dates';
import { lockedAssigneeIds, assigneeIdsForTypeChange, assigneesAreValid, LAST_MANAGER_MESSAGE } from '../lib/ticketAssignees';
import { loadRequestTypes, requestTypeNamed, requestTypeChoices } from '../lib/requestTypes';
import { partitionFiles, ATTACHMENT_HINT, downloadAttachment, downloadAllAttachments, uploadTicketAttachments } from '../lib/attachments';
import {
  updateTicketStatus,
  updateTicketPriority,
  updateTicketAssignees,
  updateTicketType,
  logTicketComment,
} from '../lib/ticketEvents';

interface Comment {
  id: string; ticketId: string; userId: string; body: string;
  mentionedIds?: string[];
  createdAt: { toDate: () => Date } | string | null;
  editedAt?: { toDate: () => Date } | string | null;
}
interface Attachment { name: string; url: string; }

const STATUSES: TicketStatus[] = ['Open', 'In Progress', 'On Hold', 'Resolved'];
const PRIORITIES: TicketPriority[] = ['Low', 'Medium', 'High', 'Urgent'];

export function TicketDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [profiles, setProfiles] = useState<Record<string, Profile>>({});
  const [ticketComments, setTicketComments] = useState<Comment[]>([]);
  const [newComment, setNewComment] = useState('');
  const [postingComment, setPostingComment] = useState(false);
  // Inline comment editing: which comment (if any) is open in the editor, plus
  // its working text/mentions. `deletingComment` drives the delete confirm modal.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');
  const [editingMentionIds, setEditingMentionIds] = useState<string[]>([]);
  const [savingEdit, setSavingEdit] = useState(false);
  const [deletingComment, setDeletingComment] = useState<Comment | null>(null);
  const [loading, setLoading] = useState(true);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState('');
  // Which download is in flight: an attachment's URL, 'all' for the zip, or
  // null. Disables the matching button and swaps its icon for a spinner.
  const [downloading, setDownloading] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState('');
  // True while files are being dragged over the Attachments card, so it can
  // light up as the drop target. Counted rather than toggled: dragenter and
  // dragleave fire for every child element crossed, and a plain boolean
  // flickers off as the pointer moves between them.
  const [dragDepth, setDragDepth] = useState(0);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showCancelConfirm, setShowCancelConfirm] = useState(false);
  const [rescheduling, setRescheduling] = useState(false);
  const [rescheduleValue, setRescheduleValue] = useState('');
  const [adminProfiles, setAdminProfiles] = useState<Profile[]>([]);
  const [allProfiles, setAllProfiles] = useState<Profile[]>([]);
  const [requestTypes, setRequestTypes] = useState<RequestType[]>([]);
  // A request-type change waiting for confirmation: it reassigns the ticket.
  const [pendingType, setPendingType] = useState<string | null>(null);
  const [pendingMentionIds, setPendingMentionIds] = useState<string[]>([]);

  // Mirror `profiles` into a ref so the comments listener (whose effect only
  // depends on `id`) can read the latest loaded profiles instead of the stale
  // closure value, avoiding redundant re-fetches of authors we already have.
  const profilesRef = useRef<Record<string, Profile>>({});
  useEffect(() => { profilesRef.current = profiles; }, [profiles]);

  // Auto-scroll the discussion to the newest comment as it grows.
  const commentsEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!id || !db) { setLoading(false); return; }

    async function fetchTicket() {
      try {
        const ticketDoc = await getDoc(doc(db!, 'tickets', id!));
        if (!ticketDoc.exists()) { setLoading(false); return; }
        const ticketData = { id: ticketDoc.id, ...ticketDoc.data() } as Ticket;
        setTicket(ticketData);

        // Attachments are listed via a participation-gated Cloud Function (storage
        // rules deny direct client reads); it returns tokenized download URLs.
        // Only requested once the ticket doc has actually loaded — calling it for a
        // missing/inaccessible ticket just produces a 401.
        if (functions) {
          httpsCallable<{ ticketId: string }, Attachment[]>(functions, 'getTicketAttachments')({ ticketId: ticketDoc.id })
            .then((res) => setAttachments(res.data))
            .catch((err) => { console.warn('Failed to load attachments:', err); });
        }

        const assigneeIds = getAssigneeIds(ticketData);
        const profileIds = [ticketData.submitterId, ...assigneeIds].filter(Boolean) as string[];
        const profileDocs = await Promise.all(profileIds.map((pid) => getDoc(doc(db!, 'profiles', pid))));
        const profileMap: Record<string, Profile> = {};
        profileDocs.forEach((p) => { if (p.exists()) profileMap[p.id] = { id: p.id, ...p.data() } as Profile; });
        setProfiles(profileMap);
      } catch (err) {
        console.error('Failed to fetch ticket:', err);
      } finally {
        setLoading(false);
      }
    }
    fetchTicket();

    // Real Managers/Administrators ONLY. This list is not the assignee picker
    // any more (that offers everyone) — it still decides who is @mentionable,
    // which must stay "people who can read this ticket".
    getDocs(query(collection(db!, 'profiles'), where('role', 'in', ['admin', 'superadmin'])))
      .then((snap) => setAdminProfiles(snap.docs.map((d) => ({ id: d.id, ...d.data() } as Profile))))
      .catch(() => {});

    // Load all profiles for the @mention picker (mentionable beyond just admins)
    getDocs(collection(db!, 'profiles'))
      .then((snap) => setAllProfiles(snap.docs.map((d) => ({ id: d.id, ...d.data() } as Profile))))
      .catch(() => {});

    // Request types, for changing the ticket's type (which re-routes it).
    loadRequestTypes().then(setRequestTypes).catch(() => {});

    let unsubscribe: (() => void) | undefined;
    try {
      const commentsQuery = query(collection(db!, 'comments'), where('ticketId', '==', id), orderBy('createdAt', 'asc'));
      unsubscribe = onSnapshot(commentsQuery, async (snap) => {
        const comments = snap.docs.map((d) => ({ id: d.id, ...d.data() } as Comment));
        setTicketComments(comments);
        const commentUserIds = [...new Set(comments.map((c) => c.userId))];
        const missing = commentUserIds.filter((uid) => !profilesRef.current[uid]);
        if (missing.length) {
          const newProfileDocs = await Promise.all(missing.map((uid) => getDoc(doc(db!, 'profiles', uid))));
          setProfiles((prev) => {
            const updated = { ...prev };
            newProfileDocs.forEach((p) => { if (p.exists()) updated[p.id] = { id: p.id, ...p.data() } as Profile; });
            return updated;
          });
        }
      }, (err) => {
        // Stream-level failures (permission-denied, dropped Listen channel) are
        // delivered here — without this handler Firestore rethrows them as an
        // uncaught error on the page.
        console.warn('Firestore comments listener failed:', err);
      });
    } catch (err) {
      console.warn('Firestore comments listener failed:', err);
    }
    return () => { if (unsubscribe) unsubscribe(); };
  }, [id]);

  // Keep the discussion scrolled to the newest comment.
  useEffect(() => {
    commentsEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [ticketComments]);

  const handleAddComment = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    // Guard against double-submit (Enter + click) which would post duplicates.
    if (!newComment.trim() || !user || !ticket || !db || postingComment) return;
    const body = newComment.trim();
    const mentionedIds = pendingMentionIds.filter((id) => id !== user.id);

    setPostingComment(true);
    try {
      await addDoc(collection(db, 'comments'), {
        ticketId: ticket.id,
        userId: user.id,
        body,
        mentionedIds,
        createdAt: serverTimestamp(),
      });
    } catch (err) {
      // Keep the typed text in the composer so the user doesn't lose it.
      console.error('Failed to post comment:', err);
      alert('Failed to post your comment. Please try again.');
      setPostingComment(false);
      return;
    }
    // Comment persisted — safe to clear the composer now.
    setNewComment('');
    setPendingMentionIds([]);
    setPostingComment(false);

    // Audit log + notifications are best-effort and must not error the saved comment.
    try {
      // First-response time only counts when a non-submitter comments first.
      const priorNonSubmitterReply = ticketComments.some(
        (c) => c.userId !== ticket.submitterId,
      );
      const isFirstResponse =
        user.id !== ticket.submitterId && !priorNonSubmitterReply;
      await logTicketComment(ticket.id, user.id, isFirstResponse);
      // Comment notification emails (participants + @mentions) are sent
      // server-side by the onCommentCreated Cloud Function.
    } catch (err) {
      console.error('Comment saved, but the audit-log step failed:', err);
    }
  };

  const startEditComment = (comment: Comment) => {
    setEditingId(comment.id);
    setEditingText(comment.body);
    setEditingMentionIds(comment.mentionedIds || []);
  };

  const cancelEditComment = () => {
    setEditingId(null);
    setEditingText('');
    setEditingMentionIds([]);
  };

  const saveEditComment = async () => {
    const body = editingText.trim();
    if (!editingId || !body || !user || !db || savingEdit) return;
    // Never store a self-mention (mirrors handleAddComment).
    const mentionedIds = editingMentionIds.filter((mid) => mid !== user.id);
    setSavingEdit(true);
    try {
      await updateDoc(doc(db, 'comments', editingId), {
        body,
        mentionedIds,
        editedAt: serverTimestamp(),
      });
      cancelEditComment();
    } catch (err) {
      console.error('Failed to edit comment:', err);
      alert('Failed to save your edit. Please try again.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleDeleteComment = async () => {
    if (!deletingComment || !db) return;
    const target = deletingComment;
    setDeletingComment(null);
    // If the comment being deleted is open in the editor, close it.
    if (editingId === target.id) cancelEditComment();
    try {
      await deleteDoc(doc(db, 'comments', target.id));
    } catch (err) {
      console.error('Failed to delete comment:', err);
      alert('Failed to delete the comment. Please try again.');
    }
  };

  const hasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer.types).includes('Files');
  const onDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    setDragDepth((d) => d + 1);
  };
  const onDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };
  const onDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!hasFiles(e)) return;
    setDragDepth((d) => Math.max(0, d - 1));
  };
  const onDrop = (e: React.DragEvent<HTMLDivElement>) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    setDragDepth(0);
    if (e.dataTransfer.files.length > 0) handleUploadFiles(e.dataTransfer.files);
  };

  const handleDownload = async (att: Attachment) => {
    setDownloadError('');
    setDownloading(att.url);
    try {
      await downloadAttachment(att);
    } catch (err) {
      console.error('Failed to download attachment:', err);
      setDownloadError(`Could not download ${att.name}. Try Open instead.`);
    } finally {
      setDownloading(null);
    }
  };

  const handleDownloadAll = async () => {
    if (!ticket) return;
    setDownloadError('');
    setDownloading('all');
    try {
      await downloadAllAttachments(attachments, ticket.id);
    } catch (err) {
      console.error('Failed to download attachments:', err);
      setDownloadError('Could not download the attachments. Try them one at a time.');
    } finally {
      setDownloading(null);
    }
  };

  const handleUploadFiles = async (files: FileList) => {
    if (!ticket || !storage || files.length === 0) return;
    const { accepted, rejected } = partitionFiles(Array.from(files));
    setUploadError(rejected.length ? `Skipped: ${rejected.join(', ')}. ${ATTACHMENT_HINT}` : '');
    if (accepted.length === 0) return;
    setUploading(true);
    const result = await uploadTicketAttachments(storage, ticket.id, accepted, attachments.map((a) => a.name));
    if (result.failed.length > 0) {
      const reasons = result.failed.map((f) => `${f.name}: ${f.reason}`).join(' ');
      setUploadError(`Upload failed. ${reasons}`);
    }
    // Refresh attachment list even on partial success so newly uploaded files appear.
    if (functions && result.uploaded.length > 0) {
      try {
        const res = await httpsCallable<{ ticketId: string }, Attachment[]>(functions, 'getTicketAttachments')({ ticketId: ticket.id });
        setAttachments(res.data);
      } catch (err) {
        console.error('Failed to refresh attachments:', err);
      }
    }
    setUploading(false);
  };

  const handleStatusChange = async (newStatus: TicketStatus) => {
    if (!ticket || !db || !user) return;
    const prev = ticket;
    const fromStatus = ticket.status;
    setTicket({ ...ticket, status: newStatus });
    try {
      await updateTicketStatus(ticket.id, fromStatus, newStatus, user.id);
    } catch (err) {
      console.error('Failed to update status:', err);
      setTicket(prev);
      alert('Failed to update status. Please try again.');
    }
    // The submitter notification is sent server-side by onTicketUpdated.
  };

  const handlePriorityChange = async (newPriority: TicketPriority) => {
    if (!ticket || !db || !user) return;
    const prev = ticket;
    const fromPriority = ticket.priority;
    setTicket({ ...ticket, priority: newPriority });
    try {
      await updateTicketPriority(ticket.id, fromPriority, newPriority, user.id);
    } catch (err) {
      console.error('Failed to update priority:', err);
      setTicket(prev);
      alert('Failed to update priority. Please try again.');
    }
  };

  const handleAssigneesChange = async (newAssigneeIds: string[]) => {
    if (!ticket || !db || !user) return;
    const oldAssigneeIds = getAssigneeIds(ticket);
    const added = newAssigneeIds.filter((id) => !oldAssigneeIds.includes(id));
    // While scheduled, ticketParticipants keeps assignees out of participants,
    // and nobody is emailed; the activation function adds + notifies them on
    // the go-live date.
    const scheduled = isScheduled(ticket);
    const participants = ticketParticipants(ticket, newAssigneeIds);

    const prev = ticket;
    setTicket({ ...ticket, assigneeIds: newAssigneeIds, assigneeId: null, participants } as Ticket);
    try {
      await updateTicketAssignees(ticket.id, oldAssigneeIds, newAssigneeIds, participants, user.id);
    } catch (err) {
      console.error('Failed to update assignees:', err);
      setTicket(prev);
      alert('Failed to update assignees. Please try again.');
      return;
    }

    if (scheduled) return; // assignees notified on go-live

    // Load any newly-added assignees we don't have yet so their chips render.
    // Assignee notification emails are sent server-side by onTicketUpdated.
    for (const addedId of added) {
      if (profiles[addedId]) continue;
      const assigneeDoc = await getDoc(doc(db, 'profiles', addedId));
      const assigneeData = assigneeDoc.data();
      if (assigneeData) {
        setProfiles((prev) => ({ ...prev, [addedId]: { id: addedId, name: assigneeData.name, photoURL: assigneeData.photoURL, email: assigneeData.email } }));
      }
    }
  };

  /**
   * What changing the type to `newType` would do: the people the ticket would
   * go to, or why it can't. Used for the confirmation text and then applied by
   * handleTypeChange.
   */
  const planTypeChange = (newType: string) => {
    if (!ticket) return null;
    const profilesById = Object.fromEntries(allProfiles.map((p) => [p.id, p]));
    const rt = requestTypeNamed(requestTypes, newType);
    const assigneeIds = assigneeIdsForTypeChange(getAssigneeIds(ticket), rt ? getDefaultAssigneeIds(rt) : [], profilesById);
    const valid = assigneesAreValid(assigneeIds, profilesById);
    return { assigneeIds, valid };
  };

  const handleTypeChange = async () => {
    const newType = pendingType;
    setPendingType(null);
    if (!ticket || !db || !user || !newType || newType === ticket.type) return;
    const plan = planTypeChange(newType);
    if (!plan || !plan.valid) return; // the confirm text already explained why
    const oldAssigneeIds = getAssigneeIds(ticket);
    const participants = ticketParticipants(ticket, plan.assigneeIds);
    const prev = ticket;
    setTicket({ ...ticket, type: newType, assigneeIds: plan.assigneeIds, assigneeId: null, participants } as Ticket);
    try {
      await updateTicketType(ticket.id, {
        fromType: ticket.type,
        toType: newType,
        fromAssigneeIds: oldAssigneeIds,
        toAssigneeIds: plan.assigneeIds,
        participants,
      }, user.id);
    } catch (err) {
      console.error('Failed to change the request type:', err);
      setTicket(prev);
      alert('Failed to change the request type. Please try again.');
      return;
    }
    // New assignees are emailed server-side by onTicketUpdated. Make sure
    // their chips can render.
    for (const addedId of plan.assigneeIds) {
      if (profiles[addedId]) continue;
      const assigneeDoc = await getDoc(doc(db, 'profiles', addedId));
      const assigneeData = assigneeDoc.data();
      if (assigneeData) {
        setProfiles((p) => ({ ...p, [addedId]: { id: addedId, name: assigneeData.name, photoURL: assigneeData.photoURL, email: assigneeData.email } }));
      }
    }
  };

  const handleDeleteTicket = async () => {
    if (!ticket || !db) return;
    setShowDeleteConfirm(false);
    try {
      const commentsSnap = await getDocs(query(collection(db, 'comments'), where('ticketId', '==', ticket.id)));
      if (commentsSnap.size > 0) {
        const batch = writeBatch(db);
        commentsSnap.docs.forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
      await deleteDoc(doc(db, 'tickets', ticket.id));
      navigate('/admin');
    } catch (err) {
      console.error('Failed to delete ticket:', err);
      alert('Failed to delete ticket. Make sure Firestore rules allow admin deletes.');
    }
  };

  // Cancel a scheduled go-live: the ticket never went live, so we discard it.
  const handleCancelSchedule = async () => {
    if (!ticket || !db) return;
    setShowCancelConfirm(false);
    try {
      await deleteDoc(doc(db, 'tickets', ticket.id));
      navigate('/admin');
    } catch (err) {
      console.error('Failed to cancel scheduled ticket:', err);
      alert('Failed to cancel. Make sure Firestore rules allow deleting scheduled tickets.');
    }
  };

  const handleReschedule = async () => {
    if (!ticket || !db || !rescheduleValue) return;
    const newDate = new Date(rescheduleValue);
    if (newDate.getTime() <= Date.now()) {
      alert('Pick a date in the future.');
      return;
    }
    await updateDoc(doc(db, 'tickets', ticket.id), {
      scheduledFor: Timestamp.fromDate(newDate),
      updatedAt: serverTimestamp(),
    });
    setTicket({ ...ticket, scheduledFor: Timestamp.fromDate(newDate) } as Ticket);
    setRescheduling(false);
  };

  if (loading) return <PageSpinner />;
  if (!ticket) return <div className="text-center py-12 text-gray-500">Ticket not found.</div>;

  const assigneeIds = getAssigneeIds(ticket);
  const assignees = assigneeIds.map((id) => profiles[id]).filter(Boolean);
  const submitter = profiles[ticket.submitterId];
  const isAdmin = isAdminRole(user?.role);
  // Anyone assigned to the ticket may work it, whatever their role — that is
  // the point of being able to assign a User. firestore.rules grants the same
  // pair (admin OR assignee), so the UI is not the thing holding the line.
  const isAssignee = !!user && assigneeIds.includes(user.id);
  const canEditTicket = isAdmin || isAssignee;

  // Every ticket must keep a Manager/Administrator on it, so the sole remaining
  // one cannot be removed here. The same invariant is enforced in the rules.
  const profilesById = Object.fromEntries(allProfiles.map((p) => [p.id, p]));
  const lockedIds = lockedAssigneeIds(assigneeIds, profilesById);
  const isSuperadmin = isSuperadminRole(user?.role);
  const scheduled = isScheduled(ticket);

  // Confirmation text for a pending type change: who the ticket will go to.
  const typeChangeMessage = (() => {
    if (!pendingType) return '';
    const plan = planTypeChange(pendingType);
    if (!plan) return '';
    const names = plan.assigneeIds.map((pid) => profilesById[pid]?.name || 'Unknown');
    if (!plan.valid) {
      return `${pendingType}'s default assignees don't include a Manager or Administrator, so ${ticket.id} can't be handed to them. Add one to the type's defaults in Settings → Request Types first.`;
    }
    const who = names.length > 0
      ? `It will be reassigned to ${names.join(', ')}`
      : `${pendingType} has no default assignees, so it will be left unassigned`;
    return `Change ${ticket.id} to ${pendingType}? ${who}.`;
  })();
  const nowLocalMin = localDateTimeMin();

  // Only allow @mentioning people who can actually read this ticket — admins
  // (who can read any ticket) and current participants. Mentioning anyone else
  // would email them a "View ticket" link that the rules deny.
  const mentionableIds = new Set<string>([
    ...adminProfiles.map((a) => a.id),
    ...(ticket.participants ?? []),
  ]);
  const mentionableProfiles = allProfiles.filter((p) => mentionableIds.has(p.id));

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        <Link to="/" className="p-2 text-gray-400 hover:text-gray-600 bg-white rounded-full shadow-sm border border-gray-200 transition-colors">
          <ArrowLeft className="w-5 h-5" />
        </Link>
        <div className="flex-1">
          <div className="flex items-center gap-3 mb-1">
            <span className="font-mono text-sm text-gray-500">{ticket.id}</span>
            <StatusBadge status={ticket.status} />
            <PriorityBadge priority={ticket.priority} />
          </div>
          <h1 className="text-2xl font-serif font-bold text-gray-900">{ticket.title}</h1>
        </div>
        {isSuperadmin && (
          <button onClick={() => setShowDeleteConfirm(true)} className="p-2 text-red-400 hover:text-red-600 bg-white rounded-full shadow-sm border border-gray-200 transition-colors" title="Delete ticket">
            <Trash2 className="w-5 h-5" />
          </button>
        )}
      </div>

      {scheduled && (
        <div className="bg-purple-50 border border-purple-200 rounded-xl p-5">
          <div className="flex flex-wrap items-center gap-4">
            <div className="flex items-center gap-3 flex-1 min-w-[240px]">
              <CalendarClock className="h-5 w-5 text-purple-600 flex-shrink-0" />
              <div>
                <p className="text-sm font-medium text-purple-900">Scheduled — not yet live</p>
                <p className="text-xs text-purple-700">
                  Goes live on <strong>{(toDate(ticket.scheduledFor) ?? new Date()).toLocaleString()}</strong>, notifying assignees then. Hidden from assignees until then.
                </p>
              </div>
            </div>
            {isSuperadmin && !rescheduling && (
              <div className="flex items-center gap-2">
                <button onClick={() => { setRescheduleValue(''); setRescheduling(true); }} className="px-3 py-1.5 text-sm font-medium text-purple-700 bg-white border border-purple-300 rounded-md hover:bg-purple-50 transition-colors">Reschedule</button>
                <button onClick={() => setShowCancelConfirm(true)} className="px-3 py-1.5 text-sm font-medium text-red-600 bg-white border border-red-200 rounded-md hover:bg-red-50 transition-colors">Cancel</button>
              </div>
            )}
          </div>
          {isSuperadmin && rescheduling && (
            <div className="mt-4 flex flex-wrap items-end gap-3 border-t border-purple-200 pt-4">
              <div>
                <label htmlFor="reschedule" className="block text-xs font-medium text-purple-800 mb-1">New go-live date</label>
                <input
                  type="datetime-local"
                  id="reschedule"
                  min={nowLocalMin}
                  value={rescheduleValue}
                  onChange={(e) => setRescheduleValue(e.target.value)}
                  className="block border-gray-300 rounded-md shadow-sm focus:ring-brand-dark focus:border-brand-dark sm:text-sm border p-2"
                />
              </div>
              <button onClick={handleReschedule} disabled={!rescheduleValue} className="px-4 py-2 text-sm font-medium text-white bg-brand-dark rounded-md hover:bg-[#05391B] disabled:opacity-50 transition-colors">Save</button>
              <button onClick={() => setRescheduling(false)} className="px-4 py-2 text-sm font-medium text-gray-600 hover:text-gray-900">Dismiss</button>
            </div>
          )}
        </div>
      )}

      <div className="flex flex-col lg:flex-row gap-6">
        <div className="flex-1 space-y-6">
          <div className="bg-white shadow-sm rounded-xl border border-gray-200 overflow-hidden">
            <div className="p-6">
              <h3 className="text-sm font-semibold text-gray-500 uppercase tracking-widest mb-4">Description</h3>
              <div className="prose max-w-none text-gray-700 whitespace-pre-wrap">{ticket.description}</div>
            </div>
          </div>

          {/* The whole card is a drop target, so files can be dragged straight
              onto an open ticket instead of only attached at submission. */}
          <div
            onDragEnter={onDragEnter}
            onDragOver={onDragOver}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
            className={`bg-white shadow-sm rounded-xl border overflow-hidden transition-colors ${dragDepth > 0 ? 'border-brand-dark ring-2 ring-brand-dark/20 bg-brand-dark/5' : 'border-gray-200'}`}
          >
            <div className="px-6 py-4 border-b border-gray-200 bg-gray-50/50 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-gray-500 uppercase tracking-widest">Attachments</h3>
              <div className="flex items-center gap-2">
                {attachments.length > 0 && (
                  <button
                    type="button"
                    onClick={handleDownloadAll}
                    disabled={downloading !== null}
                    className="inline-flex items-center gap-1.5 whitespace-nowrap px-3 py-1.5 text-xs font-medium text-gray-600 bg-white border border-gray-200 rounded-md hover:bg-gray-50 disabled:opacity-60 disabled:cursor-wait transition-colors"
                    title={attachments.length > 1 ? `Save all ${attachments.length} files as one zip` : 'Save the file'}
                  >
                    {downloading === 'all' ? (
                      <div className="h-3.5 w-3.5 border-2 border-gray-300 border-t-gray-600 rounded-full animate-spin" />
                    ) : (
                      <Download className="h-3.5 w-3.5" />
                    )}
                    Download All
                  </button>
                )}
                <label className="inline-flex items-center gap-1.5 whitespace-nowrap px-3 py-1.5 text-xs font-medium text-gray-600 bg-white border border-gray-200 rounded-md hover:bg-gray-50 cursor-pointer transition-colors">
                  {uploading ? (
                    <div className="h-3.5 w-3.5 border-2 border-gray-300 border-t-gray-600 rounded-full animate-spin" />
                  ) : (
                    <UploadCloud className="h-3.5 w-3.5" />
                  )}
                  Add Files
                  <input type="file" multiple className="sr-only" onChange={(e) => { if (e.target.files) { handleUploadFiles(e.target.files); e.target.value = ''; } }} />
                </label>
              </div>
            </div>
            <div className="p-4">
              {uploadError && <p className="text-xs text-red-600 mb-2" role="alert">{uploadError}</p>}
              {downloadError && <p className="text-xs text-red-600 mb-2" role="alert">{downloadError}</p>}
              {dragDepth > 0 ? (
                <p className="text-sm font-medium text-brand-dark text-center py-4 border-2 border-dashed border-brand-dark/40 rounded-lg">
                  Drop to attach to {ticket.id}
                </p>
              ) : attachments.length === 0 ? (
                <p className="text-sm text-gray-400 text-center py-2">No attachments. Drag files here or click Add Files.</p>
              ) : (
                <ul className="space-y-2">
                  {attachments.map((att) => (
                    <li key={att.url} className="flex items-center gap-2">
                      <a href={att.url} target="_blank" rel="noopener noreferrer" title={att.name} className="min-w-0 flex-1 flex items-center gap-2 text-sm text-brand-dark hover:text-brand-gold transition-colors">
                        <FileText className="h-4 w-4 flex-shrink-0" />
                        <span className="truncate">{att.name}</span>
                      </a>
                      <a
                        href={att.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Open ${att.name}`}
                        className="flex-shrink-0 inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-gray-600 bg-white border border-gray-200 rounded-md hover:bg-gray-50 transition-colors"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        Open
                      </a>
                      <button
                        type="button"
                        onClick={() => handleDownload(att)}
                        disabled={downloading !== null}
                        aria-label={`Download ${att.name}`}
                        className="flex-shrink-0 inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-gray-600 bg-white border border-gray-200 rounded-md hover:bg-gray-50 disabled:opacity-60 disabled:cursor-wait transition-colors"
                      >
                        {downloading === att.url ? (
                          <div className="h-3.5 w-3.5 border-2 border-gray-300 border-t-gray-600 rounded-full animate-spin" />
                        ) : (
                          <Download className="h-3.5 w-3.5" />
                        )}
                        Download
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {dragDepth === 0 && attachments.length > 0 && (
                <p className="mt-3 text-xs text-gray-400 text-center">Drag files here to add more.</p>
              )}
            </div>
          </div>

          <div className="bg-white shadow-sm rounded-xl border border-gray-200 overflow-hidden flex flex-col h-[500px]">
            <div className="px-6 py-4 border-b border-gray-200 bg-gray-50/50">
              <h3 className="text-sm font-semibold text-gray-500 uppercase tracking-widest">Discussion</h3>
            </div>
            <div className="flex-1 overflow-y-auto p-6 space-y-4">
              {ticketComments.length === 0 && <p className="text-sm text-gray-400 text-center">No comments yet.</p>}
              {ticketComments.map((comment) => {
                const commentUser = profiles[comment.userId];
                const isOwn = comment.userId === user?.id;
                const isEditing = editingId === comment.id;
                return (
                  <div key={comment.id} className={`group flex items-end gap-2 ${isOwn ? 'flex-row-reverse' : ''}`}>
                    <Avatar src={commentUser?.photoURL} name={commentUser?.name} className="w-8 h-8 rounded-full border border-gray-200 flex-shrink-0" />
                    <div className={`max-w-[75%] ${isOwn ? 'items-end' : 'items-start'} flex flex-col`}>
                      <div className={`flex items-baseline gap-2 ${isOwn ? 'flex-row-reverse' : ''}`}>
                        <span className="font-medium text-xs text-gray-600">{commentUser?.name || 'Unknown'}</span>
                        <span className="text-[10px] text-gray-400">
                          {(toDate(comment.createdAt) ?? new Date()).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}
                          {comment.editedAt && <span className="italic"> · edited</span>}
                        </span>
                      </div>
                      {isEditing ? (
                        <div className="mt-1 w-full min-w-[220px]">
                          <MentionTextarea
                            value={editingText}
                            onChange={(text, ids) => { setEditingText(text); setEditingMentionIds(ids); }}
                            users={mentionableProfiles}
                            rows={2}
                            className="w-full border-gray-300 rounded-lg shadow-sm focus:ring-brand-dark focus:border-brand-dark sm:text-sm border p-2 resize-none"
                            onSubmit={saveEditComment}
                          />
                          <div className="flex justify-end gap-2 mt-1">
                            <button type="button" onClick={cancelEditComment} className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-gray-600 hover:text-gray-900">
                              <X className="w-3.5 h-3.5" />Cancel
                            </button>
                            <button type="button" onClick={saveEditComment} disabled={!editingText.trim() || savingEdit} className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-white bg-brand-dark rounded-md hover:bg-[#05391B] disabled:opacity-50 transition-colors">
                              <Check className="w-3.5 h-3.5" />Save
                            </button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <div className={`mt-1 p-3 rounded-2xl text-sm whitespace-pre-wrap break-words ${isOwn ? 'bg-brand-dark text-white rounded-br-sm' : 'bg-gray-100 text-gray-800 rounded-bl-sm'}`}>{renderCommentBody(comment.body, comment.mentionedIds || [], profiles, isOwn ? 'dark' : 'light')}</div>
                          {isOwn && (
                            <div className="flex gap-3 mt-1 opacity-70 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                              <button type="button" onClick={() => startEditComment(comment)} className="inline-flex items-center gap-1 text-[11px] text-gray-400 hover:text-gray-700 transition-colors">
                                <Pencil className="w-3 h-3" />Edit
                              </button>
                              <button type="button" onClick={() => setDeletingComment(comment)} className="inline-flex items-center gap-1 text-[11px] text-gray-400 hover:text-red-600 transition-colors">
                                <Trash2 className="w-3 h-3" />Delete
                              </button>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
              <div ref={commentsEndRef} />
            </div>
            <div className="p-4 border-t border-gray-200 bg-gray-50">
              <form onSubmit={handleAddComment} className="flex items-end gap-3">
                <MentionTextarea
                  value={newComment}
                  onChange={(text, ids) => { setNewComment(text); setPendingMentionIds(ids); }}
                  users={mentionableProfiles}
                  placeholder="Add a comment… type @ to mention"
                  rows={2}
                  className="flex-1 w-full border-gray-300 rounded-lg shadow-sm focus:ring-brand-dark focus:border-brand-dark sm:text-sm border p-3 resize-none"
                  onSubmit={() => handleAddComment()}
                />
                <button type="submit" disabled={!newComment.trim() || postingComment} aria-label="Send comment" className="p-3 bg-brand-dark text-white rounded-lg hover:bg-[#05391B] disabled:opacity-50 transition-colors shadow-sm">
                  <Send className="w-5 h-5" />
                </button>
              </form>
            </div>
          </div>
        </div>

        <div className="w-full lg:w-80 space-y-6">
          <div className="bg-white shadow-sm rounded-xl border border-gray-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-200 bg-gray-50/50">
              <h3 className="text-sm font-semibold text-gray-500 uppercase tracking-widest">Details</h3>
            </div>
            <div className="p-6 space-y-5">
              <div>
                <span className="block text-xs font-medium text-gray-500 uppercase mb-1">Type</span>
                {canEditTicket ? (
                  <>
                    <select
                      value={ticket.type}
                      onChange={(e) => { if (e.target.value !== ticket.type) setPendingType(e.target.value); }}
                      aria-label="Request type"
                      className="block w-full pl-3 pr-8 py-1.5 text-sm border-gray-300 focus:outline-none focus:ring-brand-dark focus:border-brand-dark rounded-md border bg-gray-50"
                    >
                      {requestTypeChoices(requestTypes, ticket.type).map((name) => <option key={name} value={name}>{name}</option>)}
                    </select>
                    <p className="mt-1 text-xs text-gray-500">Changing the type hands the ticket to that type's assignees.</p>
                  </>
                ) : (
                  <span className="text-sm text-gray-900 font-medium">{ticket.type}</span>
                )}
              </div>
              <div>
                <span className="block text-xs font-medium text-gray-500 uppercase mb-1">Status</span>
                {canEditTicket && !scheduled ? (
                  <select value={ticket.status} onChange={(e) => handleStatusChange(e.target.value as TicketStatus)} className="block w-full pl-3 pr-8 py-1.5 text-sm border-gray-300 focus:outline-none focus:ring-brand-dark focus:border-brand-dark rounded-md border bg-gray-50">
                    {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                ) : (
                  <StatusBadge status={ticket.status} />
                )}
              </div>
              <div>
                <span className="block text-xs font-medium text-gray-500 uppercase mb-1">Priority</span>
                {canEditTicket ? (
                  <select value={ticket.priority} onChange={(e) => handlePriorityChange(e.target.value as TicketPriority)} className="block w-full pl-3 pr-8 py-1.5 text-sm border-gray-300 focus:outline-none focus:ring-brand-dark focus:border-brand-dark rounded-md border bg-gray-50">
                    {PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}
                  </select>
                ) : (
                  <PriorityBadge priority={ticket.priority} />
                )}
              </div>
              <div>
                <span className="block text-xs font-medium text-gray-500 uppercase mb-1">Submitter</span>
                <div className="flex items-center gap-2 mt-1">
                  {submitter && <Avatar src={submitter.photoURL} name={submitter.name} className="w-6 h-6 rounded-full" />}
                  <span className="text-sm text-gray-900">{submitter?.name || '—'}</span>
                </div>
              </div>
              <div>
                <span className="block text-xs font-medium text-gray-500 uppercase mb-1">Assignees</span>
                {canEditTicket ? (
                  <AssigneeChips
                    value={assigneeIds}
                    onChange={handleAssigneesChange}
                    admins={allProfiles}
                    lockedIds={lockedIds}
                    lockedReason={LAST_MANAGER_MESSAGE}
                  />
                ) : assignees.length > 0 ? (
                  <div className="flex flex-wrap gap-2 mt-1">
                    {assignees.map((a) => (
                      <div key={a.id} className="flex items-center gap-1.5 bg-gray-100 rounded-full pl-1 pr-2 py-0.5">
                        <Avatar src={a.photoURL} name={a.name} className="w-5 h-5 rounded-full" />
                        <span className="text-xs text-gray-900">{a.name}</span>
                      </div>
                    ))}
                  </div>
                ) : <span className="text-sm text-gray-500 italic">Unassigned</span>}
              </div>
              <div><span className="block text-xs font-medium text-gray-500 uppercase mb-1">Created</span><span className="text-sm text-gray-900">{(toDate(ticket.createdAt) ?? new Date()).toLocaleDateString()}</span></div>
            </div>
          </div>

          <div className="bg-white shadow-sm rounded-xl border border-gray-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-200 bg-gray-50/50">
              <h3 className="text-sm font-semibold text-gray-500 uppercase tracking-widest">History</h3>
            </div>
            <div className="p-6">
              <div className="relative border-l-2 border-gray-200 ml-3 space-y-6">
                <div className="relative pl-6">
                  <div className="absolute -left-[9px] top-1 w-4 h-4 rounded-full bg-blue-500 border-4 border-white" />
                  <p className="text-sm font-medium text-gray-900">Ticket Created</p>
                  <p className="text-xs text-gray-500 flex items-center mt-1"><Clock className="w-3 h-3 mr-1" />{(toDate(ticket.createdAt) ?? new Date()).toLocaleString()}</p>
                </div>
                {ticket.status !== 'Open' && (
                  <div className="relative pl-6">
                    <div className="absolute -left-[9px] top-1 w-4 h-4 rounded-full bg-amber-500 border-4 border-white" />
                    <p className="text-sm font-medium text-gray-900">Status: {ticket.status}</p>
                    <p className="text-xs text-gray-500 flex items-center mt-1"><Clock className="w-3 h-3 mr-1" />{(toDate(ticket.updatedAt) ?? new Date()).toLocaleString()}</p>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>
      <ConfirmModal
        open={!!pendingType}
        title="Change Request Type"
        message={typeChangeMessage}
        confirmLabel="Change Type"
        onConfirm={handleTypeChange}
        onCancel={() => setPendingType(null)}
      />
      <ConfirmModal
        open={showDeleteConfirm}
        title="Delete Ticket"
        message={`Permanently delete ${ticket.id}? This will remove all comments and attachments. This cannot be undone.`}
        confirmLabel="Delete"
        danger
        onConfirm={handleDeleteTicket}
        onCancel={() => setShowDeleteConfirm(false)}
      />
      <ConfirmModal
        open={showCancelConfirm}
        title="Cancel Scheduled Ticket"
        message={`Cancel ${ticket.id}? It will never go live and will be removed. This cannot be undone.`}
        confirmLabel="Cancel Ticket"
        danger
        onConfirm={handleCancelSchedule}
        onCancel={() => setShowCancelConfirm(false)}
      />
      <ConfirmModal
        open={!!deletingComment}
        title="Delete Comment"
        message="Delete this comment? This cannot be undone."
        confirmLabel="Delete"
        danger
        onConfirm={handleDeleteComment}
        onCancel={() => setDeletingComment(null)}
      />
    </div>
  );
}
