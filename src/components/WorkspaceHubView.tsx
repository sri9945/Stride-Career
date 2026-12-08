import { useEffect, useState } from 'react';
import {
  ArrowUpRight,
  Bell,
  BellOff,
  Calendar,
  CheckCircle2,
  Link2,
  Pin,
  Plus,
  RefreshCw,
  Trash2,
  Video,
} from 'lucide-react';
import { refreshWorkspaceMemoryOnly } from '../lib/firebase';
import {
  createDeadlineDoc,
  createNoteDoc,
  deleteDeadlineDoc,
  deleteNoteDoc,
  updateDeadlineDoc,
  updateNoteDoc,
} from '../lib/store';
import {
  formatRelativeSyncTime,
  loadWorkspaceMemory,
  updateWorkspaceMemory,
} from '../lib/workspaceCache';
import {
  createCalendarDeadlineEvent,
  createGoogleMeetSpace,
  createGoogleTask,
  listGoogleTasks,
  listUpcomingCalendarEvents,
  type CalendarEventSummary,
  type GoogleTaskSummary,
} from '../lib/workspace';
import type {
  CareerNote,
  ConfirmDialogRequest,
  DeadlineItem,
  NoteCategory,
} from '../types';

interface Props {
  uid: string;
  deadlines: DeadlineItem[];
  notes: CareerNote[];
  accessToken: string | null;
  preferredPortalCount: number;
  reconnecting: boolean;
  onRequireReconnect: () => void;
  onReconnectWorkspace: () => Promise<string | null>;
  onConnectAllPortals: () => Promise<void>;
  onRequestConfirm: (req: ConfirmDialogRequest) => void;
  onNotify: (msg: string) => void;
}

const NOTE_CATEGORIES: NoteCategory[] = [
  'Interview Prep',
  'Company Research',
  'Resume Ideas',
  'Networking',
  'Courses',
];

