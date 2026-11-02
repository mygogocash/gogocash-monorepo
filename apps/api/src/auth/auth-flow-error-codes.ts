/**
 * #4542: app-authored, stable error codes of the sign-in, phone, email,
 * identity and Terms flows that the app branches on. The global error filter
 * passes only allowlisted codes to the client, so each one must be listed
 * here. Internal reasons (for example PROOF_INVALID, PROOF_SUBJECT_MISMATCH)
 * stay out: they are answered with a public code instead.
 */
export const AUTH_FLOW_ERROR_CODES = [
  // Phone and email change and add proofs, plus the social identity refusal.
  'SOCIAL_LINK_IDENTITY_TAKEN',
  'CURRENT_PHONE_PROOF_REQUIRED',
  // Not listed: the API never sends PHONE_ALREADY_LINKED. The app derives it
  // from a 409 (apps/app/src/auth/phoneLink.ts), and a 409 already reaches the
  // client with its status and message.
  'CURRENT_EMAIL_PROOF_REQUIRED',
  'FRESH_EMAIL_CODE_REQUIRED',
  'NEW_EMAIL_CODE_REQUIRED',
  'NO_CURRENT_PHONE',
  'CURRENT_PHONE_MISMATCH',
  // Thrown only by the held PR #4438 (#2816); the app already reads it.
  'PHONE_SIGN_IN_STALE',
  'FRESH_PHONE_CODE_REQUIRED',
  'ADD_PHONE_PROOF_REQUIRED',
  'SUPPORT_REQUIRED',
  // Admin contact save conflict.
  'MEMBER_CHANGED_DURING_SAVE',
  // Social link and unlink refusals (apps/app/src/auth/socialLinkClient.ts).
  'SOCIAL_LINK_DIFFERENT_ACCOUNT_LINKED',
  'SOCIAL_LINK_PROVIDER_MISMATCH',
  'SOCIAL_UNLINK_NOT_LINKED',
  'SOCIAL_UNLINK_PRIMARY_METHOD',
  'SOCIAL_UNLINK_LAST_METHOD',
  // Sign-in refusals (apps/app/src/auth/firebaseLogin.ts).
  'AGE_ATTESTATION_REQUIRED',
  'PHONE_LINK_REQUIRED',
  'EMAIL_LINK_REQUIRED',
  // A closed (merged) account's phone or password refused by the kept
  // account's own check (#4336). The app shows its generic sign-in copy.
  'MERGED_SIGN_IN_REFUSED',
  // Email change refusals (apps/app/src/auth/emailLink.ts).
  'NO_CURRENT_EMAIL',
  'CURRENT_EMAIL_MISMATCH',
  'CURRENT_PASSWORD_MISMATCH',
  'FRESH_PASSWORD_SIGN_IN_REQUIRED',
  'NEW_EMAIL_PASSWORD_REQUIRED',
  'EMAIL_ALREADY_LINKED',
  'EMAIL_UNCHANGED',
  // Terms re-acceptance answer (apps/app/src/auth/emailLink.ts).
  'TERMS_REACCEPTANCE_REQUIRED',
  // #4417: the "prove it's you" step before an add (POST /auth/reauth/add-sign-in)
  // and the add refusals, plus the email-change step 1, while
  // ADD_SIGN_IN_STEP_UP_ENABLED=1. The app words its copy from these codes.
  'PROOF_PURPOSE_INVALID',
  'PROOF_METHOD_REQUIRED',
  'FRESH_SIGN_IN_REQUIRED',
  'USE_EMAIL_CODE',
  'SIGN_IN_MISMATCH',
  'PROOF_METHOD_NOT_AVAILABLE',
  'ADD_SIGN_IN_PROOF_REQUIRED',
  // #4417 slice 1b: POST /auth/line-login refuses to attach LINE to an
  // existing account found by its email while ADD_SIGN_IN_STEP_UP_ENABLED=1
  // (apps/app/src/auth/lineLogin.ts maps it to its "account-link-failed" copy).
  'LINE_ACCOUNT_CONFLICT',
] as const;
