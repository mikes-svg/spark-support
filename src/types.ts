export type Role = 'superadmin' | 'admin' | 'user';

/** True for admin or superadmin — i.e. anyone who can access admin pages. */
export function isAdminRole(role?: string | null): boolean {
  return role === 'admin' || role === 'superadmin';
}

/** True only for superadmin — the only role that can delete tickets. */
export function isSuperadminRole(role?: string | null): boolean {
  return role === 'superadmin';
}

/**
 * Human-facing label for a role. The stored values stay 'superadmin' | 'admin'
 * | 'user'; only the display name changes: superadmin → "Administrator",
 * admin → "Manager".
 */
export function roleLabel(role?: string | null): string {
  if (role === 'superadmin') return 'Administrator';
  if (role === 'admin') return 'Manager';
  return 'User';
}
// 'Scheduled' is a pre-live state: the ticket exists but has a future go-live
// date and behaves as if it hasn't been submitted yet. A Cloud Function flips
// it to 'Open' (sending assignee emails, resetting createdAt) on the go-live
// date. It is intentionally NOT offered in the manual status dropdowns.
export type TicketStatus = 'Open' | 'In Progress' | 'On Hold' | 'Resolved' | 'Scheduled';
export type TicketPriority = 'Low' | 'Medium' | 'High' | 'Urgent';

/** A Firestore Timestamp (has toDate()) or an ISO date string, as read off a document. */
export type FsTimestamp = { toDate: () => Date } | string;

/**
 * A ticket document, as read by the various views. Fields that only some views
 * populate/read are optional so one shape fits the dashboard, admin, detail,
 * and analytics pages.
 */
export interface Ticket {
  id: string;
  type: string;
  title: string;
  description?: string;
  status: TicketStatus;
  priority: TicketPriority;
  assigneeIds?: string[];
  assigneeId?: string | null;
  submitterId: string;
  participants?: string[];
  createdAt: FsTimestamp;
  updatedAt?: FsTimestamp;
  scheduledFor?: FsTimestamp | null;
}

/**
 * A profile/user document as read for display (a directory entry). `email` and
 * `role` are optional because not every read path needs or fetches them. The
 * Team/Settings forms keep their own stricter shape, and AuthContext keeps its
 * own all-required Profile for the signed-in user.
 */
export interface Profile {
  id: string;
  name: string;
  photoURL: string;
  email?: string;
  role?: Role;
  onboardingAccess?: boolean;
  tasksAccess?: boolean;
  categoriesAccess?: boolean;
}

/**
 * True if the user can SEE the Property Onboarding section (read-only is enough).
 * Access is per-person: Administrators always have it, everyone else — Managers
 * and Users alike — needs the onboardingAccess flag toggled on from the Team
 * page. Toggling it off removes access for anyone below Administrator.
 */
export function hasOnboardingAccess(profile?: { role?: string | null; onboardingAccess?: boolean } | null): boolean {
  if (!profile) return false;
  return isSuperadminRole(profile.role) || profile.onboardingAccess === true;
}

/**
 * True if the user can EDIT onboarding checklists (statuses, notes, dates, rows).
 * Administrators always can; anyone else granted onboarding access — Manager
 * or User — can edit too. (Granted Managers were view-only until 2026-11-09;
 * the template and the property list themselves stay Administrator-only.)
 */
export function canEditOnboarding(profile?: { role?: string | null; onboardingAccess?: boolean } | null): boolean {
  if (!profile) return false;
  return isSuperadminRole(profile.role) || profile.onboardingAccess === true;
}

/**
 * True if the user can see the Tasks section at all.
 *
 * Mirrors hasOnboardingAccess deliberately: Administrators always have it, and
 * everyone else — Managers and Users alike — needs the flag toggled on from the
 * Team page. Tasks replace a tool not everyone used, so defaulting the whole
 * company in would put a section in front of people with nothing in it.
 *
 * This gates ACCESS to the section, not visibility within it: once someone is
 * in, they see all tasks, which is how the team worked in ClickUp.
 */
export function hasTasksAccess(profile?: { role?: string | null; tasksAccess?: boolean } | null): boolean {
  if (!profile) return false;
  return isSuperadminRole(profile.role) || profile.tasksAccess === true;
}

