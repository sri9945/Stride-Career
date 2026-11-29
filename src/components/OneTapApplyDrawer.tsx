import { useEffect, useMemo, useState } from 'react';
import { Calendar, CheckCircle2, Download, Lock, Mail, Paperclip, Send, Sparkles, X } from 'lucide-react';
import { generateCoverLetterWithAI } from '../lib/aiApi';
import { getPortalStatusUrl } from '../data/portals';
import {
  buildResumePdfInputFromDocs,
  downloadGeneratedResumePdf,
  generateResumePdf,
} from '../lib/resumePdf';
import {
  createApplicationDoc,
  createDeadlineDoc,
  updateApplicationDoc,
} from '../lib/store';
import {
  createCalendarDeadlineEvent,
  createGoogleTask,
  getGmailSentUrl,
  sendGmailApplication,
} from '../lib/workspace';
import type {
  ApplicationDoc,
  ConfirmDialogRequest,
  DiscoveredJob,
  ResumeDoc,
  RoleType,
  UserProfile,
} from '../types';

interface Props {
  open: boolean;
  onClose: () => void;
  job: DiscoveredJob | null;
  existingApplication?: ApplicationDoc | null;
  uid: string;
  userEmail: string;
  profile: UserProfile | null;
  activeResume: ResumeDoc | null;
  accessToken: string | null;
  onRequireReconnect: () => void;
  onRequestConfirm: (req: ConfirmDialogRequest) => void;
  onNotify: (message: string) => void;
}

