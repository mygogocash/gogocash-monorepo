import {
  confirmPasswordReset,
  createUserWithEmailAndPassword,
  EmailAuthProvider,
  reauthenticateWithCredential,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  updatePassword,
  verifyPasswordResetCode,
} from "firebase/auth";
import { Platform } from "react-native";

import { FIREBASE_NOT_CONFIGURED_CODE } from "@mobile/auth/authSendErrorKind";
import { runAuthProviderLifecycle } from "@mobile/auth/authProviderLifecycle";
import { NO_CURRENT_USER_CODE } from "@mobile/auth/emailAuthErrorKind";
import {
  getClientAuth,
  isFirebaseConfigured,
} from "@mobile/auth/firebaseClient";

/**
 * Email/password sign-in uses Firebase JS on web and React Native Firebase on
 * iOS/Android. Native must not call Identity Toolkit through the browser API
 * key: those requests carry an empty Referer and are rejected by the production
 * browser-key policy. Both paths return the Firebase ID token the backend exchange
 * (POST /auth/log-in) consumes — identical to the phone and social flows.
 *
 * The recovery helpers (reset + change) live here too: migrated users whose
 * password lived in the OLD system have no Firebase password credential, so a
 * self-service reset is their only way back in. The credential lives in
 * Firebase, so no API endpoint is involved.
 */

function assertConfigured(): void {
  if (!isFirebaseConfigured()) {
    throw Object.assign(new Error("Firebase is not configured"), {
      code: FIREBASE_NOT_CONFIGURED_CODE,
    });
  }
}

type EmailPasswordCredentialOwner = {
  email: string | null;
  uid: string;
};

async function getNativeAuthContext() {
  try {
    const nativeAuth = await import("@react-native-firebase/auth");
    return { auth: nativeAuth.getAuth(), nativeAuth };
  } catch {
    throw Object.assign(new Error("Native Firebase Auth is not configured"), {
      code: FIREBASE_NOT_CONFIGURED_CODE,
    });
  }
}

export function signInWithEmail(
  email: string,
  password: string,
): Promise<{ idToken: string }> {
  return runAuthProviderLifecycle(() => signInWithEmailOnce(email, password));
}

async function signInWithEmailOnce(
  email: string,
  password: string,
): Promise<{ idToken: string }> {
  if (Platform.OS !== "web") {
    const { auth, nativeAuth } = await getNativeAuthContext();
    const credential = await nativeAuth.signInWithEmailAndPassword(
      auth,
      email,
      password,
    );
    return { idToken: await nativeAuth.getIdToken(credential.user) };
  }

  assertConfigured();
  const credential = await signInWithEmailAndPassword(
    getClientAuth(),
    email,
    password,
  );
  const idToken = await credential.user.getIdToken();
  return { idToken };
}

export function registerWithEmail(
  email: string,
  password: string,
): Promise<{ idToken: string }> {
  return runAuthProviderLifecycle(() => registerWithEmailOnce(email, password));
}

async function registerWithEmailOnce(
  email: string,
  password: string,
): Promise<{ idToken: string }> {
  if (Platform.OS !== "web") {
    const { auth, nativeAuth } = await getNativeAuthContext();
    const credential = await nativeAuth.createUserWithEmailAndPassword(
      auth,
      email,
      password,
    );
    return { idToken: await nativeAuth.getIdToken(credential.user) };
  }

  assertConfigured();
  const credential = await createUserWithEmailAndPassword(
    getClientAuth(),
    email,
    password,
  );
  const idToken = await credential.user.getIdToken();
  return { idToken };
}

/**
 * Send a Firebase password-reset email. Works whether or not the account has a
 * password credential today — a migrated account with no credential still gets
 * a link that lets it set one, which is exactly the lockout escape hatch.
 * Callers must treat unknown-email rejections as success so this can never be
 * used to probe which emails have accounts (email-enumeration protection).
 */
export function sendEmailPasswordReset(email: string): Promise<void> {
  return runAuthProviderLifecycle(() => sendEmailPasswordResetOnce(email));
}

async function sendEmailPasswordResetOnce(email: string): Promise<void> {
  if (Platform.OS !== "web") {
    const { auth, nativeAuth } = await getNativeAuthContext();
    await nativeAuth.sendPasswordResetEmail(auth, email);
    return;
  }

  assertConfigured();
  await sendPasswordResetEmail(getClientAuth(), email);
}

/**
 * The page a reset email's link opens: check the link's one-time code first
 * (resolves to the account's email; Firebase rejects an expired or used code),
 * then set the new password with it. Neither signs anyone in.
 */
export function checkPasswordResetCode(code: string): Promise<string> {
  return runAuthProviderLifecycle(() => checkPasswordResetCodeOnce(code));
}

async function checkPasswordResetCodeOnce(code: string): Promise<string> {
  if (Platform.OS !== "web") {
    const { auth, nativeAuth } = await getNativeAuthContext();
    return nativeAuth.verifyPasswordResetCode(auth, code);
  }

  assertConfigured();
  return verifyPasswordResetCode(getClientAuth(), code);
}

