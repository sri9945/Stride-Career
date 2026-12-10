import { useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  BellRing,
  BookOpen,
  Briefcase,
  CalendarClock,
  Compass,
  FileText,
  LayoutDashboard,
  Link2,
  LogOut,
  Menu,
  MessageCircle,
  Mic,
  RefreshCw,
  Send,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import {
  initAuthListener,
  reconnectGoogleWorkspace,
  refreshWorkspaceMemoryOnly,
  signInWithGoogleWorkspace,
  signOutUser,
} from './lib/firebase';
import {
  fetchCareerGmailUpdates,
  fetchSentApplicationEmails,
  listGoogleTasks,
  listUpcomingCalendarEvents,
} from './lib/workspace';
import {
  formatRelativeSyncTime,
  loadWorkspaceMemory,
  updateWorkspaceMemory,
} from './lib/workspaceCache';
import {
  ensureUserProfile,
  subscribeApplications,
  subscribeDeadlines,
  subscribeNotes,
  subscribeResumes,
  subscribeUserProfile,
  updateUserProfile,
} from './lib/store';
import { JOB_PORTALS, PORTAL_CATEGORIES } from './data/portals';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ConfirmModal } from './components/ConfirmModal';
import { ConversationalTermsModal } from './components/ConversationalTermsModal';
import { GoogleSignInButton } from './components/GoogleSignInButton';
import { OneTapApplyDrawer } from './components/OneTapApplyDrawer';
import { DiscoverPortalsView } from './components/DiscoverPortalsView';
import { ResumeStudioView } from './components/ResumeStudioView';
import { ApplicationsTrackerView } from './components/ApplicationsTrackerView';
import { InterviewCoachView } from './components/InterviewCoachView';
import { CoursesGrowthView } from './components/CoursesGrowthView';
import { WorkspaceHubView } from './components/WorkspaceHubView';
import { MayaCoachChatView } from './components/MayaCoachChatView';
import { StrideLogo } from './components/StrideLogo';
import type {
  ApplicationDoc,
  CareerNote,
  ConfirmDialogRequest,
  DeadlineItem,
  DiscoveredJob,
  ExperienceLevel,
  ResumeDoc,
  UserProfile,
} from './types';

type NavSection =
  | 'overview'
  | 'discover'
  | 'resume'
  | 'applications'
  | 'interview'
  | 'courses'
  | 'workspace'
  | 'maya';

const NAV_ITEMS: Array<{ id: NavSection; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'discover', label: '50-Portal Discovery', icon: Compass },
  { id: 'resume', label: 'Resume Studio', icon: FileText },
  { id: 'applications', label: 'Applications', icon: Briefcase },
  { id: 'interview', label: 'Interview & Voice', icon: Mic },
  { id: 'courses', label: 'Courses & Skills', icon: BookOpen },
  { id: 'workspace', label: 'Deadlines & Notes', icon: CalendarClock },
  { id: 'maya', label: 'SRII AI Friend', icon: MessageCircle },
];

function playSoftAlarmChime() {
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(587.33, ctx.currentTime);
    osc.frequency.setValueAtTime(880, ctx.currentTime + 0.16);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.5);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.5);
  } catch {
    // Ignore autoplay restriction if user hasn't interacted yet
  }
}

