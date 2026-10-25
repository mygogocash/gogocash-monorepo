import {
  applicationDefault,
  cert,
  getApps,
  initializeApp,
  type AppOptions,
  type Credential,
  type ServiceAccount,
} from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';

/**
 * #2781 — the service-account key for privileged Admin calls (deleting a user
 * on account erasure), passed as the key JSON itself. Railway cannot mount a
 * key file for GOOGLE_APPLICATION_CREDENTIALS to point at. Set it on the
 * worker only: token verification needs no credential, so the API does not.
 *
 * The value is never echoed — not in an error, not in a log.
 */
function serviceAccountCredential(
  projectId: string,
  keyVariable:
    | 'FIREBASE_SERVICE_ACCOUNT_JSON'
    | 'FIREBASE_SECONDARY_SERVICE_ACCOUNT_JSON' = 'FIREBASE_SERVICE_ACCOUNT_JSON',
  projectVariable:
    | 'FIREBASE_PROJECT_ID'
    | 'FIREBASE_SECONDARY_PROJECT_ID' = 'FIREBASE_PROJECT_ID',
): Credential | undefined {
  const raw = process.env[keyVariable]?.trim();
  if (!raw) return undefined;

  let parsed: { project_id?: unknown };
  try {
    parsed = JSON.parse(raw) as { project_id?: unknown };
  } catch {
    throw new Error(`${keyVariable} is not valid JSON.`);
  }

  // A key from another project would authenticate, then act on that project's
  // users. Refuse it rather than erase or miss the wrong people.
  const keyProject =
    typeof parsed.project_id === 'string' ? parsed.project_id : '';
  if (keyProject !== projectId) {
    throw new Error(
      `${keyVariable} belongs to project "${keyProject}", but ${projectVariable} is "${projectId}".`,
    );
  }

  return cert(parsed as ServiceAccount);
}

export function getAdminAuth() {
  if (!getApps().length) {
    const projectId = process.env.FIREBASE_PROJECT_ID?.trim();
    if (!projectId) {
      throw new Error(
        'FIREBASE_PROJECT_ID is required for Firebase Admin (phone login token verification).',
      );
    }

    const options: AppOptions = { projectId };
    // Railway has no ambient GCP identity. verifyIdToken only needs projectId +
    // Google's public certs; a credential is needed only for privileged ops.
    const keyCredential = serviceAccountCredential(projectId);
    if (keyCredential) {
      options.credential = keyCredential;
    } else if (process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim()) {
      options.credential = applicationDefault();
    }

    initializeApp(options);
  }
  return getAuth();
}

/**
 * Optional second Firebase project accepted during the beta→production
 * cutover window. While the fleet migrates from the staging Firebase project
 * to production, tokens minted by either project must keep working or every
 * user on a not-yet-updated build is locked out. Unset (or equal to the
 * primary) means no fallback. Remove FIREBASE_SECONDARY_PROJECT_ID once the
 * old builds are retired.
 */
const SECONDARY_APP_NAME = 'cutover-secondary';

export function getSecondaryAdminAuth(): ReturnType<typeof getAuth> | null {
  const secondaryId = process.env.FIREBASE_SECONDARY_PROJECT_ID?.trim();
  const primaryId = process.env.FIREBASE_PROJECT_ID?.trim();
  if (!secondaryId || secondaryId === primaryId) {
    return null;
  }
  const existing = getApps().find((app) => app.name === SECONDARY_APP_NAME);
  if (existing) return getAuth(existing);

  // #2798 — verifying a token needs no key, but removing a login on account
  // erasure does. Worker only, like the primary key.
  const options: AppOptions = { projectId: secondaryId };
  const keyCredential = serviceAccountCredential(
    secondaryId,
    'FIREBASE_SECONDARY_SERVICE_ACCOUNT_JSON',
    'FIREBASE_SECONDARY_PROJECT_ID',
  );
  if (keyCredential) options.credential = keyCredential;
  return getAuth(initializeApp(options, SECONDARY_APP_NAME));
}

/**
 * Verify a Firebase ID token against the PRODUCTION project only. Proof and
 * link flows use this, so a token minted by the staging project is refused by
 * each of them. Sign-in is the one path that accepts the staging project, via
 * verifyFirebaseIdTokenWithProject.
 */
export async function verifyFirebaseIdToken(token: string) {
  return getAdminAuth().verifyIdToken(token);
}

/**
 * Verify a Firebase ID token and report which project verified it. Production
 * is tried first. The staging project is tried only when production rejects,
 * and a token it verifies is reported as 'secondary' so the caller can restrict
 * what that token may do. When both reject, the primary error is what callers
 * see.
 */
export async function verifyFirebaseIdTokenWithProject(
  token: string,
): Promise<{ decoded: DecodedIdToken; project: 'primary' | 'secondary' }> {
  try {
    const decoded = await getAdminAuth().verifyIdToken(token);
    return { decoded, project: 'primary' };
  } catch (primaryError) {
    const secondary = getSecondaryAdminAuth();
    if (!secondary) {
      throw primaryError;
    }
    try {
      const decoded = await secondary.verifyIdToken(token);
      return { decoded, project: 'secondary' };
    } catch {
      throw primaryError;
    }
  }
}
