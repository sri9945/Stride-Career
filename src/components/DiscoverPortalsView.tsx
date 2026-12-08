import { useEffect, useMemo, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  ArrowUpRight,
  Bookmark,
  Brain,
  Check,
  CheckCircle2,
  Compass,
  ExternalLink,
  FileText,
  Link2,
  Mail,
  MapPin,
  RotateCcw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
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
  resolveRecruiterEmailWithAI,
} from '../lib/aiApi';
import { ensureFreshWorkspaceToken } from '../lib/firebase';
import {
  getLearningSignals,
  getModelDiagnostics,
  recordJobFeedback,
  resetLearningModel,
  syncLearningFromApplications,
} from '../lib/learningModel';
import {
  formatRelativeSyncTime,
  loadDiscoveryMemory,
  saveDiscoveryMemory,
} from '../lib/workspaceCache';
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
import { JobDescriptionPdfModal } from './JobDescriptionPdfModal';
import type {
  ApplicationDoc,
  ConfirmDialogRequest,
  DiscoveredJob,
  GroundingSource,
  JobMatchingMeta,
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

function getDisplayHost(url?: string): string {
  if (!url) return '';
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

function buildCompactJdSnippet(job: DiscoveredJob): string {
  const raw = String(job.descriptionText || '').replace(/\s+/g, ' ').trim();
  if (raw.length >= 45) {
    return raw.length > 175 ? `${raw.slice(0, 172).trim()}...` : raw;
  }
  const skills = (job.matchedSkills?.length ? job.matchedSkills : job.requiredSkills || [])
    .slice(0, 4)
    .join(', ');
  return `${job.roleType} opportunity at ${job.company} (${job.location})${skills ? ` focusing on ${skills}` : ''}. Open JD & PDF Preview for structured responsibilities, requirements, and tailored tips.`;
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
  const [matchingMeta, setMatchingMeta] = useState<JobMatchingMeta | null>(null);

  // Adaptive Learning Model State + Cached Discovery + JD Preview Modal
  const [learningVersion, setLearningVersion] = useState(0);
  const [fetchingEmailKey, setFetchingEmailKey] = useState<string | null>(null);
  const [cachedScanAt, setCachedScanAt] = useState<number>(0);
  const [jdPreviewJob, setJdPreviewJob] = useState<DiscoveredJob | null>(null);

  // Instant One-Tap Apply state per job key
  const [applyingKey, setApplyingKey] = useState<string | null>(null);
  const [completedMeta, setCompletedMeta] = useState<
    Record<
      string,
      {
        channelLabel: string;
        applyUrl: string;
        gmailSentUrl: string;
        recipientEmail: string;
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

  // Hydrate last cached discovery snapshot on mount so returning users see matches immediately
  useEffect(() => {
    if (!uid || jobs.length > 0) return;
    const cached = loadDiscoveryMemory(uid);
    if (cached && cached.jobs.length > 0) {
      setJobs(cached.jobs);
      setSummaryNote(cached.summaryNote || '');
      setSources(cached.sources || []);
      setMatchingMeta(cached.matchingMeta ?? null);
      if (cached.query) setQuery(cached.query);
      if (cached.location) setLocation(cached.location);
      setCachedScanAt(cached.savedAt);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid]);

  // Continuously train adaptive model from existing tracked applications
  useEffect(() => {
    if (!uid || applications.length === 0) return;
    syncLearningFromApplications(uid, applications);
    setLearningVersion((v) => v + 1);
  }, [uid, applications]);

  const learningSignals = useMemo(
    () => getLearningSignals(uid),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [uid, learningVersion]
  );

  const modelDiagnostics = useMemo(
    () => getModelDiagnostics(uid),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [uid, learningVersion]
  );

  const likedKeySet = useMemo(
    () => new Set(learningSignals.likedKeys),
    [learningSignals.likedKeys]
  );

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

  const selfEmailLower = (userEmail || profile?.email || '').trim().toLowerCase();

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
        return Boolean(
          job.applyEmail &&
            job.applyEmail.includes('@') &&
            job.applyEmail.toLowerCase() !== selfEmailLower
        );
      }
      return true;
    });
  }, [jobs, eligibilityFilter, selfEmailLower]);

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

      const latestSignals = getLearningSignals(uid);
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
        learningSignals: latestSignals,
      });

      const resolvedJobs = res.jobs || [];
      setJobs(resolvedJobs);
      setSummaryNote(res.summaryNote || res.rawMarkdown || '');
      setSources(res.sources || []);
      setMatchingMeta(res.matchingMeta ?? null);
      setEligibilityFilter('all');
      const now = Date.now();
      setCachedScanAt(now);
      saveDiscoveryMemory({
        uid,
        query:
          query.trim() ||
          activeResume?.headline ||
          profile?.targetRole ||
          'Software Engineering Intern & Fresher',
        location: location.trim() || activeResume?.location || 'India / Remote',
        jobs: resolvedJobs,
        summaryNote: res.summaryNote || res.rawMarkdown || '',
        sources: res.sources || [],
        matchingMeta: res.matchingMeta ?? null,
        savedAt: now,
      });
      if (resolvedJobs.length) {
        const withEmail = resolvedJobs.filter((j) => Boolean(j.applyEmail)).length;
        onNotify(
          `Found ${resolvedJobs.length} apt roles (${withEmail} with verified recruiter email).`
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

  const handleFeedback = (job: DiscoveredJob, kind: 'like' | 'dismiss') => {
    recordJobFeedback(uid, job, kind);
    setLearningVersion((v) => v + 1);
    if (kind === 'dismiss') {
      const k = jobKey(job);
      setJobs((prev) => prev.filter((item) => jobKey(item) !== k));
      onNotify(`Dismissed "${job.roleTitle}" — matching model updated to avoid similar roles.`);
    } else {
      onNotify(`Marked "${job.roleTitle}" as a good match — similar roles will rank higher.`);
    }
  };

  const handleResetLearning = () => {
    resetLearningModel(uid);
    setLearningVersion((v) => v + 1);
    onNotify('Reset adaptive matching preferences. Run a new scan for fresh scoring.');
  };

  const handleFetchEmailForCard = async (job: DiscoveredJob): Promise<DiscoveredJob> => {
    const key = jobKey(job);
    setFetchingEmailKey(key);
    try {
      const resolved = await resolveRecruiterEmailWithAI({
        company: job.company,
        roleTitle: job.roleTitle,
        applyUrl: job.applyUrl,
        portalName: job.portalName,
        existingEmail: job.applyEmail,
      });

      if (resolved.email && resolved.email.toLowerCase() !== selfEmailLower) {
        const updatedJob: DiscoveredJob = {
          ...job,
          applyEmail: resolved.email,
          applyChannel: 'Direct Email + Portal',
          emailSource:
            resolved.confidence === 'verified_listing'
              ? 'Verified from job listing'
              : resolved.confidence === 'company_careers_page'
                ? 'Verified from company careers page'
                : 'Verified via web research',
          careersPageUrl: resolved.careersPageUrl,
          candidateEmails: resolved.candidateEmails,
        };
        setJobs((prev) => prev.map((item) => (jobKey(item) === key ? updatedJob : item)));
        onNotify(`Fetched recruiter email for ${job.company}: ${resolved.email}`);
        return updatedJob;
      }

      onNotify(
        `${job.company} has no public recruiter email — use Official Portal Apply or enter an HR email in Customize.`
      );
      return {
        ...job,
        careersPageUrl: resolved.careersPageUrl || job.applyUrl,
      };
    } finally {
      setFetchingEmailKey(null);
    }
  };

  const handleSaveJob = async (job: DiscoveredJob) => {
    const matchTag = [
      typeof job.eligibilityScore === 'number' ? `${job.eligibilityScore}% Match` : '',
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
      applyEmail:
        job.applyEmail && job.applyEmail.toLowerCase() !== selfEmailLower ? job.applyEmail : '',
      applyUrl: job.applyUrl,
      status: 'saved',
      matchReason: matchTag ? `[${matchTag}] ${job.matchReason}` : job.matchReason,
      deadlineIso: job.deadlineIso,
    });
    recordJobFeedback(uid, job, 'like');
    setLearningVersion((v) => v + 1);
    onNotify(`Saved ${job.roleTitle} at ${job.company} to your tracker.`);
  };

  const handleInstantOneTapApply = async (job: DiscoveredJob) => {
    const key = jobKey(job);
    if (applyingKey) return;

    setApplyingKey(key);
    setSearchError('');

    try {
      // Step 1: Ensure we have the REAL employer recruiter/careers email (NEVER send to selfEmail!)
      let workingJob = job;
      const existingValidRecruiter =
        workingJob.applyEmail &&
        workingJob.applyEmail.includes('@') &&
        workingJob.applyEmail.trim().toLowerCase() !== selfEmailLower;

      if (!existingValidRecruiter) {
        onNotify(`Researching official recruiter/careers email for ${job.company}...`);
        workingJob = await handleFetchEmailForCard(job);
      }

      const targetRecipient = (workingJob.applyEmail || '').trim();
      const hasVerifiedRecruiter = Boolean(
        targetRecipient &&
          targetRecipient.includes('@') &&
          targetRecipient.toLowerCase() !== selfEmailLower
      );

      // If no real recruiter email exists publicly, NEVER silently email the user's own Gmail.
      // Instead open OneTapApplyDrawer pre-populated with official portal URL + mandatory Resume PDF + manual To: field.
      if (!hasVerifiedRecruiter) {
        setApplyingKey(null);
        onOneTapApply(workingJob);
        onNotify(
          `${workingJob.company} uses an online portal form (no public recruiter email found). Review your cover letter & Resume PDF in the drawer or enter an HR email.`
        );
        return;
      }

      // Ensure Workspace token is active (silent refresh first, minimal friction)
      let activeToken = accessToken;
      if (!activeToken) {
        activeToken = await ensureFreshWorkspaceToken();
        if (!activeToken) {
          setApplyingKey(null);
          onRequireReconnect();
          onNotify(
            'Refresh Google Workspace to send your application email with your Resume PDF attached.'
          );
          return;
        }
      }

      // Step 2: Draft a resume-tailored cover letter
      const candidateName = profile?.displayName || activeResume?.fullName || 'Candidate';
      const draft = await generateCoverLetterWithAI({
        roleTitle: workingJob.roleTitle,
        company: workingJob.company,
        portalName: workingJob.portalName,
        tone: 'Warm, direct, and confident',
        resume: activeResume ?? undefined,
        candidateName,
        fastMode: true,
      });

      const emailSubject =
        draft.subject || `Application for ${workingJob.roleTitle} - ${candidateName}`;
      const resumeFooter = activeResume
        ? `\n\n---\n${activeResume.fullName || candidateName} · ${activeResume.headline || ''}\nSkills: ${(activeResume.skills || []).join(', ')}${activeResume.links ? `\nLinks: ${activeResume.links}` : ''}${activeResume.phone ? `\nPhone: ${activeResume.phone}` : ''}`
        : '';
      const emailBody = `${draft.body || ''}${resumeFooter}`.trim();

      const portalStatus = getPortalStatusUrl(workingJob.portalName, workingJob.applyUrl);
      const dueDateIso =
        workingJob.deadlineIso && /^\d{4}-\d{2}-\d{2}/.test(workingJob.deadlineIso)
          ? `${workingJob.deadlineIso.slice(0, 10)}T18:00:00`
          : new Date(Date.now() + 5 * 86400000).toISOString();

      const matchTag = [
        typeof workingJob.eligibilityScore === 'number'
          ? `${workingJob.eligibilityScore}% Match`
          : '',
        workingJob.eligibilityTier || '',
      ]
        .filter(Boolean)
        .join(' · ');

      // Mandatory auto-generated Resume PDF attachment (includes optional uploaded photo if set)
      const mandatoryResumePdf = generateResumePdf(
        buildResumePdfInputFromDocs({
          uid,
          userEmail: selfEmailLower,
          profile,
          activeResume,
        })
      );

      const finalizeApplication = async () => {
        setApplyingKey(key);
        try {
          const sendToken = activeToken || (await ensureFreshWorkspaceToken());
          if (!sendToken) {
            onRequireReconnect();
            setApplyingKey(null);
            return;
          }

          // Send directly to the verified RECRUITER email address with mandatory Resume PDF attached
          const sent = await sendGmailApplication(sendToken, {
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

          const [ev, task] = await Promise.all([
            createCalendarDeadlineEvent(sendToken, {
              title: `Follow-up / Deadline: ${workingJob.roleTitle} at ${workingJob.company}`,
              description: `Portal: ${workingJob.portalName}\nTo: ${targetRecipient}\nListing: ${workingJob.applyUrl || 'Direct'}\nGmail Sent: ${gmailSentUrl}\nAttached Resume PDF: ${mandatoryResumePdf.filename}\n${draft.followUpNote || ''}`,
              startIso: new Date(dueDateIso).toISOString(),
              reminderMinutes: 60,
            }),
            createGoogleTask(sendToken, {
              title: `Follow up: ${workingJob.roleTitle} at ${workingJob.company} (${targetRecipient})`,
              notes:
                draft.followUpNote ||
                `Gmail Sent: ${gmailSentUrl} | Attached PDF: ${mandatoryResumePdf.filename} | Portal: ${workingJob.applyUrl || portalStatus.url}`,
              dueIso: new Date(dueDateIso).toISOString(),
            }),
          ]);

          const channelLabel = `Sent via Gmail to ${targetRecipient} with Resume PDF (${mandatoryResumePdf.filename}) attached`;

          await createApplicationDoc(uid, {
            roleTitle: workingJob.roleTitle,
            company: workingJob.company,
            portalName: workingJob.portalName,
            roleType: workingJob.roleType,
            location: workingJob.location,
            stipendOrSalary: workingJob.stipendOrSalary,
            applyEmail: targetRecipient,
            applyUrl: workingJob.applyUrl,
            status: 'applied',
            coverLetterSubject: emailSubject,
            coverLetterBody: emailBody,
            matchReason: matchTag ? `[${matchTag}] ${workingJob.matchReason}` : workingJob.matchReason,
            feedbackNotes: `${channelLabel}${draft.followUpNote ? ` · Next step: ${draft.followUpNote}` : ''}`,
            deadlineIso: dueDateIso,
            gmailMessageId,
            calendarEventId: ev.id,
            taskId: task.id,
          });

          await createDeadlineDoc(uid, {
            title: `${workingJob.roleTitle} — ${workingJob.company}`,
            company: workingJob.company,
            dueAtIso: new Date(dueDateIso).toISOString(),
            reminderMinutes: 60,
            alarmEnabled: true,
            calendarEventId: ev.id,
            taskId: task.id,
          });

          recordJobFeedback(uid, workingJob, 'applied');
          setLearningVersion((v) => v + 1);

          setCompletedMeta((prev) => ({
            ...prev,
            [key]: {
              channelLabel,
              applyUrl: workingJob.applyUrl,
              gmailSentUrl,
              recipientEmail: targetRecipient,
            },
          }));

          onNotify(
            `Sent Gmail to ${targetRecipient} with ${mandatoryResumePdf.filename} attached!`
          );
        } catch (err) {
          setSearchError(
            err instanceof Error ? err.message : 'One-Tap Apply encountered an error.'
          );
        } finally {
          setApplyingKey(null);
        }
      };

      const actionDetails: string[] = [
        `Gmail To: ${targetRecipient} (${workingJob.emailSource || 'Verified recruiter address'})`,
        `Subject: "${emailSubject}"`,
        `Mandatory Resume PDF Attachment: ${mandatoryResumePdf.filename} (${mandatoryResumePdf.sizeKb} KB · ${mandatoryResumePdf.hasPhoto ? 'includes uploaded photo' : 'ATS text layout'})`,
        `Google Calendar: Mark follow-up/deadline alarm on ${dueDateIso.slice(0, 10)}`,
        `Google Tasks: Create follow-up checklist item for ${workingJob.company}`,
      ];

      setApplyingKey(null);
      onRequestConfirm({
        title: `Send Application + Resume PDF to ${targetRecipient}`,
        description: `SRII AI Friend verified ${workingJob.company}'s recruiting email (${targetRecipient}) and attached ${mandatoryResumePdf.filename}. Confirm to dispatch via Gmail, sync Calendar & Tasks, and update your Live Tracker.`,
        details: actionDetails,
        confirmLabel: `Send Gmail to ${targetRecipient}`,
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
        // Fallback to city-based lookup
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
              Research AI + Adaptive Learning Matcher · {selectedPortalIds.size || 10} priority portals active
            </p>
            <h1 className="text-2xl lg:text-3xl font-bold text-slate-900 mt-1.5 tracking-tight">
              Eligible jobs &amp; internships matched to your resume
            </h1>
            <p className="text-sm text-slate-600 mt-2 max-w-xl leading-relaxed">
              Uses career-domain filtering, semantic AI embeddings, adaptive feedback learning, and automatic recruiter email lookup so every match is apt and ready for direct Gmail delivery.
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
                    : 'Using Profile Skills (Upload a resume for deeper semantic matching)'}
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
                  placeholder="e.g. Full-Stack Intern, React Developer, Data Analyst"
                  className="mt-1 w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg focus:outline-none focus:border-[#0B57D0]"
                />
              </label>
              <label className="block">
                <span className="text-xs font-medium text-slate-600">City or Remote</span>
                <input
                  type="text"
                  value={location}
                  onChange={(e) => setLocation(e.target.value)}
                  placeholder="India / Bengaluru / Remote"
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
                {searching ? 'Researching & Ranking Matches...' : 'Research & Find Apt Jobs'}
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
                Semantic AI Matching · Adaptive Learning · Verified Recruiter Email Lookup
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
            Researching live openings, running semantic embedding + career ontology scoring, filtering mismatches, and verifying recruiter emails...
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
          {/* Adaptive AI & ML Model Intelligence Diagnostics Bar */}
          <div className="bg-white border border-slate-200 rounded-xl px-5 py-4 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-start gap-2.5 min-w-0">
                <Brain className="w-4 h-4 text-[#0B57D0] mt-0.5 shrink-0" />
                <div className="text-xs text-slate-600 space-y-0.5">
                  <p className="font-semibold text-slate-900">
                    {matchingMeta?.engine || 'Bigram TF-IDF Ontology + Adaptive ML Learner'}
                    {matchingMeta?.primaryDomain ? ` · Track: ${matchingMeta.primaryDomain}` : ''}
                    {cachedScanAt > 0 ? ` · Memory cached ${formatRelativeSyncTime(cachedScanAt)}` : ''}
                  </p>
                  <p>
                    {matchingMeta?.filteredOutCount
                      ? `${matchingMeta.filteredOutCount} irrelevant/senior/region-locked roles filtered out · `
                      : ''}
                    ML Model Confidence: <span className="font-mono font-semibold text-slate-900">{modelDiagnostics.confidencePct}%</span> (
                    {modelDiagnostics.positiveCount} positive, {modelDiagnostics.negativeCount} dismissed signals with recency decay)
                  </p>
                </div>
              </div>
              {(learningSignals.positiveCount > 0 || learningSignals.negativeCount > 0) && (
                <button
                  type="button"
                  onClick={handleResetLearning}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-slate-600 bg-slate-50 border border-slate-200 rounded-md hover:bg-slate-100 whitespace-nowrap"
                >
                  <RotateCcw className="w-3 h-3" />
                  Reset Learned Model
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-100 text-xs">
              <div>
                <p className="text-[11px] uppercase tracking-wider font-semibold text-slate-400">
                  Boosted Skills (ML)
                </p>
                <p className="text-slate-700 mt-0.5 truncate">
                  {modelDiagnostics.topSkills.length > 0
                    ? modelDiagnostics.topSkills.map((s) => `${s.skill} (+${s.weight.toFixed(1)})`).join(' · ')
                    : 'Tap 👍 or Save/Apply to train skill weights'}
                </p>
              </div>
              <div>
                <p className="text-[11px] uppercase tracking-wider font-semibold text-slate-400">
                  Preferred Tracks
                </p>
                <p className="text-slate-700 mt-0.5 truncate">
                  {modelDiagnostics.topDomains.length > 0
                    ? modelDiagnostics.topDomains.map((d) => d.id.replace('_', ' ')).join(' · ')
                    : matchingMeta?.primaryDomain || 'Adapting from resume & search'}
                </p>
              </div>
              <div>
                <p className="text-[11px] uppercase tracking-wider font-semibold text-slate-400">
                  Auto-Demoted Signals
                </p>
                <p className="text-slate-700 mt-0.5 truncate">
                  {modelDiagnostics.avoidedTokens.length > 0
                    ? modelDiagnostics.avoidedTokens.join(', ')
                    : 'None yet (tap 👎 on mismatched roles)'}
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">
                Apt Opportunities Matched to Your Resume ({filteredJobs.length})
              </h2>
              <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
                {sources.length} verified sources · {appliedKeys.size} tracked live in Applications
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                {[
                  { id: 'all' as EligibilityFilter, label: `All (${jobs.length})` },
                  { id: 'college' as EligibilityFilter, label: 'College Internships' },
                  { id: 'fresher' as EligibilityFilter, label: 'Fresher (0-1 yrs)' },
                  { id: 'direct_email' as EligibilityFilter, label: 'Verified Email Ready' },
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
                No listings in this sub-filter. Switch back to All ({jobs.length}) to see every apt opportunity.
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
                const isFetchingEmail = fetchingEmailKey === key;
                const justCompleted = completedMeta[key];
                const isLiked = likedKeySet.has(key);
                const hasVerifiedEmail = Boolean(
                  job.applyEmail &&
                    job.applyEmail.includes('@') &&
                    job.applyEmail.toLowerCase() !== selfEmailLower
                );

                return (
                  <article
                    key={`${job.company}-${job.roleTitle}-${idx}`}
                    className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-4"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-base font-semibold text-slate-900 leading-snug">
                              {job.roleTitle}
                            </h3>
                            <button
                              type="button"
                              onClick={() => setJdPreviewJob(job)}
                              className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-medium text-[#0B57D0] bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100 transition-colors whitespace-nowrap"
                              title="Open formatted Job Description & A4 PDF preview"
                            >
                              <FileText className="w-3 h-3" />
                              JD &amp; PDF Preview
                            </button>
                          </div>
                          <p className="text-sm font-medium text-slate-700 mt-0.5">
                            {job.company}
                          </p>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {typeof job.eligibilityScore === 'number' && (
                            <span className="text-xs font-mono font-semibold tabular-nums text-emerald-700">
                              {job.eligibilityScore}% Match
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => handleFeedback(job, 'like')}
                            title="Good match — train model to prioritize similar roles"
                            aria-label={`Mark ${job.roleTitle} as good match`}
                            className={`p-1.5 rounded-md border transition-colors ${
                              isLiked
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                                : 'bg-white border-slate-200 text-slate-400 hover:text-emerald-700 hover:border-emerald-200'
                            }`}
                          >
                            <ThumbsUp className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleFeedback(job, 'dismiss')}
                            title="Not relevant — hide & train model to avoid similar roles"
                            aria-label={`Dismiss ${job.roleTitle} as not relevant`}
                            className="p-1.5 rounded-md border border-slate-200 bg-white text-slate-400 hover:text-red-600 hover:border-red-200 transition-colors"
                          >
                            <ThumbsDown className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500 mt-2">
                        <span className="font-medium text-slate-800">{job.portalName}</span>
                        {job.matchDomain && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="text-slate-700 font-medium">{job.matchDomain}</span>
                          </>
                        )}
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

                      {/* Compact Formatted Job Description Summary directly below Job Title */}
                      <div className="mt-3 p-3 bg-slate-50 border border-slate-200/80 rounded-lg space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                            Formatted Job Description
                          </span>
                          <button
                            type="button"
                            onClick={() => setJdPreviewJob(job)}
                            className="text-[11px] font-medium text-[#0B57D0] hover:underline"
                          >
                            Preview Full JD PDF →
                          </button>
                        </div>
                        <p className="text-xs text-slate-700 leading-relaxed line-clamp-2">
                          {buildCompactJdSnippet(job)}
                        </p>
                      </div>

                      {/* Transparent ML Match Breakdown */}
                      {job.matchBreakdown && (
                        <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] font-mono text-slate-500">
                          <span>
                            Skills <strong className="text-slate-800">{job.matchBreakdown.skillPct}%</strong>
                          </span>
                          <span>
                            Domain <strong className="text-slate-800">{job.matchBreakdown.domainPct}%</strong>
                          </span>
                          <span>
                            TF-IDF <strong className="text-slate-800">{job.matchBreakdown.contextPct}%</strong>
                          </span>
                          {job.matchBreakdown.learningDelta !== 0 && (
                            <span className={job.matchBreakdown.learningDelta > 0 ? 'text-emerald-700' : 'text-amber-700'}>
                              ML {job.matchBreakdown.learningDelta > 0 ? '+' : ''}
                              {job.matchBreakdown.learningDelta}
                            </span>
                          )}
                        </div>
                      )}

                      {job.eligibilitySummary && (
                        <p className="text-xs font-medium text-slate-800 mt-2.5 leading-relaxed">
                          Eligibility: {job.eligibilitySummary}
                        </p>
                      )}

                      <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
                        {job.matchReason}
                      </p>

                      {(job.matchedSkills?.length || job.requiredSkills?.length) ? (
                        <p className="text-xs text-slate-500 mt-2">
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

                      {/* Explicit Recruiter To: Address Status or On-Demand Auto-Fetch */}
                      <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                        {hasVerifiedEmail ? (
                          <span className="inline-flex items-center gap-1.5 text-emerald-700 font-medium">
                            <Mail className="w-3.5 h-3.5 shrink-0" />
                            <span>
                              To: <span className="font-mono">{job.applyEmail}</span>
                              {job.emailSource ? ` (${job.emailSource})` : ''}
                            </span>
                          </span>
                        ) : (
                          <div className="flex flex-wrap items-center gap-2 text-slate-500">
                            <span>Portal listing — recruiter email not yet fetched</span>
                            <button
                              type="button"
                              onClick={() => void handleFetchEmailForCard(job)}
                              disabled={isFetchingEmail}
                              className="inline-flex items-center gap-1 text-[#0B57D0] font-medium hover:underline disabled:opacity-60"
                            >
                              <Search className="w-3 h-3" />
                              {isFetchingEmail ? 'Fetching...' : 'Fetch Recruiter Email'}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>

                    {/* ALWAYS-VISIBLE Verified Source Credibility Strip directly above One-Tap Apply */}
                    <div className="px-3 py-2 bg-blue-50/60 border border-blue-100 rounded-lg flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="inline-flex items-center gap-1.5 font-medium text-slate-700">
                        <ShieldCheck className="w-3.5 h-3.5 text-[#0B57D0] shrink-0" />
                        <span>Verified Source:</span>
                      </span>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        {job.applyUrl && (
                          <a
                            href={job.applyUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 font-semibold text-[#0B57D0] hover:underline"
                          >
                            Official Listing ({getDisplayHost(job.applyUrl) || job.portalName})
                            <ArrowUpRight className="w-3 h-3" />
                          </a>
                        )}
                        {job.sourceUri && job.sourceUri !== job.applyUrl && (
                          <a
                            href={job.sourceUri}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-slate-600 hover:text-[#0B57D0] hover:underline"
                          >
                            {job.portalName} Feed
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                        {job.careersPageUrl &&
                          job.careersPageUrl !== job.applyUrl &&
                          job.careersPageUrl !== job.sourceUri && (
                            <a
                              href={job.careersPageUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-slate-600 hover:text-[#0B57D0] hover:underline"
                            >
                              Company Careers
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                      </div>
                    </div>

                    {/* Completion status bar right after One-Tap Apply */}
                    {(isApplied || justCompleted) && (
                      <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-900 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="inline-flex items-center gap-1.5 font-semibold">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-700" />
                            {trackedApp?.gmailMessageId || justCompleted?.gmailSentUrl
                              ? 'Sent to Recruiter via Gmail & Tracked Live'
                              : 'Logged in Live Tracker'}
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
                              ? `Sent to ${trackedApp.applyEmail || 'recruiter'} — verified in Gmail Sent`
                              : `Tracked on ${job.portalName}`)}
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
                          title="Customize cover letter, fetch/edit recruiter email, or download Resume PDF"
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
                            disabled={Boolean(applyingKey) || isFetchingEmail}
                            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-[#0B57D0] rounded-lg hover:bg-[#0842A0] transition-colors disabled:opacity-60 whitespace-nowrap"
                          >
                            <Zap className="w-3.5 h-3.5" />
                            {isApplying
                              ? 'Fetching Email & Preparing...'
                              : hasVerifiedEmail
                                ? 'One-Tap Email Apply'
                                : 'Fetch Email & Apply'}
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

      {/* Nearby Hiring Hubs & Tech Parks */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">
              Nearby Hiring Hubs, Tech Parks &amp; Walk-In Centers
            </h2>
            <p className="text-sm text-slate-600 mt-0.5">
              Pinpoints real employer campuses, startup incubators, and commute corridors near your target city.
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

      {/* Complete 50-Portal Directory */}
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

      {/* Formatted Job Description & Live A4 PDF Preview Modal */}
      <JobDescriptionPdfModal
        open={Boolean(jdPreviewJob)}
        job={jdPreviewJob}
        activeResume={activeResume}
        onClose={() => setJdPreviewJob(null)}
        onOneTapApply={(targetJob) => void handleInstantOneTapApply(targetJob)}
      />
    </div>
  );
}