/**
 * True if the user may manage Categories (request types) from Settings: add,
 * rename, activate, delete them and set their default assignees.
 *
 * Administrators always can. A Manager can only once an Administrator turns
 * the Categories toggle on for them from the Team page; the grant is per
 * person, not per role, so the team can pick exactly which Managers own the
 * category list. A User never can — the toggle is not offered for them, and
 * the Firestore rule (canEditCategories in firestore.rules) ignores the flag
 * on a User's profile even if one were set by hand.
 */
export function canEditCategories(profile?: { role?: string | null; categoriesAccess?: boolean } | null): boolean {
  if (!profile) return false;
  return isSuperadminRole(profile.role) || (profile.role === 'admin' && profile.categoriesAccess === true);
}

// ─── Property onboarding ─────────────────────────────────────────────────────

export type OnboardingStatus = 'Not Started' | 'In Progress' | 'Complete' | 'N/A';

export const ONBOARDING_STATUSES: OnboardingStatus[] = ['Not Started', 'In Progress', 'Complete', 'N/A'];

/** A row of the reusable checklist template that seeds every new property. */
export interface OnboardingTemplateItem {
  id: string;
  section: string;
  order: number;
  code: string;
  /** 1 renders as a sub-item of the row above (mirrors the sheet's indented rows). */
  indent: 0 | 1;
  title: string;
  responsibleIds: string[];
  /** Offset in days from the property's closing date; negative = before closing. */
  daysFromClosing: number | null;
  /**
   * The named template this row belongs to. Rows written before templates were
   * named have none and belong to their checklist's default ("Standard").
   */
  templateId?: string;
}

/** A property being onboarded — one "tab" in the UI. */
export interface OnboardingProperty {
  id: string;
  name: string;
  /** All property dates are 'YYYY-MM-DD' strings; see src/lib/dates.ts. */
  closingDate: string | null;
  psaExecutionDate: string | null;
  titleCommitmentDate: string | null;
  titleNoticeDate: string | null;
  ddCompletionDate: string | null;
  extension: string;
  archived: boolean;
  createdAt?: FsTimestamp;
  createdBy?: string;
}

/** A record of a due date being pushed back, with the reason the owner gave. */
export interface OnboardingDelay {
  at: string;
  byId: string;
  fromDate: string | null;
  toDate: string | null;
  reason: string;
}

/** One checklist row on one property, instantiated from a template item. */
export interface OnboardingTask {
  id: string;
  propertyId: string;
  section: string;
  order: number;
  code: string;
  indent: 0 | 1;
  title: string;
  responsibleIds: string[];
  daysFromClosing: number | null;
  dueDate: string | null;
  status: OnboardingStatus;
  notes: string;
  delays?: OnboardingDelay[];
}

// ─── Due-diligence materials ─────────────────────────────────────────────────
// The seller's DD request list, one row per document requested. Each property
// gets its own copy of a DD Materials template (see src/lib/ddTemplates.ts).

export type DdStatus = 'Outstanding' | 'To Review' | 'Complete' | 'N/A';

export const DD_STATUSES: DdStatus[] = ['Outstanding', 'To Review', 'Complete', 'N/A'];

export interface OnboardingDdItem {
  id: string;
  propertyId: string;
  order: number;
  item: string;
  status: DdStatus;
  notes: string;
}

/** A vendor serving one property — a row on its Vendors tab. */
export interface OnboardingVendor {
  id: string;
  propertyId: string;
  order: number;
  fullName: string;
  companyName: string;
  email: string;
  phone: string;
  serviceType: string;
  notes: string;
}

// ─── Property notebooks ──────────────────────────────────────────────────────
// One notebook per property, owned by its creator and private until shared.
// `body` on a page is JSON.stringify(<TipTap doc>) — a string, so Firestore's
// 20-level nesting cap can't reject a deeply-nested rich-text document.

export interface OnboardingNotebook {
  id: string;                 // == the property id (one notebook per property)
  propertyId: string;
  ownerId: string;            // creator uid
  pageOrder: string[];        // page ids in display order
  sharedWithUserIds: string[]; // notebook-level view access
  editorIds: string[];        // notebook-level edit access
  createdAt?: FsTimestamp;
  updatedAt?: FsTimestamp;
}

export interface OnboardingNotebookPage {
  id: string;
  title: string;
  body: string;               // JSON.stringify(<TipTap doc>)
  sharedWithUserIds: string[]; // page-level view access (for users without notebook access)
  editorIds: string[];        // page-level edit access
  createdBy?: string;
  order?: number;             // fallback ordering; pageOrder on the notebook is authoritative
  createdAt?: FsTimestamp;
  updatedAt?: FsTimestamp;
}

