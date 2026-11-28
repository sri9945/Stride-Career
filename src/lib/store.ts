import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import { DEFAULT_PRIORITY_PORTAL_IDS } from '../data/portals';
import type {
  ApplicationDoc,
  ApplicationStatus,
  CareerNote,
  DeadlineItem,
  ExperienceLevel,
  NoteCategory,
  ResumeDoc,
  RoleType,
  UserProfile,
} from '../types';

function makeSafeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now()}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '');
}

function clampStr(val: unknown, max: number): string {
  return String(val ?? '').trim().slice(0, max);
}

function clampStrArray(arr: unknown, maxItems: number, maxItemLen = 60): string[] {
  if (!Array.isArray(arr)) return [];
  return arr
    .map((s) => String(s ?? '').trim().slice(0, maxItemLen))
    .filter(Boolean)
    .slice(0, maxItems);
}

// --- User Profile ---
export async function ensureUserProfile(params: {
  uid: string;
  displayName: string;
  email: string;
}): Promise<UserProfile> {
  const path = `users/${params.uid}`;
  const ref = doc(db, 'users', params.uid);
  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      return snap.data() as UserProfile;
    }
    const profilePayload = {
      uid: params.uid,
      displayName: clampStr(params.displayName || 'Career Explorer', 120),
      email: clampStr(params.email || 'user@example.com', 200),
      targetRole: 'Software Engineering Intern / SDE-1',
      experienceLevel: 'Student / Intern' as ExperienceLevel,
      preferredCity: 'Bengaluru',
      skills: ['TypeScript', 'React', 'Python', 'SQL', 'Git'],
      preferredPortals: DEFAULT_PRIORITY_PORTAL_IDS,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    };
    await setDoc(ref, profilePayload);
    return {
      ...profilePayload,
      createdAt: undefined,
      updatedAt: undefined,
    };
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export async function updateUserProfile(
  uid: string,
  updates: Partial<
    Pick<
      UserProfile,
      'displayName' | 'targetRole' | 'experienceLevel' | 'preferredCity' | 'skills' | 'preferredPortals'
    >
  >
): Promise<void> {
  const path = `users/${uid}`;
  const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (updates.displayName !== undefined) payload.displayName = clampStr(updates.displayName || 'Candidate', 120);
  if (updates.targetRole !== undefined) payload.targetRole = clampStr(updates.targetRole, 120);
  if (updates.experienceLevel !== undefined) payload.experienceLevel = updates.experienceLevel;
  if (updates.preferredCity !== undefined) payload.preferredCity = clampStr(updates.preferredCity, 100);
  if (updates.skills !== undefined) payload.skills = clampStrArray(updates.skills, 40);
  if (updates.preferredPortals !== undefined) payload.preferredPortals = clampStrArray(updates.preferredPortals, 55);

  try {
    await updateDoc(doc(db, 'users', uid), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export function subscribeUserProfile(uid: string, onData: (profile: UserProfile | null) => void) {
  const path = `users/${uid}`;
  return onSnapshot(
    doc(db, 'users', uid),
    (snap) => {
      onData(snap.exists() ? (snap.data() as UserProfile) : null);
    },
    (err) => handleFirestoreError(err, OperationType.GET, path)
  );
}

// --- Resumes ---
export function subscribeResumes(uid: string, onData: (items: ResumeDoc[]) => void) {
  const path = `users/${uid}/resumes`;
  const q = query(collection(db, 'users', uid, 'resumes'), where('ownerId', '==', uid));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<ResumeDoc, 'id'>) }))
        .sort((a, b) => (b.updatedAt?.toMillis?.() ?? 0) - (a.updatedAt?.toMillis?.() ?? 0));
      onData(items);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, path)
  );
}

