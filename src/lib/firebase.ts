import { initializeApp, getApps, getApp } from 'firebase/app';
import {
  browserLocalPersistence,
  browserPopupRedirectResolver,
  getAuth,
  GoogleAuthProvider,
  indexedDBLocalPersistence,
  initializeAuth,
  onAuthStateChanged,
  setPersistence,
  signInWithPopup,
  signOut,
  type Auth,
  type User,
} from 'firebase/auth';
import {
  doc,
  getDocFromServer,
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  type Firestore,
} from 'firebase/firestore';
import firebaseConfig from '../../firebase-applet-config.json';
import { clearWorkspaceMemory } from './workspaceCache';

export const WORKSPACE_SCOPES = [
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/tasks',
  'https://www.googleapis.com/auth/forms.body',
  'https://www.googleapis.com/auth/meetings.space.created',
] as const;

const app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);

// Persistent IndexedDB multi-tab Firestore cache so data restores instantly across reloads
let dbInstance: Firestore;
try {
  dbInstance = initializeFirestore(
    app,
    {
      localCache: persistentLocalCache({
        tabManager: persistentMultipleTabManager(),
      }),
    },
    firebaseConfig.firestoreDatabaseId
  );
} catch {
  dbInstance = getFirestore(app, firebaseConfig.firestoreDatabaseId);
}
export const db = dbInstance;

// Long-lived IndexedDB + localStorage Firebase Auth persistence (survives browser restarts indefinitely until sign-out)
let authInstance: Auth;
try {
  authInstance = initializeAuth(app, {
    persistence: [indexedDBLocalPersistence, browserLocalPersistence],
    popupRedirectResolver: browserPopupRedirectResolver,
  });
} catch {
  authInstance = getAuth(app);
  void setPersistence(authInstance, indexedDBLocalPersistence).catch(() =>
    setPersistence(authInstance, browserLocalPersistence).catch(() => {})
  );
}
export const auth = authInstance;

// --- Non-sensitive session hint cache (NEVER stores OAuth access tokens in localStorage/sessionStorage) ---
const SESSION_HINT_KEY = 'stride_session_hint_v1';

export interface CachedSessionHint {
  uid: string;
  email: string;
  displayName: string;
  lastSignedInAt: number;
  lastWorkspaceConnectedAt: number;
}

export function getCachedSessionHint(): CachedSessionHint | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(SESSION_HINT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedSessionHint>;
    if (!parsed.uid || !parsed.email) return null;
    return {
      uid: String(parsed.uid),
      email: String(parsed.email),
      displayName: String(parsed.displayName || ''),
      lastSignedInAt: Number(parsed.lastSignedInAt) || Date.now(),
      lastWorkspaceConnectedAt: Number(parsed.lastWorkspaceConnectedAt) || 0,
    };
  } catch {
    return null;
  }
}

function saveSessionHint(patch: Partial<CachedSessionHint> & { uid: string; email: string }): void {
  if (typeof window === 'undefined') return;
  try {
    const existing = getCachedSessionHint();
    const next: CachedSessionHint = {
      uid: patch.uid,
      email: patch.email,
      displayName: patch.displayName ?? existing?.displayName ?? '',
      lastSignedInAt: patch.lastSignedInAt ?? existing?.lastSignedInAt ?? Date.now(),
      lastWorkspaceConnectedAt:
        patch.lastWorkspaceConnectedAt ?? existing?.lastWorkspaceConnectedAt ?? 0,
    };
    window.localStorage.setItem(SESSION_HINT_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
}

function clearSessionHint(): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.removeItem(SESSION_HINT_KEY);
  } catch {
    // ignore
  }
}

// --- In-memory OAuth access token cache + TTL + Cross-Tab BroadcastChannel sync ---
// Strictly kept in memory (never written to localStorage or sessionStorage).
const DEFAULT_TOKEN_TTL_MS = 55 * 60 * 1000; // 55 minutes (Google OAuth tokens live 60m)
const RENEW_BEFORE_EXPIRY_MS = 5 * 60 * 1000; // Proactively silently renew 5m before expiry

let cachedAccessToken: string | null = null;
let cachedTokenExpiresAt = 0;
let cachedTokenUid: string | null = null;
let isSigningIn = false;
let silentRefreshInFlight: Promise<string | null> | null = null;
let autoRenewTimer: number | null = null;