/** How a notebook or page is shared with one person. */
export type NotebookShareLevel = 'none' | 'view' | 'edit';

/** True if a ticket is scheduled for a future go-live and not yet live. */
export function isScheduled(ticket: { status?: string | null }): boolean {
  return ticket.status === 'Scheduled';
}

/** Backward-compat: read assignees as an array, supporting old `assigneeId` string field. */
export function getAssigneeIds(ticket: { assigneeIds?: string[] | null; assigneeId?: string | null }): string[] {
  if (Array.isArray(ticket.assigneeIds)) return ticket.assigneeIds.filter(Boolean);
  if (ticket.assigneeId) return [ticket.assigneeId];
  return [];
}

/**
 * Who can see a ticket: the submitter and every assignee. The participants
 * array is what firestore.rules and the My Tickets query read.
 *
 * A Scheduled ticket keeps everyone but the submitter OUT until it goes live —
 * the activation function adds (and notifies) them on the go-live date.
 */
export function ticketParticipants(
  ticket: { submitterId: string; status?: string | null },
  assigneeIds: string[],
): string[] {
  if (isScheduled(ticket)) return [ticket.submitterId];
  return [...new Set([ticket.submitterId, ...assigneeIds].filter(Boolean))];
}

/**
 * A request type (Settings → Request Types). A ticket stores the type's NAME
 * in `Ticket.type`, not its id — that predates this interface and every
 * filter and email keys off the name, so it stays that way.
 *
 * The default assignees are the type's routing: a ticket submitted under the
 * type, or moved to it later, goes to them.
 */
export interface RequestType {
  id: string;
  name: string;
  defaultAssigneeIds?: string[];
  /** Legacy single-assignee field; read through getDefaultAssigneeIds(). */
  defaultAssigneeId?: string | null;
  active: boolean;
}

/** Backward-compat: read default assignees as an array, supporting old `defaultAssigneeId` string field. */
export function getDefaultAssigneeIds(rt: { defaultAssigneeIds?: string[] | null; defaultAssigneeId?: string | null }): string[] {
  if (Array.isArray(rt.defaultAssigneeIds)) return rt.defaultAssigneeIds.filter(Boolean);
  if (rt.defaultAssigneeId) return [rt.defaultAssigneeId];
  return [];
}

// ─── Tasks (ClickUp replacement) ─────────────────────────────────────────────
// A separate collection from `tickets` on purpose: tickets have a fixed
// five-value status enum wired into StatusBadge, the analytics page, the 07:00
// digest, and three email triggers. Tasks carry per-list custom statuses, so
// every piece of logic here keys off `statusType` — NEVER a status label. That
// is what makes a status safe to rename or add without silently breaking
// carryover, digests, metrics, or overdue counts.

/**
 * The semantic kind of a status, independent of what it's called.
 * - `scheduled` — pre-live; hidden from lists/calendar/digests until goLiveDate
 *   (the same mechanic tickets already have; see `isScheduled` above).
 * - `todo` / `active` / `waiting` — live work.
 * - `done` / `closed` — finished; `closed` means "no longer relevant" rather
 *   than "completed", but both count as done for progress and metrics.
 */
export type TaskStatusType = 'scheduled' | 'todo' | 'active' | 'waiting' | 'done' | 'closed';

export type TaskPriority = 'Low' | 'Medium' | 'High' | 'Urgent';

/** One status inside a status set. `color` is a hex string for the pill. */
export interface TaskStatusDef {
  id: string;
  name: string;
  color: string;
  order: number;
  type: TaskStatusType;
}

/** A reusable named collection of statuses, attached to a list. */
export interface TaskStatusSet {
  id: string;
  name: string;
  statuses: TaskStatusDef[];
}

/** Top level of the hierarchy: Space → (Folder →)* List. */
export interface TaskSpace {
  id: string;
  name: string;
  order: number;
  archived: boolean;
  /**
   * Switches off every task notification for this space — immediate mail,
   * scheduled go-live and stage handoff mail, and the morning brief's task
   * section. Resolved server-side in functions/taskSpaceNotifications.js.
   * Absent means on, so spaces that predate the field need no migration.
   */
  notificationsMuted?: boolean;
}

