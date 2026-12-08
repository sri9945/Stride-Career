// Adaptive Client-Side Preference Learning Model for Stride
// Continuously learns from:
//  1. Explicit thumbs-up ("Good Match") and thumbs-down ("Not Relevant") feedback
//  2. Real One-Tap Applications & positive outcomes (applied / assessment / interviewing / offer)
// Persists locally per user so every search gets smarter without exposing private data.

import type { ApplicationDoc, DiscoveredJob } from '../types';
import {
  detectDomainsFromText,
  makeJobFingerprint,
  tokenizeClean,
  type LearningSignalsPayload,
} from './matchingEngine';

interface StoredLearningState {
  domainWeights: Record<string, number>;
  skillWeights: Record<string, number>;
  titleTokenWeights: Record<string, number>;
  portalWeights: Record<string, number>;
  dismissedKeys: string[];
  likedKeys: string[];
  syncedAppIds: string[];
  positiveCount: number;
  negativeCount: number;
  updatedAt: number;
}

const EMPTY_STATE = (): StoredLearningState => ({
  domainWeights: {},
  skillWeights: {},
  titleTokenWeights: {},
  portalWeights: {},
  dismissedKeys: [],
  likedKeys: [],
  syncedAppIds: [],
  positiveCount: 0,
  negativeCount: 0,
  updatedAt: Date.now(),
});

function storageKey(uid: string): string {
  return `stride_match_learner:${uid || 'guest'}`;
}

function clampWeight(v: number): number {
  return Math.max(-3, Math.min(3, Math.round(v * 100) / 100));
}

function loadState(uid: string): StoredLearningState {
  if (typeof window === 'undefined') return EMPTY_STATE();
  try {
    const raw = window.localStorage.getItem(storageKey(uid));
    if (!raw) return EMPTY_STATE();
    const parsed = JSON.parse(raw) as Partial<StoredLearningState>;
    return {
      domainWeights: parsed.domainWeights ?? {},
      skillWeights: parsed.skillWeights ?? {},
      titleTokenWeights: parsed.titleTokenWeights ?? {},
      portalWeights: parsed.portalWeights ?? {},
      dismissedKeys: Array.isArray(parsed.dismissedKeys) ? parsed.dismissedKeys.slice(-200) : [],
      likedKeys: Array.isArray(parsed.likedKeys) ? parsed.likedKeys.slice(-200) : [],
      syncedAppIds: Array.isArray(parsed.syncedAppIds) ? parsed.syncedAppIds.slice(-300) : [],
      positiveCount: Number(parsed.positiveCount) || 0,
      negativeCount: Number(parsed.negativeCount) || 0,
      updatedAt: Number(parsed.updatedAt) || Date.now(),
    };
  } catch {
    return EMPTY_STATE();
  }
}

function saveState(uid: string, state: StoredLearningState): void {
  if (typeof window === 'undefined') return;
  try {
    state.updatedAt = Date.now();
    window.localStorage.setItem(storageKey(uid), JSON.stringify(state));
  } catch {
    // Ignore storage quota errors
  }
}

function applySignalToState(
  state: StoredLearningState,
  info: {
    roleTitle: string;
    portalName?: string;
    skills?: string[];
    delta: number;
  }
) {
  const domains = detectDomainsFromText(info.roleTitle, (info.skills ?? []).join(' '));
  if (domains[0]) {
    const id = domains[0].id;
    state.domainWeights[id] = clampWeight((state.domainWeights[id] || 0) + info.delta);
  }
  for (const sk of (info.skills ?? []).slice(0, 8)) {
    const k = sk.toLowerCase().trim();
    if (k.length < 2) continue;
    state.skillWeights[k] = clampWeight((state.skillWeights[k] || 0) + info.delta * 0.7);
  }
  for (const tok of tokenizeClean(info.roleTitle).slice(0, 6)) {
    state.titleTokenWeights[tok] = clampWeight((state.titleTokenWeights[tok] || 0) + info.delta * 0.65);
  }
  if (info.portalName) {
    const pk = info.portalName.toLowerCase().trim();
    state.portalWeights[pk] = clampWeight((state.portalWeights[pk] || 0) + info.delta * 0.4);
  }
}

function applyRecencyDecay(weights: Record<string, number>, updatedAt: number): Record<string, number> {
  const daysElapsed = Math.max(0, (Date.now() - (updatedAt || Date.now())) / 86_400_000);
  if (daysElapsed < 1) return { ...weights };
  const decayFactor = Math.pow(0.96, Math.min(daysElapsed, 60));
  const out: Record<string, number> = {};
  for (const [k, v] of Object.entries(weights)) {
    const decayed = Math.round(v * decayFactor * 100) / 100;
    if (Math.abs(decayed) >= 0.05) {
      out[k] = decayed;
    }
  }
  return out;
}

export interface LearningModelDiagnostics {
  totalSignals: number;
  positiveCount: number;
  negativeCount: number;
  confidencePct: number;
  topDomains: Array<{ id: string; weight: number }>;
  topSkills: Array<{ skill: string; weight: number }>;
  avoidedTokens: string[];
  lastUpdatedAt: number;
}