type AuthStateCallback = (state: {
  user: User | null;
  accessToken: string | null;
  needsWorkspaceReconnect: boolean;
  tokenExpiresAt: number;
}) => void;

const authListeners = new Set<AuthStateCallback>();

function notifyAllListeners(user: User | null) {
  const freshToken = getWorkspaceAccessToken();
  const payload = {
    user,
    accessToken: freshToken,
    needsWorkspaceReconnect: Boolean(user && !freshToken),
    tokenExpiresAt: freshToken ? cachedTokenExpiresAt : 0,
  };
  for (const cb of authListeners) {
    try {
      cb(payload);
    } catch {
      // ignore subscriber errors
    }
  }
}

// Cross-tab in-memory token synchronization via BroadcastChannel (zero disk storage)
const TOKEN_CHANNEL_NAME = 'stride_workspace_mem_sync_v1';
let tokenChannel: BroadcastChannel | null = null;

if (typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
  try {
    tokenChannel = new BroadcastChannel(TOKEN_CHANNEL_NAME);
    tokenChannel.onmessage = (event: MessageEvent) => {
      const data = event.data as
        | { type: 'TOKEN_REQUEST'; uid?: string }
        | { type: 'TOKEN_SHARE'; uid?: string; token?: string; expiresAt?: number }
        | { type: 'TOKEN_CLEAR' }
        | null;
      if (!data || typeof data !== 'object') return;

      if (data.type === 'TOKEN_REQUEST') {
        const activeToken = getWorkspaceAccessToken();
        if (activeToken && cachedTokenUid && data.uid && data.uid === cachedTokenUid) {
          tokenChannel?.postMessage({
            type: 'TOKEN_SHARE',
            uid: cachedTokenUid,
            token: activeToken,
            expiresAt: cachedTokenExpiresAt,
          });
        }
      } else if (data.type === 'TOKEN_SHARE') {
        const currentUser = auth.currentUser;
        if (
          currentUser &&
          data.uid === currentUser.uid &&
          data.token &&
          typeof data.expiresAt === 'number' &&
          data.expiresAt > Date.now() + 60_000 &&
          (!cachedAccessToken || data.expiresAt > cachedTokenExpiresAt)
        ) {
          setInMemoryToken(currentUser, data.token, data.expiresAt - Date.now(), false);
        }
      } else if (data.type === 'TOKEN_CLEAR') {
        clearInMemoryToken(false);
        notifyAllListeners(auth.currentUser);
      }
    };
  } catch {
    tokenChannel = null;
  }
}

function scheduleProactiveRenewal(user: User) {
  if (typeof window === 'undefined') return;
  if (autoRenewTimer !== null) {
    window.clearTimeout(autoRenewTimer);
    autoRenewTimer = null;
  }
  const msUntilRenew = cachedTokenExpiresAt - Date.now() - RENEW_BEFORE_EXPIRY_MS;
  if (msUntilRenew <= 10_000) return;

  autoRenewTimer = window.setTimeout(() => {
    if (auth.currentUser && auth.currentUser.uid === user.uid) {
      // Keep Firebase session warm and check sibling tabs strictly without opening any popup
      void auth.currentUser.getIdToken(false).catch(() => {});
      try {
        tokenChannel?.postMessage({ type: 'TOKEN_REQUEST', uid: user.uid });
      } catch {
        // ignore
      }
    }
  }, Math.min(msUntilRenew, 60 * 60 * 1000));
}

function setInMemoryToken(
  user: User,
  token: string,
  ttlMs = DEFAULT_TOKEN_TTL_MS,
  broadcast = true
): void {
  if (!token) return;
  cachedAccessToken = token;
  cachedTokenUid = user.uid;
  cachedTokenExpiresAt = Date.now() + Math.max(60_000, ttlMs);
  if (user.email) {
    saveSessionHint({
      uid: user.uid,
      email: user.email,
      displayName: user.displayName || '',
      lastWorkspaceConnectedAt: Date.now(),
    });
  }
  scheduleProactiveRenewal(user);
  if (broadcast) {
    try {
      tokenChannel?.postMessage({
        type: 'TOKEN_SHARE',
        uid: user.uid,
        token,
        expiresAt: cachedTokenExpiresAt,
      });
    } catch {
      // ignore broadcast errors
    }
  }
  notifyAllListeners(user);
}

