import { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Calendar,
  CheckCircle2,
  Copy,
  ExternalLink,
  Mail,
  Plus,
  RefreshCw,
  Send,
  Trash2,
} from 'lucide-react';
import { getPortalStatusUrl } from '../data/portals';
import { analyzeGmailFeedbackWithAI } from '../lib/aiApi';
import { refreshWorkspaceMemoryOnly } from '../lib/firebase';
import { deleteApplicationDoc, updateApplicationDoc } from '../lib/store';
import {
  fetchCareerGmailUpdates,
  fetchSentApplicationEmails,
  getGmailSentUrl,
  type GmailMessagePreview,
} from '../lib/workspace';
import { loadWorkspaceMemory, updateWorkspaceMemory } from '../lib/workspaceCache';
import type { ApplicationDoc, ApplicationStatus } from '../types';

interface Props {
  uid: string;
  userEmail: string;
  applications: ApplicationDoc[];
  accessToken: string | null;
  onRequireReconnect: () => void;
  onOpenNewApply: () => void;
  onSendExistingViaGmail: (app: ApplicationDoc) => void;
  onNotify: (msg: string) => void;
}

const STATUS_OPTIONS: Array<{ value: ApplicationStatus; label: string; toneClass: string }> = [
  { value: 'saved', label: 'Saved', toneClass: 'text-slate-700' },
  { value: 'applied', label: 'Applied', toneClass: 'text-[#0B57D0]' },
  { value: 'assessment', label: 'Assessment', toneClass: 'text-amber-700' },
  { value: 'interviewing', label: 'Interviewing', toneClass: 'text-emerald-700' },
  { value: 'offer', label: 'Offer', toneClass: 'text-emerald-700 font-semibold' },
  { value: 'rejected', label: 'Closed / Rejected', toneClass: 'text-red-700' },
];

