/**
 * Task detail — Phase 1 of docs/CLICKUP_MIGRATION_PLAN.md.
 *
 * Modelled on src/pages/TicketDetailPage.tsx: inline edit with optimistic
 * update + rollback + an actionError banner, comments and activity in the
 * right rail, attachments below. The comments, activity, attachments, editor,
 * and subtask components already exist as typed stubs under
 * src/components/tasks/ — wired here rather than inlining their markup.
 */
import { useEffect, useState } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import { collection, getDocs } from 'firebase/firestore';
import { ArrowLeft, Trash2, ListChecks, MessageSquare, Activity, Paperclip, Repeat } from 'lucide-react';
import { db } from '../lib/firebase';
import { useAuth } from '../context/AuthContext';
import { PageSpinner } from '../components/PageSpinner';
import { ConfirmModal } from '../components/ConfirmModal';
import { TaskEditor } from '../components/tasks/TaskEditor';
import { SubtaskEditor } from '../components/tasks/SubtaskEditor';
import { StageEditor } from '../components/tasks/StageEditor';
import { TaskComments } from '../components/tasks/TaskComments';
import { TaskActivity } from '../components/tasks/TaskActivity';
import { TaskAttachments } from '../components/tasks/TaskAttachments';
import { getTask, updateTask, deleteTask, setStatus, toggleSubtask, canEditTask, TASK_LISTS, TASK_SPACES } from '../lib/tasks';
import { getOrSeedStatusSets } from '../lib/taskStatuses';
import { RecurrenceEditor } from '../components/tasks/RecurrenceEditor';
import {
  getSeriesForTask, makeTaskRecurring, seriesPayloadFromTask, updateSeries, stopSeries, resumeSeries,
  type SeriesSettings,
} from '../lib/taskSeries';
import { applySeriesPatch, moveTaskToList, planTaskMove } from '../lib/taskMove';
import type { TaskSeries } from '../types';
import { isAdminRole, isSuperadminRole } from '../types';
import { listPathLabel, pickerOptions } from '../lib/taskFolders';
import type { Profile, Task, TaskList, TaskSpace, TaskStatusSet } from '../types';

type Tab = 'comments' | 'activity' | 'attachments';