export function setPasswordFromResetCode(
  code: string,
  newPassword: string,
): Promise<void> {
  return runAuthProviderLifecycle(() =>
    setPasswordFromResetCodeOnce(code, newPassword),
  );
}

async function setPasswordFromResetCodeOnce(
  code: string,
  newPassword: string,
): Promise<void> {
  if (Platform.OS !== "web") {
    const { auth, nativeAuth } = await getNativeAuthContext();
    await nativeAuth.confirmPasswordReset(auth, code, newPassword);
    return;
  }

  assertConfigured();
  await confirmPasswordReset(getClientAuth(), code, newPassword);
}

/**
 * True only when the current Firebase user actually has an email/password
 * credential to change. Phone- and social-only users (and any state where the
 * Firebase session isn't restored) return false, so the change-password
 * affordance stays hidden for them instead of failing on submit.
 */
export function getEmailPasswordCredentialOwner(): Promise<EmailPasswordCredentialOwner | null> {
  return runAuthProviderLifecycle(getEmailPasswordCredentialOwnerOnce);
}

async function getEmailPasswordCredentialOwnerOnce(): Promise<EmailPasswordCredentialOwner | null> {
  let user: {
    email?: string | null;
    providerData: readonly { providerId?: string | null }[];
    uid: string;
  } | null;
  if (Platform.OS !== "web") {
    try {
      const { auth } = await getNativeAuthContext();
      user = auth.currentUser;
    } catch {
      return null;
    }
  } else {
    if (!isFirebaseConfigured()) {
      return null;
    }
    user = getClientAuth().currentUser;
  }

  if (
    !user?.uid ||
    !user.providerData.some((provider) => provider.providerId === "password")
  ) {
    return null;
  }
  return {
    email: typeof user.email === "string" ? user.email : null,
    uid: user.uid,
  };
}

export async function hasEmailPasswordCredential(): Promise<boolean> {
  return (await getEmailPasswordCredentialOwner()) !== null;
}

/**
 * Update the signed-in Firebase user's password. Firebase throws
 * `auth/requires-recent-login` when the session is stale and
 * `auth/weak-password` for short passwords — both surface to the caller.
 */
export function changeEmailPassword(
  newPassword: string,
  expectedUid?: string,
): Promise<void> {
  return runAuthProviderLifecycle(() =>
    changeEmailPasswordOnce(newPassword, expectedUid),
  );
}

async function changeEmailPasswordOnce(
  newPassword: string,
  expectedUid?: string,
): Promise<void> {
  if (Platform.OS !== "web") {
    const { auth, nativeAuth } = await getNativeAuthContext();
    const user = auth.currentUser;
    if (!user || (expectedUid && user.uid !== expectedUid)) {
      throw Object.assign(new Error("No matching signed-in Firebase user"), {
        code: NO_CURRENT_USER_CODE,
      });
    }
    await nativeAuth.updatePassword(user, newPassword);
    return;
  }

  assertConfigured();
  const user = getClientAuth().currentUser;
  if (!user || (expectedUid && user.uid !== expectedUid)) {
    throw Object.assign(new Error("No matching signed-in Firebase user"), {
      code: NO_CURRENT_USER_CODE,
    });
  }
  await updatePassword(user, newPassword);
}

/**
 * Prove the member still knows their current password by signing the Firebase
 * user in again with it (the Personal Information "change password" step 1,
 * owner, 2026-10-16). A fresh sign-in is also what Firebase asks for before a
 * password change, so step 2's update never meets `requires-recent-login`.
 * Wrong passwords reject with Firebase's own code for the caller to map.
 */
export function confirmEmailPassword(
  currentPassword: string,
  expectedUid?: string,
): Promise<void> {
  return runAuthProviderLifecycle(() =>
    confirmEmailPasswordOnce(currentPassword, expectedUid),
  );
}

function noMatchingUser(): Error {
  return Object.assign(new Error("No matching signed-in Firebase user"), {
    code: NO_CURRENT_USER_CODE,
  });
}

async function confirmEmailPasswordOnce(
  currentPassword: string,
  expectedUid?: string,
): Promise<void> {
  if (Platform.OS !== "web") {
    const { auth, nativeAuth } = await getNativeAuthContext();
    const user = auth.currentUser;
    if (!user?.email || (expectedUid && user.uid !== expectedUid)) {
      throw noMatchingUser();
    }
    await nativeAuth.reauthenticateWithCredential(
      user,
      nativeAuth.EmailAuthProvider.credential(user.email, currentPassword),
    );
    return;
  }

  assertConfigured();
  const user = getClientAuth().currentUser;
  if (!user?.email || (expectedUid && user.uid !== expectedUid)) {
    throw noMatchingUser();
  }
  await reauthenticateWithCredential(
    user,
    EmailAuthProvider.credential(user.email, currentPassword),
  );
}
