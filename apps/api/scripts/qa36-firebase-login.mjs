// #36 — automate the "real firebase-admin 14 token login" acceptance gate.
//
// Mints a GENUINE Firebase ID token for a dedicated staging QA user via a
// service-account custom-token exchange (Admin SDK createCustomToken ->
// Identity Toolkit signInWithCustomToken), then exercises the exact
// firebase-admin-14 modular paths the ticket cares about against live staging:
//   - POST /auth/log-in   (auth.service.ts -> getAdminAuth().verifyIdToken)
//   - GET  /point         (FirebaseAuthGuard verifying a real Firebase ID token)
//
// The ID token is a real Firebase-signed token (verifyIdToken validates it
// identically to a device login) — NOT a fixture / mock / backend JWT. This
// gives ongoing regression protection for the auth half of #36. The money
// reconciliation half (Part B/C) is already automated in
// apps/api/test/withdraw-balance.e2e-spec.ts and remains an owner spot-check.
//
// Required env (set as CI secrets; the check SKIPS cleanly when any is absent):
//   QA_FIREBASE_SERVICE_ACCOUNT  service-account JSON for the STAGING Firebase
//                                project (must match the API's FIREBASE_PROJECT_ID).
//   QA_FIREBASE_WEB_API_KEY      the staging web API key (Identity Toolkit).
//   QA_FIREBASE_UID              Firebase uid of an EXISTING, dedicated staging
//                                QA user (so auth_flow=login, not a new account).
// Optional:
//   STAGING_API_URL              defaults to https://api-staging.gogocash.co
//
// Never logs the custom token, ID token, backend JWT, or any raw response — only
// non-secret acceptance fields + HTTP codes.

import admin from 'firebase-admin';

const {
  QA_FIREBASE_SERVICE_ACCOUNT,
  QA_FIREBASE_WEB_API_KEY,
  QA_FIREBASE_UID,
  STAGING_API_URL = 'https://api-staging.gogocash.co',
} = process.env;

const required = {
  QA_FIREBASE_SERVICE_ACCOUNT,
  QA_FIREBASE_WEB_API_KEY,
  QA_FIREBASE_UID,
};
for (const [name, value] of Object.entries(required)) {
  if (!value || !value.trim()) {
    console.log(
      `Skipping #36 firebase token-login check — ${name} is not set. ` +
        `Add the QA_FIREBASE_* secrets to enable it.`,
    );
    process.exit(0);
  }
}

const fail = (message) => {
  console.error(`::error::${message}`);
  process.exit(1);
};

function parseServiceAccount(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    fail('QA_FIREBASE_SERVICE_ACCOUNT is not valid JSON.');
  }
}

async function main() {
  const serviceAccount = parseServiceAccount(QA_FIREBASE_SERVICE_ACCOUNT);
  admin.initializeApp({ credential: admin.credential.cert(serviceAccount) });

  // 1) Mint a genuine Firebase ID token for the dedicated QA uid.
  const customToken = await admin.auth().createCustomToken(QA_FIREBASE_UID);
  const exchange = await fetch(
    `https://identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=${encodeURIComponent(QA_FIREBASE_WEB_API_KEY)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: customToken, returnSecureToken: true }),
    },
  );
  if (!exchange.ok) {
    fail(`signInWithCustomToken failed: HTTP ${exchange.status}`);
  }
  const { idToken } = await exchange.json();
  if (typeof idToken !== 'string' || !idToken) {
    fail('signInWithCustomToken returned no idToken.');
  }

  // 2) POST /auth/log-in — verifyIdToken path; must 2xx + return a backend JWT.
  const login = await fetch(`${STAGING_API_URL}/auth/log-in`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ country: 'TH', pathname: '/login' }),
  });
  const loginBody = await login.json().catch(() => ({}));
  console.log(`POST /auth/log-in -> ${login.status}`);
  console.log(
    JSON.stringify({
      auth_flow: loginBody.auth_flow,
      is_new_user: loginBody.is_new_user,
      has_backend_token: typeof loginBody.token === 'string',
      user_id_present: typeof loginBody?.user?._id === 'string',
    }),
  );
  if (login.status !== 200 && login.status !== 201) {
    fail(`/auth/log-in returned HTTP ${login.status} (expected 2xx).`);
  }
  if (typeof loginBody.token !== 'string') {
    fail('/auth/log-in did not return a backend token.');
  }
  if (loginBody.is_new_user === true) {
    // The mechanism worked, but the uid was not a pre-existing QA account, so it
    // has no ledger baseline for the money spot-check. Warn, don't fail.
    console.log(
      '::warning::QA_FIREBASE_UID resolved to a NEW account — auth path is ' +
        'verified, but use a pre-existing QA uid for the ledger baseline.',
    );
  }

  // 3) GET /point — FirebaseAuthGuard accepts a genuine Firebase ID token.
  const point = await fetch(`${STAGING_API_URL}/point`, {
    headers: { Authorization: `Bearer ${idToken}` },
  });
  console.log(`GET /point -> ${point.status}`);
  if (point.status !== 200) {
    fail(`/point returned HTTP ${point.status} with a real Firebase ID token.`);
  }

  console.log(
    '#36 firebase-admin 14 real-token login: PASS (verifyIdToken + FirebaseAuthGuard).',
  );
}

main().catch((err) => {
  fail(`Unexpected failure: ${err?.message ?? err}`);
});