function clearInMemoryToken(broadcast = true): void {
  cachedAccessToken = null;
  cachedTokenUid = null;
  cachedTokenExpiresAt = 0;
  if (autoRenewTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(autoRenewTimer);
    autoRenewTimer = null;
  }
  if (broadcast) {
    try {
      tokenChannel?.postMessage({ type: 'TOKEN_CLEAR' });
    } catch {
      // ignore
    }
  }
}

export function getWorkspaceAccessToken(): string | null {
  if (!cachedAccessToken) return null;
  // Invalidate expired in-memory token automatically (60s safety margin)
  if (cachedTokenExpiresAt > 0 && Date.now() >= cachedTokenExpiresAt - 60_000) {
    cachedAccessToken = null;
    cachedTokenExpiresAt = 0;
    return null;
  }
  return cachedAccessToken;
}

export function getWorkspaceTokenMeta(): {
  hasToken: boolean;
  expiresAt: number;
  minutesRemaining: number;
} {
  const token = getWorkspaceAccessToken();
  if (!token || cachedTokenExpiresAt <= Date.now()) {
    return { hasToken: false, expiresAt: 0, minutesRemaining: 0 };
  }
  return {
    hasToken: true,
    expiresAt: cachedTokenExpiresAt,
    minutesRemaining: Math.max(1, Math.round((cachedTokenExpiresAt - Date.now()) / 60_000)),
  };
}

// --- Optional Google Identity Services (GIS) silent token refresh ---
// Allows silent background renewal of the in-memory Workspace token when the user
// has already granted scopes and has an active Google session (zero consent screen).
interface GisTokenResponse {
  access_token?: string;
  expires_in?: number | string;
  error?: string;
}

interface GisTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string; hint?: string }) => void;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        oauth2?: {
          initTokenClient: (config: {
            client_id: string;
            scope: string;
            hint?: string;
            prompt?: string;
            include_granted_scopes?: boolean;
            callback: (resp: GisTokenResponse) => void;
            error_callback?: (err: { type?: string; message?: string }) => void;
          }) => GisTokenClient;
        };
      };
    };
  }
}

let gisScriptPromise: Promise<boolean> | null = null;

function loadGisScript(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (window.google?.accounts?.oauth2?.initTokenClient) return Promise.resolve(true);
  if (gisScriptPromise) return gisScriptPromise;

  gisScriptPromise = new Promise<boolean>((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      'script[src="https://accounts.google.com/gsi/client"]'
    );
    if (existing) {
      existing.addEventListener('load', () => resolve(Boolean(window.google?.accounts?.oauth2)));
      existing.addEventListener('error', () => resolve(false));
      window.setTimeout(() => resolve(Boolean(window.google?.accounts?.oauth2)), 3000);
      return;
    }
    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = () => resolve(Boolean(window.google?.accounts?.oauth2));
    script.onerror = () => resolve(false);
    document.head.appendChild(script);
    window.setTimeout(() => resolve(Boolean(window.google?.accounts?.oauth2)), 4000);
  });

  return gisScriptPromise;
}