function StrideAppInner() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [needsWorkspaceReconnect, setNeedsWorkspaceReconnect] = useState(false);
  const [signingIn, setSigningIn] = useState(false);
  const [syncingMemory, setSyncingMemory] = useState(false);
  const [lastMemorySyncAt, setLastMemorySyncAt] = useState(0);
  const [authError, setAuthError] = useState('');

  // Firestore real-time state
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [resumes, setResumes] = useState<ResumeDoc[]>([]);
  const [selectedResumeId, setSelectedResumeId] = useState<string | null>(null);
  const [applications, setApplications] = useState<ApplicationDoc[]>([]);
  const [notes, setNotes] = useState<CareerNote[]>([]);
  const [deadlines, setDeadlines] = useState<DeadlineItem[]>([]);

  // Navigation & overlays
  const [activeNav, setActiveNav] = useState<NavSection>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [applyDrawerOpen, setApplyDrawerOpen] = useState(false);
  const [applyJob, setApplyJob] = useState<DiscoveredJob | null>(null);
  const [editingApp, setEditingApp] = useState<ApplicationDoc | null>(null);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmDialogRequest | null>(null);
  const [termsOpen, setTermsOpen] = useState(false);
  const [chatClearTrigger, setChatClearTrigger] = useState(0);
  const [autoScanToken, setAutoScanToken] = useState(0);
  const [toast, setToast] = useState<string | null>(null);
  const [activeAlarm, setActiveAlarm] = useState<DeadlineItem | null>(null);
  const firedAlarmsRef = useRef<Set<string>>(new Set());

  // Overview quick profile editor state
  const [editRole, setEditRole] = useState('');
  const [editCity, setEditCity] = useState('');
  const [editLevel, setEditLevel] = useState<ExperienceLevel>('Student / Intern');
  const [editSkills, setEditSkills] = useState('');
  const [heroImgErr, setHeroImgErr] = useState(false);
  const [coachImgErr, setCoachImgErr] = useState(false);

  const notify = (message: string) => {
    setToast(message);
    window.setTimeout(() => {
      setToast((curr) => (curr === message ? null : curr));
    }, 4500);
  };

  useEffect(() => {
    const fallbackTimer = window.setTimeout(() => {
      setAuthReady(true);
    }, 3000);
    const unsub = initAuthListener(({ user: u, accessToken: tok, needsWorkspaceReconnect: needs }) => {
      window.clearTimeout(fallbackTimer);
      setUser(u);
      setAccessToken(tok);
      setNeedsWorkspaceReconnect(needs);
      setAuthReady(true);
    });
    return () => {
      window.clearTimeout(fallbackTimer);
      unsub();
    };
  }, []);

  useEffect(() => {
    if (!user) {
      setProfile(null);
      setResumes([]);
      setApplications([]);
      setNotes([]);
      setDeadlines([]);
      setLastMemorySyncAt(0);
      return;
    }

    const mem = loadWorkspaceMemory(user.uid);
    setLastMemorySyncAt(mem.lastSyncedAt);

    let unsubProfile: (() => void) | undefined;
    let unsubResumes: (() => void) | undefined;
    let unsubApps: (() => void) | undefined;
    let unsubNotes: (() => void) | undefined;
    let unsubDeadlines: (() => void) | undefined;
    let cancelled = false;

    void ensureUserProfile({
      uid: user.uid,
      displayName: user.displayName || 'Career Explorer',
      email: user.email || '',
    }).then(() => {
      if (cancelled) return;
      unsubProfile = subscribeUserProfile(user.uid, (p) => {
        setProfile(p);
        if (p) {
          setEditRole(p.targetRole || '');
          setEditCity(p.preferredCity || '');
          setEditLevel(p.experienceLevel || 'Student / Intern');
          setEditSkills((p.skills || []).join(', '));
        }
      });
      unsubResumes = subscribeResumes(user.uid, setResumes);
      unsubApps = subscribeApplications(user.uid, setApplications);
      unsubNotes = subscribeNotes(user.uid, setNotes);
      unsubDeadlines = subscribeDeadlines(user.uid, setDeadlines);
    });

    return () => {
      cancelled = true;
      unsubProfile?.();
      unsubResumes?.();
      unsubApps?.();
      unsubNotes?.();
      unsubDeadlines?.();
    };
  }, [user]);

  // Active in-app deadline alarm watcher (checks every 30s)
  useEffect(() => {
    if (!user || deadlines.length === 0) return;
    const checkAlarms = () => {
      const now = Date.now();
      for (const dl of deadlines) {
        if (dl.completed || !dl.alarmEnabled || firedAlarmsRef.current.has(dl.id)) continue;
        const dueMs = new Date(dl.dueAtIso).getTime();
        if (Number.isNaN(dueMs)) continue;
        const leadMs = (dl.reminderMinutes ?? 60) * 60 * 1000;
        if (now >= dueMs - leadMs && now <= dueMs + 30 * 60 * 1000) {
          firedAlarmsRef.current.add(dl.id);
          setActiveAlarm(dl);
          playSoftAlarmChime();
          break;
        }
      }
    };
    checkAlarms();
    const timer = window.setInterval(checkAlarms, 30000);
    return () => window.clearInterval(timer);
  }, [user, deadlines]);

  const activeResume = useMemo(
    () => resumes.find((r) => r.id === selectedResumeId) ?? resumes[0] ?? null,
    [resumes, selectedResumeId]
  );

  const handleGoogleSignIn = async () => {
    setSigningIn(true);
    setAuthError('');
    try {
      const res = await signInWithGoogleWorkspace(false);
      setUser(res.user);
      setAccessToken(res.accessToken || null);
      setNeedsWorkspaceReconnect(!res.accessToken);
      notify('Signed in with Google Workspace & Firestore cloud sync.');
    } catch (err) {
      const raw = err instanceof Error ? err.message : 'Google sign-in was cancelled or blocked.';
      if (raw.includes('unauthorized-domain')) {
        setAuthError(
          `Add "${window.location.hostname}" to Firebase Console > Authentication > Settings > Authorized domains to enable Google Sign-In on this GitHub Pages URL.`
        );
      } else {
        setAuthError(raw);
      }
    } finally {
      setSigningIn(false);
    }
  };

  /**
   * Cache-based memory updation (STRICTLY ZERO RELOGIN POPUP):
   * Uses in-memory token, sibling-tab BroadcastChannel token, or silent GIS renewal
   * to pull fresh Gmail/Calendar/Tasks into the local Workspace memory cache.
   * If no live token is active yet, preserves and updates local cache without popping up Google login.
   */
  const handleSyncWorkspaceMemory = async (): Promise<void> => {
    if (!user) return;
    setSyncingMemory(true);
    setAuthError('');
    try {
      const memResult = await refreshWorkspaceMemoryOnly();
      const activeToken = memResult.token;
      if (activeToken) {
        setAccessToken(activeToken);
        setNeedsWorkspaceReconnect(false);
        const [events, tasks, sent, updates] = await Promise.all([
          listUpcomingCalendarEvents(activeToken).catch(() => null),
          listGoogleTasks(activeToken).catch(() => null),
          fetchSentApplicationEmails(activeToken).catch(() => null),
          fetchCareerGmailUpdates(activeToken).catch(() => null),
        ]);
        const now = Date.now();
        const patch: Parameters<typeof updateWorkspaceMemory>[1] = { lastSyncedAt: now };
        if (events) {
          patch.calendarEvents = events;
          patch.lastCalendarSyncAt = now;
        }
        if (tasks) {
          patch.googleTasks = tasks;
          patch.lastCalendarSyncAt = now;
        }
        if (sent) {
          patch.sentEmails = sent;
          patch.lastGmailSyncAt = now;
        }
        if (updates) {
          patch.careerUpdates = updates;
          patch.lastGmailSyncAt = now;
        }
        const saved = updateWorkspaceMemory(user.uid, patch);
        setLastMemorySyncAt(saved.lastSyncedAt);
        notify(
          `Workspace memory updated silently (${saved.calendarEvents.length} events, ${saved.googleTasks.length} tasks, ${saved.sentEmails.length} sent emails).`
        );
      } else {
        const cached = loadWorkspaceMemory(user.uid);
        const saved = updateWorkspaceMemory(user.uid, {
          lastSyncedAt: cached.lastSyncedAt || Date.now(),
        });
        setLastMemorySyncAt(saved.lastSyncedAt);
        notify(
          `Loaded Workspace from local memory cache (${saved.calendarEvents.length} events, ${saved.googleTasks.length} tasks, ${saved.sentEmails.length} sent emails) — no relogin required.`
        );
      }
    } catch {
      notify('Workspace memory cache is active locally — no relogin needed.');
    } finally {
      setSyncingMemory(false);
    }
  };

  const handleReconnectWorkspace = async (): Promise<string | null> => {
    setSigningIn(true);
    setAuthError('');
    try {
      const res = await reconnectGoogleWorkspace(false);
      setUser(res.user);
      const token = res.accessToken || null;
      setAccessToken(token);
      setNeedsWorkspaceReconnect(!token);
      notify(
        token
          ? 'Google Workspace live session active (Gmail, Calendar, Tasks, Forms & Meet).'
          : 'Google account verified, but Workspace permission was not granted.'
      );
      return token;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Google Workspace authorization was cancelled.';
      setAuthError(msg);
      notify(msg);
      return null;
    } finally {
      setSigningIn(false);
    }
  };

  const handleConnectAllPortals = async () => {
    if (!user) return;
    const allPortalIds = JOB_PORTALS.map((p) => p.id);
    await updateUserProfile(user.uid, { preferredPortals: allPortalIds });
    notify('Connected all 50 job & internship portals in your priority profile.');
  };

  const handleConnectAllApps = async () => {
    await handleConnectAllPortals();
    if (!accessToken) {
      await handleReconnectWorkspace();
    }
  };

  const handleSignOut = async () => {
    await signOutUser();
    setActiveNav('overview');
  };

  const openOneTapApply = (job: DiscoveredJob | null) => {
    setApplyJob(job);
    setApplyDrawerOpen(true);
  };

  const handleTriggerEligibleJobsScan = () => {
    setActiveNav('discover');
    setAutoScanToken((n) => n + 1);
  };

  // --- Public, Login-Free Homepage (renders immediately without an auth gate) ---
  if (!user) {
    return (
      <div className="min-h-screen bg-[#F7F8FA] text-slate-900">
        {/* Strict 3-Zone Top Bar Contract */}
        <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-slate-200">
          <div className="max-w-7xl mx-auto px-6 h-16 flex items-center justify-between gap-6">
            <a href="#top" className="inline-flex items-center whitespace-nowrap shrink-0">
              <StrideLogo size="md" />
            </a>
            <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
              <a href="#purpose" className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0">
                Purpose
              </a>
              <a href="#portals" className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0">
                50 Portals
              </a>
              <a href="#google-apis" className="hover:text-slate-900 transition-colors whitespace-nowrap shrink-0">
                Google APIs &amp; Safety
              </a>
              <a href="./privacy-policy/" className="hover:text-[#0B57D0] transition-colors whitespace-nowrap shrink-0">
                Privacy Policy
              </a>
              <a href="./terms/" className="hover:text-[#0B57D0] transition-colors whitespace-nowrap shrink-0">
                Terms
              </a>
            </nav>
            <div className="shrink-0">
              <button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={signingIn || !authReady}
                className="px-4 py-2 text-xs font-medium text-white bg-[#0B57D0] rounded-lg hover:bg-[#0842A0] disabled:opacity-60 transition-colors whitespace-nowrap shrink-0"
              >
                {signingIn ? 'Connecting...' : 'Sign in with Google'}
              </button>
            </div>
          </div>
        </header>

        <main id="top" className="max-w-7xl mx-auto px-6 py-12 lg:py-16 space-y-16">
          {/* Split Hero (items-stretch) */}
          <section id="purpose" className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
            <div className="lg:col-span-6 flex flex-col justify-center space-y-6">
              <p className="text-xs font-medium text-slate-500">
                Stride Career · Open Career Guide · 50 Job &amp; Internship Portals · Optional Google Workspace Sync
              </p>
              <h1 className="text-4xl lg:text-5xl font-bold tracking-tight text-slate-900 leading-[1.1]">
                Stride Career — AI Career Companion for Resumes, Internships &amp; Jobs
              </h1>
              <p className="text-base text-slate-600 leading-relaxed max-w-xl">
                <strong>Stride Career</strong> is a career preparation and job-application productivity platform built for college students, fresh graduates, and early-career professionals. Its purpose is to help job seekers author ATS-ready PDF resumes, discover live roles across 50 public hiring portals with verified source links and formatted Job Description PDFs, practice structured mock interviews, and optionally manage applications with Google Workspace.
              </p>

              {authError && (
                <div className="p-3.5 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg max-w-md">
                  {authError}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-4 pt-1">
                <a
                  href="#workflow"
                  className="px-5 py-2.5 text-sm font-semibold text-white bg-[#0B57D0] rounded-lg hover:bg-[#0842A0] transition-colors whitespace-nowrap"
                >
                  Explore Stride Career
                </a>
                <GoogleSignInButton
                  onClick={handleGoogleSignIn}
                  disabled={signingIn || !authReady}
                  label={signingIn ? 'Signing in...' : 'Sign in with Google'}
                />
              </div>
              <p className="text-xs text-slate-500 leading-relaxed">
                No login is required to browse our product overview, 50 supported hiring portals, Google API data disclosures,{' '}
                <a href="./privacy-policy/" className="text-[#0B57D0] font-medium hover:underline">
                  Privacy Policy
                </a>
                , or{' '}
                <a href="./terms/" className="text-[#0B57D0] font-medium hover:underline">
                  Terms of Service
                </a>
                . Signing in with Google is optional and used only to save your personal workspace and run user-confirmed Workspace actions.
              </p>
            </div>

            <div className="lg:col-span-6 rounded-xl overflow-hidden border border-slate-200 bg-slate-100 min-h-[320px]">
              {!heroImgErr ? (
                <img
                  src="./src/assets/images/hero_career_studio_1795435911821.jpg"
                  alt="Stride Career workspace desk for resume building and job applications"
                  referrerPolicy="no-referrer"
                  onError={() => setHeroImgErr(true)}
                  className="w-full h-full object-cover"
                />
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center p-8 text-center text-slate-600 space-y-2">
                  <StrideLogo size="lg" />
                  <p className="text-sm max-w-sm">
                    ATS Resume PDF Studio · 50-Portal Discovery · Structured Interview Coaching
                  </p>
                </div>
              )}
            </div>
          </section>

          {/* 4-Column Full-Width Capability Strip below Hero Split */}
          <section id="workflow" className="space-y-5 pt-6 border-t border-slate-200">
            <div>
              <h2 className="text-2xl font-bold text-slate-900">
                What Stride Career Does — End-to-End Job &amp; Internship Workflow
              </h2>
              <p className="text-sm text-slate-600 mt-1">
                Designed exclusively for lawful career preparation, resume authoring, and personal application management.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5">
              <div className="bg-white border border-slate-200 rounded-xl p-5">
                <p className="text-xs font-mono text-slate-400">01</p>
                <h3 className="text-base font-semibold text-slate-900 mt-2">ATS Resume Studio &amp; PDF Builder</h3>
                <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
                  Upload an existing resume or build one from scratch, run ATS readiness scoring, and generate a clean A4 Resume PDF locally in your browser.
                </p>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl p-5">
                <p className="text-xs font-mono text-slate-400">02</p>
                <h3 className="text-base font-semibold text-slate-900 mt-2">50-Portal Discovery &amp; JD PDFs</h3>
                <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
                  Discover live internships and fresher openings across 50 public portals with verified source links, skill-match breakdowns, and formatted Job Description PDF previews.
                </p>
              </div>
              <div id="coaching" className="bg-white border border-slate-200 rounded-xl p-5">
                <p className="text-xs font-mono text-slate-400">03</p>
                <h3 className="text-base font-semibold text-slate-900 mt-2">User-Confirmed Gmail &amp; Calendar</h3>
                <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
                  Review your cover letter, recipient email, and mandatory Resume PDF before confirming dispatch via Gmail, and optionally add deadlines to Google Calendar and Google Tasks.
                </p>
              </div>
              <div id="workspace" className="bg-white border border-slate-200 rounded-xl p-5">
                <p className="text-xs font-mono text-slate-400">04</p>
                <h3 className="text-base font-semibold text-slate-900 mt-2">Interview Coach &amp; Skill Roadmaps</h3>
                <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
                  Practice role-specific technical, system design, and STAR behavioral interviews with 4-dimension rubric scoring, exportable PDF prep reports, and curated free courses.
                </p>
              </div>
            </div>
          </section>

          {/* Transparent Google Workspace APIs, Limited Use & Responsible AI Safety Section */}
          <section id="google-apis" className="bg-white border border-slate-200 rounded-xl p-6 lg:p-8 space-y-6">
            <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-100 pb-4">
              <div>
                <h2 className="text-2xl font-bold text-slate-900">
                  How Stride Career Uses Google APIs &amp; Protects Your Data
                </h2>
                <p className="text-sm text-slate-600 mt-1">
                  Transparent, minimal-scope Google Workspace integration with full adherence to the Google API Services User Data Policy and Google APIs Terms of Service.
                </p>
              </div>
              <div className="flex items-center gap-4 text-xs font-semibold">
                <a href="./privacy-policy/" className="text-[#0B57D0] hover:underline whitespace-nowrap">
                  Full Privacy Policy
                </a>
                <a href="./terms/" className="text-[#0B57D0] hover:underline whitespace-nowrap">
                  Terms of Service
                </a>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 text-sm">
              <div className="border border-slate-200 rounded-xl p-4 space-y-1.5 bg-slate-50/50">
                <h3 className="font-semibold text-slate-900">Gmail (Send &amp; Read-Only)</h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Used strictly to send your job application email with your Resume PDF after you review and confirm it, and to scan recruiter replies or sent application receipts when you click refresh.
                </p>
              </div>
              <div className="border border-slate-200 rounded-xl p-4 space-y-1.5 bg-slate-50/50">
                <h3 className="font-semibold text-slate-900">Google Calendar &amp; Tasks</h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Used strictly to schedule application deadlines and interview reminders on your Google Calendar and create personal follow-up checklists in Google Tasks at your request.
                </p>
              </div>
              <div className="border border-slate-200 rounded-xl p-4 space-y-1.5 bg-slate-50/50">
                <h3 className="font-semibold text-slate-900">Google Forms &amp; Meet</h3>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Used optionally to export your mock interview practice set into a self-assessment Google Form or generate a Google Meet link for a scheduled practice session.
                </p>
              </div>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-2">
              <div className="rounded-xl border border-blue-200 bg-blue-50/50 p-4 space-y-1.5">
                <h3 className="text-sm font-semibold text-slate-900">
                  Google API Limited Use &amp; Zero Model Training
                </h3>
                <p className="text-xs text-slate-700 leading-relaxed">
                  Stride Career&apos;s use and transfer of information received from Google APIs adheres strictly to the{' '}
                  <a
                    href="https://developers.google.com/terms/api-services-user-data-policy"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[#0B57D0] font-medium hover:underline"
                  >
                    Google API Services User Data Policy
                  </a>
                  , including Limited Use requirements. OAuth tokens remain strictly in browser memory, user data is never sold or shared for ads, and Google Workspace data is never used to develop, improve, or train generalized AI or ML models.
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-1.5">
                <h3 className="text-sm font-semibold text-slate-900">
                  Google APIs Terms of Service &amp; Responsible AI Safety
                </h3>
                <p className="text-xs text-slate-700 leading-relaxed">
                  Stride Career is exclusively a legitimate career, resume, job-discovery, and interview preparation platform compliant with the{' '}
                  <a
                    href="https://developers.google.com/terms"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[#0B57D0] font-medium hover:underline"
                  >
                    Google APIs Terms of Service
                  </a>
                  . It does not generate or edit intimate imagery, strictly prohibits AI-generated non-consensual intimate imagery (NCII), deepfakes, harassment, or spam, and allows instant access revocation at{' '}
                  <a
                    href="https://myaccount.google.com/permissions"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-[#0B57D0] font-medium hover:underline"
                  >
                    myaccount.google.com/permissions
                  </a>
                  .
                </p>
              </div>
            </div>
          </section>

          {/* 50-Portal Ecosystem Preview */}
          <section id="portals" className="bg-white border border-slate-200 rounded-xl p-6 lg:p-8 space-y-6">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <h2 className="text-2xl font-bold text-slate-900">
                  All 50 Job &amp; Internship Portals Supported by Stride Career
                </h2>
                <p className="text-sm text-slate-600 mt-1">
                  Organized across 6 hiring ecosystems — from Indian MNCs and campus drives to YC startups, government PSUs, and 100% remote global boards.
                </p>
              </div>
              <span className="text-xs font-mono text-slate-500 tabular-nums">
                50 Platforms · 6 Categories
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
              {PORTAL_CATEGORIES.map((cat) => {
                const items = JOB_PORTALS.filter((p) => p.category === cat.id);
                return (
                  <div key={cat.id} className="border border-slate-200 rounded-xl p-5 space-y-2.5">
                    <p className="text-xs font-mono text-slate-500 tabular-nums">Portals {cat.range}</p>
                    <h3 className="text-base font-semibold text-slate-900">{cat.shortLabel}</h3>
                    <p className="text-xs text-slate-600 leading-relaxed">{cat.description}</p>
                    <p className="text-xs text-slate-800 pt-2 border-t border-slate-100 leading-relaxed">
                      {items.map((p) => p.name).join(' · ')}
                    </p>
                  </div>
                );
              })}
            </div>
          </section>
        </main>

        <footer className="border-t border-slate-200 bg-white mt-12">
          <div className="max-w-7xl mx-auto px-6 py-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs text-slate-500">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <StrideLogo size="sm" />
              <span aria-hidden="true">·</span>
              <span>AI Career Companion &amp; 50-Portal Job Platform</span>
              <span aria-hidden="true">·</span>
              <a href="mailto:sriarun9945@gmail.com" className="text-slate-600 hover:text-[#0B57D0]">
                sriarun9945@gmail.com
              </a>
            </div>
            <div className="flex flex-wrap items-center gap-5 shrink-0">
              <a
                href="./privacy-policy/"
                className="font-medium text-slate-600 hover:text-[#0B57D0] transition-colors whitespace-nowrap"
              >
                Privacy Policy
              </a>
              <a
                href="./terms/"
                className="font-medium text-slate-600 hover:text-[#0B57D0] transition-colors whitespace-nowrap"
              >
                Terms of Service
              </a>
            </div>
          </div>
        </footer>
      </div>
    );
  }

  // --- Authenticated Workspace Dashboard ---
  const activeNavMeta = NAV_ITEMS.find((n) => n.id === activeNav) ?? NAV_ITEMS[0];
  const openDeadlines = deadlines.filter((d) => !d.completed);
  const interviewingCount = applications.filter((a) => a.status === 'interviewing' || a.status === 'assessment').length;

  const handleSaveProfileQuick = async () => {
    await updateUserProfile(user.uid, {
      targetRole: editRole,
      preferredCity: editCity,
      experienceLevel: editLevel,
      skills: editSkills
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean),
    });
    notify('Saved your career goals and skills.');
  };

  return (
    <div className="min-h-screen bg-[#F7F8FA] text-slate-900 flex">
      {/* Desktop Sidebar (256px) */}
      <aside className="hidden lg:flex lg:flex-col w-64 shrink-0 bg-white border-r border-slate-200 sticky top-0 h-screen">
        <div className="h-16 px-6 flex items-center border-b border-slate-200">
          <StrideLogo size="md" />
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeNav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveNav(item.id)}
                className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-50 text-[#0B57D0]'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 space-y-2.5">
          <button
            type="button"
            onClick={() => void handleSyncWorkspaceMemory()}
            disabled={syncingMemory}
            title="Silently updates Workspace memory cache without opening a relogin popup"
            className={`w-full inline-flex items-center gap-2 px-3 py-2 text-xs font-medium rounded-lg border text-left transition-colors ${
              accessToken
                ? 'text-emerald-800 bg-emerald-50/70 border-emerald-200 hover:bg-emerald-100/70'
                : 'text-slate-700 bg-slate-50 border-slate-200 hover:bg-slate-100'
            }`}
          >
            <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${syncingMemory ? 'animate-spin' : ''}`} />
            <span className="truncate">
              {syncingMemory
                ? 'Updating Memory...'
                : accessToken
                  ? `Workspace Synced · ${formatRelativeSyncTime(lastMemorySyncAt)}`
                  : lastMemorySyncAt
                    ? `Memory Cached · ${formatRelativeSyncTime(lastMemorySyncAt)}`
                    : 'Update Workspace Memory'}
            </span>
          </button>

          <button
            type="button"
            onClick={() => setTermsOpen(true)}
            className="w-full inline-flex items-center gap-2 px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-50 rounded-lg text-left transition-colors"
          >
            <ShieldCheck className="w-3.5 h-3.5 shrink-0 text-[#0B57D0]" />
            <span className="truncate">Conversational Terms</span>
          </button>

          <div className="px-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500">
            <a href="./privacy-policy/" className="hover:text-[#0B57D0] transition-colors whitespace-nowrap">
              Privacy Policy
            </a>
            <span aria-hidden="true">·</span>
            <a href="./terms/" className="hover:text-[#0B57D0] transition-colors whitespace-nowrap">
              Terms &amp; Conditions
            </a>
          </div>

          <div className="flex items-center justify-between gap-2 pt-1">
            <div className="min-w-0">
              <p className="text-xs font-semibold text-slate-900 truncate">
                {profile?.displayName || user.displayName || 'Account'}
              </p>
              <p className="text-xs text-slate-500 truncate">{user.email}</p>
            </div>
            <button
              type="button"
              onClick={handleSignOut}
              title="Sign out"
              aria-label="Sign out"
              className="p-2 text-slate-500 hover:text-slate-900 rounded-md"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-64 bg-white h-full border-r border-slate-200 flex flex-col">
            <div className="h-16 px-5 flex items-center justify-between border-b border-slate-200">
              <StrideLogo size="md" />
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation"
                className="p-1.5 text-slate-500"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveNav(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg ${
                      activeNav === item.id
                        ? 'bg-blue-50 text-[#0B57D0]'
                        : 'text-slate-600 hover:bg-slate-100'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>
          <div className="flex-1 bg-slate-900/40" onClick={() => setMobileMenuOpen(false)} />
        </div>
      )}

      {/* Main Content Shell */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Contextual SaaS Top Header */}
        <header className="sticky top-0 z-20 h-16 bg-white border-b border-slate-200 px-4 lg:px-8 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open menu"
              className="lg:hidden p-2 text-slate-600 hover:text-slate-900 rounded-md"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="text-sm text-slate-500 truncate">
              <span className="hidden sm:inline">Stride</span>
              <span className="hidden sm:inline mx-2 text-slate-300">/</span>
              <span className="font-semibold text-slate-900">{activeNavMeta.label}</span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              onClick={() => void handleSyncWorkspaceMemory()}
              disabled={syncingMemory}
              title="Silently updates Workspace memory cache without forcing a Google relogin popup"
              className={`hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border whitespace-nowrap ${
                accessToken
                  ? 'text-emerald-800 bg-emerald-50 border-emerald-200 hover:bg-emerald-100'
                  : 'text-slate-700 bg-white border-slate-300 hover:bg-slate-50'
              }`}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingMemory ? 'animate-spin' : ''}`} />
              {syncingMemory
                ? 'Updating Memory...'
                : accessToken
                  ? 'Update Workspace Memory'
                  : needsWorkspaceReconnect
                    ? 'Memory Cached · Update'
                    : 'Update Workspace Memory'}
            </button>
            <button
              type="button"
              onClick={() => openOneTapApply(null)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0B57D0] rounded-lg hover:bg-[#0842A0] transition-colors whitespace-nowrap shrink-0"
            >
              <Send className="w-3.5 h-3.5" />
              One-Tap Apply
            </button>
          </div>
        </header>

        {/* Active Deadline Alarm Banner */}
        {activeAlarm && (
          <div className="bg-amber-50 border-b border-amber-200 px-4 lg:px-8 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-sm text-amber-950">
              <BellRing className="w-4 h-4 text-amber-700 shrink-0" />
              <span>
                <strong>Deadline Alarm:</strong> {activeAlarm.title}
                {activeAlarm.company ? ` (${activeAlarm.company})` : ''} — due{' '}
                <span className="font-mono tabular-nums">
                  {new Date(activeAlarm.dueAtIso).toLocaleString()}
                </span>
              </span>
            </div>
            <button
              type="button"
              onClick={() => setActiveAlarm(null)}
              className="px-3 py-1 text-xs font-medium text-amber-900 bg-white border border-amber-300 rounded-md hover:bg-amber-100"
            >
              Dismiss Alarm
            </button>
          </div>
        )}

        {/* Toast Notification */}
        {toast && (
          <div className="fixed bottom-5 right-5 z-50 max-w-sm bg-slate-900 text-white text-xs font-medium px-4 py-3 rounded-lg shadow-lg">
            {toast}
          </div>
        )}

        {/* Main Viewport */}
        <main className="flex-1 max-w-7xl w-full mx-auto px-4 lg:px-8 py-6 lg:py-8">
          {activeNav === 'overview' && (
            <div className="space-y-8">
              {/* Friendly AI Companion Greeting */}
              <section className="bg-white border border-slate-200 rounded-xl p-6 flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
                <div className="flex items-center gap-4">
                  <div className="w-14 h-14 rounded-full overflow-hidden border border-slate-200 bg-slate-100 shrink-0">
                    {!coachImgErr ? (
                      <img
                        src="./src/assets/images/coach_avatar_maya_1795435879455.jpg"
                        alt="SRII AI Friend"
                        referrerPolicy="no-referrer"
                        onError={() => setCoachImgErr(true)}
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-sm font-semibold text-slate-600">
                        SRII
                      </div>
                    )}
                  </div>
                  <div>
                    <h1 className="text-xl font-bold text-slate-900">
                      Welcome back, {profile?.displayName?.split(' ')[0] || 'there'}
                    </h1>
                    <p className="text-sm text-slate-600 mt-0.5">
                      SRII AI Friend is ready to score your existing resume, discover fresh roles for <strong>{profile?.targetRole || 'your target role'}</strong>, or run a live voice mock interview.
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={handleTriggerEligibleJobsScan}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0B57D0] rounded-lg hover:bg-[#0842A0] whitespace-nowrap"
                  >
                    <Compass className="w-3.5 h-3.5" />
                    Find Eligible Jobs &amp; One-Tap Apply
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveNav('resume')}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg whitespace-nowrap"
                  >
                    <Upload className="w-3.5 h-3.5 text-[#0B57D0]" />
                    Upload &amp; Score Resume
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleConnectAllApps()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg whitespace-nowrap"
                  >
                    <Link2 className="w-3.5 h-3.5 text-[#0B57D0]" />
                    Connect All Apps
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveNav('maya')}
                    className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-lg whitespace-nowrap"
                  >
                    Chat with SRII AI Friend
                  </button>
                </div>
              </section>

              {/* 4-Column Real Data Summary Grid (Strictly real Firestore counts) */}
              <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-white border border-slate-200 rounded-xl p-5">
                  <p className="text-xs text-slate-500">Tracked Applications</p>
                  <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                    {applications.length}
                  </p>
                  <p className="text-xs text-slate-600 mt-1">
                    {interviewingCount} in assessment or interview
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-5">
                  <p className="text-xs text-slate-500">Resume ATS Score</p>
                  <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                    {activeResume?.atsScore ? `${activeResume.atsScore}/100` : 'Not audited'}
                  </p>
                  <p className="text-xs text-slate-600 mt-1">
                    {resumes.length} saved resume version{resumes.length === 1 ? '' : 's'}
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-5">
                  <p className="text-xs text-slate-500">Upcoming Deadlines</p>
                  <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                    {openDeadlines.length}
                  </p>
                  <p className="text-xs text-slate-600 mt-1">
                    {openDeadlines.filter((d) => d.alarmEnabled).length} active alarms
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-5">
                  <p className="text-xs text-slate-500">Priority Portals</p>
                  <p className="text-2xl font-bold font-mono tabular-nums text-slate-900 mt-1">
                    {profile?.preferredPortals?.length ?? 10}
                    <span className="text-sm font-normal text-slate-400"> / 50</span>
                  </p>
                  <p className="text-xs text-slate-600 mt-1">Across 6 career ecosystems</p>
                </div>
              </section>

              {/* Career Profile & Upcoming Deadlines */}
              <section className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
                <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
                  <h2 className="text-base font-semibold text-slate-900">
                    Your Career Focus &amp; Matching Profile
                  </h2>
                  <p className="text-xs text-slate-500">
                    SRII AI Friend uses these details to match roles across all 50 portals, draft personalized cover letters, and suggest market-demand courses.
                  </p>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <label className="block">
                      <span className="text-xs font-medium text-slate-600">Target Role</span>
                      <input
                        type="text"
                        value={editRole}
                        onChange={(e) => setEditRole(e.target.value)}
                        className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                      />
                    </label>
                    <label className="block">
                      <span className="text-xs font-medium text-slate-600">Experience Stage</span>
                      <select
                        value={editLevel}
                        onChange={(e) => setEditLevel(e.target.value as ExperienceLevel)}
                        className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                      >
                        <option value="Student / Intern">Student / Intern</option>
                        <option value="Fresher (0-1 yrs)">Fresher (0-1 yrs)</option>
                        <option value="Junior (1-3 yrs)">Junior (1-3 yrs)</option>
                        <option value="Mid-Level (3-6 yrs)">Mid-Level (3-6 yrs)</option>
                        <option value="Senior (6+ yrs)">Senior (6+ yrs)</option>
                      </select>
                    </label>
                    <label className="block">
                      <span className="text-xs font-medium text-slate-600">Preferred City / Location</span>
                      <input
                        type="text"
                        value={editCity}
                        onChange={(e) => setEditCity(e.target.value)}
                        className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                      />
                    </label>
                    <label className="block">
                      <span className="text-xs font-medium text-slate-600">Core Skills (comma-separated)</span>
                      <input
                        type="text"
                        value={editSkills}
                        onChange={(e) => setEditSkills(e.target.value)}
                        className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                      />
                    </label>
                  </div>

                  <div className="flex justify-end pt-2">
                    <button
                      type="button"
                      onClick={handleSaveProfileQuick}
                      className="px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800"
                    >
                      Save Career Profile
                    </button>
                  </div>
                </div>

                <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-6 space-y-4">
                  <div className="flex items-center justify-between">
                    <h2 className="text-base font-semibold text-slate-900">Next Deadlines</h2>
                    <button
                      type="button"
                      onClick={() => setActiveNav('workspace')}
                      className="text-xs font-medium text-[#0B57D0] hover:underline"
                    >
                      Manage all
                    </button>
                  </div>

                  {openDeadlines.length === 0 ? (
                    <p className="text-sm text-slate-500 py-6 text-center">
                      No pending deadlines. Apply to a role or add a date in Deadlines &amp; Notes to set Calendar alarms.
                    </p>
                  ) : (
                    <div className="divide-y divide-slate-100">
                      {openDeadlines.slice(0, 5).map((dl) => (
                        <div key={dl.id} className="py-3 flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-sm font-medium text-slate-900 truncate">{dl.title}</p>
                            <p className="text-xs text-slate-500 truncate">{dl.company || 'Application milestone'}</p>
                          </div>
                          <span className="text-xs font-mono tabular-nums text-slate-600 shrink-0">
                            {new Date(dl.dueAtIso).toLocaleDateString()}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </section>
            </div>
          )}

          {activeNav === 'discover' && (
            <DiscoverPortalsView
              uid={user.uid}
              userEmail={user.email || profile?.email || ''}
              profile={profile}
              activeResume={activeResume}
              applications={applications}
              accessToken={accessToken}
              autoScanToken={autoScanToken}
              onOneTapApply={(job) => {
                setEditingApp(null);
                openOneTapApply(job);
              }}
              onRequireReconnect={() => void handleReconnectWorkspace()}
              onRequestConfirm={setConfirmRequest}
              onGoToTracker={() => setActiveNav('applications')}
              onGoToResume={() => setActiveNav('resume')}
              onNotify={notify}
            />
          )}

          {activeNav === 'resume' && (
            <ResumeStudioView
              uid={user.uid}
              profile={profile}
              resumes={resumes}
              selectedResumeId={selectedResumeId}
              onSelectResume={setSelectedResumeId}
              onFindEligibleJobs={handleTriggerEligibleJobsScan}
              onNotify={notify}
            />
          )}

          {activeNav === 'applications' && (
            <ApplicationsTrackerView
              uid={user.uid}
              userEmail={user.email || profile?.email || ''}
              applications={applications}
              accessToken={accessToken}
              onRequireReconnect={() => void handleReconnectWorkspace()}
              onOpenNewApply={() => {
                setEditingApp(null);
                openOneTapApply(null);
              }}
              onSendExistingViaGmail={(app) => {
                setApplyJob(null);
                setEditingApp(app);
                setApplyDrawerOpen(true);
              }}
              onNotify={notify}
            />
          )}

          {activeNav === 'interview' && (
            <InterviewCoachView
              profile={profile}
              activeResume={activeResume}
              accessToken={accessToken}
              onRequireReconnect={() => void handleReconnectWorkspace()}
              onRequestConfirm={setConfirmRequest}
              onNotify={notify}
            />
          )}

          {activeNav === 'courses' && (
            <CoursesGrowthView
              uid={user.uid}
              profile={profile}
              activeResume={activeResume}
              accessToken={accessToken}
              onRequireReconnect={() => void handleReconnectWorkspace()}
              onRequestConfirm={setConfirmRequest}
              onNotify={notify}
            />
          )}

          {activeNav === 'workspace' && (
            <WorkspaceHubView
              uid={user.uid}
              deadlines={deadlines}
              notes={notes}
              accessToken={accessToken}
              preferredPortalCount={profile?.preferredPortals?.length ?? 10}
              reconnecting={signingIn}
              onRequireReconnect={() => void handleReconnectWorkspace()}
              onReconnectWorkspace={handleReconnectWorkspace}
              onConnectAllPortals={handleConnectAllPortals}
              onRequestConfirm={setConfirmRequest}
              onNotify={notify}
            />
          )}

          {activeNav === 'maya' && (
            <MayaCoachChatView
              profile={profile}
              activeResume={activeResume}
              applications={applications}
              deadlines={deadlines}
              clearTrigger={chatClearTrigger}
              onOpenConversationalTerms={() => setTermsOpen(true)}
              onConnectAllApps={handleConnectAllApps}
              onReconnectWorkspace={async () => {
                await handleReconnectWorkspace();
              }}
              onGoToResumeUpload={() => setActiveNav('resume')}
            />
          )}
        </main>
      </div>

      {/* One-Tap Application Drawer */}
      <OneTapApplyDrawer
        open={applyDrawerOpen}
        onClose={() => {
          setApplyDrawerOpen(false);
          setEditingApp(null);
        }}
        job={applyJob}
        existingApplication={editingApp}
        uid={user.uid}
        userEmail={user.email || profile?.email || ''}
        profile={profile}
        activeResume={activeResume}
        accessToken={accessToken}
        onRequireReconnect={() => void handleReconnectWorkspace()}
        onRequestConfirm={setConfirmRequest}
        onNotify={notify}
      />

      {/* Mandatory Workspace Confirmation Modal */}
      <ConfirmModal request={confirmRequest} onClose={() => setConfirmRequest(null)} />

      {/* Conversational Terms & Privacy Disclosure Modal */}
      <ConversationalTermsModal
        open={termsOpen}
        onClose={() => setTermsOpen(false)}
        onClearConversation={() => {
          setChatClearTrigger((n) => n + 1);
          notify('Cleared SRII AI Friend session chat history.');
        }}
      />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <StrideAppInner />
    </ErrorBoundary>
  );
}
