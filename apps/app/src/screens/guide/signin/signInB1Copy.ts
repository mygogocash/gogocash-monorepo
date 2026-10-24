/**
 * Every new line sign-in B1 adds (owner, 2026-10-24: "B use the current design
 * + B1"), in one place so `signin-b1-model.test.ts` can assert that none of
 * them falls back to English for a Thai or Vietnamese member. Translation is
 * keyed by the English itself (`gogocash-i18n`), so rewording any line here
 * needs its Thai and Vietnamese entries changed in the same edit.
 */
export const SIGN_IN_B1_COPY = {
  welcomeNamed: "Welcome back, {name}",
  lastProvider: "You last signed in with {provider}.",
  lastPhone: "You last signed in with your phone number.",
  lastEmail: "You last signed in with your email.",
  continuePhone: "Continue with phone number",
  continueEmail: "Continue with email",
  anotherWay: "Use another way",
  notYouNamed: "Not {name}? Use another account",
  notYou: "Not you? Use another account",
  keptOnPhone: "Only your first name and sign-in method are kept on this phone.",
  selectCountry: "Select country",
} as const;