export function OneTapApplyDrawer({
  open,
  onClose,
  job,
  existingApplication = null,
  uid,
  userEmail,
  profile,
  activeResume,
  accessToken,
  onRequireReconnect,
  onRequestConfirm,
  onNotify,
}: Props) {
  const [roleTitle, setRoleTitle] = useState('');
  const [company, setCompany] = useState('');
  const [portalName, setPortalName] = useState('LinkedIn');
  const [roleType, setRoleType] = useState<RoleType>('Internship');
  const [location, setLocation] = useState('');
  const [stipendOrSalary, setStipendOrSalary] = useState('');
  const [applyEmail, setApplyEmail] = useState('');
  const [applyUrl, setApplyUrl] = useState('');
  const [deadlineDate, setDeadlineDate] = useState('');
  const [reminderMinutes, setReminderMinutes] = useState(60);
  const [tone, setTone] = useState('Warm, direct, and confident');
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [followUpNote, setFollowUpNote] = useState('');

  const [sendViaGmail, setSendViaGmail] = useState(true);
  const [syncCalendar, setSyncCalendar] = useState(true);
  const [syncTasks, setSyncTasks] = useState(true);

  const [drafting, setDrafting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    setFollowUpNote('');
    if (existingApplication) {
      setRoleTitle(existingApplication.roleTitle || '');
      setCompany(existingApplication.company || '');
      setPortalName(existingApplication.portalName || 'Direct');
      setRoleType(existingApplication.roleType || 'Internship');
      setLocation(existingApplication.location || 'India / Remote');
      setStipendOrSalary(existingApplication.stipendOrSalary || 'Not disclosed');
      setApplyEmail(
        existingApplication.applyEmail &&
          existingApplication.applyEmail.toLowerCase() !== userEmail.toLowerCase()
          ? existingApplication.applyEmail
          : ''
      );
      setApplyUrl(existingApplication.applyUrl || '');
      if (existingApplication.deadlineIso && /^\d{4}-\d{2}-\d{2}/.test(existingApplication.deadlineIso)) {
        setDeadlineDate(existingApplication.deadlineIso.slice(0, 10));
      } else {
        const d = new Date(Date.now() + 5 * 86400000);
        setDeadlineDate(d.toISOString().slice(0, 10));
      }
      setSubject(existingApplication.coverLetterSubject || '');
      setBody(existingApplication.coverLetterBody || '');
      setSendViaGmail(true);
      if (!existingApplication.coverLetterBody) {
        void handleDraftCoverLetter(
          existingApplication.roleTitle,
          existingApplication.company,
          existingApplication.portalName,
          true
        );
      }
    } else if (job) {
      setRoleTitle(job.roleTitle || '');
      setCompany(job.company || '');
      setPortalName(job.portalName || 'Direct');
      setRoleType(job.roleType || 'Internship');
      setLocation(job.location || 'India / Remote');
      setStipendOrSalary(job.stipendOrSalary || 'Not disclosed');
      setApplyEmail(job.applyEmail || '');
      setApplyUrl(job.applyUrl || '');
      if (job.deadlineIso && /^\d{4}-\d{2}-\d{2}/.test(job.deadlineIso)) {
        setDeadlineDate(job.deadlineIso.slice(0, 10));
      } else {
        const d = new Date(Date.now() + 5 * 86400000);
        setDeadlineDate(d.toISOString().slice(0, 10));
      }
      setSubject('');
      setBody('');
      setSendViaGmail(true);
      void handleDraftCoverLetter(job.roleTitle, job.company, job.portalName, true);
    } else {
      setRoleTitle('');
      setCompany('');
      setPortalName('Naukri.com');
      setRoleType('Internship');
      setLocation(profile?.preferredCity || 'Bengaluru');
      setStipendOrSalary('');
      setApplyEmail('');
      setApplyUrl('');
      const d = new Date(Date.now() + 7 * 86400000);
      setDeadlineDate(d.toISOString().slice(0, 10));
      setSubject('');
      setBody('');
      setSendViaGmail(true);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, job, existingApplication]);

  const handleDraftCoverLetter = async (
    targetRoleVal = roleTitle,
    targetCompanyVal = company,
    targetPortalVal = portalName,
    fastMode = false
  ) => {
    if (!targetRoleVal.trim() || !targetCompanyVal.trim()) {
      setError('Enter both role title and company before generating a cover letter.');
      return;
    }
    setDrafting(true);
    setError('');
    try {
      const res = await generateCoverLetterWithAI({
        roleTitle: targetRoleVal,
        company: targetCompanyVal,
        portalName: targetPortalVal,
        tone,
        resume: activeResume ?? undefined,
        candidateName: profile?.displayName || activeResume?.fullName || 'Candidate',
        fastMode,
      });
      setSubject(res.subject || `Application for ${targetRoleVal} — ${profile?.displayName || ''}`);
      setBody(res.body || '');
      setFollowUpNote(res.followUpNote || '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to generate cover letter.');
    } finally {
      setDrafting(false);
    }
  };

  const selfEmail = (userEmail || profile?.email || '').trim();
  const hasRecruiterEmail = Boolean(applyEmail.trim() && applyEmail.includes('@'));
  const resolvedRecipient = hasRecruiterEmail ? applyEmail.trim() : selfEmail;

  // Mandatory auto-generated Resume PDF (regenerated cleanly from active resume + optional uploaded photo)
  const mandatoryResumePdf = useMemo(() => {
    if (!open) return null;
    try {
      const pdfInput = buildResumePdfInputFromDocs({
        uid,
        userEmail: selfEmail,
        profile,
        activeResume,
      });
      return generateResumePdf(pdfInput);
    } catch {
      return null;
    }
  }, [open, uid, selfEmail, profile, activeResume]);

  const executeApply = async () => {
    setSubmitting(true);
    setError('');
    try {
      let gmailMessageId = existingApplication?.gmailMessageId || '';
      let gmailSentUrl = gmailMessageId ? getGmailSentUrl(gmailMessageId) : '';
      let calendarEventId = existingApplication?.calendarEventId || '';
      let taskId = existingApplication?.taskId || '';
      const dueIso = deadlineDate ? `${deadlineDate}T18:00:00` : '';
      const portalStatus = getPortalStatusUrl(portalName, applyUrl);

      const baseSubject = subject.trim() || `Application for ${roleTitle.trim()} - ${company.trim()}`;
      const baseBody = body.trim() || `Applying for ${roleTitle.trim()} at ${company.trim()}.`;

      if (sendViaGmail) {
        if (!accessToken) {
          onRequireReconnect();
          setSubmitting(false);
          return;
        }
        if (!resolvedRecipient || !resolvedRecipient.includes('@')) {
          setError('Enter a recruiter email or sign in with your Google email to send via Gmail.');
          setSubmitting(false);
          return;
        }

        const finalSubject = hasRecruiterEmail
          ? baseSubject
          : `[Stride Application Packet] ${roleTitle.trim()} at ${company.trim()} (${portalName.trim()})`;
        const finalBody = hasRecruiterEmail
          ? baseBody
          : [
              `STRIDE APPLICATION PACKET (${portalName.trim()})`,
              `Role: ${roleTitle.trim()}`,
              `Company: ${company.trim()}`,
              `Direct Portal Listing: ${applyUrl.trim() || portalStatus.url}`,
              `Portal Status Page: ${portalStatus.url}`,
              '',
              'Sent to your Gmail so you have a verified Sent receipt and ready-to-submit cover letter for the portal form (or forward directly to HR).',
              '',
              '================ TAILORED COVER LETTER ================',
              `Subject: ${baseSubject}`,
              '',
              baseBody,
            ].join('\n');

        // Mandatory PDF attachment — generated freshly if needed, never skipped
        const pdfToAttach =
          mandatoryResumePdf ??
          generateResumePdf(
            buildResumePdfInputFromDocs({
              uid,
              userEmail: selfEmail,
              profile,
              activeResume,
            })
          );

        const sent = await sendGmailApplication(accessToken, {
          to: resolvedRecipient,
          subject: finalSubject,
          body: finalBody,
          attachment: {
            filename: pdfToAttach.filename,
            mimeType: 'application/pdf',
            base64: pdfToAttach.base64,
          },
        });
        gmailMessageId = sent.id;
        gmailSentUrl = sent.sentUrl || getGmailSentUrl(sent.id);
      }

      if (syncCalendar && dueIso && accessToken && !calendarEventId) {
        const ev = await createCalendarDeadlineEvent(accessToken, {
          title: `Application Follow-up / Deadline: ${roleTitle} at ${company}`,
          description: `Portal: ${portalName}\nURL: ${applyUrl || portalStatus.url}\nGmail Sent: ${gmailSentUrl || 'Pending'}\nRecipient: ${resolvedRecipient}`,
          startIso: new Date(dueIso).toISOString(),
          reminderMinutes,
        });
        calendarEventId = ev.id;
      }

      if (syncTasks && accessToken && !taskId) {
        const task = await createGoogleTask(accessToken, {
          title: `Follow up: ${roleTitle} at ${company} (${portalName})`,
          notes:
            followUpNote ||
            `Gmail Sent: ${gmailSentUrl || 'Not sent'} | Portal: ${applyUrl || portalStatus.url}`,
          dueIso: dueIso ? new Date(dueIso).toISOString() : undefined,
        });
        taskId = task.id;
      }

      const attachedLabel = mandatoryResumePdf?.filename || 'Resume.pdf';
      const dispatchNote = gmailMessageId
        ? hasRecruiterEmail
          ? `Sent directly via Gmail to ${resolvedRecipient} with mandatory PDF attached (${attachedLabel}) — verified in Gmail Sent`
          : `Gmail Application Packet sent to ${resolvedRecipient} with mandatory PDF attached (${attachedLabel}) — open ${portalName.trim()} link to finalize form`
        : 'Saved in tracker (not sent via Gmail yet)';

      if (existingApplication) {
        await updateApplicationDoc(uid, existingApplication.id, {
          applyEmail: resolvedRecipient,
          status: gmailMessageId ? 'applied' : existingApplication.status,
          coverLetterSubject: baseSubject,
          coverLetterBody: baseBody,
          feedbackNotes: dispatchNote,
          deadlineIso: dueIso,
          gmailMessageId,
          calendarEventId,
          taskId,
        });
      } else {
        await createApplicationDoc(uid, {
          roleTitle: roleTitle.trim(),
          company: company.trim(),
          portalName: portalName.trim(),
          roleType,
          location: location.trim(),
          stipendOrSalary: stipendOrSalary.trim(),
          applyEmail: resolvedRecipient,
          applyUrl: applyUrl.trim(),
          status: gmailMessageId ? 'applied' : 'saved',
          coverLetterSubject: baseSubject,
          coverLetterBody: baseBody,
          matchReason: job?.matchReason || '',
          feedbackNotes: dispatchNote,
          deadlineIso: dueIso,
          gmailMessageId,
          calendarEventId,
          taskId,
        });

        if (dueIso) {
          await createDeadlineDoc(uid, {
            title: `${roleTitle.trim()} — ${company.trim()}`,
            company: company.trim(),
            dueAtIso: new Date(dueIso).toISOString(),
            reminderMinutes,
            alarmEnabled: true,
            calendarEventId,
            taskId,
          });
        }
      }

      onNotify(
        gmailMessageId
          ? hasRecruiterEmail
            ? `Sent real Gmail to ${resolvedRecipient} — check Gmail Sent or click View in Gmail Sent!`
            : `Sent Gmail Application Packet to ${resolvedRecipient} (now visible in Gmail Sent) and updated Live Tracker.`
          : `Saved ${roleTitle} at ${company} to your application tracker.`
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to complete application.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = () => {
    setError('');
    if (!roleTitle.trim() || !company.trim()) {
      setError('Role title and company are required.');
      return;
    }

    const willUseGmail = sendViaGmail && Boolean(resolvedRecipient);
    const willUseWorkspace = willUseGmail || (syncCalendar && Boolean(deadlineDate)) || syncTasks;

    if (willUseWorkspace && !accessToken) {
      onRequireReconnect();
      return;
    }

    if (willUseWorkspace) {
      const actionLines: string[] = [];
      if (willUseGmail) {
        const pdfName = mandatoryResumePdf?.filename || 'Resume.pdf';
        const pdfKb = mandatoryResumePdf?.sizeKb || 0;
        const pdfPhotoText = mandatoryResumePdf?.hasPhoto ? 'includes photo' : 'ATS text layout';
        actionLines.push(
          hasRecruiterEmail
            ? `Gmail (Direct to Recruiter): Send email to ${resolvedRecipient} with subject "${subject.trim() || roleTitle}"`
            : `Gmail (Verified Application Packet): Send cover letter & portal link to your Gmail (${resolvedRecipient}) so it is logged in your Gmail Sent folder`
        );
        actionLines.push(
          `Mandatory Resume PDF Attachment: ${pdfName}${pdfKb ? ` (${pdfKb} KB · ${pdfPhotoText})` : ''}`
        );
      }
      if (syncCalendar && deadlineDate && !existingApplication?.calendarEventId) {
        actionLines.push(`Google Calendar: Create deadline event on ${deadlineDate} with ${reminderMinutes}m alarm`);
      }
      if (syncTasks && !existingApplication?.taskId) {
        actionLines.push(`Google Tasks: Create follow-up checklist task for ${company.trim()}`);
      }

      onRequestConfirm({
        title: `Confirm Gmail & Workspace actions for ${company.trim()}`,
        description:
          'Review the exact Google Workspace actions Stride is about to perform on your behalf before proceeding.',
        details: actionLines,
        confirmLabel: willUseGmail ? 'Send via Gmail Now' : 'Confirm & Sync',
        onConfirm: executeApply,
      });
    } else {
      void executeApply();
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-slate-900/40"
      role="dialog"
      aria-modal="true"
      aria-label="One-Tap Application Drawer"
    >
      <div className="w-full max-w-2xl bg-white h-full border-l border-slate-200 flex flex-col overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">One-Tap Application Studio</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Personalize your email cover letter, send via Gmail, and mark Calendar alarms in one flow.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close application drawer"
            className="p-2 text-slate-500 hover:text-slate-900 rounded-md"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {error && (
            <div className="p-3.5 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="block">
              <span className="text-xs font-medium text-slate-600">Role Title</span>
              <input
                type="text"
                value={roleTitle}
                onChange={(e) => setRoleTitle(e.target.value)}
                placeholder="e.g. Frontend Engineering Intern"
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0B57D0]"
              />
            </label>
            <label className="block">
              <span className="text-xs font-medium text-slate-600">Company</span>
              <input
                type="text"
                value={company}
                onChange={(e) => setCompany(e.target.value)}
                placeholder="e.g. Razorpay"
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0B57D0]"
              />
            </label>
            <label className="block">
              <span className="text-xs font-medium text-slate-600">Source Portal</span>
              <input
                type="text"
                value={portalName}
                onChange={(e) => setPortalName(e.target.value)}
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0B57D0]"
              />
            </label>
            <label className="block">
              <span className="text-xs font-medium text-slate-600">Opportunity Type</span>
              <select
                value={roleType}
                onChange={(e) => setRoleType(e.target.value as RoleType)}
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white focus:outline-none focus:border-[#0B57D0]"
              >
                <option value="Internship">Internship</option>
                <option value="Full-Time">Full-Time</option>
                <option value="Apprenticeship">Apprenticeship</option>
                <option value="Freelance">Freelance</option>
                <option value="Contract">Contract</option>
              </select>
            </label>
            <label className="block">
              <span className="text-xs font-medium text-slate-600">Recruiter / Careers Email (for Gmail Send)</span>
              <input
                type="email"
                value={applyEmail}
                onChange={(e) => setApplyEmail(e.target.value)}
                placeholder="careers@company.com"
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0B57D0]"
              />
            </label>
            <label className="block">
              <span className="text-xs font-medium text-slate-600">Direct Portal URL</span>
              <input
                type="url"
                value={applyUrl}
                onChange={(e) => setApplyUrl(e.target.value)}
                placeholder="https://..."
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0B57D0]"
              />
            </label>
          </div>

          <div className="border-t border-slate-200 pt-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">Automated Email Cover Letter</h3>
              <div className="flex items-center gap-2">
                <select
                  value={tone}
                  onChange={(e) => setTone(e.target.value)}
                  className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md bg-white"
                >
                  <option value="Warm, direct, and confident">Warm & Direct</option>
                  <option value="Formal corporate and concise">Corporate Formal</option>
                  <option value="Startup builder energy and product-focused">Startup Builder</option>
                </select>
                <button
                  type="button"
                  onClick={() => handleDraftCoverLetter(roleTitle, company, portalName, true)}
                  disabled={drafting}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0B57D0] bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100 transition-colors whitespace-nowrap"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  {drafting ? 'Drafting...' : 'Fast AI Draft'}
                </button>
                <button
                  type="button"
                  onClick={() => handleDraftCoverLetter(roleTitle, company, portalName, false)}
                  disabled={drafting}
                  className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap"
                >
                  Deep Polish
                </button>
              </div>
            </div>

            <label className="block">
              <span className="text-xs font-medium text-slate-600">Email Subject</span>
              <input
                type="text"
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Application for Role — Your Name"
                className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0B57D0]"
              />
            </label>

            <label className="block">
              <span className="text-xs font-medium text-slate-600">Email Body</span>
              <textarea
                rows={8}
                value={body}
                onChange={(e) => setBody(e.target.value)}
                placeholder="Click Fast AI Draft to generate a tailored cover letter grounded in your active resume..."
                className="mt-1 w-full px-3 py-2.5 text-sm leading-relaxed border border-slate-300 rounded-lg focus:outline-none focus:border-[#0B57D0]"
              />
            </label>

            {followUpNote && (
              <p className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3.5 py-2.5">
                SRII AI Friend&apos;s follow-up tip: {followUpNote}
              </p>
            )}

            {/* Locked Mandatory Resume PDF Attachment Card (non-negotiable) */}
            <div className="p-3.5 bg-blue-50/70 border border-blue-200 rounded-lg flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-md bg-white border border-blue-200 flex items-center justify-center shrink-0">
                  <Paperclip className="w-4 h-4 text-[#0B57D0]" />
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                    <Lock className="w-3 h-3 text-[#0B57D0] shrink-0" />
                    <span>Mandatory Resume PDF Attachment (Always Included)</span>
                  </p>
                  <p className="text-xs text-slate-600 mt-0.5 font-mono truncate">
                    {mandatoryResumePdf
                      ? `${mandatoryResumePdf.filename} · ${mandatoryResumePdf.sizeKb} KB · ${mandatoryResumePdf.hasPhoto ? 'With optional photo' : 'Text-only PDF'}`
                      : 'Auto-generating Resume PDF from your Resume Studio profile...'}
                  </p>
                </div>
              </div>
              {mandatoryResumePdf && (
                <button
                  type="button"
                  onClick={() => downloadGeneratedResumePdf(mandatoryResumePdf)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0B57D0] bg-white border border-blue-200 rounded-md hover:bg-blue-50 whitespace-nowrap shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  Inspect PDF
                </button>
              )}
            </div>
          </div>

          <div className="border-t border-slate-200 pt-5 space-y-3">
            <h3 className="text-sm font-semibold text-slate-900">Workspace Automation & Deadline Alarm</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="block">
                <span className="text-xs font-medium text-slate-600">Deadline / Follow-up Date</span>
                <input
                  type="date"
                  value={deadlineDate}
                  onChange={(e) => setDeadlineDate(e.target.value)}
                  className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
                />
              </label>
              <label className="block">
                <span className="text-xs font-medium text-slate-600">Calendar Alarm Lead Time</span>
                <select
                  value={reminderMinutes}
                  onChange={(e) => setReminderMinutes(Number(e.target.value))}
                  className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value={15}>15 minutes before</option>
                  <option value={60}>1 hour before</option>
                  <option value={360}>6 hours before</option>
                  <option value={1440}>1 day before</option>
                </select>
              </label>
            </div>

            <div className="space-y-2 pt-1">
              <label className="flex items-center gap-2.5 text-sm text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={sendViaGmail}
                  onChange={(e) => setSendViaGmail(e.target.checked)}
                  className="rounded border-slate-300 text-[#0B57D0]"
                />
                <Mail className="w-4 h-4 text-slate-500" />
                <span>
                  {hasRecruiterEmail
                    ? `Send cover letter directly via Gmail to ${applyEmail.trim()}`
                    : `Send verified Application Packet via Gmail (${selfEmail || 'your Gmail'}) so it appears in Gmail Sent`}
                </span>
              </label>
              <label className="flex items-center gap-2.5 text-sm text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={syncCalendar}
                  onChange={(e) => setSyncCalendar(e.target.checked)}
                  className="rounded border-slate-300 text-[#0B57D0]"
                />
                <Calendar className="w-4 h-4 text-slate-500" />
                <span>Mark deadline date & alarm in Google Calendar</span>
              </label>
              <label className="flex items-center gap-2.5 text-sm text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={syncTasks}
                  onChange={(e) => setSyncTasks(e.target.checked)}
                  className="rounded border-slate-300 text-[#0B57D0]"
                />
                <CheckCircle2 className="w-4 h-4 text-slate-500" />
                <span>Create follow-up checklist item in Google Tasks</span>
              </label>
            </div>
          </div>
        </div>

        <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-3">
          {applyUrl ? (
            <a
              href={applyUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="text-xs font-medium text-slate-600 hover:text-slate-900 underline"
            >
              Open original portal listing
            </a>
          ) : (
            <span className="text-xs text-slate-500">Tracked automatically in Firestore</span>
          )}
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-100 whitespace-nowrap"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleSubmit}
              disabled={submitting || drafting}
              className="inline-flex items-center gap-2 px-5 py-2 text-sm font-medium text-white bg-[#0B57D0] rounded-lg hover:bg-[#0842A0] transition-colors disabled:opacity-60 whitespace-nowrap"
            >
              <Send className="w-4 h-4" />
              {submitting
                ? 'Sending...'
                : sendViaGmail
                  ? hasRecruiterEmail
                    ? 'Review & Send via Gmail'
                    : 'Send Gmail Packet & Track'
                  : 'Save & Sync Application'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
