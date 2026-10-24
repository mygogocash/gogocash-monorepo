/**
 * One-way pins for public production mobile identifiers.
 *
 * These values are intentionally SHA-256 digests: validators can reject a
 * staging/wrong-project identity without committing or printing the raw EAS
 * environment values. The underlying Firebase/Google/PostHog identifiers are
 * public client configuration, not server credentials.
 */
export const APPROVED_PRODUCTION_PUBLIC_VALUE_SHA256 = Object.freeze({
  // Meta app "GoGoCash" (owner supplied 2026-10-24): native Facebook Login, 1.0.12+.
  EXPO_PUBLIC_FACEBOOK_APP_ID:
    "c99ca938cf05c5a7d7c17444f529d9e212dd83a4a8ba2805b765af82f919f6a9",
  // DRAFT: the client token's digest is still to come from the owner
  // (`printf '%s' '<token>' | shasum -a 256`). Until it is pinned the preflight
  // fails closed on every production OTA, which is why this PR merges only with it.
  EXPO_PUBLIC_FIREBASE_API_KEY:
    "efc3be7732004db11590727a9b389de952acb581032eb272c8a4cf37ceb0b04c",
  EXPO_PUBLIC_FIREBASE_APP_ID:
    "dbfb8442a64902115c1225a147463d3623a414b2ae930087efab1601396a4d4d",
  EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID:
    "906d0cf1705ecf497a33ed48f259dcda6720d7eb4298b423d4040d783ba337c0",
  EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID:
    "16cb7018e50ada8c81df38ea7975a42bad25b57cd24a430157c3360a829bba29",
  EXPO_PUBLIC_POSTHOG_KEY:
    "2c490a7168e0de111bb7171d48da187786db5f04bcc5c9a20c40e605a7192778",
});