export function getLearningSignals(uid: string): LearningSignalsPayload & {
  likedKeys: string[];
  topLearnedTopics: string[];
} {
  const s = loadState(uid);
  const domainWeights = applyRecencyDecay(s.domainWeights, s.updatedAt);
  const skillWeights = applyRecencyDecay(s.skillWeights, s.updatedAt);
  const titleTokenWeights = applyRecencyDecay(s.titleTokenWeights, s.updatedAt);
  const portalWeights = applyRecencyDecay(s.portalWeights, s.updatedAt);

  const topLearnedTopics = Object.entries(skillWeights)
    .filter(([, w]) => w >= 0.35)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([k]) => k);

  return {
    domainWeights,
    skillWeights,
    titleTokenWeights,
    portalWeights,
    dismissedKeys: s.dismissedKeys,
    likedKeys: s.likedKeys,
    positiveCount: s.positiveCount,
    negativeCount: s.negativeCount,
    topLearnedTopics,
  };
}

export function getModelDiagnostics(uid: string): LearningModelDiagnostics {
  const s = loadState(uid);
  const decayedDomains = applyRecencyDecay(s.domainWeights, s.updatedAt);
  const decayedSkills = applyRecencyDecay(s.skillWeights, s.updatedAt);
  const decayedTitles = applyRecencyDecay(s.titleTokenWeights, s.updatedAt);

  const totalSignals = s.positiveCount + s.negativeCount;
  // Asymptotic confidence curve: reaches ~70% at 5 signals, ~92% at 15 signals, max 98%
  const confidencePct =
    totalSignals === 0
      ? 24
      : Math.min(98, Math.round(24 + 74 * (1 - Math.exp(-totalSignals / 7))));

  const topDomains = Object.entries(decayedDomains)
    .filter(([, w]) => w > 0.1)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([id, weight]) => ({ id, weight }));

  const topSkills = Object.entries(decayedSkills)
    .filter(([, w]) => w > 0.15)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([skill, weight]) => ({ skill, weight }));

  const avoidedTokens = Object.entries(decayedTitles)
    .filter(([, w]) => w <= -0.35)
    .sort((a, b) => a[1] - b[1])
    .slice(0, 5)
    .map(([tok]) => tok);

  return {
    totalSignals,
    positiveCount: s.positiveCount,
    negativeCount: s.negativeCount,
    confidencePct,
    topDomains,
    topSkills,
    avoidedTokens,
    lastUpdatedAt: s.updatedAt,
  };
}

export function recordJobFeedback(
  uid: string,
  job: Pick<DiscoveredJob, 'company' | 'roleTitle' | 'portalName' | 'matchedSkills' | 'requiredSkills'>,
  kind: 'like' | 'dismiss' | 'applied'
): LearningSignalsPayload {
  const state = loadState(uid);
  // Apply gentle recency decay before folding in the new signal
  state.domainWeights = applyRecencyDecay(state.domainWeights, state.updatedAt);
  state.skillWeights = applyRecencyDecay(state.skillWeights, state.updatedAt);
  state.titleTokenWeights = applyRecencyDecay(state.titleTokenWeights, state.updatedAt);
  state.portalWeights = applyRecencyDecay(state.portalWeights, state.updatedAt);

  const fp = makeJobFingerprint(job.company, job.roleTitle);
  const skills = Array.from(new Set([...(job.matchedSkills ?? []), ...(job.requiredSkills ?? [])]));

  if (kind === 'dismiss') {
    if (!state.dismissedKeys.includes(fp)) {
      state.dismissedKeys = [...state.dismissedKeys.slice(-199), fp];
    }
    state.likedKeys = state.likedKeys.filter((k) => k !== fp);
    state.negativeCount += 1;
    applySignalToState(state, {
      roleTitle: job.roleTitle,
      portalName: job.portalName,
      skills,
      delta: -0.9,
    });
  } else {
    if (!state.likedKeys.includes(fp)) {
      state.likedKeys = [...state.likedKeys.slice(-199), fp];
    }
    state.dismissedKeys = state.dismissedKeys.filter((k) => k !== fp);
    state.positiveCount += 1;
    applySignalToState(state, {
      roleTitle: job.roleTitle,
      portalName: job.portalName,
      skills,
      delta: kind === 'applied' ? 1.15 : 0.75,
    });
  }

  saveState(uid, state);
  return getLearningSignals(uid);
}

export function syncLearningFromApplications(
  uid: string,
  applications: ApplicationDoc[]
): LearningSignalsPayload {
  const state = loadState(uid);
  let changed = false;

  for (const app of applications) {
    if (!app.id || state.syncedAppIds.includes(app.id)) continue;
    state.syncedAppIds = [...state.syncedAppIds.slice(-299), app.id];
    const weight =
      app.status === 'offer'
        ? 1.4
        : app.status === 'interviewing' || app.status === 'assessment'
          ? 1.1
          : app.status === 'applied'
            ? 0.85
            : 0.45;
    state.positiveCount += 1;
    applySignalToState(state, {
      roleTitle: app.roleTitle,
      portalName: app.portalName,
      skills: tokenizeClean(`${app.roleTitle} ${app.matchReason || ''}`),
      delta: weight,
    });
    changed = true;
  }

  if (changed) {
    saveState(uid, state);
  }
  return getLearningSignals(uid);
}

export function resetLearningModel(uid: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(storageKey(uid));
  } catch {
    // ignore
  }
}
