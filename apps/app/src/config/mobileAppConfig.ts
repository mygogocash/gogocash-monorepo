export const appIdentity = {
  displayName: "GoGoCash",
  scheme: "gogocash",
  iosBundleIdentifier: "co.gogocash.app",
  androidPackage: "co.gogocash.app",
} as const;

export const deepLinkRoutes = {
  login: "gogocash://login",
  authCallback: "gogocash://auth/callback",
  shopDetail: "gogocash://shop/:id",
  quest: "gogocash://quest",
  profile: "gogocash://profile",
  wallet: "gogocash://wallet",
  withdraw: "gogocash://withdraw",
  gototrack: "gogocash://gototrack",
  gototrackActivation: "gogocash://gototrack/activate",
} as const;

export const envDefaults = {
  // FAIL SAFE, not fail convenient. This used to default to "fixtures", so a
  // deploy that simply forgot EXPO_PUBLIC_ACCOUNT_DATA_SOURCE served hardcoded
  // mock money — and because appEnv also defaults to "staging" below, the
  // production guard in config/env.ts never armed to catch it. Defaulting to the
  // real backend means a missing variable degrades to real data (or a visible
  // failure), never to silent fiction. Fixtures remain available by setting the
  // variable explicitly.
  accountDataSource: "backend",
  apiUrl: "https://api-staging.gogocash.co",
  appEnv: "staging",
  frontendUrl: "https://app-staging.gogocash.co",
} as const;

export const mobileSessionFields = [
  "_id",
  "email",
  "username",
  "access_token",
  "refresh_token",
  "wallet",
  "region",
  "market",
  "mobile",
  "birthdate",
  "gender",
  "id_telegram",
  "provider",
  "is_new_user",
  "auth_flow",
  "avatar_url",
  "membership_tier",
  "has_email_password",
] as const;

export type MobileSessionField = (typeof mobileSessionFields)[number];
