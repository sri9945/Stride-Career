import { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  ArrowUpRight,
  Bookmark,
  Check,
  CheckCircle2,
  Compass,
  Copy,
  FileText,
  Link2,
  Mail,
  MapPin,
  Search,
  SlidersHorizontal,
  Sparkles,
  Zap,
} from 'lucide-react';
import {
  JOB_PORTALS,
  PORTAL_CATEGORIES,
  getPortalStatusUrl,
  type PortalCategoryId,
} from '../data/portals';
import {
  discoverJobsWithAI,
  fetchNearbyHubsWithAI,
  generateCoverLetterWithAI,
} from '../lib/aiApi';
import {
  createApplicationDoc,
  createDeadlineDoc,
  updateUserProfile,
} from '../lib/store';
import {
  buildResumePdfInputFromDocs,
  generateResumePdf,
} from '../lib/resumePdf';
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
  GroundingSource,
  ResumeDoc,
  UserProfile,
} from '../types';

interface Props {
  uid: string;
  userEmail: string;
  profile: UserProfile | null;
  activeResume: ResumeDoc | null;
  applications: ApplicationDoc[];
  accessToken: string | null;
  autoScanToken?: number;
  onOneTapApply: (job: DiscoveredJob) => void;
  onRequireReconnect: () => void;
  onRequestConfirm: (req: ConfirmDialogRequest) => void;
  onGoToTracker: () => void;
  onGoToResume: () => void;
  onNotify: (msg: string) => void;
}

type EligibilityFilter = 'all' | 'college' | 'fresher' | 'direct_email';

function jobKey(job: Pick<DiscoveredJob, 'company' | 'roleTitle'>): string {
  return `${job.company.trim().toLowerCase()}__${job.roleTitle.trim().toLowerCase()}`;
}

