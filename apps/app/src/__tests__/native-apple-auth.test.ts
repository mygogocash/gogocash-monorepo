import { beforeEach, describe, expect, it, vi } from "vitest";

// The node lane aliases `react-native` to `react-native-web`, so Platform.OS is
// "web" and the module's iOS guard would reject before any Apple call. Spread the
// real module and override only Platform, so nothing else in the graph breaks.
const platformState = { OS: "ios" };
vi.mock("react-native", async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  Platform: platformState,
}));

const signInAsync = vi.fn();
const isAvailableAsync = vi.fn();

vi.mock("expo-apple-authentication", () => ({
  signInAsync: (...args: unknown[]) => signInAsync(...args),
  isAvailableAsync: (...args: unknown[]) => isAvailableAsync(...args),
  AppleAuthenticationScope: { FULL_NAME: 0, EMAIL: 1 },
}));

const digestStringAsync = vi.fn(
  async (_algorithm: string, data: string) => `sha256(${data})`,
);

vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  digestStringAsync: (...args: [string, string]) => digestStringAsync(...args),
  randomUUID: () => "raw-nonce-fixed",
}));

const credential = vi.fn((options: unknown) => ({
  kind: "apple-credential",
  options,
}));
const OAuthProvider = vi.fn();
const getAuth = vi.fn(() => ({ kind: "rnfb-auth" }));
const signInWithCredential = vi.fn();

// Must be constructible: production calls `new OAuthProvider("apple.com")`, which
// is the canonical RNFB form (AppleAuthProvider.credential is deprecated).
class OAuthProviderMock {
  readonly providerId: string;

  constructor(providerId: string) {
    this.providerId = providerId;
    OAuthProvider(providerId);
  }

  credential(options: unknown) {
    return credential(options);
  }
}

vi.mock("@react-native-firebase/auth", () => ({
  OAuthProvider: OAuthProviderMock,
  getAuth: () => getAuth(),
  signInWithCredential: (...args: unknown[]) => signInWithCredential(...args),
}));

/**
 * App Review Guideline 4.8 shipped Sign in with Apple. The assertions that matter
 * here are the nonce ones: Apple must receive the SHA-256 hash and Firebase the
 * raw string. Swapping them fails at signInWithCredential with
 * auth/invalid-credential — indistinguishable from a misconfigured Apple
 * Developer console, which is exactly why it is pinned rather than trusted.
 */
describe("nativeAppleAuth", () => {
  beforeEach(() => {
    signInAsync.mockReset();
    isAvailableAsync.mockReset();
    credential.mockClear();
    OAuthProvider.mockClear();
    getAuth.mockClear();
    signInWithCredential.mockReset();
    digestStringAsync.mockClear();
    vi.resetModules();
    signInWithCredential.mockResolvedValue({
      user: { getIdToken: async () => "firebase-id-token" },
    });
  });

  it("hands Apple the hashed nonce and Firebase the raw one", async () => {
    signInAsync.mockResolvedValue({
      identityToken: "apple-identity-token",
      fullName: null,
    });

    const { signInWithNativeApple } = await import(
      "@mobile/auth/nativeAppleAuth"
    );
    const result = await signInWithNativeApple();

    expect(result).toEqual({ idToken: "firebase-id-token" });

    // Apple gets the hash — expo-apple-authentication passes `nonce` verbatim to
    // ASAuthorizationAppleIDRequest.nonce and does no hashing of its own.
    expect(signInAsync).toHaveBeenCalledWith(
      expect.objectContaining({ nonce: "sha256(raw-nonce-fixed)" }),
    );
    // Firebase gets the raw value, so it can hash and compare against the claim.
    expect(credential).toHaveBeenCalledWith(
      expect.objectContaining({
        idToken: "apple-identity-token",
        rawNonce: "raw-nonce-fixed",
      }),
    );
    expect(OAuthProvider).toHaveBeenCalledWith("apple.com");
  });

  it("requests name and email scopes", async () => {
    signInAsync.mockResolvedValue({ identityToken: "t", fullName: null });
    const { signInWithNativeApple } = await import(
      "@mobile/auth/nativeAppleAuth"
    );
    await signInWithNativeApple();

    expect(signInAsync).toHaveBeenCalledWith(
      expect.objectContaining({ requestedScopes: [0, 1] }),
    );
  });

  it("omits fullName entirely when Apple sends none", async () => {
    // Apple returns fullName only on the FIRST authorization per Apple ID per
    // app. RNFB only retains a fullName with at least one non-empty field, so the
    // key must be absent rather than null on every later sign-in.
    signInAsync.mockResolvedValue({ identityToken: "t", fullName: null });
    const { signInWithNativeApple } = await import(
      "@mobile/auth/nativeAppleAuth"
    );
    await signInWithNativeApple();

    expect(credential).toHaveBeenCalledTimes(1);
    expect(credential.mock.calls[0]?.[0]).not.toHaveProperty("fullName");
  });

  it("forwards fullName on the first authorization", async () => {
    // iOS stores it as the Firebase displayName at account creation, which is how
    // later sign-ins still carry a name claim after Apple stops sending one.
    const fullName = { givenName: "Somchai", familyName: "R" };
    signInAsync.mockResolvedValue({ identityToken: "t", fullName });
    const { signInWithNativeApple } = await import(
      "@mobile/auth/nativeAppleAuth"
    );
    await signInWithNativeApple();

    expect(credential).toHaveBeenCalledWith(
      expect.objectContaining({ fullName }),
    );
  });

  it("maps a dismissed sheet onto the cancel code the screen already swallows", async () => {
    signInAsync.mockRejectedValue(
      Object.assign(new Error("cancelled"), { code: "ERR_REQUEST_CANCELED" }),
    );
    const { signInWithNativeApple, AppleSignInCancelledError } = await import(
      "@mobile/auth/nativeAppleAuth"
    );

    await expect(signInWithNativeApple()).rejects.toBeInstanceOf(
      AppleSignInCancelledError,
    );
    expect(signInWithCredential).not.toHaveBeenCalled();
  });

  it("uses a fresh nonce per call, so a token cannot be replayed", async () => {
    signInAsync.mockResolvedValue({ identityToken: "t", fullName: null });
    const { signInWithNativeApple } = await import(
      "@mobile/auth/nativeAppleAuth"
    );
    await signInWithNativeApple();
    await signInWithNativeApple();

    expect(digestStringAsync).toHaveBeenCalledTimes(2);
  });

  it("refuses to run off iOS", async () => {
    // expo-apple-authentication has no Android implementation; the provider
    // resolver already hides the button, so reaching here is a programming error
    // and must fail rather than half-run.
    platformState.OS = "android";
    try {
      const { signInWithNativeApple, AppleSignInNotConfiguredError } =
        await import("@mobile/auth/nativeAppleAuth");
      await expect(signInWithNativeApple()).rejects.toBeInstanceOf(
        AppleSignInNotConfiguredError,
      );
      expect(signInAsync).not.toHaveBeenCalled();
    } finally {
      platformState.OS = "ios";
    }
  });

  it("rejects when Apple returns no identity token", async () => {
    signInAsync.mockResolvedValue({ identityToken: null, fullName: null });
    const { signInWithNativeApple } = await import(
      "@mobile/auth/nativeAppleAuth"
    );

    await expect(signInWithNativeApple()).rejects.toThrow(/identity token/i);
    expect(signInWithCredential).not.toHaveBeenCalled();
  });
});