export async function trySilentWorkspaceTokenRefresh(
  user: User,
  fromUserGesture = false
): Promise<string | null> {
  const existing = getWorkspaceAccessToken();
  if (existing && cachedTokenExpiresAt - Date.now() > RENEW_BEFORE_EXPIRY_MS) {
    return existing;
  }
  // GIS requestAccessToken opens an ephemeral popup internally — never invoke it outside an explicit user click
  if (!fromUserGesture || typeof window === 'undefined') {
    return null;
  }
  const navWithActivation = navigator as Navigator & {
    userActivation?: { isActive?: boolean };
  };
  if (navWithActivation.userActivation && !navWithActivation.userActivation.isActive) {
    return null;
  }
  const clientId = (firebaseConfig as { oAuthClientId?: string }).oAuthClientId;
  if (!clientId || !user.email) {
    return null;
  }
  if (silentRefreshInFlight) {
    return silentRefreshInFlight;
  }

  silentRefreshInFlight = (async () => {
    try {
      const loaded = await loadGisScript();
      const oauth2 = window.google?.accounts?.oauth2;
      if (!loaded || !oauth2) return null;

      // Re-verify gesture activation after async script load so the browser never blocks a popup
      if (navWithActivation.userActivation && !navWithActivation.userActivation.isActive) {
        return null;
      }

      const token = await new Promise<{ accessToken: string; expiresInSec: number } | null>(
        (resolve) => {
          let settled = false;
          const finish = (val: { accessToken: string; expiresInSec: number } | null) => {
            if (settled) return;
            settled = true;
            resolve(val);
          };

          const timer = window.setTimeout(() => finish(null), 4500);
          try {
            const client = oauth2.initTokenClient({
              client_id: clientId,
              scope: WORKSPACE_SCOPES.join(' '),
              hint: user.email || undefined,
              prompt: 'none',
              include_granted_scopes: true,
              callback: (resp) => {
                window.clearTimeout(timer);
                if (resp?.access_token && !resp.error) {
                  finish({
                    accessToken: resp.access_token,
                    expiresInSec: Number(resp.expires_in) || 3500,
                  });
                } else {
                  finish(null);
                }
              },
              error_callback: () => {
                window.clearTimeout(timer);
                finish(null);
              },
            });
            client.requestAccessToken({ prompt: 'none', hint: user.email || undefined });
          } catch {
            window.clearTimeout(timer);
            finish(null);
          }
        }
      );

      if (token?.accessToken && auth.currentUser?.uid === user.uid) {
        setInMemoryToken(user, token.accessToken, Math.max(300, token.expiresInSec - 120) * 1000);
        return token.accessToken;
      }
      return null;
    } catch {
      return null;
    } finally {
      silentRefreshInFlight = null;
    }
  })();

  return silentRefreshInFlight;
}

// Keep Firebase ID token & sibling-tab memory sync alive when returning to an idle browser tab (strictly zero popups)
if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return;
    const current = auth.currentUser;
    if (!current) return;
    // Refresh Firebase session token quietly via XHR so cached login remains valid across days/weeks
    void current.getIdToken(false).catch(() => {});
    // Ask any open sibling tab for its active in-memory Workspace token via BroadcastChannel (zero popups)
    const meta = getWorkspaceTokenMeta();
    if (!meta.hasToken || meta.minutesRemaining <= 5) {
      if (tokenChannel) {
        try {
          tokenChannel.postMessage({ type: 'TOKEN_REQUEST', uid: current.uid });
        } catch {
          // ignore
        }
      }
    }
  });
}

export function initAuthListener(onAuthChange: AuthStateCallback) {
  authListeners.add(onAuthChange);

  const unsubscribeFirebase = onAuthStateChanged(auth, (user) => {
    if (user) {
      if (user.email) {
        saveSessionHint({
          uid: user.uid,
          email: user.email,
          displayName: user.displayName || '',
          lastSignedInAt: Date.now(),
        });
      }

      const activeToken = getWorkspaceAccessToken();
      if (activeToken && cachedTokenUid === user.uid) {
        onAuthChange({
          user,
          accessToken: activeToken,
          needsWorkspaceReconnect: false,
          tokenExpiresAt: cachedTokenExpiresAt,
        });
      } else if (!isSigningIn) {
        // User restored cleanly from IndexedDB persistent session!
        // Immediately notify UI so the dashboard opens without asking to log in again,
        // while silently checking open tabs (BroadcastChannel) and GIS for an active Workspace token.
        onAuthChange({
          user,
          accessToken: null,
          needsWorkspaceReconnect: true,
          tokenExpiresAt: 0,
        });

        try {
          tokenChannel?.postMessage({ type: 'TOKEN_REQUEST', uid: user.uid });
        } catch {
          // ignore
        }
      }
    } else {
      clearInMemoryToken(true);
      onAuthChange({
        user: null,
        accessToken: null,
        needsWorkspaceReconnect: false,
        tokenExpiresAt: 0,
      });
    }
  });

  return () => {
    authListeners.delete(onAuthChange);
    unsubscribeFirebase();
  };
}

