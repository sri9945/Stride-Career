/**
 * Non-sensitive local Workspace & Discovery Memory Cache.
 * Stores cached Calendar events, Google Tasks, Gmail previews, and recent job discovery results
 * keyed by user UID so reloading the page or clicking "Update Workspace Memory" hydrates immediately
 * without forcing a Google relogin popup.
 *
 * SECURITY: NEVER stores OAuth access tokens (tokens remain strictly in memory in firebase.ts).
 */

import type { DiscoveredJob, GroundingSource, JobMatchingMeta } from '../types';
import type {
  CalendarEventSummary,
  GmailMessagePreview,
  GoogleTaskSummary,
} from './workspace';

export interface WorkspaceMemorySnapshot {
  uid: string;
  calendarEvents: CalendarEventSummary[];
  googleTasks: GoogleTaskSummary[];
  sentEmails: GmailMessagePreview[];
  careerUpdates: GmailMessagePreview[];
  lastSyncedAt: number;
  lastCalendarSyncAt: number;
  lastGmailSyncAt: number;
}

export interface DiscoveryMemorySnapshot {
  uid: string;
  query: string;
  location: string;
  jobs: DiscoveredJob[];
  summaryNote: string;
  sources: GroundingSource[];
  matchingMeta: JobMatchingMeta | null;
  savedAt: number;
}

const WS_CACHE_PREFIX = 'stride_ws_memory_v1:';
const DISCOVERY_CACHE_PREFIX = 'stride_discovery_memory_v1:';
const MAX_CACHE_AGE_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

function getStorage(): Storage | null {
  if (typeof window === 'undefined') return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function loadWorkspaceMemory(uid: string): WorkspaceMemorySnapshot {
  const empty: WorkspaceMemorySnapshot = {
    uid,
    calendarEvents: [],
    googleTasks: [],
    sentEmails: [],
    careerUpdates: [],
    lastSyncedAt: 0,
    lastCalendarSyncAt: 0,
    lastGmailSyncAt: 0,
  };
  const storage = getStorage();
  if (!storage || !uid) return empty;
  try {
    const raw = storage.getItem(`${WS_CACHE_PREFIX}${uid}`);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<WorkspaceMemorySnapshot>;
    if (parsed.lastSyncedAt && Date.now() - parsed.lastSyncedAt > MAX_CACHE_AGE_MS) {
      return empty;
    }
    return {
      uid,
      calendarEvents: Array.isArray(parsed.calendarEvents) ? parsed.calendarEvents : [],
      googleTasks: Array.isArray(parsed.googleTasks) ? parsed.googleTasks : [],
      sentEmails: Array.isArray(parsed.sentEmails) ? parsed.sentEmails : [],
      careerUpdates: Array.isArray(parsed.careerUpdates) ? parsed.careerUpdates : [],
      lastSyncedAt: Number(parsed.lastSyncedAt) || 0,
      lastCalendarSyncAt: Number(parsed.lastCalendarSyncAt) || 0,
      lastGmailSyncAt: Number(parsed.lastGmailSyncAt) || 0,
    };
  } catch {
    return empty;
  }
}

export function updateWorkspaceMemory(
  uid: string,
  patch: Partial<Omit<WorkspaceMemorySnapshot, 'uid'>>
): WorkspaceMemorySnapshot {
  const current = loadWorkspaceMemory(uid);
  const now = Date.now();
  const next: WorkspaceMemorySnapshot = {
    ...current,
    ...patch,
    uid,
    lastSyncedAt: patch.lastSyncedAt ?? now,
  };
  const storage = getStorage();
  if (storage && uid) {
    try {
      storage.setItem(`${WS_CACHE_PREFIX}${uid}`, JSON.stringify(next));
    } catch {
      // Ignore quota errors
    }
  }
  return next;
}

export function clearWorkspaceMemory(uid?: string): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    if (uid) {
      storage.removeItem(`${WS_CACHE_PREFIX}${uid}`);
      storage.removeItem(`${DISCOVERY_CACHE_PREFIX}${uid}`);
    } else {
      const toRemove: string[] = [];
      for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (key && (key.startsWith(WS_CACHE_PREFIX) || key.startsWith(DISCOVERY_CACHE_PREFIX))) {
          toRemove.push(key);
        }
      }
      for (const k of toRemove) storage.removeItem(k);
    }
  } catch {
    // ignore
  }
}

export function loadDiscoveryMemory(uid: string): DiscoveryMemorySnapshot | null {
  const storage = getStorage();
  if (!storage || !uid) return null;
  try {
    const raw = storage.getItem(`${DISCOVERY_CACHE_PREFIX}${uid}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DiscoveryMemorySnapshot>;
    if (!Array.isArray(parsed.jobs) || parsed.jobs.length === 0) return null;
    if (parsed.savedAt && Date.now() - parsed.savedAt > 24 * 60 * 60 * 1000) {
      return null;
    }
    return {
      uid,
      query: String(parsed.query || ''),
      location: String(parsed.location || ''),
      jobs: parsed.jobs,
      summaryNote: String(parsed.summaryNote || ''),
      sources: Array.isArray(parsed.sources) ? parsed.sources : [],
      matchingMeta: parsed.matchingMeta ?? null,
      savedAt: Number(parsed.savedAt) || Date.now(),
    };
  } catch {
    return null;
  }
}

export function saveDiscoveryMemory(snapshot: DiscoveryMemorySnapshot): void {
  const storage = getStorage();
  if (!storage || !snapshot.uid) return;
  try {
    // Keep cache compact (trim very long descriptions if needed)
    const compactJobs = snapshot.jobs.slice(0, 16).map((j) => ({
      ...j,
      descriptionText: j.descriptionText ? j.descriptionText.slice(0, 2200) : undefined,
    }));
    storage.setItem(
      `${DISCOVERY_CACHE_PREFIX}${snapshot.uid}`,
      JSON.stringify({ ...snapshot, jobs: compactJobs, savedAt: Date.now() })
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function formatRelativeSyncTime(ts: number): string {
  if (!ts) return 'Not synced yet';
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 45) return 'Just now';
  const mins = Math.round(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  return `${days}d ago`;
}
