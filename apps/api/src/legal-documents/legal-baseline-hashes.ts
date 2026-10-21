export const TERMS_2_2_CONTENT_SHA256 =
  '9b59603a1ff3551c7f5d599176f21fc7812552b1d9693c91e8b4df9475387454';
/** Live Mongo 3.1 pin. Readiness still checks this version's row. */
export const PRIVACY_3_1_CONTENT_SHA256 =
  '03bbc1b14af14c45919c3173bede7f218bd14dd5d608b424cc962fc5d1a49ba1';
/**
 * Bundled Privacy Notice 3.3 (#2819: people who open an invitation link
 * without an account). Publish the same bytes via Legal Management. It
 * supersedes 3.2 (#2231, published by Legal Management 2026-09-07, SHA
 * e49519a39273c9cc0eb8ab3219a4b4f3d046a893c5c045dab868bb3b53a1eb04), whose
 * pin is no longer read by the seed or readiness.
 */
export const PRIVACY_3_3_CONTENT_SHA256 =
  '4634efa6552a16e5270d7818ff29c86e96b019b045d28fb8c9eb72ffbb164d6a';
// Published to production 2026-08-17 with founder authorization (#1877).
// Hash of the TRIMMED markdown — the module exports trimmed text because the
// app hashes exactly the bytes it receives, and the production revision was
// realigned to trimmed content (legal_document.baseline_realigned).
export const COOKIE_1_0_CONTENT_SHA256 =
  '356ab172f948700cb8c4d1eafc5fabe5c3bdc49375418a694e72d4f1eced9796';