/**
 * Maximum depth of nesting below a space (folder > subfolder > list).
 * Depth 0 = direct child of a space, depth 2 = deepest allowed leaf. A cap
 * keeps pickers flat enough to be native selects and keeps validation cheap.
 */
export const MAX_LIST_DEPTH = 3;

export interface TaskList {
  id: string;
  spaceId: string;
  name: string;
  order: number;
  archived: boolean;
  /** Which status set this list's tasks use. Null for folders (they don't hold tasks). */
  defaultStatusSetId: string | null;
  /**
   * Optional parent (folder or top-level list), giving up to three levels of
   * nesting below a space: folder → subfolder → list.
   *
   * Depth is capped at MAX_LIST_DEPTH (3) and a cycle guard is enforced at
   * write time (validateParent in taskFolders.ts). The cap keeps pickers
   * manageable and mirrors ClickUp's Space → Folder → List → (sub) model
   * that Greg asked for.  Existing one-level sub-lists (list under a
   * top-level list, no kind field) continue to work unchanged.
   */
  parentListId?: string | null;
  /**
   * 'folder' nodes organise lists but never hold tasks themselves.
   * Absent (or undefined) means 'list' — the historical default so that
   * existing docs need no migration.
   */
  kind?: 'folder' | 'list';
}

/** True when the node is a folder (organises lists but holds no tasks). */
export function isFolder(l: Pick<TaskList, 'kind'>): boolean {
  return l.kind === 'folder';
}

/** True when the list is a sub-list of another. */
export function isSubList(list: Pick<TaskList, 'parentListId'>): boolean {
  return !!list.parentListId;
}

/**
 * Nodes arranged for display: depth-first, siblings sorted by name, children
 * directly after their parent. A node whose parent is missing, in another
 * space, or part of a cycle is treated as top-level (never dropped, never
 * infinite loop). Every input node appears exactly once.
 */
export function orderListsByHierarchy(
  lists: TaskList[],
  sortBy: 'name' | 'order' = 'name',
): { list: TaskList; depth: number }[] {
  const byName = (a: TaskList, b: TaskList) => (a.name || '').localeCompare(b.name || '');
  // 'order' keeps the admin-defined sequence (what the task-create picker has always used), ties by name.
  const bySibling = sortBy === 'order'
    ? (a: TaskList, b: TaskList) => ((a.order ?? 0) - (b.order ?? 0)) || byName(a, b)
    : byName;
  const byIdMap = new Map(lists.map((l) => [l.id, l]));
  const idSet = new Set(lists.map((l) => l.id));
  // A parent counts only if it exists in the same space.
  const parentOk = (l: TaskList) => !!l.parentListId && idSet.has(l.parentListId) && byIdMap.get(l.parentListId)?.spaceId === l.spaceId;
  const childrenOf = new Map<string | null, TaskList[]>();
  const hasValidParent = new Set<string>();

  for (const l of lists) {
    const pid = parentOk(l) ? l.parentListId ?? null : null;
    if (pid) hasValidParent.add(l.id);
    const bucket = childrenOf.get(pid) ?? [];
    bucket.push(l);
    childrenOf.set(pid, bucket);
  }

  // Detect cycles: walk each node's parent chain; if we revisit, it's a cycle.
  const cycleNodes = new Set<string>();
  for (const l of lists) {
    const visited = new Set<string>();
    let cur: string | undefined | null = l.id;
    while (cur) {
      if (visited.has(cur)) { visited.forEach((id) => cycleNodes.add(id)); break; }
      visited.add(cur);
      const node = lists.find((n) => n.id === cur);
      cur = node && parentOk(node) ? node.parentListId : null;
    }
  }

  // Move cycle nodes to top level
  if (cycleNodes.size > 0) {
    for (const cid of cycleNodes) {
      if (hasValidParent.has(cid)) {
        const node = byIdMap.get(cid);
        const oldPid = node?.parentListId;
        if (!node || !oldPid) continue;
        const oldBucket = childrenOf.get(oldPid);
        if (oldBucket) childrenOf.set(oldPid, oldBucket.filter((n) => n.id !== cid));
        const roots = childrenOf.get(null) ?? [];
        roots.push(node);
        childrenOf.set(null, roots);
        hasValidParent.delete(cid);
      }
    }
  }

  const out: { list: TaskList; depth: number }[] = [];
  const emitted = new Set<string>();

  function walk(parentId: string | null, depth: number) {
    const children = childrenOf.get(parentId);
    if (!children) return;
    for (const child of [...children].sort(bySibling)) {
      if (emitted.has(child.id)) continue;
      emitted.add(child.id);
      out.push({ list: child, depth });
      walk(child.id, depth + 1);
    }
  }

  walk(null, 0);

  // Safety: any node not emitted (shouldn't happen) goes at top level
  for (const l of lists) {
    if (!emitted.has(l.id)) {
      out.push({ list: l, depth: 0 });
    }
  }

  return out;
}

