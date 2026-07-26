export const learnSsoPendingStorageKey = "gogocash.learn.sso.pending.v1";

export type LearnSsoRequest = {
  state: string;
  codeChallenge: string;
  redirectUri: string;
  promptLogin: boolean;
};

export type LearnSsoAuthorizeResponse = {
  code: string;
  state: string;
  redirectUri: string;
  expiresIn: number;
};

export type LearnSsoLogoutRequest = {
  state: string;
  returnTo: string;
};

export type LearnSsoLogoutResponse = {
  approved: true;
  returnTo: string;
};

const BASE64URL = /^[A-Za-z0-9_-]+$/;

export function getConfiguredLearnOrigin(
  explicitUrl = process.env.EXPO_PUBLIC_LEARN_URL?.trim() ?? "",
  appEnv = process.env.EXPO_PUBLIC_APP_ENV?.trim() ?? "",
  frontendUrl = process.env.EXPO_PUBLIC_FRONTEND_URL?.trim() ?? "",
): string {
  const productionFrontend =
    frontendUrl === "https://gogocash.co" ||
    frontendUrl === "https://app.gogocash.co";
  const previewFrontend = (() => {
    try {
      return new URL(frontendUrl).hostname.includes("preview");
    } catch {
      return false;
    }
  })();
  const fallback =
    appEnv === "production" || productionFrontend
      ? "https://learn.gogocash.co"
      : appEnv === "preview" || appEnv === "staging" || previewFrontend
        ? "https://learn-preview.gogocash.co"
        : "http://localhost:3002";
  try {
    return new URL(explicitUrl || fallback).origin;
  } catch {
    return new URL(fallback).origin;
  }
}

export function parseLearnSsoRequest(
  values: {
    state?: string;
    codeChallenge?: string;
    redirectUri?: string;
    prompt?: string;
  },
  learnOrigin = getConfiguredLearnOrigin(),
): LearnSsoRequest | null {
  const state = values.state?.trim() ?? "";
  const codeChallenge = values.codeChallenge?.trim() ?? "";
  const redirectUri = normalizeLearnCallback(values.redirectUri, learnOrigin);

  if (
    state.length < 16 ||
    state.length > 256 ||
    hasControlCharacter(state) ||
    codeChallenge.length !== 43 ||
    !BASE64URL.test(codeChallenge) ||
    !redirectUri
  ) {
    return null;
  }

  return {
    state,
    codeChallenge,
    redirectUri,
    promptLogin: values.prompt === "login",
  };
}

function hasControlCharacter(value: string): boolean {
  return [...value].some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 31 || codePoint === 127;
  });
}

export function buildLearnSsoReturnUrl(
  request: LearnSsoRequest,
  outcome:
    | { kind: "guest" }
    | { kind: "success"; response: LearnSsoAuthorizeResponse },
): string {
  const redirect = new URL(request.redirectUri);
  redirect.searchParams.set("state", request.state);

  if (outcome.kind === "guest") {
    redirect.searchParams.set("guest", "1");
  } else {
    redirect.searchParams.set("code", outcome.response.code);
  }

  return redirect.toString();
}

export function isValidLearnSsoAuthorizeResponse(
  response: LearnSsoAuthorizeResponse,
  request: LearnSsoRequest,
): boolean {
  return (
    typeof response.code === "string" &&
    response.code.length >= 32 &&
    response.code.length <= 256 &&
    BASE64URL.test(response.code) &&
    response.state === request.state &&
    response.redirectUri === request.redirectUri &&
    response.expiresIn > 0 &&
    response.expiresIn <= 300
  );
}