export function ApplicationsTrackerView({
  uid,
  userEmail,
  applications,
  accessToken,
  onRequireReconnect,
  onOpenNewApply,
  onSendExistingViaGmail,
  onNotify,
}: Props) {
  const [statusFilter, setStatusFilter] = useState<'all' | ApplicationStatus>('all');
  const [search, setSearch] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [editingFeedback, setEditingFeedback] = useState<Record<string, string>>({});

  // Gmail real-time inbox + Sent Box verification state (hydrated from local memory cache)
  const [scanningInbox, setScanningInbox] = useState(false);
  const [checkingSent, setCheckingSent] = useState(false);
  const [inboxError, setInboxError] = useState('');
  const [gmailEmails, setGmailEmails] = useState<GmailMessagePreview[]>(
    () => loadWorkspaceMemory(uid).careerUpdates
  );
  const [sentEmails, setSentEmails] = useState<GmailMessagePreview[]>(
    () => loadWorkspaceMemory(uid).sentEmails
  );
  const [sentCheckedOnce, setSentCheckedOnce] = useState(
    () => loadWorkspaceMemory(uid).sentEmails.length > 0
  );
  const [inboxSummary, setInboxSummary] = useState('');
  const [inboxInsights, setInboxInsights] = useState<
    Array<{ companyOrSender: string; detectedStatus: string; actionItem: string; urgency: string }>
  >([]);

  useEffect(() => {
    const snap = loadWorkspaceMemory(uid);
    if (snap.sentEmails.length > 0) {
      setSentEmails(snap.sentEmails);
      setSentCheckedOnce(true);
    }
    if (snap.careerUpdates.length > 0) {
      setGmailEmails(snap.careerUpdates);
    }
  }, [uid]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return applications.filter((a) => {
      if (statusFilter !== 'all' && a.status !== statusFilter) return false;
      if (!q) return true;
      return (
        a.roleTitle.toLowerCase().includes(q) ||
        a.company.toLowerCase().includes(q) ||
        a.portalName.toLowerCase().includes(q)
      );
    });
  }, [applications, statusFilter, search]);

  const counts = useMemo(() => {
    const map: Record<string, number> = { all: applications.length };
    for (const s of STATUS_OPTIONS) {
      map[s.value] = applications.filter((a) => a.status === s.value).length;
    }
    return map;
  }, [applications]);

  const handleStatusChange = async (app: ApplicationDoc, nextStatus: ApplicationStatus) => {
    if (app.status === 'offer' || app.status === 'rejected') {
      onNotify('Terminal outcomes are locked to preserve history; you can still update reflection notes.');
      return;
    }
    await updateApplicationDoc(uid, app.id, { status: nextStatus });
    onNotify(`Updated ${app.company} status to ${nextStatus}.`);
  };

  const handleSaveFeedback = async (app: ApplicationDoc) => {
    const text = editingFeedback[app.id] ?? app.feedbackNotes ?? '';
    await updateApplicationDoc(uid, app.id, { feedbackNotes: text });
    onNotify(`Saved feedback notes for ${app.company}.`);
  };

  const handleVerifySentBox = async () => {
    setCheckingSent(true);
    setInboxError('');
    try {
      let activeToken = accessToken;
      if (!activeToken) {
        const mem = await refreshWorkspaceMemoryOnly();
        activeToken = mem.token;
      }
      if (!activeToken) {
        const cachedSent = loadWorkspaceMemory(uid).sentEmails;
        if (cachedSent.length > 0) {
          setSentEmails(cachedSent);
          setSentCheckedOnce(true);
          onNotify(`Loaded ${cachedSent.length} sent emails from Workspace memory cache.`);
        } else {
          onRequireReconnect();
        }
        return;
      }
      const sent = await fetchSentApplicationEmails(activeToken);
      setSentEmails(sent);
      setSentCheckedOnce(true);
      const now = Date.now();
      updateWorkspaceMemory(uid, { sentEmails: sent, lastGmailSyncAt: now, lastSyncedAt: now });
      onNotify(
        sent.length > 0
          ? `Verified & cached ${sent.length} recent sent emails directly from your Gmail Sent folder.`
          : 'Checked your Gmail Sent folder — no application emails found yet. Use Send via Gmail on any row below!'
      );
    } catch (err) {
      setInboxError(err instanceof Error ? err.message : 'Unable to check Gmail Sent folder.');
    } finally {
      setCheckingSent(false);
    }
  };

  const handleScanGmail = async () => {
    setScanningInbox(true);
    setInboxError('');
    try {
      let activeToken = accessToken;
      if (!activeToken) {
        const mem = await refreshWorkspaceMemoryOnly();
        activeToken = mem.token;
      }
      if (!activeToken) {
        const snap = loadWorkspaceMemory(uid);
        if (snap.careerUpdates.length > 0 || snap.sentEmails.length > 0) {
          setGmailEmails(snap.careerUpdates);
          setSentEmails(snap.sentEmails);
          setSentCheckedOnce(snap.sentEmails.length > 0);
          onNotify('Loaded recent Gmail updates from local Workspace memory cache.');
        } else {
          onRequireReconnect();
        }
        return;
      }
      const [messages, sent] = await Promise.all([
        fetchCareerGmailUpdates(activeToken),
        fetchSentApplicationEmails(activeToken),
      ]);
      setGmailEmails(messages);
      setSentEmails(sent);
      setSentCheckedOnce(true);
      const now = Date.now();
      updateWorkspaceMemory(uid, {
        careerUpdates: messages,
        sentEmails: sent,
        lastGmailSyncAt: now,
        lastSyncedAt: now,
      });

      if (messages.length === 0) {
        setInboxSummary('No recruiter or portal confirmation replies detected in the last 45 days.');
        setInboxInsights([]);
      } else {
        const analysis = await analyzeGmailFeedbackWithAI(messages);
        setInboxSummary(analysis.summary || '');
        setInboxInsights(analysis.insights || []);
      }
      onNotify(`Synced & cached ${messages.length} inbox updates & ${sent.length} Gmail Sent items.`);
    } catch (err) {
      setInboxError(err instanceof Error ? err.message : 'Unable to scan Gmail.');
    } finally {
      setScanningInbox(false);
    }
  };

  const mapDetectedStatus = (raw: string): ApplicationStatus | null => {
    const s = raw.toLowerCase();
    if (s.includes('offer')) return 'offer';
    if (s.includes('interview') || s.includes('round') || s.includes('call')) return 'interviewing';
    if (s.includes('assess') || s.includes('test') || s.includes('hackerrank') || s.includes('coding')) return 'assessment';
    if (s.includes('reject') || s.includes('unfortunately') || s.includes('closed')) return 'rejected';
    if (s.includes('received') || s.includes('applied') || s.includes('confirm')) return 'applied';
    return null;
  };

  const findMatchingApp = (companyOrSender: string): ApplicationDoc | undefined => {
    const q = companyOrSender.toLowerCase();
    return applications.find(
      (a) =>
        q.includes(a.company.toLowerCase()) ||
        a.company.toLowerCase().includes(q)
    );
  };

  const isSentToSelf = (app: ApplicationDoc) =>
    Boolean(
      app.applyEmail &&
        userEmail &&
        app.applyEmail.trim().toLowerCase() === userEmail.trim().toLowerCase()
    );

  return (
    <div className="space-y-6">
      {/* Real-Time Gmail Sent Proof & Recruiter Feedback Sync */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="max-w-2xl">
            <h2 className="text-lg font-semibold text-slate-900">
              Gmail Sent Proof &amp; Real-Time Application Status Sync
            </h2>
            <p className="text-sm text-slate-600 mt-0.5 leading-relaxed">
              Every direct email application is sent straight to the verified company recruiter with your Resume PDF attached, and portal-only applications stay linked to the official source URL. Stride caches recent Gmail Sent proofs and tracks recruiter replies automatically.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleVerifySentBox}
              disabled={checkingSent}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 rounded-lg transition-colors whitespace-nowrap"
            >
              <Mail className="w-4 h-4" />
              {checkingSent ? 'Checking Sent...' : 'Verify Gmail Sent Box'}
            </button>
            <button
              type="button"
              onClick={handleScanGmail}
              disabled={scanningInbox}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap"
            >
              <RefreshCw className={`w-4 h-4 text-[#0B57D0] ${scanningInbox ? 'animate-spin' : ''}`} />
              {scanningInbox ? 'Syncing Gmail...' : 'Sync Portal & Recruiter Replies'}
            </button>
            <button
              type="button"
              onClick={onOpenNewApply}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-white bg-[#0B57D0] rounded-lg hover:bg-[#0842A0] transition-colors whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              New Application
            </button>
          </div>
        </div>

        {inboxError && (
          <div className="p-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg flex flex-wrap items-center justify-between gap-2">
            <span>{inboxError}</span>
            {inboxError.toLowerCase().includes('reconnect') && (
              <button
                type="button"
                onClick={onRequireReconnect}
                className="text-xs font-semibold text-[#0B57D0] underline"
              >
                Reconnect Google Workspace
              </button>
            )}
          </div>
        )}

        {/* Live Verified Gmail Sent Folder Results */}
        {sentCheckedOnce && (
          <div className="pt-3 border-t border-slate-100 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5">
                <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
                Live Gmail Sent Folder ({sentEmails.length} recent sent messages)
              </h3>
              <a
                href="https://mail.google.com/mail/u/0/#sent"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-xs font-medium text-[#0B57D0] hover:underline"
              >
                Open Full Gmail Sent Box
                <ArrowUpRight className="w-3.5 h-3.5" />
              </a>
            </div>
            {sentEmails.length === 0 ? (
              <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-3">
                No sent emails detected yet in your Gmail Sent folder. Click <strong>Send via Gmail</strong> on any application row below or use One-Tap Apply to send now.
              </p>
            ) : (
              <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg bg-slate-50/50">
                {sentEmails.map((em) => (
                  <div key={em.id} className="p-3 flex items-start justify-between gap-3 text-xs">
                    <div className="min-w-0">
                      <p className="font-medium text-slate-900 truncate">{em.subject}</p>
                      <p className="text-slate-500 mt-0.5 truncate">
                        To: {em.to || 'Recipient'} · {em.date}
                      </p>
                      <p className="text-slate-600 mt-1 line-clamp-1">{em.snippet}</p>
                    </div>
                    <a
                      href={em.gmailUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#0B57D0] bg-white border border-slate-200 rounded-md hover:border-[#0B57D0] shrink-0 whitespace-nowrap"
                    >
                      Open in Gmail
                      <ArrowUpRight className="w-3 h-3" />
                    </a>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {inboxSummary && (
          <div className="pt-3 border-t border-slate-100 space-y-3">
            <p className="text-sm text-slate-700 leading-relaxed">{inboxSummary}</p>
            {inboxInsights.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {inboxInsights.map((ins, i) => {
                  const matchedApp = findMatchingApp(ins.companyOrSender);
                  const detectedNext = mapDetectedStatus(ins.detectedStatus);
                  const canAutoUpdate =
                    matchedApp &&
                    detectedNext &&
                    matchedApp.status !== detectedNext &&
                    matchedApp.status !== 'offer' &&
                    matchedApp.status !== 'rejected';

                  return (
                    <div key={i} className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg space-y-2">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-slate-900">{ins.companyOrSender}</span>
                        <span className="font-mono text-slate-600">
                          {ins.detectedStatus} · {ins.urgency}
                        </span>
                      </div>
                      <p className="text-xs text-slate-700">{ins.actionItem}</p>
                      {canAutoUpdate && (
                        <button
                          type="button"
                          onClick={async () => {
                            await updateApplicationDoc(uid, matchedApp.id, {
                              status: detectedNext,
                              feedbackNotes: `${matchedApp.feedbackNotes ? `${matchedApp.feedbackNotes}\n` : ''}[Gmail Sync] ${ins.detectedStatus}: ${ins.actionItem}`,
                            });
                            onNotify(
                              `Updated ${matchedApp.company} to "${detectedNext}" from Gmail feedback.`
                            );
                          }}
                          className="text-xs font-medium text-[#0B57D0] hover:underline"
                        >
                          Update {matchedApp.company} to &ldquo;{detectedNext}&rdquo; in Live Tracker
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
            {gmailEmails.length > 0 && (
              <details className="text-xs text-slate-600">
                <summary className="cursor-pointer font-medium text-slate-700 hover:text-slate-900">
                  View {gmailEmails.length} matched recruiter &amp; portal confirmation threads
                </summary>
                <div className="mt-2 divide-y divide-slate-100 border border-slate-200 rounded-lg">
                  {gmailEmails.map((em) => (
                    <div key={em.id} className="p-3 flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-medium text-slate-900">{em.subject}</p>
                        <p className="text-slate-500 mt-0.5">
                          {em.from} · {em.date}
                        </p>
                        <p className="text-slate-600 mt-1">{em.snippet}</p>
                      </div>
                      <a
                        href={em.gmailUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#0B57D0] hover:underline shrink-0 whitespace-nowrap"
                      >
                        Open
                        <ArrowUpRight className="w-3 h-3" />
                      </a>
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>
        )}
      </section>

      {/* Application Pipeline Table */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setStatusFilter('all')}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap tabular-nums ${
                statusFilter === 'all' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              All ({counts.all})
            </button>
            {STATUS_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setStatusFilter(opt.value)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap tabular-nums ${
                  statusFilter === opt.value
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.label} ({counts[opt.value] || 0})
              </button>
            ))}
          </div>

          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search company, role, portal..."
            className="px-3 py-1.5 text-sm border border-slate-300 rounded-lg w-60 focus:outline-none focus:border-[#0B57D0]"
          />
        </div>

        {filtered.length === 0 ? (
          <div className="py-12 text-center border border-dashed border-slate-200 rounded-lg">
            <p className="text-sm font-medium text-slate-800">No applications in this view yet</p>
            <p className="text-xs text-slate-500 mt-1">
              Discover live openings across 50 portals or log a direct application to send via Gmail and track every stage in real time.
            </p>
            <button
              type="button"
              onClick={onOpenNewApply}
              className="mt-4 inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0B57D0] rounded-lg hover:bg-[#0842A0]"
            >
              <Plus className="w-3.5 h-3.5" />
              Log First Application
            </button>
          </div>
        ) : (
          <div className="overflow-x-auto border border-slate-200 rounded-lg">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                  <th className="py-2.5 px-4">Role, Company &amp; Proof</th>
                  <th className="py-2.5 px-3">Portal &amp; External Links</th>
                  <th className="py-2.5 px-3">Deadline</th>
                  <th className="py-2.5 px-3">Status</th>
                  <th className="py-2.5 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {filtered.map((app) => {
                  const isTerminal = app.status === 'offer' || app.status === 'rejected';
                  const isExpanded = expandedId === app.id;
                  const sentToSelf = isSentToSelf(app);
                  const portalStatus = getPortalStatusUrl(app.portalName, app.applyUrl);

                  return (
                    <tr key={app.id} className="hover:bg-slate-50/70 align-top">
                      <td className="py-3.5 px-4">
                        <div className="font-medium text-slate-900">{app.roleTitle}</div>
                        <div className="text-xs text-slate-500 mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1">
                          <span className="text-slate-700">{app.company}</span>
                          <span aria-hidden="true">·</span>
                          <span>{app.location}</span>
                          {app.gmailMessageId ? (
                            <>
                              <span aria-hidden="true">·</span>
                              <a
                                href={getGmailSentUrl(app.gmailMessageId)}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 font-medium text-emerald-700 hover:underline"
                              >
                                <Mail className="w-3 h-3" />
                                {sentToSelf ? 'Gmail Packet Sent' : 'Sent via Gmail'}
                                <ArrowUpRight className="w-3 h-3" />
                              </a>
                            </>
                          ) : (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="text-amber-700 font-medium">
                                Not sent via Gmail yet
                              </span>
                            </>
                          )}
                          {app.calendarEventId && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="inline-flex items-center gap-1 text-slate-600">
                                <Calendar className="w-3 h-3" /> Calendar Alarm
                              </span>
                            </>
                          )}
                        </div>
                        {app.matchReason && (
                          <p className="text-xs text-slate-500 mt-1 line-clamp-1">{app.matchReason}</p>
                        )}
                        {isExpanded && (
                          <div className="mt-3 pt-3 border-t border-slate-200 space-y-3">
                            {app.coverLetterBody && (
                              <div>
                                <div className="flex items-center justify-between gap-2">
                                  <p className="text-xs font-medium text-slate-500">
                                    Tailored Cover Letter Packet
                                  </p>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      void navigator.clipboard.writeText(
                                        `${app.coverLetterSubject ? `Subject: ${app.coverLetterSubject}\n\n` : ''}${app.coverLetterBody}`
                                      );
                                      onNotify('Copied cover letter packet to clipboard.');
                                    }}
                                    className="inline-flex items-center gap-1 text-xs font-medium text-[#0B57D0] hover:underline"
                                  >
                                    <Copy className="w-3 h-3" /> Copy Cover Letter
                                  </button>
                                </div>
                                <p className="text-xs text-slate-700 whitespace-pre-wrap mt-1 bg-slate-50 p-3 rounded border border-slate-200">
                                  {app.coverLetterSubject ? `Subject: ${app.coverLetterSubject}\n\n` : ''}
                                  {app.coverLetterBody}
                                </p>
                              </div>
                            )}
                            <div>
                              <label className="block text-xs font-medium text-slate-600 mb-1">
                                Interview Feedback &amp; Reflection Notes
                              </label>
                              <textarea
                                rows={2}
                                value={editingFeedback[app.id] ?? app.feedbackNotes ?? ''}
                                onChange={(e) =>
                                  setEditingFeedback((prev) => ({ ...prev, [app.id]: e.target.value }))
                                }
                                placeholder="Log recruiter feedback, coding round questions, or follow-up notes..."
                                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                              />
                              <button
                                type="button"
                                onClick={() => handleSaveFeedback(app)}
                                className="mt-1.5 px-3 py-1 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800"
                              >
                                Save Note
                              </button>
                            </div>
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-3 text-xs text-slate-600 whitespace-nowrap">
                        <div className="text-slate-800 font-medium">{app.portalName}</div>
                        <div className="text-slate-500 mt-0.5">{app.roleType}</div>
                        <div className="flex flex-col gap-1 mt-1.5">
                          {app.applyUrl && (
                            <a
                              href={app.applyUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-[#0B57D0] hover:underline"
                            >
                              Open Listing
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                          <a
                            href={portalStatus.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900 hover:underline"
                          >
                            {portalStatus.label}
                            <ArrowUpRight className="w-3 h-3" />
                          </a>
                        </div>
                      </td>
                      <td className="py-3.5 px-3 text-xs font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {app.deadlineIso ? app.deadlineIso.slice(0, 10) : '—'}
                      </td>
                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <select
                          value={app.status}
                          disabled={isTerminal}
                          onChange={(e) => handleStatusChange(app, e.target.value as ApplicationStatus)}
                          className="px-2.5 py-1 text-xs font-medium border border-slate-300 rounded-md bg-white disabled:bg-slate-100 disabled:text-slate-500"
                        >
                          {STATUS_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2">
                          {!app.gmailMessageId && (
                            <button
                              type="button"
                              onClick={() => onSendExistingViaGmail(app)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-white bg-[#0B57D0] rounded-md hover:bg-[#0842A0]"
                            >
                              <Send className="w-3 h-3" />
                              Send via Gmail
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setExpandedId(isExpanded ? null : app.id)}
                            className="text-xs font-medium text-[#0B57D0] hover:underline"
                          >
                            {isExpanded ? 'Hide' : 'Notes'}
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await deleteApplicationDoc(uid, app.id);
                              onNotify(`Removed ${app.company} from tracker.`);
                            }}
                            className="p-1 text-slate-400 hover:text-red-600"
                            aria-label="Delete application"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