export async function signInWithGoogleWorkspace(
  forceConsent = false
): Promise<{ user: User; accessToken: string }> {
  try {
    isSigningIn = true;
    // Ensure long-lived local persistence is locked in before popup
    await setPersistence(auth, indexedDBLocalPersistence).catch(() =>
      setPersistence(auth, browserLocalPersistence).catch(() => {})
    );

    const provider = new GoogleAuthProvider();
    for (const scope of WORKSPACE_SCOPES) {
      provider.addScope(scope);
    }

    const hintEmail = auth.currentUser?.email || getCachedSessionHint()?.email || '';
    const customParams: Record<string, string> = {
      include_granted_scopes: 'true',
    };
    if (hintEmail) {
      customParams.login_hint = hintEmail;
    }
    if (forceConsent) {
      customParams.prompt = 'consent select_account';
    } else if (!auth.currentUser) {
      // Fresh sign-in: let user confirm account without forcing consent re-approval if already granted
      customParams.prompt = 'select_account';
    }
    // Note: when reconnecting an already-signed-in user with forceConsent=false,
    // omitting `prompt` + providing `login_hint` lets Google auto-grant seamlessly with minimal clicks!
    provider.setCustomParameters(customParams);

    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    const token = credential?.accessToken ?? '';
    if (token) {
      setInMemoryToken(result.user, token, DEFAULT_TOKEN_TTL_MS, true);
    } else {
      notifyAllListeners(result.user);
    }
    return { user: result.user, accessToken: token };
  } finally {
    isSigningIn = false;
  }
}

export interface MemoryRefreshResult {
  token: string | null;
  source: 'memory' | 'sibling_tab' | 'silent_gis' | 'cache_only';
  expiresAt: number;
}

/**
 * Strictly ZERO-POPUP cache-based memory updater:
 * 1. Reuses valid in-memory Workspace token if present
 * 2. Requests active token from any sibling browser tab via BroadcastChannel
 * 3. Attempts silent GIS renewal (`prompt: 'none'`) in background
 * 4. Never triggers a Google login popup — falls back cleanly to `'cache_only'`
 */
export async function refreshWorkspaceMemoryOnly(): Promise<MemoryRefreshResult> {
  const current = auth.currentUser;
  const existing = getWorkspaceAccessToken();
  if (current && existing) {
    // Keep Firebase ID token warm quietly
    void current.getIdToken(false).catch(() => {});
    return { token: existing, source: 'memory', expiresAt: cachedTokenExpiresAt };
  }
  if (!current) {
    return { token: null, source: 'cache_only', expiresAt: 0 };
  }

  // Keep Firebase Auth session alive quietly
  void current.getIdToken(false).catch(() => {});

  // Try sibling browser tab memory sync first (fast, zero network)
  if (tokenChannel) {
    try {
      tokenChannel.postMessage({ type: 'TOKEN_REQUEST', uid: current.uid });
      await new Promise((r) => window.setTimeout(r, 260));
      const fromTab = getWorkspaceAccessToken();
      if (fromTab) {
        return { token: fromTab, source: 'sibling_tab', expiresAt: cachedTokenExpiresAt };
      }
    } catch {
      // ignore
    }
  }

  // Strictly zero-popup: do not invoke GIS requestAccessToken here because GIS opens an ephemeral popup
  return { token: null, source: 'cache_only', expiresAt: 0 };
}

export async function reconnectGoogleWorkspace(
  forceConsent = false
): Promise<{ user: User; accessToken: string }> {
  const current = auth.currentUser;
  // Step 1: Reuse valid in-memory token synchronously (0ms, zero popup)
  if (!forceConsent && current) {
    const existing = getWorkspaceAccessToken();
    if (existing) {
      return { user: current, accessToken: existing };
    }
  }
  // Step 2: Invoke popup synchronously on the user's click gesture so the browser never blocks it
  return signInWithGoogleWorkspace(forceConsent);
}

export async function ensureFreshWorkspaceToken(): Promise<string | null> {
  const existing = getWorkspaceAccessToken();
  if (existing) return existing;
  const current = auth.currentUser;
  if (!current) return null;
  try {
    const res = await signInWithGoogleWorkspace(false);
    return res.accessToken || null;
  } catch {
    return null;
  }
}

export async function signOutUser(): Promise<void> {
  const uid = auth.currentUser?.uid;
  clearInMemoryToken(true);
  clearSessionHint();
  clearWorkspaceMemory(uid);
  await signOut(auth);
}

// Validate Firestore connectivity on startup
async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration: client appears offline.');
    }
  }
}
void testConnection();

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: {
      providerId?: string | null;
      email?: string | null;
    }[];
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error:', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}
