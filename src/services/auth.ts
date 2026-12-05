import { FirebaseApp, getApps, initializeApp } from 'firebase/app';
import {
  Auth,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  sendPasswordResetEmail,
  signInAnonymously,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  User,
} from 'firebase/auth';

export const FIREBASE_CONFIG = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || '',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || '',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || '',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || '',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || '',
};

export const IS_FIREBASE_LIVE = Boolean(
  FIREBASE_CONFIG.apiKey && FIREBASE_CONFIG.apiKey.trim().length > 0
);

const LOCAL_GUEST_UID_KEY = 'brewos_local_guest_uid_v1';

export interface StaffAuthSnapshot {
  ready: boolean;
  isLive: boolean;
  isStaffAuthorized: boolean;
  isAnonymous: boolean;
  uid: string | null;
  email: string | null;
}

let authInstance: Auth | null = null;
let guestSignInPromise: Promise<string | null> | null = null;

export function getFirebaseAppSingleton(): FirebaseApp {
  return getApps().length > 0 ? getApps()[0] : initializeApp(FIREBASE_CONFIG);
}

export function getFirebaseAuth(): Auth | null {
  if (!IS_FIREBASE_LIVE) return null;
  if (authInstance) return authInstance;
  authInstance = getAuth(getFirebaseAppSingleton());
  return authInstance;
}

function getOrCreateLocalGuestUid(): string {
  if (typeof window === 'undefined') return 'local_guest_uid';
  try {
    const existing = window.localStorage.getItem(LOCAL_GUEST_UID_KEY);
    if (existing) return existing;
    const created = `local_guest_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    window.localStorage.setItem(LOCAL_GUEST_UID_KEY, created);
    return created;
  } catch {
    return 'local_guest_uid';
  }
}

export function getCurrentAuthUid(): string | null {
  if (!IS_FIREBASE_LIVE) {
    return getOrCreateLocalGuestUid();
  }
  const auth = getFirebaseAuth();
  return auth?.currentUser?.uid || null;
}

export function isStaffFirebaseUser(user: User | null): boolean {
  if (!IS_FIREBASE_LIVE) return true;
  return Boolean(user && !user.isAnonymous);
}

/**
 * Customer & Takeaway Portals: silently establishes a Firebase Anonymous Auth session
 * (cached by Firebase Auth in IndexedDB across page reloads — zero user prompts).
 * If a staff member is testing Customer Portal in the same browser, keeps their existing uid.
 */
export async function ensureGuestAnonymousAuth(): Promise<string | null> {
  if (!IS_FIREBASE_LIVE) {
    return getOrCreateLocalGuestUid();
  }
  const auth = getFirebaseAuth();
  if (!auth) return null;
  if (auth.currentUser?.uid) {
    return auth.currentUser.uid;
  }
  if (guestSignInPromise) {
    return guestSignInPromise;
  }
  guestSignInPromise = (async () => {
    try {
      // Wait briefly for Firebase Auth IndexedDB hydration before signing in anonymously
      const hydratedUser = await new Promise<User | null>((resolve) => {
        const unsub = onAuthStateChanged(auth, (u) => {
          unsub();
          resolve(u);
        });
      });
      if (hydratedUser?.uid) {
        return hydratedUser.uid;
      }
      const cred = await signInAnonymously(auth);
      return cred.user.uid;
    } catch (err) {
      console.warn('[BrewOS Auth] Anonymous guest sign-in failed:', err);
      return null;
    } finally {
      guestSignInPromise = null;
    }
  })();

  return guestSignInPromise;
}

export function subscribeStaffAuthState(
  cb: (state: StaffAuthSnapshot) => void
): () => void {
  if (!IS_FIREBASE_LIVE) {
    cb({
      ready: true,
      isLive: false,
      isStaffAuthorized: true,
      isAnonymous: false,
      uid: 'local_preview_staff',
      email: 'local-preview@brewos.local',
    });
    return () => {};
  }

  const auth = getFirebaseAuth();
  if (!auth) {
    cb({
      ready: true,
      isLive: false,
      isStaffAuthorized: true,
      isAnonymous: false,
      uid: 'local_preview_staff',
      email: null,
    });
    return () => {};
  }

  return onAuthStateChanged(auth, (user) => {
    cb({
      ready: true,
      isLive: true,
      isStaffAuthorized: Boolean(user && !user.isAnonymous),
      isAnonymous: Boolean(user?.isAnonymous),
      uid: user?.uid || null,
      email: user?.email || null,
    });
  });
}

function mapFirebaseAuthError(err: unknown): string {
  const code =
    err && typeof err === 'object' && 'code' in err
      ? String((err as { code?: unknown }).code || '')
      : '';

  if (
    code === 'auth/invalid-credential' ||
    code === 'auth/wrong-password' ||
    code === 'auth/user-not-found' ||
    code === 'auth/invalid-email'
  ) {
    return 'Incorrect staff email or password. Please check your credentials and try again.';
  }
  if (code === 'auth/too-many-requests') {
    return 'Too many failed attempts. Please wait a few minutes before trying again.';
  }
  if (code === 'auth/network-request-failed') {
    return 'Unable to reach Firebase Auth. Check your internet connection and retry.';
  }
  if (code === 'auth/user-disabled') {
    return 'This account has been disabled in Firebase Authentication.';
  }
  if (code === 'auth/operation-not-allowed') {
    return 'This sign-in method is not enabled in Firebase Console → Authentication → Sign-in method.';
  }
  if (code === 'auth/popup-closed-by-user') {
    return 'Sign-in popup was closed before completing.';
  }
  if (code === 'auth/popup-blocked') {
    return 'Sign-in popup was blocked by the browser. Allow popups or sign in with email & password.';
  }
  if (code === 'auth/unauthorized-domain') {
    return 'This domain is not listed under Firebase Console → Authentication → Settings → Authorized domains.';
  }
  return 'Could not authorize this device. Check Firebase Authentication providers and try again.';
}

export async function signInStaffWithEmailPassword(
  email: string,
  password: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!IS_FIREBASE_LIVE) return { ok: true };
  const auth = getFirebaseAuth();
  if (!auth) return { ok: false, error: 'Firebase Auth is not initialized.' };

  const cleanEmail = email.trim();
  if (!cleanEmail || !password) {
    return { ok: false, error: 'Enter both your email and password.' };
  }

  try {
    await signInWithEmailAndPassword(auth, cleanEmail, password);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: mapFirebaseAuthError(err) };
  }
}

export async function signInStaffWithGoogle(): Promise<
  { ok: true } | { ok: false; error: string }
> {
  if (!IS_FIREBASE_LIVE) return { ok: true };
  const auth = getFirebaseAuth();
  if (!auth) return { ok: false, error: 'Firebase Auth is not initialized.' };

  try {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    await signInWithPopup(auth, provider);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: mapFirebaseAuthError(err) };
  }
}

export async function sendStaffPasswordResetEmail(
  email: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (!IS_FIREBASE_LIVE) return { ok: true };
  const auth = getFirebaseAuth();
  if (!auth) return { ok: false, error: 'Firebase Auth is not initialized.' };

  const cleanEmail = email.trim();
  if (!cleanEmail) {
    return { ok: false, error: 'Enter your email address first.' };
  }

  try {
    await sendPasswordResetEmail(auth, cleanEmail);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: mapFirebaseAuthError(err) };
  }
}

export async function signOutStaffDevice(): Promise<void> {
  if (!IS_FIREBASE_LIVE) return;
  const auth = getFirebaseAuth();
  if (!auth) return;
  await signOut(auth);
}