export function TaskDetailPage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { user } = useAuth();

  const [task, setTask] = useState<Task | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [lists, setLists] = useState<TaskList[]>([]);
  const [statusSets, setStatusSets] = useState<TaskStatusSet[]>([]);
  // The recurring definition behind this task, if it has one. Loaded alongside
  // the task so the Repeat card can show the real schedule rather than a stub.
  const [series, setSeries] = useState<TaskSeries | null>(null);
  const [seriesSaving, setSeriesSaving] = useState(false);
  const [seriesError, setSeriesError] = useState('');
  // The repeat panel saves on change rather than behind a Save button, which is
  // consistent with the rest of the page — but silent autosave on a screen full
  // of scheduling rules reads as "did that take?". This says so, briefly.
  const [seriesSaved, setSeriesSaved] = useState(false);
  const [people, setPeople] = useState<Profile[]>([]);
  const [actionError, setActionError] = useState('');
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [tab, setTab] = useState<Tab>('comments');
  // "Move to list": spaces only label the picker's groups, so failing to load
  // them degrades to an ungrouped picker rather than breaking the page.
  const [spaces, setSpaces] = useState<TaskSpace[]>([]);
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveTarget, setMoveTarget] = useState('');
  const [moving, setMoving] = useState(false);
  const [moveNotice, setMoveNotice] = useState('');

  useEffect(() => {
    if (!id || !db) { setLoading(false); return; }
    let cancelled = false;

    async function load() {
      try {
        const [taskData, listsSnap, sets, peopleSnap, spacesSnap] = await Promise.all([
          getTask(id!),
          getDocs(collection(db!, TASK_LISTS)),
          getOrSeedStatusSets(),
          getDocs(collection(db!, 'profiles')),
          getDocs(collection(db!, TASK_SPACES)).catch(() => null),
        ]);
        if (cancelled) return;
        if (!taskData) { setNotFound(true); return; }
        setTask(taskData);
        setLists(listsSnap.docs.map((d) => ({ id: d.id, ...d.data() } as TaskList)));
        setStatusSets(sets);
        setSpaces(spacesSnap ? spacesSnap.docs.map((d) => ({ id: d.id, ...d.data() } as TaskSpace)) : []);
        setPeople(
          peopleSnap.docs
            .map((d) => ({ id: d.id, ...d.data() } as Profile))
            // Alphabetical: Firestore returns documents in id order, which put
            // the assignee list in an order nobody could scan.
            .sort((a, b) => (a.name || '').localeCompare(b.name || '')),
        );
        const existing = await getSeriesForTask(taskData);
        if (!cancelled) setSeries(existing);
      } catch (err) {
        console.error('Failed to load task:', err);
        if (!cancelled) setNotFound(true);
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => { cancelled = true; };
  }, [id]);

  if (loading) return <PageSpinner />;
  if (notFound || !task) {
    return (
      <div className="bg-white shadow-sm rounded-xl border border-gray-200 px-6 py-16 text-center">
        <ListChecks className="h-10 w-10 mx-auto text-gray-300" aria-hidden="true" />
        <h2 className="mt-4 text-lg font-serif font-semibold text-gray-900">Task not found</h2>
        <Link to="/tasks" className="mt-5 inline-flex items-center px-5 py-2 text-sm font-medium rounded-lg bg-brand-dark text-white hover:bg-[#05391B] transition-colors">
          Back to My Tasks
        </Link>
      </div>
    );
  }

  const list = lists.find((l) => l.id === task.listId);
  const statusSet = list
    ? statusSets.find((s) => s.id === list.defaultStatusSetId) ?? statusSets[0] ?? null
    : statusSets[0] ?? null;
  const canEdit = canEditTask(user?.id, task, user);
  const canDelete = Boolean(user) && (task.creatorId === user!.id || isSuperadminRole(user!.role));

  /**
   * TaskEditor emits a plain patch for every field. A status change is routed
   * through setStatus (not updateTask) so the label/type resolve off the set
   * and the transition gets its audit event, same contract src/lib/tasks.ts
   * documents. Everything else is a direct optimistic updateTask.
   */
  const handleEditorChange = async (patch: Partial<Task>) => {
    if (!task || !user) return;
    const prev = task;

    if ('statusId' in patch && patch.statusId) {
      const def = statusSet?.statuses.find((s) => s.id === patch.statusId);
      // Optimistic: reflect the new status immediately; setStatus resolves and
      // persists the authoritative label/type/completedAt server-round-trip.
      if (def) setTask({ ...task, statusId: def.id, statusName: def.name, statusType: def.type });
      try {
        await setStatus(task.id, patch.statusId, user.id);
        const fresh = await getTask(task.id);
        if (fresh) setTask(fresh);
      } catch (err) {
        console.error('Failed to change status:', err);
        setTask(prev);
        setActionError('Failed to change status. Please try again.');
      }
      return;
    }

    setTask({ ...task, ...patch } as Task);
    try {
      await updateTask(task.id, patch);
      setActionError('');
    } catch (err) {
      console.error('Failed to update task:', err);
      setTask(prev);
      setActionError('Failed to save your change. Please try again.');
    }
  };

  const handleSubtaskToggle = async (subtaskId: string, done: boolean) => {
    if (!task || !user) return;
    const prev = task;
    setTask({
      ...task,
      subtasks: task.subtasks.map((s) => (s.id === subtaskId ? { ...s, done } : s)),
    });
    try {
      await toggleSubtask(task.id, subtaskId, done, user.id);
    } catch (err) {
      console.error('Failed to toggle subtask:', err);
      setTask(prev);
      setActionError('Failed to update the subtask. Please try again.');
    }
  };

  /**
   * Turning repeat on for the first time creates the series and links THIS task
   * to it as occurrence one, so comments, attachments and history survive being
   * made recurring. Afterwards the editor just edits the series.
   */
  const handleRecurrenceChange = async (next: SeriesSettings | null) => {
    if (!task || !user || seriesSaving) return;
    setSeriesError('');
    setSeriesSaved(false);
    setSeriesSaving(true);
    try {
      if (next && !series) {
        const seriesId = await makeTaskRecurring(task, next, user.id);
        setTask({ ...task, seriesId });
        // Mirror the payload that was actually saved. A placeholder `{}` here used
        // to ride back out through the editor and overwrite the real one.
        setSeries({ id: seriesId, name: task.title, payload: seriesPayloadFromTask(task), creatorId: user.id, ...next } as TaskSeries);
      } else if (next && series) {
        await updateSeries(series.id, next);
        setSeries({ ...series, ...next });
      } else if (!next && series) {
        await stopSeries(series.id);
        setSeries({ ...series, active: false });
      }
      setSeriesSaved(true);
    } catch (err) {
      console.error('Failed to save the repeat schedule:', err);
      setSeriesError('Could not save the repeat schedule. Please try again.');
    } finally {
      setSeriesSaving(false);
    }
  };

  const handleStopSeries = async () => {
    if (!series) return;
    setSeriesSaving(true);
    try {
      await stopSeries(series.id);
      setSeries({ ...series, active: false });
    } catch (err) {
      console.error('Failed to stop the series:', err);
      setSeriesError('Could not stop repeating. Please try again.');
    } finally { setSeriesSaving(false); }
  };

  const handleResumeSeries = async () => {
    if (!series) return;
    setSeriesSaving(true);
    try {
      await resumeSeries(series.id);
      setSeries({ ...series, active: true });
    } catch (err) {
      console.error('Failed to resume the series:', err);
      setSeriesError('Could not resume repeating. Please try again.');
    } finally { setSeriesSaving(false); }
  };

  /**
   * The picker, grouped by space. Archived spaces are left out (unless the task
   * is already in one) and folders come back disabled from pickerOptions.
   */
  const knownSpaceIds = new Set(spaces.map((s) => s.id));
  const moveGroups = [
    ...[...spaces]
      .sort((a, b) => ((a.order ?? 0) - (b.order ?? 0)) || (a.name || '').localeCompare(b.name || ''))
      .filter((s) => !s.archived || s.id === task.spaceId)
      .map((s) => ({ key: s.id, label: s.name, options: pickerOptions(lists, { spaceId: s.id, sortBy: 'order' }) })),
    {
      key: '__other__',
      label: spaces.length ? 'Other' : '',
      options: pickerOptions(lists.filter((l) => !knownSpaceIds.has(l.spaceId)), { sortBy: 'order' }),
    },
  ].filter((g) => g.options.length > 0);
  const currentListInPicker = moveGroups.some((g) => g.options.some((o) => o.id === task.listId));
  const canMoveTo = Boolean(moveTarget) && moveTarget !== task.listId
    && moveGroups.some((g) => g.options.some((o) => o.id === moveTarget && !o.disabled));
  // Preview only — moveTaskToList re-plans against fresh reads before writing.
  const movePreview = canMoveTo && user
    ? planTaskMove({ task, targetListId: moveTarget, lists, statusSets, series, uid: user.id, isAdmin: isAdminRole(user.role) })
    : null;

  const openMove = () => {
    setMoveTarget(task.listId);
    setMoveNotice('');
    setMoveOpen(true);
  };

  /**
   * Move this task to another list. One batch moves the task and repoints its
   * series, so future occurrences follow it; earlier occurrences stay put.
   */
  const handleMove = async () => {
    if (!task || !user || moving || !canMoveTo) return;
    setMoving(true);
    setActionError('');
    setMoveNotice('');
    try {
      const result = await moveTaskToList(task.id, moveTarget, { uid: user.id, isAdmin: isAdminRole(user.role) });
      if (result.moved) {
        let nextTask: Task = { ...task, ...result.taskPatch };
        if (result.completedAt !== 'keep') {
          // completedAt was stamped or cleared server-side; read it back.
          nextTask = (await getTask(task.id).catch(() => null)) ?? nextTask;
        }
        setTask(nextTask);
        if (series && result.seriesPatch) setSeries(applySeriesPatch(series, result.seriesPatch));
        const path = listPathLabel(lists, result.taskPatch.listId) || 'the new list';
        setMoveNotice(
          `Moved to ${path}.${result.seriesMissing ? ' Its repeat schedule could not be found, so only this task was moved.' : ''}`,
        );
      }
      setMoveOpen(false);
    } catch (err) {
      console.error('Failed to move task:', err);
      setActionError(err instanceof Error && err.message ? err.message : 'Failed to move the task. Please try again.');
    } finally {
      setMoving(false);
    }
  };

  /**
   * Stage edits and sign-offs are both just a write of the stages array. The
   * handoff that follows — reassigning to the next stage and closing the task on
   * the final sign-off — is done by onTaskStageAdvanced, so it happens whether or
   * not this tab stays open.
   */
  const handleStagesChange = async (stages: NonNullable<Task['stages']>) => {
    if (!task) return;
    const previous = task.stages ?? [];
    setTask({ ...task, stages });
    try {
      await updateTask(task.id, { stages });
    } catch (err) {
      console.error('Failed to save stages:', err);
      setTask({ ...task, stages: previous });
    }
  };

  const handleSubtasksChange = async (subtasks: Task['subtasks']) => {
    if (!task) return;
    const prev = task;
    setTask({ ...task, subtasks });
    try {
      await updateTask(task.id, { subtasks });
      setActionError('');
    } catch (err) {
      console.error('Failed to save subtasks:', err);
      setTask(prev);
      setActionError('Failed to save subtasks. Please try again.');
    }
  };

  const handleDelete = async () => {
    if (!task) return;
    setShowDeleteConfirm(false);
    try {
      await deleteTask(task.id);
      navigate('/tasks');
    } catch (err) {
      console.error('Failed to delete task:', err);
      setActionError('Failed to delete the task. Please try again.');
    }
  };

  const TABS: { key: Tab; label: string; icon: typeof MessageSquare }[] = [
    { key: 'comments', label: 'Comments', icon: MessageSquare },
    { key: 'activity', label: 'Activity', icon: Activity },
    { key: 'attachments', label: 'Attachments', icon: Paperclip },
  ];

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-4">
        <Link to="/tasks" className="p-2 text-gray-400 hover:text-gray-600 bg-white rounded-full shadow-sm border border-gray-200 transition-colors">
          <ArrowLeft className="w-5 h-5" />
        </Link>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 text-xs text-gray-500">
            {list && <span className="truncate">{listPathLabel(lists, list.id) || list.name}</span>}
            {task.seriesId && (
              <span className="inline-flex items-center gap-1"><Repeat className="h-3 w-3" />Recurring</span>
            )}
            {canEdit && !moveOpen && (
              <button
                type="button"
                onClick={openMove}
                className="shrink-0 font-medium text-gray-600 hover:text-brand-dark underline underline-offset-2"
              >
                Move to list
              </button>
            )}
          </div>
          {canEdit && moveOpen && (
            <div className="mt-2 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <select
                  aria-label="Move to list"
                  value={moveTarget}
                  onChange={(e) => setMoveTarget(e.target.value)}
                  disabled={moving}
                  className="block w-full max-w-sm pl-3 pr-8 py-1.5 text-sm border-gray-300 focus:outline-none focus:ring-brand-dark focus:border-brand-dark rounded-md border bg-gray-50"
                >
                  {!currentListInPicker && (
                    <option value={task.listId} disabled>
                      {list ? (listPathLabel(lists, list.id) || list.name) : 'Current list'}
                    </option>
                  )}
                  {moveGroups.map((g) => {
                    const options = g.options.map((o) => (
                      <option key={o.id} value={o.id} disabled={o.disabled}>
                        {o.label}{o.id === task.listId ? ' (current)' : ''}
                      </option>
                    ));
                    return g.label ? <optgroup key={g.key} label={g.label}>{options}</optgroup> : options;
                  })}
                </select>
                <button
                  type="button"
                  onClick={handleMove}
                  disabled={!canMoveTo || moving}
                  className="px-3 py-1.5 text-sm font-medium rounded-lg bg-brand-dark text-white hover:bg-[#05391B] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {moving ? 'Moving…' : 'Move'}
                </button>
                <button
                  type="button"
                  onClick={() => setMoveOpen(false)}
                  disabled={moving}
                  className="px-3 py-1.5 text-sm font-medium rounded-lg border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 transition-colors disabled:opacity-50"
                >
                  Cancel
                </button>
              </div>
              {task.seriesId && (
                <p className="text-xs text-gray-500">Future occurrences will also be created in the new list.</p>
              )}
              {movePreview?.ok && !movePreview.noop && movePreview.statusChanged && (
                <p className="text-xs text-gray-500">
                  Status will change to “{movePreview.taskPatch.statusName}” because the new list uses different statuses.
                </p>
              )}
            </div>
          )}
          {moveNotice && !moveOpen && (
            <p className="mt-1 text-xs text-emerald-700" role="status">{moveNotice}</p>
          )}
        </div>
        {canDelete && (
          <button onClick={() => setShowDeleteConfirm(true)} className="p-2 text-red-400 hover:text-red-600 bg-white rounded-full shadow-sm border border-gray-200 transition-colors" title="Delete task">
            <Trash2 className="w-5 h-5" />
          </button>
        )}
      </div>

      {actionError && (
        <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg px-4 py-3" role="alert">
          {actionError}
        </div>
      )}

      <div className="flex flex-col lg:flex-row gap-6">
        <div className="flex-1 min-w-0 space-y-6">
          <div className="bg-white shadow-sm rounded-xl border border-gray-200 p-6">
            <TaskEditor
              key={task.id}
              task={task}
              canEdit={canEdit}
              lists={lists}
              statusSet={statusSet}
              people={people}
              onChange={handleEditorChange}
            />
          </div>

          <div className="bg-white shadow-sm rounded-xl border border-gray-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-200 bg-gray-50/50 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-gray-500 uppercase tracking-widest">Repeat</h3>
              {series && (
                <span className={`text-xs px-2 py-0.5 rounded-full ${series.active ? 'bg-brand-dark/10 text-brand-dark' : 'bg-gray-100 text-gray-500'}`}>
                  {series.active ? 'Recurring' : 'Paused'}
                </span>
              )}
            </div>
            <div className="p-6 space-y-3">
              {seriesError && (
                <p className="text-sm text-red-600" role="alert">{seriesError}</p>
              )}
              {seriesSaving && (
                <p className="text-sm text-gray-500">Saving…</p>
              )}
              {seriesSaved && !seriesSaving && !seriesError && (
                <p className="text-sm text-emerald-700" role="status">Repeat schedule saved.</p>
              )}
              <RecurrenceEditor
                value={series}
                disabled={!canEdit || seriesSaving}
                onChange={handleRecurrenceChange}
              />
              {series && canEdit && (
                <button
                  type="button"
                  onClick={() => (series.active ? handleStopSeries() : handleResumeSeries())}
                  disabled={seriesSaving}
                  className="text-sm font-medium text-gray-600 hover:text-brand-dark underline underline-offset-2 disabled:opacity-50"
                >
                  {series.active ? 'Stop repeating (keeps this task open)' : 'Resume repeating'}
                </button>
              )}
            </div>
          </div>

          <div className="bg-white shadow-sm rounded-xl border border-gray-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-200 bg-gray-50/50">
              <h3 className="text-sm font-semibold text-gray-500 uppercase tracking-widest">Sign-off stages</h3>
            </div>
            <div className="p-6">
              <StageEditor
                stages={task.stages ?? []}
                taskAssignees={task.assigneeIds ?? []}
                people={people}
                canEdit={canEdit}
                currentUserId={user?.id ?? ''}
                onChange={handleStagesChange}
              />
            </div>
          </div>

          <div className="bg-white shadow-sm rounded-xl border border-gray-200 overflow-hidden">
            <div className="px-6 py-4 border-b border-gray-200 bg-gray-50/50">
              <h3 className="text-sm font-semibold text-gray-500 uppercase tracking-widest">Subtasks</h3>
            </div>
            <div className="p-6">
              <SubtaskEditor
                subtasks={task.subtasks}
                canEdit={canEdit}
                people={people}
                onToggle={handleSubtaskToggle}
                onChange={handleSubtasksChange}
              />
            </div>
          </div>
        </div>

        <div className="w-full lg:w-96 space-y-4">
          <div className="bg-white shadow-sm rounded-xl border border-gray-200 overflow-hidden">
            <div className="flex border-b border-gray-200">
              {TABS.map(({ key, label, icon: Icon }) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setTab(key)}
                  className={`flex-1 min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3 py-2.5 text-xs font-medium border-b-2 transition-colors ${
                    tab === key ? 'border-brand-dark text-brand-dark' : 'border-transparent text-gray-500 hover:text-gray-800'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5" />
                  {label}
                </button>
              ))}
            </div>
            <div className="p-4">
              {tab === 'comments' && <TaskComments taskId={task.id} canComment={canEdit} />}
              {tab === 'activity' && <TaskActivity taskId={task.id} />}
              {tab === 'attachments' && <TaskAttachments taskId={task.id} canEdit={canEdit} />}
            </div>
          </div>
        </div>
      </div>

      <ConfirmModal
        open={showDeleteConfirm}
        title="Delete Task"
        message="Permanently delete this task? Comments, activity, and attachments are not removed automatically. This cannot be undone."
        confirmLabel="Delete"
        danger
        onConfirm={handleDelete}
        onCancel={() => setShowDeleteConfirm(false)}
      />
    </div>
  );
}