export async function saveResumeDoc(
  uid: string,
  resume: Partial<Omit<ResumeDoc, 'ownerId' | 'createdAt' | 'updatedAt'>> & { title: string }
): Promise<string> {
  const isNew = !resume.id;
  const resumeId = resume.id || makeSafeId('res');
  const path = `users/${uid}/resumes/${resumeId}`;

  try {
    if (isNew) {
      await setDoc(doc(db, 'users', uid, 'resumes', resumeId), {
        ownerId: uid,
        title: clampStr(resume.title || 'Primary Resume', 120),
        fullName: clampStr(resume.fullName, 120),
        headline: clampStr(resume.headline, 200),
        phone: clampStr(resume.phone, 40),
        location: clampStr(resume.location, 120),
        links: clampStr(resume.links, 500),
        summary: clampStr(resume.summary, 3000),
        skills: clampStrArray(resume.skills, 50),
        experienceText: clampStr(resume.experienceText, 12000),
        projectsText: clampStr(resume.projectsText, 10000),
        educationText: clampStr(resume.educationText, 4000),
        atsScore: typeof resume.atsScore === 'number' ? Math.max(0, Math.min(100, Math.round(resume.atsScore))) : 0,
        analysisSummary: clampStr(resume.analysisSummary, 12000),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      await updateDoc(doc(db, 'users', uid, 'resumes', resumeId), {
        title: clampStr(resume.title || 'Primary Resume', 120),
        fullName: clampStr(resume.fullName, 120),
        headline: clampStr(resume.headline, 200),
        phone: clampStr(resume.phone, 40),
        location: clampStr(resume.location, 120),
        links: clampStr(resume.links, 500),
        summary: clampStr(resume.summary, 3000),
        skills: clampStrArray(resume.skills, 50),
        experienceText: clampStr(resume.experienceText, 12000),
        projectsText: clampStr(resume.projectsText, 10000),
        educationText: clampStr(resume.educationText, 4000),
        atsScore: typeof resume.atsScore === 'number' ? Math.max(0, Math.min(100, Math.round(resume.atsScore))) : 0,
        analysisSummary: clampStr(resume.analysisSummary, 12000),
        updatedAt: serverTimestamp(),
      });
    }
    return resumeId;
  } catch (err) {
    handleFirestoreError(err, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
}

export async function deleteResumeDoc(uid: string, resumeId: string): Promise<void> {
  const path = `users/${uid}/resumes/${resumeId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'resumes', resumeId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

// --- Applications ---
export function subscribeApplications(uid: string, onData: (items: ApplicationDoc[]) => void) {
  const path = `users/${uid}/applications`;
  const q = query(collection(db, 'users', uid, 'applications'), where('ownerId', '==', uid));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<ApplicationDoc, 'id'>) }))
        .sort((a, b) => (b.updatedAt?.toMillis?.() ?? 0) - (a.updatedAt?.toMillis?.() ?? 0));
      onData(items);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, path)
  );
}

const VALID_ROLE_TYPES: RoleType[] = ['Internship', 'Full-Time', 'Apprenticeship', 'Freelance', 'Contract'];

export async function createApplicationDoc(
  uid: string,
  input: {
    roleTitle: string;
    company: string;
    portalName?: string;
    portalCategory?: string;
    roleType?: RoleType;
    location?: string;
    stipendOrSalary?: string;
    applyEmail?: string;
    applyUrl?: string;
    status?: ApplicationStatus;
    coverLetterSubject?: string;
    coverLetterBody?: string;
    matchReason?: string;
    feedbackNotes?: string;
    deadlineIso?: string;
    gmailMessageId?: string;
    calendarEventId?: string;
    taskId?: string;
  }
): Promise<string> {
  const appId = makeSafeId('app');
  const path = `users/${uid}/applications/${appId}`;
  const safeRoleType: RoleType = VALID_ROLE_TYPES.includes(input.roleType as RoleType)
    ? (input.roleType as RoleType)
    : 'Internship';

  try {
    await setDoc(doc(db, 'users', uid, 'applications', appId), {
      ownerId: uid,
      roleTitle: clampStr(input.roleTitle || 'Untitled Role', 160),
      company: clampStr(input.company || 'Company', 140),
      portalName: clampStr(input.portalName || 'Direct', 100),
      portalCategory: clampStr(input.portalCategory || 'Corporate & MNC', 100),
      roleType: safeRoleType,
      location: clampStr(input.location || 'India / Remote', 120),
      stipendOrSalary: clampStr(input.stipendOrSalary || 'Not disclosed', 100),
      applyEmail: clampStr(input.applyEmail, 200),
      applyUrl: clampStr(input.applyUrl, 500),
      status: input.status || 'saved',
      coverLetterSubject: clampStr(input.coverLetterSubject, 250),
      coverLetterBody: clampStr(input.coverLetterBody, 10000),
      matchReason: clampStr(input.matchReason, 1500),
      feedbackNotes: clampStr(input.feedbackNotes, 4000),
      deadlineIso: clampStr(input.deadlineIso, 64),
      gmailMessageId: clampStr(input.gmailMessageId, 128),
      calendarEventId: clampStr(input.calendarEventId, 128),
      taskId: clampStr(input.taskId, 128),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return appId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateApplicationDoc(
  uid: string,
  appId: string,
  updates: Partial<
    Omit<ApplicationDoc, 'id' | 'ownerId' | 'createdAt' | 'updatedAt'>
  >
): Promise<void> {
  const path = `users/${uid}/applications/${appId}`;
  const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (updates.status !== undefined) payload.status = updates.status;
  if (updates.coverLetterSubject !== undefined) payload.coverLetterSubject = clampStr(updates.coverLetterSubject, 250);
  if (updates.coverLetterBody !== undefined) payload.coverLetterBody = clampStr(updates.coverLetterBody, 10000);
  if (updates.feedbackNotes !== undefined) payload.feedbackNotes = clampStr(updates.feedbackNotes, 4000);
  if (updates.applyEmail !== undefined) payload.applyEmail = clampStr(updates.applyEmail, 200);
  if (updates.deadlineIso !== undefined) payload.deadlineIso = clampStr(updates.deadlineIso, 64);
  if (updates.gmailMessageId !== undefined) payload.gmailMessageId = clampStr(updates.gmailMessageId, 128);
  if (updates.calendarEventId !== undefined) payload.calendarEventId = clampStr(updates.calendarEventId, 128);
  if (updates.taskId !== undefined) payload.taskId = clampStr(updates.taskId, 128);

  try {
    await updateDoc(doc(db, 'users', uid, 'applications', appId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteApplicationDoc(uid: string, appId: string): Promise<void> {
  const path = `users/${uid}/applications/${appId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'applications', appId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

// --- Keep-style Career Notes ---
export function subscribeNotes(uid: string, onData: (items: CareerNote[]) => void) {
  const path = `users/${uid}/notes`;
  const q = query(collection(db, 'users', uid, 'notes'), where('ownerId', '==', uid));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<CareerNote, 'id'>) }))
        .sort((a, b) => {
          if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
          return (b.updatedAt?.toMillis?.() ?? 0) - (a.updatedAt?.toMillis?.() ?? 0);
        });
      onData(items);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, path)
  );
}