export function DiscoverPortalsView({
  uid,
  userEmail,
  profile,
  activeResume,
  applications,
  accessToken,
  autoScanToken = 0,
  onOneTapApply,
  onRequireReconnect,
  onRequestConfirm,
  onGoToTracker,
  onGoToResume,
  onNotify,
}: Props) {
  const [query, setQuery] = useState(
    activeResume?.headline || profile?.targetRole || 'Software Engineering Intern & Fresher'
  );
  const [roleType, setRoleType] = useState('All Eligible Internships & Fresher Jobs');
  const [location, setLocation] = useState(
    activeResume?.location || profile?.preferredCity || 'India / Remote'
  );
  const [includeCollegeInternships, setIncludeCollegeInternships] = useState(true);
  const [includeFresherRoles, setIncludeFresherRoles] = useState(true);
  const [eligibilityFilter, setEligibilityFilter] = useState<EligibilityFilter>('all');

  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState('');
  const [jobs, setJobs] = useState<DiscoveredJob[]>([]);
  const [summaryNote, setSummaryNote] = useState('');
  const [sources, setSources] = useState<GroundingSource[]>([]);

  // Instant One-Tap Apply state per job key
  const [applyingKey, setApplyingKey] = useState<string | null>(null);
  const [completedMeta, setCompletedMeta] = useState<
    Record<
      string,
      {
        channelLabel: string;
        applyUrl: string;
        gmailSentUrl: string;
        sentToRecruiter: boolean;
        copiedPacket: boolean;
      }
    >
  >({});

  // Google Maps Grounding: Nearby Hiring Hubs
  const [hubCity, setHubCity] = useState(profile?.preferredCity || 'Bengaluru');
  const [loadingHubs, setLoadingHubs] = useState(false);
  const [hubError, setHubError] = useState('');
  const [hubMarkdown, setHubMarkdown] = useState('');
  const [hubPlaces, setHubPlaces] = useState<
    Array<{ title: string; uri: string; reviewSnippets: string[] }>
  >([]);

  // 50-Portal Directory state
  const [categoryFilter, setCategoryFilter] = useState<'all' | PortalCategoryId>('all');
  const [portalSearch, setPortalSearch] = useState('');
  const [imgError, setImgError] = useState(false);

  const lastAutoScanRef = useRef<number>(0);

  const selectedPortalIds = useMemo(
    () => new Set(profile?.preferredPortals ?? []),
    [profile?.preferredPortals]
  );

  const appliedKeys = useMemo(() => {
    const map = new Map<string, ApplicationDoc>();
    for (const app of applications) {
      if (app.status !== 'saved') {
        map.set(jobKey(app), app);
      }
    }
    return map;
  }, [applications]);

  const savedKeys = useMemo(() => {
    const set = new Set<string>();
    for (const app of applications) {
      if (app.status === 'saved') {
        set.add(jobKey(app));
      }
    }
    return set;
  }, [applications]);

  const activeSkills = useMemo(() => {
    if (activeResume?.skills && activeResume.skills.length > 0) return activeResume.skills;
    if (profile?.skills && profile.skills.length > 0) return profile.skills;
    return ['React', 'TypeScript', 'Python', 'SQL'];
  }, [activeResume?.skills, profile?.skills]);

  const filteredJobs = useMemo(() => {
    return jobs.filter((job) => {
      if (eligibilityFilter === 'all') return true;
      const tier = (job.eligibilityTier || '').toLowerCase();
      const rt = (job.roleType || '').toLowerCase();
      if (eligibilityFilter === 'college') {
        return tier.includes('college') || tier.includes('student') || rt === 'internship';
      }
      if (eligibilityFilter === 'fresher') {
        return tier.includes('fresher') || rt === 'full-time' || rt === 'apprenticeship';
      }
      if (eligibilityFilter === 'direct_email') {
        return Boolean(job.applyEmail && job.applyEmail.includes('@'));
      }
      return true;
    });
  }, [jobs, eligibilityFilter]);

  const filteredPortals = useMemo(() => {
    const q = portalSearch.trim().toLowerCase();
    return JOB_PORTALS.filter((p) => {
      if (categoryFilter !== 'all' && p.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.focus.toLowerCase().includes(q) ||
        p.bestFor.toLowerCase().includes(q)
      );
    });
  }, [categoryFilter, portalSearch]);

  const handleTogglePortal = async (portalId: string) => {
    const current = new Set(profile?.preferredPortals ?? []);
    if (current.has(portalId)) {
      current.delete(portalId);
    } else {
      current.add(portalId);
    }
    await updateUserProfile(uid, { preferredPortals: Array.from(current) });
  };

  const handleConnectAllPortals = async () => {
    const allIds = JOB_PORTALS.map((p) => p.id);
    await updateUserProfile(uid, { preferredPortals: allIds });
    onNotify('Connected all 50 job & internship portals in your priority profile.');
  };

  const handleDiscover = async (overridePortals?: string[]) => {
    setSearching(true);
    setSearchError('');
    try {
      const portalNames =
        overridePortals ??
        JOB_PORTALS.filter((p) => selectedPortalIds.has(p.id)).map((p) => p.name);

      const res = await discoverJobsWithAI({
        query:
          query.trim() ||
          activeResume?.headline ||
          profile?.targetRole ||
          'Software Engineering Intern & Fresher',
        roleType,
        location: location.trim() || activeResume?.location || 'India / Remote',
        skills: activeSkills,
        portals: portalNames,
        resume: activeResume ?? undefined,
        experienceLevel: profile?.experienceLevel || 'Student / Intern',
        includeCollegeInternships,
        includeFresherRoles,
      });

      setJobs(res.jobs || []);
      setSummaryNote(res.summaryNote || res.rawMarkdown || '');
      setSources(res.sources || []);
      setEligibilityFilter('all');
      if (res.jobs?.length) {
        onNotify(
          `Found ${res.jobs.length} eligible jobs & internships matched to your resume and skills.`
        );
      }
    } catch (err) {
      setSearchError(err instanceof Error ? err.message : 'Unable to fetch eligible jobs right now.');
    } finally {
      setSearching(false);
    }
  };

  // Trigger automatic scan when navigated from Overview or Resume Studio CTA
  useEffect(() => {
    if (autoScanToken > 0 && autoScanToken !== lastAutoScanRef.current) {
      lastAutoScanRef.current = autoScanToken;
      void handleDiscover();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoScanToken]);

  const handleSaveJob = async (job: DiscoveredJob) => {
    const matchTag = [
      typeof job.eligibilityScore === 'number' ? `${job.eligibilityScore}% Eligible` : '',
      job.eligibilityTier || '',
    ]
      .filter(Boolean)
      .join(' · ');

    await createApplicationDoc(uid, {
      roleTitle: job.roleTitle,
      company: job.company,
      portalName: job.portalName,
      roleType: job.roleType,
      location: job.location,
      stipendOrSalary: job.stipendOrSalary,
      applyEmail: job.applyEmail,
      applyUrl: job.applyUrl,
      status: 'saved',
      matchReason: matchTag ? `[${matchTag}] ${job.matchReason}` : job.matchReason,
      deadlineIso: job.deadlineIso,
    });
    onNotify(`Saved ${job.roleTitle} at ${job.company} to your tracker.`);
  };

  const handleInstantOneTapApply = async (job: DiscoveredJob) => {
    const key = jobKey(job);
    if (applyingKey) return;

    // Always ensure Gmail OAuth token is active so every One-Tap Apply creates a real trace in Gmail Sent
    if (!accessToken) {
      onRequireReconnect();
      onNotify(
        'Reconnect Google Workspace (Gmail) first so Stride can send your application email and save it in your Gmail Sent folder.'
      );
      return;
    }

    const hasDirectEmail = Boolean(job.applyEmail && job.applyEmail.includes('@'));
    const selfEmail = (userEmail || profile?.email || '').trim();
    const targetRecipient = hasDirectEmail ? job.applyEmail.trim() : selfEmail;

    if (!targetRecipient || !targetRecipient.includes('@')) {
      setSearchError(
        'No recipient email available. Click Customize to enter a recruiter email or sign in with Google.'
      );
      return;
    }

    setApplyingKey(key);
    setSearchError('');

    try {
      // Step 1: Draft a resume-tailored cover letter
      const candidateName = profile?.displayName || activeResume?.fullName || 'Candidate';
      const draft = await generateCoverLetterWithAI({
        roleTitle: job.roleTitle,
        company: job.company,
        portalName: job.portalName,
        tone: 'Warm, direct, and confident',
        resume: activeResume ?? undefined,
        candidateName,
        fastMode: true,
      });

      const baseSubject =
        draft.subject || `Application for ${job.roleTitle} - ${candidateName}`;
      const resumeFooter = activeResume
        ? `\n\n---\nCandidate Snapshot (${activeResume.fullName || candidateName})\nHeadline: ${activeResume.headline}\nSkills: ${(activeResume.skills || []).join(', ')}\nLinks: ${activeResume.links || 'Available on request'}\nPhone: ${activeResume.phone || ''}`
        : '';
      const coverLetterCore = `${draft.body || ''}${resumeFooter}`.trim();

      const portalStatus = getPortalStatusUrl(job.portalName, job.applyUrl);
      const emailSubject = hasDirectEmail
        ? baseSubject
        : `[Stride Application Packet] ${job.roleTitle} at ${job.company} (${job.portalName})`;
      const emailBody = hasDirectEmail
        ? coverLetterCore
        : [
            `STRIDE ONE-TAP APPLICATION PACKET (${job.portalName})`,
            `Role: ${job.roleTitle}`,
            `Company: ${job.company}`,
            `Location: ${job.location}`,
            `Direct Portal Apply Link: ${job.applyUrl || portalStatus.url}`,
            `Portal Status Page: ${portalStatus.url}`,
            '',
            'Why this packet was emailed to your Gmail:',
            `${job.portalName} requires signing in on their website to submit the portal form (no public recruiter email was listed). Your tailored cover letter is ready below to paste into the portal form or forward directly to a recruiter email — and this email stays permanently in your Gmail Sent folder for proof & tracking.`,
            '',
            '================ TAILORED COVER LETTER ================',
            `Subject: ${baseSubject}`,
            '',
            coverLetterCore,
          ].join('\n');

      const dueDateIso =
        job.deadlineIso && /^\d{4}-\d{2}-\d{2}/.test(job.deadlineIso)
          ? `${job.deadlineIso.slice(0, 10)}T18:00:00`
          : new Date(Date.now() + 5 * 86400000).toISOString();

      const matchTag = [
        typeof job.eligibilityScore === 'number' ? `${job.eligibilityScore}% Eligible` : '',
        job.eligibilityTier || '',
      ]
        .filter(Boolean)
        .join(' · ');

      // Mandatory auto-generated Resume PDF attachment (includes optional uploaded photo if set)
      const mandatoryResumePdf = generateResumePdf(
        buildResumePdfInputFromDocs({
          uid,
          userEmail: selfEmail,
          profile,
          activeResume,
        })
      );

      const finalizeApplication = async () => {
        setApplyingKey(key);
        try {
          let copiedPacket = false;
          if (!hasDirectEmail) {
            try {
              await navigator.clipboard.writeText(`Subject: ${baseSubject}\n\n${coverLetterCore}`);
              copiedPacket = true;
            } catch {
              copiedPacket = false;
            }
          }

          // ALWAYS send a real email through Gmail API with the mandatory Resume PDF attached
          const sent = await sendGmailApplication(accessToken, {
            to: targetRecipient,
            subject: emailSubject,
            body: emailBody,
            attachment: {
              filename: mandatoryResumePdf.filename,
              mimeType: 'application/pdf',
              base64: mandatoryResumePdf.base64,
            },
          });
          const gmailMessageId = sent.id;
          const gmailSentUrl = sent.sentUrl || getGmailSentUrl(sent.id);

          let calendarEventId = '';
          let taskId = '';
          const [ev, task] = await Promise.all([
            createCalendarDeadlineEvent(accessToken, {
              title: `Follow-up / Deadline: ${job.roleTitle} at ${job.company}`,
              description: `Portal: ${job.portalName}\nListing: ${job.applyUrl || 'Direct'}\nGmail Sent Receipt: ${gmailSentUrl}\nAttached Resume PDF: ${mandatoryResumePdf.filename}\n${draft.followUpNote || ''}`,
              startIso: new Date(dueDateIso).toISOString(),
              reminderMinutes: 60,
            }),
            createGoogleTask(accessToken, {
              title: hasDirectEmail
                ? `Follow up: ${job.roleTitle} at ${job.company} (${job.portalName})`
                : `Finalize & track portal form: ${job.roleTitle} at ${job.company} (${job.portalName})`,
              notes:
                draft.followUpNote ||
                `Gmail Sent link: ${gmailSentUrl} | Attached PDF: ${mandatoryResumePdf.filename} | Portal link: ${job.applyUrl || portalStatus.url}`,
              dueIso: new Date(dueDateIso).toISOString(),
            }),
          ]);
          calendarEventId = ev.id;
          taskId = task.id;

          const channelLabel = hasDirectEmail
            ? `Sent directly via Gmail to ${targetRecipient} with Resume PDF (${mandatoryResumePdf.filename}) attached`
            : `Gmail Application Packet sent to ${targetRecipient} with Resume PDF (${mandatoryResumePdf.filename}) attached — open ${job.portalName} link to finalize portal form`;

          await createApplicationDoc(uid, {
            roleTitle: job.roleTitle,
            company: job.company,
            portalName: job.portalName,
            roleType: job.roleType,
            location: job.location,
            stipendOrSalary: job.stipendOrSalary,
            applyEmail: targetRecipient,
            applyUrl: job.applyUrl,
            status: 'applied',
            coverLetterSubject: baseSubject,
            coverLetterBody: coverLetterCore,
            matchReason: matchTag ? `[${matchTag}] ${job.matchReason}` : job.matchReason,
            feedbackNotes: `${channelLabel}${draft.followUpNote ? ` · Next step: ${draft.followUpNote}` : ''}`,
            deadlineIso: dueDateIso,
            gmailMessageId,
            calendarEventId,
            taskId,
          });

          await createDeadlineDoc(uid, {
            title: `${job.roleTitle} — ${job.company}`,
            company: job.company,
            dueAtIso: new Date(dueDateIso).toISOString(),
            reminderMinutes: 60,
            alarmEnabled: true,
            calendarEventId,
            taskId,
          });

          setCompletedMeta((prev) => ({
            ...prev,
            [key]: {
              channelLabel,
              applyUrl: job.applyUrl,
              gmailSentUrl,
              sentToRecruiter: hasDirectEmail,
              copiedPacket,
            },
          }));

          onNotify(
            hasDirectEmail
              ? `Sent real Gmail with ${mandatoryResumePdf.filename} attached to ${targetRecipient}!`
              : `Sent Gmail Application Packet with ${mandatoryResumePdf.filename} attached to ${targetRecipient} (now in Gmail Sent).`
          );
        } catch (err) {
          setSearchError(
            err instanceof Error ? err.message : 'One-Tap Apply encountered an error.'
          );
        } finally {
          setApplyingKey(null);
        }
      };

      // Mandatory explicit confirmation before mutating Gmail, Calendar, and Tasks
      const actionDetails: string[] = [
        hasDirectEmail
          ? `Gmail (Direct to Recruiter): Send email to ${targetRecipient} ("${emailSubject}")`
          : `Gmail (Verified Application Packet): Send full cover letter, resume snapshot & portal apply link to ${targetRecipient} so it appears in your Gmail Sent folder (portal requires your login to finalize)`,
        `Mandatory Resume PDF Attachment: ${mandatoryResumePdf.filename} (${mandatoryResumePdf.sizeKb} KB · ${mandatoryResumePdf.hasPhoto ? 'includes uploaded photo' : 'ATS text layout'})`,
        `Google Calendar: Mark follow-up/deadline alarm on ${dueDateIso.slice(0, 10)}`,
        `Google Tasks: Create follow-up checklist item for ${job.company}`,
      ];

      setApplyingKey(null);
      onRequestConfirm({
        title: hasDirectEmail
          ? `Send Application + Resume PDF via Gmail to ${job.company}`
          : `Send Gmail Packet + Resume PDF for ${job.company}`,
        description: hasDirectEmail
          ? `SRII AI Friend drafted your tailored email and generated ${mandatoryResumePdf.filename} for ${job.roleTitle}. Confirm to send via Gmail with the Resume PDF attached, sync Calendar & Tasks, and update your Live Tracker.`
          : `${job.portalName} does not publish a public recruiter email. Confirm to send the ready-to-submit Application Packet with ${mandatoryResumePdf.filename} attached via your Gmail (saved in Gmail Sent), copy your cover letter, sync Calendar & Tasks, and open the portal listing.`,
        details: actionDetails,
        confirmLabel: hasDirectEmail ? 'Confirm & Send via Gmail' : 'Confirm & Send Gmail Packet',
        onConfirm: finalizeApplication,
      });
    } catch (err) {
      setSearchError(
        err instanceof Error ? err.message : 'Could not prepare One-Tap application.'
      );
      setApplyingKey(null);
    }
  };

  const handleFindNearbyHubs = async () => {
    setLoadingHubs(true);
    setHubError('');
    let lat: number | undefined;
    let lng: number | undefined;

    if (typeof navigator !== 'undefined' && navigator.geolocation) {
      try {
        const pos = await new Promise<GeolocationPosition>((resolve, reject) => {
          navigator.geolocation.getCurrentPosition(resolve, reject, { timeout: 4000 });
        });
        lat = pos.coords.latitude;
        lng = pos.coords.longitude;
      } catch {
        // Fallback to city-based lookup with default coordinates
      }
    }

    try {
      const res = await fetchNearbyHubsWithAI({
        city: hubCity.trim() || 'Bengaluru',
        targetRole: query.trim() || profile?.targetRole || 'Software Engineering',
        latitude: lat,
        longitude: lng,
      });
      setHubMarkdown(res.markdown || '');
      setHubPlaces(res.places || []);
    } catch (err) {
      setHubError(err instanceof Error ? err.message : 'Could not load nearby hiring hubs.');
    } finally {
      setLoadingHubs(false);
    }
  };

  return (
    <div className="space-y-8">
      {/* Resume-Matched Eligibility & One-Tap Discovery Hero */}
      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden grid grid-cols-1 lg:grid-cols-12 items-stretch">
        <div className="lg:col-span-7 p-6 lg:p-8 flex flex-col justify-between gap-5">
          <div>
            <p className="text-xs font-medium text-slate-500">
              SRII AI Eligibility Engine · {selectedPortalIds.size || 10} priority portals active · College &amp; Fresher inclusive
            </p>
            <h1 className="text-2xl lg:text-3xl font-bold text-slate-900 mt-1.5 tracking-tight">
              Eligible jobs &amp; internships matched to your resume
            </h1>
            <p className="text-sm text-slate-600 mt-2 max-w-xl leading-relaxed">
              SRII AI Friend analyzes your resume skills, projects, and education stage — including college student internships and fresher (0–1 yr) roles — so you can apply in one tap and update live tracking instantly.
            </p>
          </div>

          {/* Active Resume Context Strip */}
          <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5 min-w-0">
              <FileText className="w-4 h-4 text-[#0B57D0] mt-0.5 shrink-0" />
              <div className="min-w-0">
                <p className="text-xs font-semibold text-slate-900 truncate">
                  {activeResume
                    ? `Active Resume: ${activeResume.title}${activeResume.atsScore ? ` · ATS ${activeResume.atsScore}/100` : ''}`
                    : 'Using Profile Skills (Upload a resume for deeper eligibility scoring)'}
                </p>
                <p className="text-xs text-slate-600 truncate mt-0.5">
                  Stage: {profile?.experienceLevel || 'Student / Intern'} · Skills:{' '}
                  {activeSkills.slice(0, 6).join(', ')}
                  {activeSkills.length > 6 ? ` +${activeSkills.length - 6} more` : ''}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onGoToResume}
              className="text-xs font-medium text-[#0B57D0] hover:underline whitespace-nowrap shrink-0"
            >
              {activeResume ? 'Switch / Upload Resume' : 'Upload Resume'}
            </button>
          </div>

          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="block sm:col-span-2">
                <span className="text-xs font-medium text-slate-600">Role, domain, or stack</span>
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="e.g. Full-Stack Intern, SDE Fresher, Data Analyst"
                  className="mt-1 w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0B57D0]"
                />
              </label>
              <label className="block">
                <span className="text-xs font-medium text-slate-600">City or Remote</span>
                <input
                  type="text"
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  placeholder="Bengaluru / Remote"
                  className="mt-1 w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0B57D0]"
                />
              </label>
            </div>

            {/* College & Fresher Eligibility Toggles */}
            <div className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-slate-700">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeCollegeInternships}
                  onChange={(e) => setIncludeCollegeInternships(e.target.checked)}
                  className="rounded border-slate-300 text-[#0B57D0]"
                />
                <span>Include College Student Internships (currently studying)</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeFresherRoles}
                  onChange={(e) => setIncludeFresherRoles(e.target.checked)}
                  className="rounded border-slate-300 text-[#0B57D0]"
                />
                <span>Include Fresher / Entry-Level Jobs (0–1 yrs)</span>
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              <select
                value={roleType}
                onChange={(e) => setRoleType(e.target.value)}
                className="px-3 py-2.5 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="All Eligible Internships & Fresher Jobs">
                  All Eligible Jobs &amp; Internships
                </option>
                <option value="College Student Internships & Campus Drives">
                  College Internships Only
                </option>
                <option value="Fresher Full-Time Engineering & Tech Jobs">
                  Fresher Full-Time &amp; Startup
                </option>
                <option value="Government, AICTE & PSU Apprenticeships">
                  Govt, AICTE &amp; PSU
                </option>
                <option value="100% Remote & Global Entry-Level">Remote &amp; Global</option>
              </select>

              <button
                type="button"
                onClick={() => void handleDiscover()}
                disabled={searching}
                className="inline-flex items-center gap-2 px-5 py-2.5 text-sm font-medium text-white bg-[#0B57D0] rounded-lg hover:bg-[#0842A0] transition-colors disabled:opacity-60 whitespace-nowrap"
              >
                <Sparkles className="w-4 h-4" />
                {searching ? 'Analyzing Resume & Portals...' : 'Analyze Resume & Find Eligible Jobs'}
              </button>
            </div>
          </div>
        </div>

        <div className="lg:col-span-5 relative min-h-[220px] bg-slate-100">
          {!imgError ? (
            <img
              src="./src/assets/images/portal_campus_hub_1795435881055.jpg"
              alt="Modern technology park and university innovation courtyard"
              referrerPolicy="no-referrer"
              onError={() => setImgError(true)}
              className="w-full h-full object-cover"
            />
          ) : (
            <div className="w-full h-full flex flex-col items-center justify-center p-6 text-slate-500">
              <Compass className="w-8 h-8 mb-2" />
              <span className="text-sm font-medium">50-Portal Career Network</span>
            </div>
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-slate-950/75 via-slate-950/20 to-transparent flex items-end p-6">
            <div className="text-white">
              <p className="text-xs text-slate-200">
                Direct Gmail Send + Instant Portal Packet + Live Tracker
              </p>
              <p className="text-base font-semibold mt-0.5">
                Naukri · LinkedIn · Internshala · Unstop · Wellfound · AICTE · 44 more
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Live Search & Eligibility Results */}
      {searchError && (
        <div className="p-4 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg">
          {searchError}
        </div>
      )}

      {searching && (
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <p className="text-sm font-medium text-slate-700">
            SRII AI Friend is analyzing your resume skills &amp; college/fresher eligibility across live job boards...
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="h-44 bg-slate-100 rounded-lg animate-pulse" />
            ))}
          </div>
        </div>
      )}

      {!searching && (jobs.length > 0 || summaryNote) && (
        <section className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">
                Eligible Opportunities Matched to Your Resume ({filteredJobs.length})
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                {sources.length} verified web sources · {appliedKeys.size} tracked live in Applications
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                {[
                  { id: 'all' as EligibilityFilter, label: `All (${jobs.length})` },
                  { id: 'college' as EligibilityFilter, label: 'College Internships' },
                  { id: 'fresher' as EligibilityFilter, label: 'Fresher (0-1 yrs)' },
                  { id: 'direct_email' as EligibilityFilter, label: 'Direct Email' },
                ].map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setEligibilityFilter(tab.id)}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                      eligibilityFilter === tab.id
                        ? 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={onGoToTracker}
                className="px-3 py-1.5 text-xs font-medium text-[#0B57D0] bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
              >
                Open Live Tracker ({applications.length})
              </button>
            </div>
          </div>

          {summaryNote && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 text-sm text-slate-700 leading-relaxed prose prose-sm max-w-none">
              <ReactMarkdown>{summaryNote}</ReactMarkdown>
            </div>
          )}

          {filteredJobs.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-xl p-8 text-center">
              <p className="text-sm text-slate-600">
                No listings in this sub-filter. Switch back to All ({jobs.length}) to see every eligible opportunity.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {filteredJobs.map((job, idx) => {
                const key = jobKey(job);
                const trackedApp = appliedKeys.get(key);
                const isApplied = Boolean(trackedApp);
                const isSaved = savedKeys.has(key);
                const isApplying = applyingKey === key;
                const justCompleted = completedMeta[key];
                const hasDirectEmail = Boolean(job.applyEmail && job.applyEmail.includes('@'));

                return (
                  <article
                    key={`${job.company}-${job.roleTitle}-${idx}`}
                    className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <h3 className="text-base font-semibold text-slate-900 leading-snug">
                            {job.roleTitle}
                          </h3>
                          <p className="text-sm font-medium text-slate-700 mt-0.5">
                            {job.company}
                          </p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {typeof job.eligibilityScore === 'number' && (
                            <span className="text-xs font-mono font-semibold tabular-nums text-emerald-700">
                              {job.eligibilityScore}% Eligible
                            </span>
                          )}
                          {job.applyUrl && (
                            <a
                              href={job.applyUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              aria-label={`Open ${job.roleTitle} on ${job.portalName}`}
                              className="p-1 text-slate-500 hover:text-[#0B57D0] transition-colors"
                            >
                              <ArrowUpRight className="w-4 h-4" />
                            </a>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 mt-2">
                        <span className="font-medium text-slate-800">{job.portalName}</span>
                        {job.eligibilityTier && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-[#0B57D0] font-medium">
                              {job.eligibilityTier}
                            </span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span>{job.roleType}</span>
                        <span aria-hidden="true">·</span>
                        <span>{job.location}</span>
                        {job.stipendOrSalary && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono tabular-nums text-slate-700">
                              {job.stipendOrSalary}
                            </span>
                          </>
                        )}
                      </div>

                      {job.eligibilitySummary && (
                        <p className="text-xs font-medium text-slate-800 mt-3 leading-relaxed">
                          Eligibility: {job.eligibilitySummary}
                        </p>
                      )}

                      <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
                        {job.matchReason}
                      </p>

                      {(job.matchedSkills?.length || job.requiredSkills?.length) ? (
                        <p className="text-xs text-slate-500 mt-2.5">
                          Matched skills:{' '}
                          <span className="text-slate-800">
                            {(job.matchedSkills?.length ? job.matchedSkills : job.requiredSkills).join(' · ')}
                          </span>
                          {job.missingSkills && job.missingSkills.length > 0 && (
                            <>
                              <span className="mx-1.5" aria-hidden="true">·</span>
                              <span>Bonus to mention: {job.missingSkills.join(', ')}</span>
                            </>
                          )}
                        </p>
                      ) : null}

                      <p className="text-xs text-slate-500 mt-2 inline-flex items-center gap-1.5">
                        {hasDirectEmail ? (
                          <>
                            <Mail className="w-3.5 h-3.5 text-emerald-700" />
                            <span className="text-emerald-700 font-medium">
                              Direct Gmail ready ({job.applyEmail})
                            </span>
                          </>
                        ) : (
                          <span>
                            Channel: {job.applyChannel || 'Portal Apply'} · Auto cover letter + clipboard packet + Live Tracker
                          </span>
                        )}
                      </p>
                    </div>

                    {/* Completion status bar right after One-Tap Apply */}
                    {(isApplied || justCompleted) && (
                      <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-900 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 font-semibold">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
                            {trackedApp?.gmailMessageId || justCompleted?.gmailSentUrl
                              ? 'Sent via Gmail & Updated in Live Tracker'
                              : 'Logged in Live Tracker (Gmail Not Sent Yet)'}
                          </span>
                          <button
                            type="button"
                            onClick={onGoToTracker}
                            className="font-medium text-[#0B57D0] hover:underline whitespace-nowrap"
                          >
                            View Tracker
                          </button>
                        </div>
                        <p className="text-emerald-800">
                          {justCompleted?.channelLabel ||
                            (trackedApp?.gmailMessageId
                              ? `Verified in Gmail Sent (${trackedApp.applyEmail || userEmail})`
                              : `Logged on ${job.portalName} — click Customize to send via Gmail`)}
                        </p>
                        <div className="flex flex-wrap items-center gap-3 pt-0.5">
                          {(justCompleted?.gmailSentUrl || trackedApp?.gmailMessageId) && (
                            <a
                              href={
                                justCompleted?.gmailSentUrl ||
                                getGmailSentUrl(trackedApp?.gmailMessageId || '')
                              }
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 font-semibold text-emerald-800 hover:underline"
                            >
                              <Mail className="w-3 h-3" />
                              View in Gmail Sent
                              <ArrowUpRight className="w-3 h-3" />
                            </a>
                          )}
                          {job.applyUrl && (
                            <a
                              href={job.applyUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 font-medium text-[#0B57D0] hover:underline"
                            >
                              Open {job.portalName} Listing
                              <ArrowUpRight className="w-3 h-3" />
                            </a>
                          )}
                          {justCompleted?.copiedPacket && (
                            <span className="inline-flex items-center gap-1 text-emerald-700">
                              <Copy className="w-3 h-3" /> Cover letter copied
                            </span>
                          )}
                        </div>
                      </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100">
                      <span className="text-xs text-slate-500 font-mono tabular-nums">
                        {job.deadlineIso ? `Due ${job.deadlineIso}` : 'Rolling review'}
                      </span>
                      <div className="flex items-center gap-2">
                        {!isApplied && (
                          <button
                            type="button"
                            onClick={() => void handleSaveJob(job)}
                            disabled={isSaved}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-60 whitespace-nowrap"
                          >
                            <Bookmark className="w-3.5 h-3.5" />
                            {isSaved ? 'Saved' : 'Save'}
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onOneTapApply(job)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                          title="Customize cover letter or add recruiter email before sending"
                        >
                          <SlidersHorizontal className="w-3.5 h-3.5" />
                          Customize
                        </button>
                        {isApplied ? (
                          <button
                            type="button"
                            onClick={onGoToTracker}
                            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-emerald-800 bg-emerald-100 border border-emerald-200 rounded-lg hover:bg-emerald-200/70 whitespace-nowrap"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Applied · Track Live
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void handleInstantOneTapApply(job)}
                            disabled={Boolean(applyingKey)}
                            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#0B57D0] rounded-lg hover:bg-[#0842A0] transition-colors disabled:opacity-60 whitespace-nowrap"
                          >
                            <Zap className="w-3.5 h-3.5" />
                            {isApplying
                              ? 'Applying...'
                              : hasDirectEmail
                                ? 'One-Tap Email Apply'
                                : 'One-Tap Apply'}
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          )}

          {sources.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs font-medium text-slate-500 mb-2">
                Verified Search Grounding Sources
              </p>
              <div className="flex flex-wrap gap-x-5 gap-y-1.5">
                {sources.slice(0, 8).map((s, i) => (
                  <a
                    key={i}
                    href={s.uri}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs text-[#0B57D0] hover:underline truncate max-w-[260px]"
                  >
                    {s.title}
                  </a>
                ))}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Nearby Hiring Hubs & Tech Parks (Google Maps Grounding) */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Nearby Hiring Hubs, Tech Parks &amp; Walk-In Centers
            </h2>
            <p className="text-sm text-slate-600 mt-0.5">
              Powered by Google Maps Grounding to pinpoint real employer campuses, startup incubators, and commute corridors.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="text"
              value={hubCity}
              onChange={(e) => setHubCity(e.target.value)}
              placeholder="City (e.g. Bengaluru, Hyderabad, Pune)"
              className="px-3 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0B57D0] w-52"
            />
            <button
              type="button"
              onClick={handleFindNearbyHubs}
              disabled={loadingHubs}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap"
            >
              <MapPin className="w-4 h-4 text-[#0B57D0]" />
              {loadingHubs ? 'Locating hubs...' : 'Explore Hiring Hubs'}
            </button>
          </div>
        </div>

        {hubError && (
          <p className="text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg p-3">
            {hubError}
          </p>
        )}

        {hubPlaces.length > 0 && (
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-2">
            {hubPlaces.map((place, idx) => (
              <a
                key={idx}
                href={place.uri}
                target="_blank"
                rel="noopener noreferrer"
                className="block p-4 border border-slate-200 rounded-lg hover:border-[#0B57D0] transition-colors"
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-900">{place.title}</span>
                  <ArrowUpRight className="w-4 h-4 text-[#0B57D0] shrink-0" />
                </div>
                {place.reviewSnippets.length > 0 && (
                  <p className="text-xs text-slate-600 mt-1.5 line-clamp-2">
                    {place.reviewSnippets[0]}
                  </p>
                )}
                <span className="inline-block text-xs text-[#0B57D0] mt-2">
                  View on Google Maps
                </span>
              </a>
            ))}
          </div>
        )}

        {hubMarkdown && (
          <div className="pt-2 border-t border-slate-100 prose prose-sm max-w-none text-slate-700">
            <ReactMarkdown>{hubMarkdown}</ReactMarkdown>
          </div>
        )}
      </section>

      {/* Complete 50-Portal Training & Fetching Directory */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Your 50 Connected Job &amp; Internship Portals
            </h2>
            <p className="text-sm text-slate-600 mt-0.5">
              Select which portals Stride prioritizes when analyzing eligible roles, or connect all 50 platforms at once.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => void handleConnectAllPortals()}
              disabled={selectedPortalIds.size >= JOB_PORTALS.length}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-[#0B57D0] rounded-lg hover:bg-[#0842A0] disabled:opacity-60 whitespace-nowrap"
            >
              <Link2 className="w-3.5 h-3.5" />
              {selectedPortalIds.size >= JOB_PORTALS.length
                ? 'All 50 Portals Connected'
                : 'Connect All 50 Portals'}
            </button>
            <input
              type="search"
              value={portalSearch}
              onChange={(e) => setPortalSearch(e.target.value)}
              placeholder="Filter 50 portals..."
              className="px-3.5 py-2 text-sm border border-slate-300 rounded-lg w-56 focus:outline-none focus:border-[#0B57D0]"
            />
          </div>
        </div>

        {/* Interactive category filter bar */}
        <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
          <button
            type="button"
            onClick={() => setCategoryFilter('all')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              categoryFilter === 'all'
                ? 'bg-white text-slate-900 shadow-sm'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            All 50 Portals
          </button>
          {PORTAL_CATEGORIES.map((cat) => (
            <button
              key={cat.id}
              type="button"
              onClick={() => setCategoryFilter(cat.id)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                categoryFilter === cat.id
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {cat.shortLabel} ({cat.range})
            </button>
          ))}
        </div>

        {/* High-density clean table */}
        <div className="overflow-x-auto border border-slate-200 rounded-lg">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                <th className="py-2.5 px-3 w-12 font-mono">#</th>
                <th className="py-2.5 px-3">Portal</th>
                <th className="py-2.5 px-3">Category &amp; Best For</th>
                <th className="py-2.5 px-3 hidden lg:table-cell">Specialty</th>
                <th className="py-2.5 px-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {filteredPortals.map((portal) => {
                const isPriority = selectedPortalIds.has(portal.id);
                return (
                  <tr key={portal.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3 px-3 font-mono text-xs text-slate-400 tabular-nums">
                      {String(portal.index).padStart(2, '0')}
                    </td>
                    <td className="py-3 px-3">
                      <a
                        href={portal.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-medium text-slate-900 hover:text-[#0B57D0] inline-flex items-center gap-1"
                      >
                        {portal.name}
                        <ArrowUpRight className="w-3.5 h-3.5 text-slate-400" />
                      </a>
                    </td>
                    <td className="py-3 px-3 text-xs text-slate-600 whitespace-nowrap">
                      <span>{portal.categoryLabel}</span>
                      <span className="mx-1.5 text-slate-300" aria-hidden="true">·</span>
                      <span className="text-slate-800">{portal.bestFor}</span>
                    </td>
                    <td className="py-3 px-3 text-xs text-slate-600 hidden lg:table-cell max-w-md">
                      {portal.focus}
                    </td>
                    <td className="py-3 px-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleTogglePortal(portal.id)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded-md border transition-colors ${
                            isPriority
                              ? 'bg-blue-50 text-[#0B57D0] border-blue-200'
                              : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                          }`}
                        >
                          {isPriority && <Check className="w-3 h-3" />}
                          {isPriority ? 'Priority' : 'Include'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDiscover([portal.name])}
                          disabled={searching}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-100 transition-colors"
                        >
                          <Search className="w-3 h-3" />
                          Fetch Eligible
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