export interface TaskTag {
  id: string;
  name: string;
  color: string;
}

/**
 * A property in the managed portfolio, by name only. Kept separate from
 * OnboardingProperty (deals in flight, with dates and checklists); see
 * src/lib/portfolioProperties.ts. Archived ones stay on record but leave
 * the pickers.
 */
export interface PortfolioProperty {
  id: string;
  name: string;
  archived: boolean;
}

/**
 * A checklist item on a task. Stored as an array field on the task, not a
 * subcollection — subtasks are always read and written with their parent.
 */
/**
 * One step in a sequential sign-off chain.
 *
 * Distinct from a subtask on purpose. Subtasks are a checklist — any of them,
 * in any order, by anyone on the task. Stages are a handoff: only the current
 * one is actionable, finishing it moves the task to the next person, and the
 * last one finishing closes the task. "Adrian completes stage 1, it routes to a
 * manager for final review" is a stage chain, not a checklist.
 */
export interface TaskStage {
  id: string;
  name: string;
  /** Who the task is assigned to while this stage is current. */
  assigneeIds: string[];
  done: boolean;
  doneAt?: FsTimestamp | null;
  doneBy?: string | null;
  order: number;
}

/**
 * The stage awaiting action — the first unfinished one. Null when there are no
 * stages, or when every stage is done.
 */
export function currentStage(stages?: TaskStage[] | null): TaskStage | null {
  if (!stages || stages.length === 0) return null;
  const ordered = [...stages].sort((a, b) => a.order - b.order);
  return ordered.find((s) => !s.done) ?? null;
}

/** True once every stage is signed off. */
export function allStagesComplete(stages?: TaskStage[] | null): boolean {
  return !!stages && stages.length > 0 && stages.every((s) => s.done);
}

/**
 * Whether `uid` may sign off right now.
 *
 * Only the current stage's assignees, so a later approver cannot reach back and
 * close a step that has not come to them yet. An empty assignee list means
 * "whoever is on the task", which keeps a half-configured chain usable rather
 * than stuck.
 */
export function canCompleteStage(uid: string, stage: TaskStage | null, taskAssignees: string[]): boolean {
  if (!stage) return false;
  if (stage.assigneeIds.length === 0) return taskAssignees.includes(uid);
  return stage.assigneeIds.includes(uid);
}

export interface Subtask {
  id: string;
  title: string;
  done: boolean;
  doneAt?: FsTimestamp | null;
  doneBy?: string | null;
  assigneeIds?: string[];
  /** 'YYYY-MM-DD'; see src/lib/dates.ts. */
  dueDate?: string | null;
  order: number;
  /** Set by `carry-unfinished` recurrence, so the UI can mark it as carried over. */
  carriedFromTaskId?: string | null;
}

export interface Task {
  id: string;
  listId: string;
  /** Denormalized from the list so space-wide queries don't need a join. */
  spaceId: string;
  title: string;
  /** JSON.stringify(<TipTap doc>) — a STRING, like notebook pages, so Firestore's
   *  20-level nesting cap can't reject a deeply-nested rich-text description. */
  description?: string;
  /** Status is denormalized onto the task: the id points at the set, the name
   *  renders without a lookup, and the type is what every query filters on. */
  statusId: string;
  statusName: string;
  statusType: TaskStatusType;
  /** Who the work is blocked on — replaces ClickUp's person-named statuses
   *  (PENDING EDITA / PENDING CHLOE'), which broke whenever staff changed. */
  waitingOnUserId?: string | null;
  priority: TaskPriority | null;
  assigneeIds: string[];
  creatorId: string;
  watcherIds: string[];
  /** creator + assignees + watchers, deduped. Gates writes in firestore.rules. */
  participants: string[];
  /** Calendar days as 'YYYY-MM-DD' strings — never Date objects. */
  startDate: string | null;
  dueDate: string | null;
  /** Optional 'HH:mm' for timed calendar events; a bare dueDate is all-day. */
  dueTime?: string | null;
  /** A `scheduled` task goes live on this date. */
  goLiveDate?: string | null;
  tagIds: string[];
  subtasks: Subtask[];
  /** Sequential sign-off chain. Empty or absent means an ordinary task. */
  stages?: TaskStage[];
  /** Manual sort position within its list (see the listId+order index). */
  order?: number;
  seriesId?: string | null;
  /** Deterministic per-occurrence key (e.g. '2026-10-15'); with seriesId it
   *  forms the doc id, so a retried generator run cannot duplicate. */
  occurrenceKey?: string | null;
  gcalEventId?: string | null;
  gcalSyncedAt?: FsTimestamp | null;
  completedAt?: FsTimestamp | null;
  createdAt?: FsTimestamp;
  updatedAt?: FsTimestamp;
}