export async function createNoteDoc(
  uid: string,
  input: { title: string; body: string; category: NoteCategory; pinned?: boolean }
): Promise<string> {
  const noteId = makeSafeId('note');
  const path = `users/${uid}/notes/${noteId}`;
  try {
    await setDoc(doc(db, 'users', uid, 'notes', noteId), {
      ownerId: uid,
      title: clampStr(input.title || 'Career Note', 160),
      body: clampStr(input.body, 8000),
      category: input.category,
      pinned: Boolean(input.pinned),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return noteId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateNoteDoc(
  uid: string,
  noteId: string,
  updates: Partial<Pick<CareerNote, 'title' | 'body' | 'category' | 'pinned'>>
): Promise<void> {
  const path = `users/${uid}/notes/${noteId}`;
  const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (updates.title !== undefined) payload.title = clampStr(updates.title || 'Career Note', 160);
  if (updates.body !== undefined) payload.body = clampStr(updates.body, 8000);
  if (updates.category !== undefined) payload.category = updates.category;
  if (updates.pinned !== undefined) payload.pinned = Boolean(updates.pinned);
  try {
    await updateDoc(doc(db, 'users', uid, 'notes', noteId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteNoteDoc(uid: string, noteId: string): Promise<void> {
  const path = `users/${uid}/notes/${noteId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'notes', noteId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}

// --- Deadlines & Alarms ---
export function subscribeDeadlines(uid: string, onData: (items: DeadlineItem[]) => void) {
  const path = `users/${uid}/deadlines`;
  const q = query(collection(db, 'users', uid, 'deadlines'), where('ownerId', '==', uid));
  return onSnapshot(
    q,
    (snap) => {
      const items = snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<DeadlineItem, 'id'>) }))
        .sort((a, b) => a.dueAtIso.localeCompare(b.dueAtIso));
      onData(items);
    },
    (err) => handleFirestoreError(err, OperationType.LIST, path)
  );
}

export async function createDeadlineDoc(
  uid: string,
  input: {
    title: string;
    company?: string;
    dueAtIso: string;
    reminderMinutes?: number;
    alarmEnabled?: boolean;
    calendarEventId?: string;
    taskId?: string;
    meetUrl?: string;
  }
): Promise<string> {
  const deadlineId = makeSafeId('dl');
  const path = `users/${uid}/deadlines/${deadlineId}`;
  try {
    await setDoc(doc(db, 'users', uid, 'deadlines', deadlineId), {
      ownerId: uid,
      title: clampStr(input.title || 'Application Deadline', 180),
      company: clampStr(input.company, 140),
      dueAtIso: clampStr(input.dueAtIso, 64),
      reminderMinutes: Math.max(0, Math.min(43200, Number(input.reminderMinutes ?? 60))),
      alarmEnabled: input.alarmEnabled ?? true,
      completed: false,
      calendarEventId: clampStr(input.calendarEventId, 128),
      taskId: clampStr(input.taskId, 128),
      meetUrl: clampStr(input.meetUrl, 300),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return deadlineId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

export async function updateDeadlineDoc(
  uid: string,
  deadlineId: string,
  updates: Partial<
    Pick<
      DeadlineItem,
      'title' | 'company' | 'dueAtIso' | 'reminderMinutes' | 'alarmEnabled' | 'completed' | 'calendarEventId' | 'taskId' | 'meetUrl'
    >
  >
): Promise<void> {
  const path = `users/${uid}/deadlines/${deadlineId}`;
  const payload: Record<string, unknown> = { updatedAt: serverTimestamp() };
  if (updates.title !== undefined) payload.title = clampStr(updates.title, 180);
  if (updates.company !== undefined) payload.company = clampStr(updates.company, 140);
  if (updates.dueAtIso !== undefined) payload.dueAtIso = clampStr(updates.dueAtIso, 64);
  if (updates.reminderMinutes !== undefined) payload.reminderMinutes = Math.max(0, Math.min(43200, Number(updates.reminderMinutes)));
  if (updates.alarmEnabled !== undefined) payload.alarmEnabled = Boolean(updates.alarmEnabled);
  if (updates.completed !== undefined) payload.completed = Boolean(updates.completed);
  if (updates.calendarEventId !== undefined) payload.calendarEventId = clampStr(updates.calendarEventId, 128);
  if (updates.taskId !== undefined) payload.taskId = clampStr(updates.taskId, 128);
  if (updates.meetUrl !== undefined) payload.meetUrl = clampStr(updates.meetUrl, 300);

  try {
    await updateDoc(doc(db, 'users', uid, 'deadlines', deadlineId), payload);
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
}

export async function deleteDeadlineDoc(uid: string, deadlineId: string): Promise<void> {
  const path = `users/${uid}/deadlines/${deadlineId}`;
  try {
    await deleteDoc(doc(db, 'users', uid, 'deadlines', deadlineId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, path);
  }
}