export function normalizeLearnReturnTo(
  value: string | undefined,
  learnOrigin = getConfiguredLearnOrigin(),
): string | null {
  if (!value || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (
      url.origin !== learnOrigin ||
      url.username ||
      url.password ||
      !["http:", "https:"].includes(url.protocol)
    ) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

export function parseLearnSsoLogoutRequest(
  values: { state?: string; returnTo?: string },
  learnOrigin = getConfiguredLearnOrigin(),
): LearnSsoLogoutRequest | null {
  const state = values.state?.trim() ?? "";
  const returnTo = normalizeLearnReturnTo(values.returnTo, learnOrigin);
  if (
    state.length < 32 ||
    state.length > 256 ||
    !BASE64URL.test(state) ||
    !returnTo
  ) {
    return null;
  }
  return { state, returnTo };
}

export function isValidLearnSsoLogoutResponse(
  response: LearnSsoLogoutResponse,
  request: LearnSsoLogoutRequest,
): boolean {
  return response?.approved === true && response.returnTo === request.returnTo;
}

export async function completeLearnSsoLogout({
  clearSession,
  consume,
  request,
}: {
  clearSession: () => Promise<void>;
  consume: (request: LearnSsoLogoutRequest) => Promise<LearnSsoLogoutResponse>;
  request: LearnSsoLogoutRequest;
}): Promise<string> {
  const response = await consume(request);
  if (!isValidLearnSsoLogoutResponse(response, request)) {
    throw new Error("Invalid Learn SSO logout response");
  }
  await clearSession();
  return request.returnTo;
}

/**
 * Resolve where to send the browser after a Learn-initiated logout.
 *
 * Learn revokes its own session and deletes both cookies BEFORE redirecting to
 * /learn-sso?action=logout, so by the time this runs the customer is already
 * logged out of Learn. A failed consume (expired app session -> 401/403, network
 * blip, unbound grant response) must therefore still land them on the returnTo
 * that `parseLearnSsoLogoutRequest` already validated against the Learn origin —
 * stranding them on the handoff error screen would be a dead end with no way
 * back. The failure is handed to `onFailure` for telemetry, never swallowed.
 *
 * Falling back to `request.returnTo` (not `response.returnTo`) is what keeps the
 * failure path safe: the response is untrusted when it failed validation.
 */
export async function resolveLearnSsoLogoutReturn({
  clearSession,
  consume,
  onFailure,
  request,
}: {
  clearSession: () => Promise<void>;
  consume: (request: LearnSsoLogoutRequest) => Promise<LearnSsoLogoutResponse>;
  onFailure: (error: unknown) => void;
  request: LearnSsoLogoutRequest;
}): Promise<string> {
  try {
    return await completeLearnSsoLogout({ clearSession, consume, request });
  } catch (error) {
    onFailure(error);
    return request.returnTo;
  }
}

export function normalizeLearnLocale(value: string | undefined): "en" | "th" {
  const language = value?.trim().toLowerCase().split("-")[0];
  return language === "th" ? "th" : "en";
}

export function savePendingLearnSsoRequest(
  request: LearnSsoRequest,
  storage: Pick<Storage, "setItem"> | undefined = typeof window !== "undefined"
    ? window.sessionStorage
    : undefined,
): void {
  storage?.setItem(learnSsoPendingStorageKey, JSON.stringify(request));
}

export function takePendingLearnSsoRequest(
  storage:
    Pick<Storage, "getItem" | "removeItem"> | undefined = typeof window !==
  "undefined"
    ? window.sessionStorage
    : undefined,
  learnOrigin = getConfiguredLearnOrigin(),
): LearnSsoRequest | null {
  const stored = storage?.getItem(learnSsoPendingStorageKey);
  storage?.removeItem(learnSsoPendingStorageKey);
  if (!stored) return null;

  try {
    const parsed = JSON.parse(stored) as Partial<LearnSsoRequest>;
    return parseLearnSsoRequest(
      {
        state: parsed.state,
        codeChallenge: parsed.codeChallenge,
        redirectUri: parsed.redirectUri,
        prompt: parsed.promptLogin ? "login" : undefined,
      },
      learnOrigin,
    );
  } catch {
    return null;
  }
}

function normalizeLearnCallback(
  value: string | undefined,
  learnOrigin: string,
): string | null {
  if (!value || value.length > 2048) return null;
  try {
    const url = new URL(value);
    if (
      url.origin !== learnOrigin ||
      url.pathname !== "/auth/learn/callback" ||
      url.search ||
      url.hash ||
      url.username ||
      url.password
    ) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}