/**
 * What `createTask` accepts: the three fields a task can't exist without, plus
 * any other task field. Everything omitted is defaulted by src/lib/tasks.ts.
 */
export type TaskInput = Pick<Task, 'listId' | 'spaceId' | 'title' | 'creatorId'> &
  Partial<Omit<Task, 'id' | 'listId' | 'spaceId' | 'title' | 'creatorId' | 'participants'>>;

/** Attachment metadata doc under `tasks/{taskId}/attachments`. Unlike tickets
 *  (which list through a callable), tasks record uploads in Firestore, so
 *  delete, uploader attribution, and size display need no function round-trip. */
export interface TaskAttachment {
  id: string;
  name: string;
  contentType: string;
  size: number;
  storagePath: string;
  url: string;
  uploadedBy: string;
  uploadedAt?: FsTimestamp;
}

export interface TaskComment {
  id: string;
  taskId: string;
  userId: string;
  body: string;
  mentionedIds: string[];
  createdAt?: FsTimestamp;
  editedAt?: FsTimestamp | null;
}

export type TaskEventType =
  | 'created'
  | 'status_changed'
  | 'priority_changed'
  | 'assignees_changed'
  | 'due_date_changed'
  | 'subtask_toggled'
  | 'commented'
  | 'activated'
  | 'occurrence_created'
  | 'missed_occurrence'
  | 'reassigned';

/** Audit-log entry. Append-only: rules forbid update and delete. */
export interface TaskEvent {
  id: string;
  taskId: string;
  type: TaskEventType;
  actorId: string;
  fromStatusId?: string | null;
  toStatusId?: string | null;
  fromStatusType?: TaskStatusType | null;
  toStatusType?: TaskStatusType | null;
  fromPriority?: TaskPriority | null;
  toPriority?: TaskPriority | null;
  fromAssigneeIds?: string[];
  toAssigneeIds?: string[];
  fromDueDate?: string | null;
  toDueDate?: string | null;
  subtaskId?: string | null;
  /** Free-text detail for summary events (mass reassign, missed occurrence). */
  note?: string | null;
  createdAt?: FsTimestamp;
}

// ─── Recurrence ──────────────────────────────────────────────────────────────
// Recurrence MATH lives server-side in functions/recurrence.js; these types only
// describe the stored definition. The client never recomputes occurrences — two
// copies of date math is how such features silently drift apart.

export type TaskRecurrenceFreq = 'daily' | 'weekly' | 'biweekly' | 'monthly' | 'yearly' | 'custom';

export interface TaskSeriesRecurrence {
  freq: TaskRecurrenceFreq;
  interval: number;
  /** 0=Sunday … 6=Saturday. Weekly / biweekly. */
  byWeekday?: number[];
  dayOfMonth?: number | 'last';
  monthlyMode?: 'day-of-month' | 'nth-weekday';
}

/** Mirrors ClickUp's "Include in new task" checkboxes. */
export interface TaskCopyOnRecur {
  description: boolean;
  subtasks: boolean;
  subtaskAssignees: boolean;
  remapSubtaskDates: boolean;
  assignees: boolean;
  watchers: boolean;
  comments: boolean;
  tags: boolean;
  /** false = each occurrence gets a fresh, unchecked subtask list. */
  keepCheckedItems: boolean;
  /** `reset` is ClickUp parity; `carry-unfinished` drags undone items forward
   *  and is bounded at 3 consecutive carries before the UI/digest flags it. */
  carryMode: 'reset' | 'carry-unfinished';
  attachments: boolean;
  activity: boolean;
}