export function WorkspaceHubView({
  uid,
  deadlines,
  notes,
  accessToken,
  preferredPortalCount,
  reconnecting,
  onRequireReconnect,
  onReconnectWorkspace,
  onConnectAllPortals,
  onRequestConfirm,
  onNotify,
}: Props) {
  // New deadline form
  const [dlTitle, setDlTitle] = useState('');
  const [dlCompany, setDlCompany] = useState('');
  const [dlDateTime, setDlDateTime] = useState(() => {
    const d = new Date(Date.now() + 2 * 86400000);
    return d.toISOString().slice(0, 16);
  });
  const [dlReminder, setDlReminder] = useState(60);

  // Live + Memory-Cached Google Calendar & Tasks
  const [calEvents, setCalEvents] = useState<CalendarEventSummary[]>(() =>
    loadWorkspaceMemory(uid).calendarEvents
  );
  const [gTasks, setGTasks] = useState<GoogleTaskSummary[]>(() =>
    loadWorkspaceMemory(uid).googleTasks
  );
  const [lastCachedAt, setLastCachedAt] = useState<number>(() =>
    loadWorkspaceMemory(uid).lastCalendarSyncAt || loadWorkspaceMemory(uid).lastSyncedAt
  );
  const [loadingWorkspace, setLoadingWorkspace] = useState(false);
  const [wsError, setWsError] = useState('');

  // Keep-style Career Notes
  const [noteTitle, setNoteTitle] = useState('');
  const [noteBody, setNoteBody] = useState('');
  const [noteCategory, setNoteCategory] = useState<NoteCategory>('Interview Prep');
  const [noteFilter, setNoteFilter] = useState<'all' | NoteCategory>('all');

  useEffect(() => {
    const snap = loadWorkspaceMemory(uid);
    if (snap.calendarEvents.length > 0) setCalEvents(snap.calendarEvents);
    if (snap.googleTasks.length > 0) setGTasks(snap.googleTasks);
    if (snap.lastCalendarSyncAt || snap.lastSyncedAt) {
      setLastCachedAt(snap.lastCalendarSyncAt || snap.lastSyncedAt);
    }
  }, [uid]);

  const handleLoadWorkspace = async (tokenOverride?: string | null) => {
    setLoadingWorkspace(true);
    setWsError('');
    try {
      let activeToken = tokenOverride ?? accessToken;
      if (!activeToken) {
        // Strictly zero-popup memory + silent GIS token lookup first
        const mem = await refreshWorkspaceMemoryOnly();
        activeToken = mem.token;
      }
      if (!activeToken) {
        const snap = loadWorkspaceMemory(uid);
        setCalEvents(snap.calendarEvents);
        setGTasks(snap.googleTasks);
        setLastCachedAt(snap.lastCalendarSyncAt || snap.lastSyncedAt || Date.now());
        onNotify(
          snap.calendarEvents.length > 0 || snap.googleTasks.length > 0
            ? `Loaded ${snap.calendarEvents.length} events and ${snap.googleTasks.length} tasks from Workspace memory cache (no relogin needed).`
            : 'Workspace memory cache is ready. Click "Authorize Live Sync" only if you want to fetch fresh Google Calendar items.'
        );
        return;
      }
      const [events, tasks] = await Promise.all([
        listUpcomingCalendarEvents(activeToken),
        listGoogleTasks(activeToken),
      ]);
      setCalEvents(events);
      setGTasks(tasks);
      const now = Date.now();
      setLastCachedAt(now);
      updateWorkspaceMemory(uid, {
        calendarEvents: events,
        googleTasks: tasks,
        lastCalendarSyncAt: now,
        lastSyncedAt: now,
      });
      onNotify(`Synced & cached ${events.length} Calendar events and ${tasks.length} Google Tasks.`);
    } catch (err) {
      setWsError(err instanceof Error ? err.message : 'Unable to fetch Google Calendar & Tasks.');
    } finally {
      setLoadingWorkspace(false);
    }
  };

  const handleReconnectAndSync = async () => {
    const freshToken = await onReconnectWorkspace();
    if (freshToken) {
      await handleLoadWorkspace(freshToken);
    }
  };

  const handleAddDeadline = async () => {
    if (!dlTitle.trim() || !dlDateTime) return;
    const dueIso = new Date(dlDateTime).toISOString();
    await createDeadlineDoc(uid, {
      title: dlTitle.trim(),
      company: dlCompany.trim(),
      dueAtIso: dueIso,
      reminderMinutes: dlReminder,
      alarmEnabled: true,
    });
    setDlTitle('');
    setDlCompany('');
    onNotify('Marked deadline with active browser alarm.');
  };

  const handleSyncDeadlineToCalendarAndTasks = (dl: DeadlineItem) => {
    if (!accessToken) {
      onRequireReconnect();
      return;
    }
    onRequestConfirm({
      title: `Sync "${dl.title}" to Google Calendar & Tasks`,
      description:
        'Stride will add this deadline with popup and email alarms to your primary Google Calendar and create a matching Google Task.',
      details: [
        `Event: ${dl.title}${dl.company ? ` (${dl.company})` : ''}`,
        `Due: ${new Date(dl.dueAtIso).toLocaleString()}`,
        `Alarm: ${dl.reminderMinutes} minutes before`,
      ],
      confirmLabel: 'Sync to Calendar & Tasks',
      onConfirm: async () => {
        const [ev, task] = await Promise.all([
          createCalendarDeadlineEvent(accessToken, {
            title: dl.title,
            description: dl.company ? `Company: ${dl.company} — Synced from Stride` : 'Synced from Stride',
            startIso: dl.dueAtIso,
            reminderMinutes: dl.reminderMinutes,
          }),
          createGoogleTask(accessToken, {
            title: dl.title,
            notes: dl.company ? `Company: ${dl.company}` : undefined,
            dueIso: dl.dueAtIso,
          }),
        ]);
        await updateDeadlineDoc(uid, dl.id, {
          calendarEventId: ev.id,
          taskId: task.id,
        });
        onNotify(`Synced "${dl.title}" to Google Calendar and Google Tasks.`);
      },
    });
  };

  const handleAttachMeetToDeadline = (dl: DeadlineItem) => {
    if (!accessToken) {
      onRequireReconnect();
      return;
    }
    onRequestConfirm({
      title: `Create Google Meet link for "${dl.title}"`,
      description: 'Stride will create a Google Meet space and attach its URL to this deadline record.',
      confirmLabel: 'Create Meet Link',
      onConfirm: async () => {
        const space = await createGoogleMeetSpace(accessToken);
        await updateDeadlineDoc(uid, dl.id, { meetUrl: space.meetingUri });
        onNotify('Attached Google Meet link to deadline.');
      },
    });
  };

  const handleCreateNote = async () => {
    if (!noteTitle.trim() && !noteBody.trim()) return;
    await createNoteDoc(uid, {
      title: noteTitle.trim() || 'Quick Career Note',
      body: noteBody.trim(),
      category: noteCategory,
      pinned: false,
    });
    setNoteTitle('');
    setNoteBody('');
    onNotify('Saved career note to cloud storage.');
  };

  const visibleNotes = notes.filter((n) => noteFilter === 'all' || n.category === noteFilter);

  return (
    <div className="space-y-8">
      {/* Connected Apps & Google Workspace Status */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h1 className="text-lg font-semibold text-slate-900">
              Connected Apps &amp; Google Workspace Hub
            </h1>
            <p className="text-xs text-slate-500 mt-0.5">
              Live status for Gmail, Google Calendar, Google Tasks, Google Forms, Google Meet, Cloud Notes, and all 50 job portals.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void onConnectAllPortals()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
            >
              <Link2 className="w-3.5 h-3.5 text-[#0B57D0]" />
              Connect All 50 Portals
            </button>
            <button
              type="button"
              onClick={() => void handleLoadWorkspace()}
              disabled={loadingWorkspace}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#0B57D0] rounded-lg hover:bg-[#0842A0] disabled:opacity-60 whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingWorkspace ? 'animate-spin' : ''}`} />
              {loadingWorkspace ? 'Updating Memory...' : 'Update Memory Cache'}
            </button>
            {!accessToken && (
              <button
                type="button"
                onClick={() => void handleReconnectAndSync()}
                disabled={reconnecting}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap"
              >
                {reconnecting ? 'Authorizing...' : 'Authorize Live Write Sync'}
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 pt-1">
          {[
            { name: 'Gmail', active: Boolean(accessToken) || lastCachedAt > 0, note: accessToken ? 'Live Connected' : lastCachedAt ? 'Memory Cached' : 'Ready' },
            { name: 'Google Calendar', active: Boolean(accessToken) || calEvents.length > 0, note: accessToken ? 'Live Connected' : calEvents.length > 0 ? `${calEvents.length} cached` : 'Memory Ready' },
            { name: 'Google Tasks', active: Boolean(accessToken) || gTasks.length > 0, note: accessToken ? 'Live Connected' : gTasks.length > 0 ? `${gTasks.length} cached` : 'Memory Ready' },
            { name: 'Google Forms', active: Boolean(accessToken), note: accessToken ? 'Live Connected' : 'On-demand' },
            { name: 'Google Meet', active: Boolean(accessToken), note: accessToken ? 'Live Connected' : 'On-demand' },
            { name: 'Cloud Notes', active: true, note: 'Firestore Sync' },
            {
              name: '50 Job Portals',
              active: preferredPortalCount >= 50,
              note: `${preferredPortalCount} / 50 active`,
            },
          ].map((svc) => (
            <div key={svc.name} className="p-3 bg-slate-50 border border-slate-200 rounded-lg">
              <p className="text-xs font-semibold text-slate-900 truncate">{svc.name}</p>
              <p
                className={`text-xs font-mono tabular-nums mt-1 ${
                  svc.active ? 'text-emerald-700' : 'text-slate-600'
                }`}
              >
                {svc.note}
              </p>
            </div>
          ))}
        </div>
        {lastCachedAt > 0 && (
          <p className="text-[11px] text-slate-500">
            Workspace memory snapshot last updated <span className="font-mono">{formatRelativeSyncTime(lastCachedAt)}</span> — restores automatically on reload without relogin.
          </p>
        )}
      </section>

      {/* Deadlines, Alarms & Google Calendar / Tasks Sync */}
      <section className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        <div className="xl:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">
                Deadlines, Marked Dates & Alarms
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Browser alarms fire automatically before deadlines, and one click pushes them to Google Calendar & Tasks.
              </p>
            </div>
            <button
              type="button"
              onClick={() => void handleLoadWorkspace()}
              disabled={loadingWorkspace}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg whitespace-nowrap"
            >
              <RefreshCw className={`w-3.5 h-3.5 text-[#0B57D0] ${loadingWorkspace ? 'animate-spin' : ''}`} />
              {loadingWorkspace ? 'Loading...' : 'Load Calendar & Tasks'}
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-4 bg-slate-50 border border-slate-200 rounded-lg">
            <input
              type="text"
              value={dlTitle}
              onChange={(e) => setDlTitle(e.target.value)}
              placeholder="Deadline or interview (e.g. Unstop Hackathon Round 1)"
              className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg sm:col-span-2"
            />
            <input
              type="text"
              value={dlCompany}
              onChange={(e) => setDlCompany(e.target.value)}
              placeholder="Company / Portal"
              className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
            />
            <input
              type="datetime-local"
              value={dlDateTime}
              onChange={(e) => setDlDateTime(e.target.value)}
              className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg font-mono"
            />
            <select
              value={dlReminder}
              onChange={(e) => setDlReminder(Number(e.target.value))}
              className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg"
            >
              <option value={15}>Alarm 15 min before</option>
              <option value={60}>Alarm 1 hour before</option>
              <option value={360}>Alarm 6 hours before</option>
              <option value={1440}>Alarm 1 day before</option>
            </select>
            <button
              type="button"
              onClick={handleAddDeadline}
              disabled={!dlTitle.trim()}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-[#0B57D0] rounded-lg hover:bg-[#0842A0] disabled:opacity-50"
            >
              <Plus className="w-4 h-4" />
              Mark Deadline & Alarm
            </button>
          </div>

          {deadlines.length === 0 ? (
            <p className="text-sm text-slate-500 py-6 text-center">
              No deadlines marked yet. Add an application cutoff or interview date above.
            </p>
          ) : (
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
              {deadlines.map((dl) => {
                const dueDate = new Date(dl.dueAtIso);
                const isOverdue = !dl.completed && dueDate.getTime() < Date.now();
                return (
                  <div key={dl.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-start gap-3">
                      <button
                        type="button"
                        onClick={() => updateDeadlineDoc(uid, dl.id, { completed: !dl.completed })}
                        aria-label={dl.completed ? 'Mark incomplete' : 'Mark complete'}
                        className={`mt-0.5 ${dl.completed ? 'text-emerald-600' : 'text-slate-300 hover:text-slate-500'}`}
                      >
                        <CheckCircle2 className="w-5 h-5" />
                      </button>
                      <div>
                        <p className={`text-sm font-medium ${dl.completed ? 'line-through text-slate-400' : 'text-slate-900'}`}>
                          {dl.title}
                        </p>
                        <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                          {dueDate.toLocaleString()}
                          {dl.company ? ` · ${dl.company}` : ''}
                          {isOverdue ? ' · Overdue' : ''}
                          {dl.calendarEventId ? ' · Synced to Calendar' : ''}
                        </p>
                        {dl.meetUrl && (
                          <a
                            href={dl.meetUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-xs text-[#0B57D0] hover:underline inline-flex items-center gap-1 mt-1"
                          >
                            Join Google Meet <ArrowUpRight className="w-3 h-3" />
                          </a>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => updateDeadlineDoc(uid, dl.id, { alarmEnabled: !dl.alarmEnabled })}
                        title={dl.alarmEnabled ? 'Disable alarm' : 'Enable alarm'}
                        className={`p-1.5 rounded-md border ${
                          dl.alarmEnabled
                            ? 'text-[#0B57D0] border-blue-200 bg-blue-50'
                            : 'text-slate-400 border-slate-200 bg-white'
                        }`}
                      >
                        {dl.alarmEnabled ? <Bell className="w-3.5 h-3.5" /> : <BellOff className="w-3.5 h-3.5" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSyncDeadlineToCalendarAndTasks(dl)}
                        title="Sync to Google Calendar & Tasks"
                        className="p-1.5 text-slate-600 hover:text-[#0B57D0] border border-slate-200 rounded-md"
                      >
                        <Calendar className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleAttachMeetToDeadline(dl)}
                        title="Create Google Meet link"
                        className="p-1.5 text-slate-600 hover:text-[#0B57D0] border border-slate-200 rounded-md"
                      >
                        <Video className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteDeadlineDoc(uid, dl.id)}
                        title="Delete deadline"
                        className="p-1.5 text-slate-400 hover:text-red-600"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Live Google Calendar & Google Tasks Feed */}
        <div className="xl:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-5">
          <h3 className="text-base font-semibold text-slate-900">
            Live Google Calendar & Google Tasks
          </h3>
          {wsError && (
            <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg p-3">
              {wsError}
            </p>
          )}

          <div className="space-y-3">
            <p className="text-xs font-medium text-slate-500">Upcoming Google Calendar Events</p>
            {calEvents.length === 0 ? (
              <p className="text-xs text-slate-500">
                Click Load Calendar & Tasks to view your live upcoming Google Calendar schedule.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                {calEvents.slice(0, 5).map((ev) => (
                  <div key={ev.id} className="p-3 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-slate-900 truncate">{ev.summary}</p>
                      <p className="text-xs text-slate-500 font-mono tabular-nums mt-0.5">
                        {ev.start ? new Date(ev.start).toLocaleString() : ''}
                      </p>
                    </div>
                    {ev.htmlLink && (
                      <a
                        href={ev.htmlLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs text-[#0B57D0] shrink-0"
                      >
                        Open
                      </a>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-3 pt-3 border-t border-slate-100">
            <p className="text-xs font-medium text-slate-500">Google Tasks Checklist</p>
            {gTasks.length === 0 ? (
              <p className="text-xs text-slate-500">
                Tasks you sync from applications, courses, or deadlines appear here.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                {gTasks.slice(0, 6).map((t) => (
                  <div key={t.id} className="p-3">
                    <p className={`text-xs font-medium ${t.status === 'completed' ? 'line-through text-slate-400' : 'text-slate-900'}`}>
                      {t.title}
                    </p>
                    {t.due && (
                      <p className="text-xs text-slate-500 font-mono tabular-nums mt-0.5">
                        Due {t.due.slice(0, 10)}
                      </p>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Keep-Style Career Notes Board */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Career Notes (Keep-Style Cloud Board)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Synced instantly to your private Firestore database for personal Gmail accounts (Google Keep&apos;s REST API is restricted to Enterprise Workspace admins).
            </p>
          </div>
          <a
            href="https://keep.google.com"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
          >
            Open Google Keep
            <ArrowUpRight className="w-3.5 h-3.5" />
          </a>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-3 p-4 bg-slate-50 border border-slate-200 rounded-lg">
          <input
            type="text"
            value={noteTitle}
            onChange={(e) => setNoteTitle(e.target.value)}
            placeholder="Note title (e.g. Amazon Leadership Principles stories)"
            className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg md:col-span-5"
          />
          <select
            value={noteCategory}
            onChange={(e) => setNoteCategory(e.target.value as NoteCategory)}
            className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg md:col-span-3"
          >
            {NOTE_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={handleCreateNote}
            disabled={!noteTitle.trim() && !noteBody.trim()}
            className="px-4 py-2 text-sm font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 md:col-span-4"
          >
            Save Career Note
          </button>
          <textarea
            rows={2}
            value={noteBody}
            onChange={(e) => setNoteBody(e.target.value)}
            placeholder="Capture company insights, referral contacts, HR phone notes, or study checklists..."
            className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg md:col-span-12"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
          <button
            type="button"
            onClick={() => setNoteFilter('all')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md ${
              noteFilter === 'all' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
            }`}
          >
            All Notes ({notes.length})
          </button>
          {NOTE_CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setNoteFilter(cat)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md ${
                noteFilter === cat ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        {visibleNotes.length === 0 ? (
          <p className="text-sm text-slate-500 py-8 text-center">
            No notes in this category yet. Save company research, interview takeaways, or referral contacts above.
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {visibleNotes.map((note) => (
              <article
                key={note.id}
                className="border border-slate-200 rounded-xl p-4 flex flex-col justify-between gap-3 bg-white"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-sm font-semibold text-slate-900">{note.title}</h3>
                    <button
                      type="button"
                      onClick={() => updateNoteDoc(uid, note.id, { pinned: !note.pinned })}
                      aria-label={note.pinned ? 'Unpin note' : 'Pin note'}
                      className={note.pinned ? 'text-[#0B57D0]' : 'text-slate-300 hover:text-slate-500'}
                    >
                      <Pin className="w-4 h-4" />
                    </button>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">{note.category}</p>
                  <p className="text-sm text-slate-700 mt-2.5 whitespace-pre-wrap leading-relaxed">
                    {note.body}
                  </p>
                </div>
                <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard.writeText(`${note.title}\n\n${note.body}`);
                      onNotify('Copied note text to clipboard.');
                    }}
                    className="text-xs text-slate-600 hover:text-slate-900"
                  >
                    Copy text
                  </button>
                  <button
                    type="button"
                    onClick={() => deleteNoteDoc(uid, note.id)}
                    className="text-xs text-slate-400 hover:text-red-600"
                  >
                    Delete
                  </button>
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
