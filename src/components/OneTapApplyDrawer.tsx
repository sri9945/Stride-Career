import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ArrowUpRight,
  Calendar,
  CheckCircle2,
  Download,
  ExternalLink,
  FileText,
  Lock,
  Mail,
  Paperclip,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { generateCoverLetterWithAI, resolveRecruiterEmailWithAI } from '../lib/aiApi';
import { JobDescriptionPdfModal } from './JobDescriptionPdfModal';
import { ensureFreshWorkspaceToken } from '../lib/firebase';
import { recordJobFeedback } from '../lib/learningModel';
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
  ResolvedRecruiterEmailResult,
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

  const [fetchingEmail, setFetchingEmail] = useState(false);
  const [emailResolution, setEmailResolution] = useState<ResolvedRecruiterEmailResult | null>(null);

  const [drafting, setDrafting] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [jdModalOpen, setJdModalOpen] = useState(false);

  const selfEmail = (userEmail || profile?.email || '').trim().toLowerCase();

  const handleFetchRecruiterEmail = async (
    targetCompany = company,
    targetRole = roleTitle,
    targetUrl = applyUrl,
    targetPortal = portalName,
    existing = applyEmail
  ) => {
    if (!targetCompany.trim() && !targetUrl.trim()) {
      setError('Enter a company name or job listing URL to fetch the recruiter email.');
      return;
    }
    setFetchingEmail(true);
    setError('');
    try {
      const cleanExisting =
        existing.trim().toLowerCase() !== selfEmail ? existing.trim() : '';
      const resolved = await resolveRecruiterEmailWithAI({
        company: targetCompany.trim(),
        roleTitle: targetRole.trim(),
        applyUrl: targetUrl.trim(),
        portalName: targetPortal.trim(),
        existingEmail: cleanExisting,
      });
      setEmailResolution(resolved);
      if (resolved.email && resolved.email.toLowerCase() !== selfEmail) {
        setApplyEmail(resolved.email);
        setSendViaGmail(true);
      } else if (!cleanExisting) {
        setSendViaGmail(false);
      }
    } catch {
      // keep drawer usable
    } finally {
      setFetchingEmail(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setError('');
    setFollowUpNote('');
    setEmailResolution(null);

    if (existingApplication) {
      const cleanExistingEmail =
        existingApplication.applyEmail &&
        existingApplication.applyEmail.trim().toLowerCase() !== selfEmail
          ? existingApplication.applyEmail.trim()
          : '';
      setRoleTitle(existingApplication.roleTitle || '');
      setCompany(existingApplication.company || '');
      setPortalName(existingApplication.portalName || 'Direct');
      setRoleType(existingApplication.roleType || 'Internship');
      setLocation(existingApplication.location || 'India / Remote');
      setStipendOrSalary(existingApplication.stipendOrSalary || 'Not disclosed');
      setApplyEmail(cleanExistingEmail);
      setApplyUrl(existingApplication.applyUrl || '');
      if (existingApplication.deadlineIso && /^\d{4}-\d{2}-\d{2}/.test(existingApplication.deadlineIso)) {
        setDeadlineDate(existingApplication.deadlineIso.slice(0, 10));
      } else {
        const d = new Date(Date.now() + 5 * 86400000);
        setDeadlineDate(d.toISOString().slice(0, 10));
      }
      setSubject(existingApplication.coverLetterSubject || '');
      setBody(existingApplication.coverLetterBody || '');
      setSendViaGmail(Boolean(cleanExistingEmail));
      if (!existingApplication.coverLetterBody) {
        void handleDraftCoverLetter(
          existingApplication.roleTitle,
          existingApplication.company,
          existingApplication.portalName,
          true
        );
      }
      if (!cleanExistingEmail && (existingApplication.company || existingApplication.applyUrl)) {
        void handleFetchRecruiterEmail(
          existingApplication.company,
          existingApplication.roleTitle,
          existingApplication.applyUrl,
          existingApplication.portalName,
          ''
        );
      }
    } else if (job) {
      const cleanJobEmail =
        job.applyEmail && job.applyEmail.trim().toLowerCase() !== selfEmail
          ? job.applyEmail.trim()
          : '';
      setRoleTitle(job.roleTitle || '');
      setCompany(job.company || '');
      setPortalName(job.portalName || 'Direct');
      setRoleType(job.roleType || 'Internship');
      setLocation(job.location || 'India / Remote');
      setStipendOrSalary(job.stipendOrSalary || 'Not disclosed');
      setApplyEmail(cleanJobEmail);
      setApplyUrl(job.applyUrl || '');
      if (job.deadlineIso && /^\d{4}-\d{2}-\d{2}/.test(job.deadlineIso)) {
        setDeadlineDate(job.deadlineIso.slice(0, 10));
      } else {
        const d = new Date(Date.now() + 5 * 86400000);
        setDeadlineDate(d.toISOString().slice(0, 10));
      }
      setSubject('');
      setBody('');
      setSendViaGmail(Boolean(cleanJobEmail));
      if (cleanJobEmail) {
        setEmailResolution({
          email: cleanJobEmail,
          candidateEmails: job.candidateEmails?.length ? job.candidateEmails : [cleanJobEmail],
          verifiedDomain: true,
          confidence: 'verified_listing',
          sourceUrl: job.applyUrl || '',
          careersPageUrl: job.careersPageUrl || job.applyUrl || '',
          note: job.emailSource || 'Verified recruiting email fetched from this job listing.',
        });
      }
      void handleDraftCoverLetter(job.roleTitle, job.company, job.portalName, true);
      if (!cleanJobEmail) {
        void handleFetchRecruiterEmail(
          job.company,
          job.roleTitle,
          job.applyUrl,
          job.portalName,
          ''
        );
      }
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

  const trimmedEmail = applyEmail.trim();
  const isSelfEmail = Boolean(selfEmail && trimmedEmail.toLowerCase() === selfEmail);
  const hasValidRecruiterEmail = Boolean(
    trimmedEmail &&
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail) &&
      !isSelfEmail
  );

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

      const needsWorkspaceToken = sendViaGmail || (syncCalendar && Boolean(dueIso)) || syncTasks;
      let activeToken = accessToken;
      if (needsWorkspaceToken && !activeToken) {
        activeToken = await ensureFreshWorkspaceToken();
        if (!activeToken) {
          onRequireReconnect();
          setSubmitting(false);
          return;
        }
      }

      if (sendViaGmail) {
        if (!hasValidRecruiterEmail) {
          setError(
            isSelfEmail
              ? 'Recipient email cannot be your own Gmail address. Click "Auto-Fetch Email" or enter the company recruiter/careers email.'
              : 'Enter or auto-fetch a valid recruiter/careers email in the "To" field before sending via Gmail.'
          );
          setSubmitting(false);
          return;
        }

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

        const sent = await sendGmailApplication(activeToken!, {
          to: trimmedEmail,
          subject: baseSubject,
          body: baseBody,
          attachment: {
            filename: pdfToAttach.filename,
            mimeType: 'application/pdf',
            base64: pdfToAttach.base64,
          },
        });
        gmailMessageId = sent.id;
        gmailSentUrl = sent.sentUrl || getGmailSentUrl(sent.id);
      }

      if (syncCalendar && dueIso && activeToken && !calendarEventId) {
        const ev = await createCalendarDeadlineEvent(activeToken, {
          title: `Application Follow-up / Deadline: ${roleTitle} at ${company}`,
          description: `Portal: ${portalName}\nURL: ${applyUrl || portalStatus.url}\nGmail Sent: ${gmailSentUrl || 'Portal Submission'}\nTo: ${trimmedEmail || 'Official Portal Form'}`,
          startIso: new Date(dueIso).toISOString(),
          reminderMinutes,
        });
        calendarEventId = ev.id;
      }

      if (syncTasks && activeToken && !taskId) {
        const task = await createGoogleTask(activeToken, {
          title: `Follow up: ${roleTitle} at ${company} (${portalName})`,
          notes:
            followUpNote ||
            `Gmail Sent: ${gmailSentUrl || 'Portal Form'} | Portal: ${applyUrl || portalStatus.url}`,
          dueIso: dueIso ? new Date(dueIso).toISOString() : undefined,
        });
        taskId = task.id;
      }

      const attachedLabel = mandatoryResumePdf?.filename || 'Resume.pdf';
      const dispatchNote = gmailMessageId
        ? `Sent directly via Gmail to ${trimmedEmail} with mandatory PDF attached (${attachedLabel}) — verified in Gmail Sent`
        : `Prepared cover letter & Resume PDF (${attachedLabel}) for official ${portalName.trim()} portal submission`;

      if (existingApplication) {
        await updateApplicationDoc(uid, existingApplication.id, {
          applyEmail: hasValidRecruiterEmail ? trimmedEmail : existingApplication.applyEmail,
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
          applyEmail: hasValidRecruiterEmail ? trimmedEmail : '',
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

      // Teach the adaptive job matching model from this real application
      recordJobFeedback(
        uid,
        {
          company: company.trim(),
          roleTitle: roleTitle.trim(),
          portalName: portalName.trim(),
          matchedSkills: job?.matchedSkills ?? activeResume?.skills ?? [],
          requiredSkills: job?.requiredSkills ?? [],
        },
        'applied'
      );

      onNotify(
        gmailMessageId
          ? `Sent real Gmail to ${trimmedEmail} with ${attachedLabel} attached — check Gmail Sent!`
          : `Saved ${roleTitle} at ${company} to your tracker. Open the portal link and upload your Resume PDF to submit.`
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

    if (sendViaGmail && !hasValidRecruiterEmail) {
      setError(
        isSelfEmail
          ? 'To-address cannot be your own email. Click "Auto-Fetch Email" or enter the company recruiter/careers email (or uncheck Gmail to apply via the portal).'
          : 'Missing recruiter recipient email. Click "Auto-Fetch Email", enter the company HR/careers email, or uncheck Gmail to save & apply on the portal.'
      );
      return;
    }

    const willUseGmail = sendViaGmail && hasValidRecruiterEmail;
    const willUseWorkspace = willUseGmail || (syncCalendar && Boolean(deadlineDate)) || syncTasks;

    if (willUseWorkspace) {
      const actionLines: string[] = [];
      if (willUseGmail) {
        const pdfName = mandatoryResumePdf?.filename || 'Resume.pdf';
        const pdfKb = mandatoryResumePdf?.sizeKb || 0;
        const pdfPhotoText = mandatoryResumePdf?.hasPhoto ? 'includes photo' : 'ATS text layout';
        actionLines.push(
          `Gmail To: ${trimmedEmail} · Subject: "${subject.trim() || roleTitle}"`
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
        title: willUseGmail
          ? `Send Application + Resume PDF to ${trimmedEmail}`
          : `Confirm Workspace Sync for ${company.trim()}`,
        description:
          'Review the exact recipient address, Resume PDF attachment, and Google Workspace actions before proceeding.',
        details: actionLines,
        confirmLabel: willUseGmail ? `Send Gmail to ${trimmedEmail}` : 'Confirm & Sync',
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
        <div className="flex items-center justify-between gap-3 px-6 py-4 border-b border-slate-200">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-semibold text-slate-900">One-Tap Application Studio</h2>
              {roleTitle.trim() && (
                <button
                  type="button"
                  onClick={() => setJdModalOpen(true)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#0B57D0] bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100 whitespace-nowrap"
                >
                  <FileText className="w-3.5 h-3.5" />
                  Preview JD PDF
                </button>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Auto-fetches the company&apos;s verified recruiter email, attaches your mandatory Resume PDF, and syncs Calendar alarms.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close application drawer"
            className="p-2 text-slate-500 hover:text-slate-900 rounded-md shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5">
          {error && (
            <div className="p-3.5 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg flex items-start gap-2">
              <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {/* Dedicated To: Recruiter Email Bar with Auto-Fetch */}
          <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="recruiter-to-email" className="text-xs font-semibold text-slate-900">
                To: Recruiter / Hiring Email (Required for Gmail Send)
              </label>
              <button
                type="button"
                onClick={() => void handleFetchRecruiterEmail()}
                disabled={fetchingEmail || (!company.trim() && !applyUrl.trim())}
                className="inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium text-[#0B57D0] bg-white border border-blue-200 rounded-md hover:bg-blue-50 disabled:opacity-60 whitespace-nowrap"
              >
                <Search className="w-3.5 h-3.5" />
                {fetchingEmail ? 'Researching Official Email...' : 'Auto-Fetch Recruiter Email'}
              </button>
            </div>
            <input
              id="recruiter-to-email"
              type="email"
              value={applyEmail}
              onChange={(e) => {
                setApplyEmail(e.target.value);
                if (e.target.value.includes('@') && e.target.value.trim().toLowerCase() !== selfEmail) {
                  setSendViaGmail(true);
                }
              }}
              placeholder={
                fetchingEmail
                  ? `Searching ${company || 'company'} careers page & public web listings...`
                  : 'e.g. careers@company.com or hr@company.com'
              }
              className={`w-full px-3.5 py-2 text-sm bg-white border rounded-lg focus:outline-none ${
                isSelfEmail
                  ? 'border-red-400 focus:border-red-500'
                  : hasValidRecruiterEmail
                    ? 'border-emerald-400 focus:border-emerald-600'
                    : 'border-slate-300 focus:border-[#0B57D0]'
              }`}
            />

            {isSelfEmail && (
              <p className="text-xs text-red-700 font-medium">
                That is your own Gmail address ({selfEmail}). Enter the employer&apos;s hiring email so your application reaches the recruiter.
              </p>
            )}

            {emailResolution && (
              <div className="text-xs space-y-1.5">
                <p
                  className={
                    emailResolution.email
                      ? 'text-emerald-700 font-medium'
                      : 'text-amber-800'
                  }
                >
                  {emailResolution.note}
                </p>
                {emailResolution.candidateEmails.length > 1 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-slate-500">Found addresses:</span>
                    {emailResolution.candidateEmails.map((em) => (
                      <button
                        key={em}
                        type="button"
                        onClick={() => {
                          setApplyEmail(em);
                          setSendViaGmail(true);
                        }}
                        className={`px-2 py-0.5 rounded border text-xs font-mono ${
                          applyEmail.toLowerCase() === em.toLowerCase()
                            ? 'bg-emerald-50 border-emerald-300 text-emerald-800 font-semibold'
                            : 'bg-white border-slate-200 text-slate-700 hover:border-[#0B57D0]'
                        }`}
                      >
                        {em}
                      </button>
                    ))}
                  </div>
                )}
                {!emailResolution.email && (emailResolution.careersPageUrl || applyUrl) && (
                  <a
                    href={emailResolution.careersPageUrl || applyUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-semibold text-[#0B57D0] hover:underline"
                  >
                    Open {company || 'Company'} Official Apply Portal
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </a>
                )}
              </div>
            )}
          </div>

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
            <label className="block sm:col-span-2">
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
                  Download PDF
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
                  {hasValidRecruiterEmail
                    ? `Send cover letter + mandatory Resume PDF via Gmail to ${trimmedEmail}`
                    : 'Send via Gmail (requires a verified recruiter/careers email above)'}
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
          {/* Verified Source Credibility Box directly above One-Tap Apply action footer */}
          {(applyUrl || job?.sourceUri || emailResolution?.careersPageUrl) && (
            <div className="p-3.5 bg-blue-50/70 border border-blue-200 rounded-lg space-y-1.5">
              <p className="text-xs font-semibold text-slate-900 flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-[#0B57D0] shrink-0" />
                <span>Verified Listing &amp; Source Credibility Links</span>
              </p>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
                {applyUrl && (
                  <a
                    href={applyUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 font-semibold text-[#0B57D0] hover:underline"
                  >
                    Official Job Posting
                    <ArrowUpRight className="w-3.5 h-3.5" />
                  </a>
                )}
                {job?.sourceUri && job.sourceUri !== applyUrl && (
                  <a
                    href={job.sourceUri}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-slate-700 hover:text-[#0B57D0] hover:underline"
                  >
                    Source Feed ({portalName})
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
                {emailResolution?.careersPageUrl && emailResolution.careersPageUrl !== applyUrl && (
                  <a
                    href={emailResolution.careersPageUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-slate-700 hover:text-[#0B57D0] hover:underline"
                  >
                    Company Careers Page
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="px-6 py-4 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-3">
          {applyUrl ? (
            <a
              href={applyUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-xs font-medium text-[#0B57D0] hover:underline"
            >
              Verify original source link
              <ArrowUpRight className="w-3.5 h-3.5" />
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
              disabled={submitting || drafting || fetchingEmail}
              className="inline-flex items-center gap-2 px-5 py-2 text-sm font-medium text-white bg-[#0B57D0] rounded-lg hover:bg-[#0842A0] transition-colors disabled:opacity-60 whitespace-nowrap"
            >
              <Send className="w-4 h-4" />
              {submitting
                ? 'Sending...'
                : sendViaGmail
                  ? hasValidRecruiterEmail
                    ? 'Review & Send via Gmail'
                    : 'Enter / Fetch Recruiter Email'
                  : 'Save & Track Portal Apply'}
            </button>
          </div>
        </div>
      </div>

      <JobDescriptionPdfModal
        open={jdModalOpen}
        job={
          job
            ? { ...job, roleTitle, company, portalName, roleType, location, stipendOrSalary, applyUrl, applyEmail }
            : {
                roleTitle: roleTitle || 'Target Role',
                company: company || 'Company',
                portalName,
                roleType,
                location: location || 'Remote / Flexible',
                stipendOrSalary: stipendOrSalary || 'Not disclosed',
                applyUrl,
                applyEmail,
                deadlineIso: deadlineDate,
                matchReason: existingApplication?.matchReason || '',
                requiredSkills: activeResume?.skills ?? [],
                matchedSkills: activeResume?.skills?.slice(0, 5) ?? [],
              }
        }
        activeResume={activeResume}
        onClose={() => setJdModalOpen(false)}
      />
    </div>
  );
}