/** What to do when the current occurrence is still open as the next falls due. */
export type TaskMissedPolicy = 'skip-to-next' | 'accumulate' | 'keep-one-open';

export interface TaskSeries {
  id: string;
  name: string;
  /** The task fields each occurrence is minted from, plus the subtask template. */
  payload: Partial<Omit<Task, 'id' | 'subtasks'>> & {
    subtaskTemplate?: { title: string; order: number }[];
  };
  recurrence: TaskSeriesRecurrence;
  /** DEFAULT 'on-completion': the next occurrence appears when someone finishes
   *  the current one, which is how the audited ClickUp series were configured. */
  trigger: 'on-completion' | 'on-schedule';
  /** ClickUp's "Update status to: TO DO". */
  resetStatusTo: string;
  skipWeekends: boolean;
  weekendShift: 'next' | 'previous';
  startOffsetDays: number;
  copyOnRecur: TaskCopyOnRecur;
  missedPolicy: TaskMissedPolicy;
  endDate?: string | null;
  occurrenceLimit?: number | null;
  active: boolean;
  timezone: string;
  creatorId: string;
  createdAt?: FsTimestamp;
  updatedAt?: FsTimestamp;
}

/** A saved set of tasks a user can instantiate at once, dated off a start day. */
export interface TaskTemplate {
  id: string;
  name: string;
  tasks: (Partial<Omit<Task, 'id'>> & { title: string; dueOffsetDays: number | null })[];
  createdBy?: string;
  createdAt?: FsTimestamp;
}

/**
 * The composable filter every task list view passes to `listTasks`. Every field
 * is optional and they AND together. Which parts run as Firestore constraints
 * and which are applied in memory is documented on `listTasks` itself.
 */
export interface TaskFilter {
  spaceId?: string | null;
  listId?: string | null;
  /** UI selection: which folder or list-with-children the user picked. */
  folderId?: string | null;
  /** Resolved descendant list ids for folder filtering. `[]` = empty folder (match nothing). */
  listIds?: string[];
  assigneeIds?: string[];
  statusTypes?: TaskStatusType[];
  tagIds?: string[];
  priorities?: TaskPriority[];
  seriesId?: string | null;
  /** Inclusive 'YYYY-MM-DD' bounds on dueDate. */
  dueFrom?: string | null;
  dueTo?: string | null;
  /** Default false — done/closed tasks are hidden unless asked for. */
  includeDone?: boolean;
  /** Default false — `scheduled` tasks stay hidden until they go live. */
  includeScheduled?: boolean;
  /** Case-insensitive substring match on the title, applied in memory. */
  search?: string;
  limit?: number;
}

// ─── Task predicates ─────────────────────────────────────────────────────────
// All four key off `statusType` ONLY. Never compare a status label here: labels
// are per-list, renameable, and were named after people in the old system.

/** Finished: completed or closed-as-irrelevant. Both stop counting as work. */
export function isTaskDone(task: { statusType?: string | null }): boolean {
  return task.statusType === 'done' || task.statusType === 'closed';
}

/** Live work — shows in lists, the calendar, and digests. Excludes both
 *  not-yet-live (`scheduled`) and finished tasks. */
export function isTaskLive(task: { statusType?: string | null }): boolean {
  return task.statusType === 'todo' || task.statusType === 'active' || task.statusType === 'waiting';
}

/** Blocked on someone else (pair with `waitingOnUserId` to say who). */
export function isTaskWaiting(task: { statusType?: string | null }): boolean {
  return task.statusType === 'waiting';
}

/**
 * Past due. `today` is a 'YYYY-MM-DD' string from `todayStr()` — passed in
 * rather than read here so this module stays dependency-free and so a whole
 * list renders against one consistent "today".
 *
 * Strictly before today, matching isOverdue() in src/lib/onboarding.ts: a task
 * due today is not yet late. Finished and not-yet-live tasks are never overdue.
 */
export function isTaskOverdue(
  task: { statusType?: string | null; dueDate?: string | null },
  today: string,
): boolean {
  if (!task.dueDate || !today) return false;
  if (isTaskDone(task) || task.statusType === 'scheduled') return false;
  return task.dueDate < today;
}
