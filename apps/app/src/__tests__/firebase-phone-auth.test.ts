// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearPhoneOtpRecaptcha,
  FIREBASE_NATIVE_RECAPTCHA_REQUIRED_MESSAGE,
  sendPhoneOtp,
  warmPhoneOtpRecaptcha,
} from "@mobile/auth/firebasePhoneAuth";
import { FIREBASE_NOT_CONFIGURED_CODE } from "@mobile/auth/authSendErrorKind";

const platformOS = vi.hoisted(() => ({ current: "web" as string }));
const recaptchaMockState = vi.hoisted(() => ({
  delayedInjections: [] as Array<() => void>,
  mode: "sync" as "sync" | "manual" | "throw",
}));

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return platformOS.current;
    },
  },
}));

const signInWithPhoneNumber = vi.fn();
const initializeRecaptchaConfig = vi.fn();
const recaptchaVerifierCtor = vi.fn();
const recaptchaVerifierClear = vi.fn();
const recaptchaVerifierRender = vi.fn();

vi.mock("firebase/auth", () => ({
  RecaptchaVerifier: class RecaptchaVerifier {
    clear = recaptchaVerifierClear;
    render = recaptchaVerifierRender;
    constructor(...args: unknown[]) {
      recaptchaVerifierCtor(...args);
      if (recaptchaMockState.mode === "throw") {
        throw new Error("constructor failed");
      }

      const container = args[1];
      const parameters = args[2] as { badge?: string } | undefined;
      if (container instanceof HTMLElement) {
        const inject = () => {
          // With `badge: "inline"`, Google's visible iframe is owned by the
          // container passed to RecaptchaVerifier instead of a body-level,
          // fixed bottom-right wrapper.
          const badge = document.createElement("div");
          badge.className = "grecaptcha-badge";
          badge.dataset.style = parameters?.badge ?? "bottomright";
          const frame = document.createElement("iframe");
          frame.title = "reCAPTCHA";
          frame.setAttribute("src", "about:blank#/recaptcha/enterprise/anchor");
          badge.appendChild(frame);
          container.appendChild(badge);
        };

        if (recaptchaMockState.mode === "sync") inject();
        else recaptchaMockState.delayedInjections.push(inject);
      }
    }
  },
  signInWithPhoneNumber: (...args: unknown[]) => signInWithPhoneNumber(...args),
  initializeRecaptchaConfig: (...args: unknown[]) =>
    initializeRecaptchaConfig(...args),
}));

const getClientAuth = vi.fn(() => ({ kind: "auth" }));
const isFirebaseConfigured = vi.fn(() => true);

vi.mock("@mobile/auth/firebaseClient", () => ({
  getClientAuth: () => getClientAuth(),
  isFirebaseConfigured: () => isFirebaseConfigured(),
}));

function runDelayedRecaptchaInjections(): void {
  for (const inject of recaptchaMockState.delayedInjections.splice(0)) {
    inject();
  }
}

function appendFirebaseShapedBadge(
  root: Element,
  style = "bottomright",
): HTMLElement {
  const badge = document.createElement("div");
  badge.className = "grecaptcha-badge";
  badge.dataset.style = style;
  if (style === "none") badge.style.visibility = "hidden";
  const frame = document.createElement("iframe");
  frame.title = "reCAPTCHA";
  frame.setAttribute("src", "about:blank#/recaptcha/enterprise/anchor");
  badge.appendChild(frame);
  root.appendChild(badge);
  return badge;
}

describe("firebasePhoneAuth > sendPhoneOtp", () => {
  beforeEach(() => {
    clearPhoneOtpRecaptcha();
    document.getElementById("gogocash-phone-recaptcha-placement")?.remove();
    platformOS.current = "web";
    recaptchaMockState.delayedInjections.length = 0;
    recaptchaMockState.mode = "sync";
    signInWithPhoneNumber.mockReset();
    initializeRecaptchaConfig.mockReset();
    recaptchaVerifierCtor.mockReset();
    recaptchaVerifierClear.mockReset();
    recaptchaVerifierRender.mockReset();
    isFirebaseConfigured.mockReturnValue(true);
    signInWithPhoneNumber.mockResolvedValue({ confirm: vi.fn() });
    initializeRecaptchaConfig.mockResolvedValue(undefined);
    recaptchaVerifierRender.mockResolvedValue(1);
    document.body.innerHTML = "";
  });

  it("given native platform without an application verifier > then throws a clear error", async () => {
    platformOS.current = "android";

    await expect(sendPhoneOtp("+66812345678")).rejects.toThrow(
      FIREBASE_NATIVE_RECAPTCHA_REQUIRED_MESSAGE,
    );
    expect(signInWithPhoneNumber).not.toHaveBeenCalled();
  });

  it("given native platform with an application verifier > then calls signInWithPhoneNumber with it", async () => {
    platformOS.current = "ios";
    const verifier = { type: "recaptcha", verify: vi.fn() };

    await sendPhoneOtp("+66812345678", verifier);

    expect(signInWithPhoneNumber).toHaveBeenCalledWith(
      getClientAuth(),
      "+66812345678",
      verifier,
    );
  });

  it("given Firebase is not configured > then throws with the not-configured code", async () => {
    platformOS.current = "android";
    isFirebaseConfigured.mockReturnValue(false);
    const verifier = { type: "recaptcha", verify: vi.fn() };

    await expect(sendPhoneOtp("+66812345678", verifier)).rejects.toMatchObject({
      code: FIREBASE_NOT_CONFIGURED_CODE,
    });
  });

  it("given successful web sends > then reuses one owned verifier until owner cleanup", async () => {
    await sendPhoneOtp("+66812345678");
    await sendPhoneOtp("+66812345678");

    expect(
      document.querySelector('[data-gogocash-recaptcha="phone-otp"]'),
    ).not.toBeNull();
    expect(document.querySelector(".grecaptcha-badge")).not.toBeNull();
    expect(recaptchaVerifierCtor).toHaveBeenCalledTimes(1);
    expect(recaptchaVerifierCtor).toHaveBeenCalledWith(
      getClientAuth(),
      expect.any(HTMLElement),
      { badge: "inline", size: "invisible" },
    );
    expect(recaptchaVerifierClear).not.toHaveBeenCalled();
    expect(signInWithPhoneNumber).toHaveBeenCalledTimes(2);

    clearPhoneOtpRecaptcha();
    expect(
      document.querySelector('[data-gogocash-recaptcha="phone-otp"]'),
    ).toBeNull();
    expect(document.querySelector(".grecaptcha-badge")).toBeNull();
    expect(recaptchaVerifierClear).toHaveBeenCalledTimes(1);
  });

  it("given a warmed verifier > then send does not construct another", async () => {
    warmPhoneOtpRecaptcha();
    expect(recaptchaVerifierCtor).toHaveBeenCalledTimes(1);
    expect(initializeRecaptchaConfig).toHaveBeenCalledTimes(1);
    expect(initializeRecaptchaConfig).toHaveBeenCalledWith(getClientAuth());
    expect(recaptchaVerifierRender).toHaveBeenCalledTimes(1);

    await sendPhoneOtp("+66812345678");

    expect(recaptchaVerifierCtor).toHaveBeenCalledTimes(1);
    expect(initializeRecaptchaConfig).toHaveBeenCalledTimes(1);
    expect(signInWithPhoneNumber).toHaveBeenCalledTimes(1);
    expect(recaptchaVerifierClear).not.toHaveBeenCalled();
  });

  it("given native platform > then warm does not load web recaptcha", () => {
    platformOS.current = "android";
    warmPhoneOtpRecaptcha();
    expect(recaptchaVerifierCtor).not.toHaveBeenCalled();
    expect(initializeRecaptchaConfig).not.toHaveBeenCalled();
    expect(recaptchaVerifierRender).not.toHaveBeenCalled();
  });

  it("given warm render rejects > then does not throw", async () => {
    recaptchaVerifierRender.mockRejectedValueOnce(new Error("render failed"));
    initializeRecaptchaConfig.mockRejectedValueOnce(new Error("config failed"));

    expect(() => warmPhoneOtpRecaptcha()).not.toThrow();
    await Promise.resolve();
    expect(recaptchaVerifierCtor).toHaveBeenCalledTimes(1);
  });

  it("given a failed web send > then removes the inline badge and owned container", async () => {
    signInWithPhoneNumber.mockRejectedValueOnce(new Error("send failed"));

    await expect(sendPhoneOtp("+66812345678")).rejects.toThrow("send failed");

    expect(recaptchaVerifierClear).toHaveBeenCalledTimes(1);
    expect(
      document.querySelector('[data-gogocash-recaptcha="phone-otp"]'),
    ).toBeNull();
    expect(document.querySelector(".grecaptcha-badge")).toBeNull();
  });

  it("given overlapping sends > serializes provider state and clears each owned verifier", async () => {
    let resolveFirst!: (value: { confirm: ReturnType<typeof vi.fn> }) => void;
    let resolveSecond!: (value: { confirm: ReturnType<typeof vi.fn> }) => void;
    const firstResult = new Promise<{ confirm: ReturnType<typeof vi.fn> }>(
      (resolve) => {
        resolveFirst = resolve;
      },
    );
    const secondResult = new Promise<{ confirm: ReturnType<typeof vi.fn> }>(
      (resolve) => {
        resolveSecond = resolve;
      },
    );
    signInWithPhoneNumber
      .mockImplementationOnce(() => firstResult)
      .mockImplementationOnce(() => secondResult);
    const firstOwner = {};
    const secondOwner = {};

    const firstSend = sendPhoneOtp("+66812345678", undefined, firstOwner);
    const secondSend = sendPhoneOtp("+66812345678", undefined, secondOwner);

    try {
      await vi.waitFor(() => {
        expect(signInWithPhoneNumber).toHaveBeenCalledTimes(1);
      });
      expect(
        document.querySelectorAll('.grecaptcha-badge[data-style="inline"]'),
      ).toHaveLength(1);
      clearPhoneOtpRecaptcha(firstOwner);
      expect(
        document.querySelectorAll('.grecaptcha-badge[data-style="inline"]'),
      ).toHaveLength(0);
      expect(recaptchaVerifierClear).toHaveBeenCalledTimes(1);

      resolveFirst({ confirm: vi.fn() });
      await firstSend;
      await vi.waitFor(() => {
        expect(signInWithPhoneNumber).toHaveBeenCalledTimes(2);
      });
      expect(
        document.querySelectorAll('.grecaptcha-badge[data-style="inline"]'),
      ).toHaveLength(1);

      resolveSecond({ confirm: vi.fn() });
      await secondSend;
      expect(
        document.querySelectorAll('.grecaptcha-badge[data-style="inline"]'),
      ).toHaveLength(1);
      expect(recaptchaVerifierClear).toHaveBeenCalledTimes(1);
      clearPhoneOtpRecaptcha(secondOwner);
      expect(
        document.querySelectorAll('.grecaptcha-badge[data-style="inline"]'),
      ).toHaveLength(0);
      expect(recaptchaVerifierClear).toHaveBeenCalledTimes(2);
    } finally {
      resolveFirst({ confirm: vi.fn() });
      resolveSecond({ confirm: vi.fn() });
      await Promise.allSettled([firstSend, secondSend]);
    }
  });

  it("given an unrelated CAPTCHA mounts during a phone send > then phone cleanup preserves it", async () => {
    let resolveSend: (value: {
      confirm: ReturnType<typeof vi.fn>;
    }) => void = () => {};
    signInWithPhoneNumber.mockImplementationOnce(
      () =>
        new Promise<{ confirm: ReturnType<typeof vi.fn> }>((resolve) => {
          resolveSend = resolve;
        }),
    );
    const send = sendPhoneOtp("+66812345678");
    try {
      await vi.waitFor(() => {
        expect(signInWithPhoneNumber).toHaveBeenCalledTimes(1);
      });
      const unrelatedRoot = document.createElement("div");
      unrelatedRoot.dataset.owner = "unrelated-firebase-flow";
      const unrelatedBadge = appendFirebaseShapedBadge(unrelatedRoot);
      const unrelatedForm = document.createElement("form");
      unrelatedRoot.appendChild(unrelatedForm);
      document.body.appendChild(unrelatedRoot);

      resolveSend({ confirm: vi.fn() });
      await send;

      expect(document.body.contains(unrelatedRoot)).toBe(true);
      expect(unrelatedRoot.contains(unrelatedBadge)).toBe(true);
      expect(unrelatedRoot.contains(unrelatedForm)).toBe(true);
    } finally {
      resolveSend({ confirm: vi.fn() });
      await Promise.allSettled([send]);
    }
  });

  it("given Firebase's separate Enterprise widget is hidden > then phone cleanup leaves it provider-managed", async () => {
    const providerRoot = document.createElement("div");
    const providerBadge = appendFirebaseShapedBadge(providerRoot, "none");
    document.body.appendChild(providerRoot);

    await sendPhoneOtp("+66812345678");

    expect(document.body.contains(providerRoot)).toBe(true);
    expect(providerRoot.contains(providerBadge)).toBe(true);
    expect(providerBadge.style.visibility).toBe("hidden");
  });

  it("given owner cleanup happens before inline rendering > then delayed content stays detached", async () => {
    recaptchaMockState.mode = "manual";
    let resolveSend: (value: {
      confirm: ReturnType<typeof vi.fn>;
    }) => void = () => {};
    signInWithPhoneNumber.mockImplementationOnce(
      () =>
        new Promise<{ confirm: ReturnType<typeof vi.fn> }>((resolve) => {
          resolveSend = resolve;
        }),
    );
    const owner = {};
    const send = sendPhoneOtp("+66812345678", undefined, owner);
    try {
      await vi.waitFor(() => {
        expect(signInWithPhoneNumber).toHaveBeenCalledTimes(1);
      });
      clearPhoneOtpRecaptcha(owner);
      runDelayedRecaptchaInjections();
      expect(
        document.querySelector('[data-gogocash-recaptcha="phone-otp"]'),
      ).toBeNull();
      expect(document.querySelector(".grecaptcha-badge")).toBeNull();

      resolveSend({ confirm: vi.fn() });
      await send;
      expect(recaptchaVerifierClear).toHaveBeenCalledTimes(1);
    } finally {
      resolveSend({ confirm: vi.fn() });
      await Promise.allSettled([send]);
    }
  });

  it("given the verifier constructor fails > then removes its owned container", async () => {
    recaptchaMockState.mode = "throw";

    await expect(sendPhoneOtp("+66812345678")).rejects.toThrow(
      "constructor failed",
    );

    expect(
      document.querySelector('[data-gogocash-recaptcha="phone-otp"]'),
    ).toBeNull();
    expect(signInWithPhoneNumber).not.toHaveBeenCalled();
  });

  it("positions owned and Enterprise verifiers above the mobile bottom nav", async () => {
    await sendPhoneOtp("+66812345678");

    const style = document.getElementById("gogocash-phone-recaptcha-placement");
    expect(style?.textContent).toContain(
      '[data-gogocash-recaptcha="phone-otp"]',
    );
    expect(style?.textContent).toContain("@media (max-width: 1023px)");
    expect(style?.textContent).toContain(
      "bottom: calc(104px + env(safe-area-inset-bottom, 0px)) !important",
    );
    expect(style?.textContent).toContain(
      '.grecaptcha-badge[data-style="bottomright"]',
    );
  });
});

describe("firebasePhoneAuth > confirmPhoneOtp", () => {
  beforeEach(() => {
    // Default to web: the routing branch is gated on platform, and most confirm
    // paths run in the web bundle. Native tests opt in explicitly below.
    platformOS.current = "web";
    vi.resetModules();
    vi.doUnmock("@mobile/auth/nativePhoneAuth");
  });

  it("given a valid confirmation > then returns the Firebase ID token", async () => {
    const confirm = vi.fn().mockResolvedValue({
      user: { getIdToken: vi.fn().mockResolvedValue("firebase-id-token") },
    });

    const { confirmPhoneOtp } = await import("@mobile/auth/firebasePhoneAuth");

    // No cast: confirmPhoneOtp accepts the minimal PhoneOtpConfirmation shape,
    // which both firebase/auth (web) and @react-native-firebase/auth (native)
    // confirmations satisfy structurally.
    await expect(confirmPhoneOtp({ confirm }, "123456")).resolves.toEqual({
      idToken: "firebase-id-token",
    });
    expect(confirm).toHaveBeenCalledWith("123456");
  });

  it("given confirm resolves null (RNFB contract) > then throws a clear error, not a null crash", async () => {
    // @react-native-firebase/auth types confirm() as Promise<UserCredential | null>.
    const confirm = vi.fn().mockResolvedValue(null);

    const { confirmPhoneOtp, PHONE_OTP_NO_CREDENTIAL_MESSAGE } =
      await import("@mobile/auth/firebasePhoneAuth");

    expect(PHONE_OTP_NO_CREDENTIAL_MESSAGE).toBe(
      "Phone sign-in did not return a credential.",
    );
    await expect(confirmPhoneOtp({ confirm }, "123456")).rejects.toThrow(
      "Phone sign-in did not return a credential.",
    );
  });

  it("given native confirmation with verificationId > then confirms via credential path, not confirm()", async () => {
    platformOS.current = "ios";
    const confirm = vi
      .fn()
      .mockRejectedValue(new Error("confirm() must not be used"));
    const confirmNativePhoneOtp = vi.fn().mockResolvedValue({
      idToken: "credential-path-token",
    });
    vi.doMock("@mobile/auth/nativePhoneAuth", () => ({
      confirmNativePhoneOtp: (...args: unknown[]) =>
        confirmNativePhoneOtp(...args),
    }));

    const { confirmPhoneOtp } = await import("@mobile/auth/firebasePhoneAuth");

    await expect(
      confirmPhoneOtp(
        { confirm, verificationId: "native-verification-id" },
        "654321",
      ),
    ).resolves.toEqual({ idToken: "credential-path-token" });
    expect(confirmNativePhoneOtp).toHaveBeenCalledWith(
      { confirm, verificationId: "native-verification-id" },
      "654321",
      {},
    );
    expect(confirm).not.toHaveBeenCalled();
  });

  it("given freshSignIn on a phone app > then passes it to the native confirm (#3665)", async () => {
    platformOS.current = "android";
    const confirmNativePhoneOtp = vi
      .fn()
      .mockResolvedValue({ idToken: "fresh-code-token" });
    vi.doMock("@mobile/auth/nativePhoneAuth", () => ({
      confirmNativePhoneOtp: (...args: unknown[]) =>
        confirmNativePhoneOtp(...args),
    }));

    const { confirmPhoneOtp } = await import("@mobile/auth/firebasePhoneAuth");
    const confirmation = {
      confirm: vi.fn(),
      verificationId: "native-verification-id",
    };

    await expect(
      confirmPhoneOtp(confirmation, "654321", { freshSignIn: true }),
    ).resolves.toEqual({ idToken: "fresh-code-token" });
    expect(confirmNativePhoneOtp).toHaveBeenCalledWith(confirmation, "654321", {
      freshSignIn: true,
    });
  });

  it("given a WEB confirmation that also carries a verificationId > then confirms via confirm(), never the native import", async () => {
    // firebase/auth's Web ConfirmationResult exposes `verificationId` too, so the
    // field alone must NOT route web through @react-native-firebase/auth — that
    // native module is absent from the web bundle and its import throws
    // NATIVE_PHONE_AUTH_UNAVAILABLE, breaking 100% of web phone-OTP confirms.
    platformOS.current = "web";
    const confirm = vi.fn().mockResolvedValue({
      user: { getIdToken: vi.fn().mockResolvedValue("web-firebase-id-token") },
    });
    const confirmNativePhoneOtp = vi.fn();
    vi.doMock("@mobile/auth/nativePhoneAuth", () => ({
      confirmNativePhoneOtp: (...args: unknown[]) =>
        confirmNativePhoneOtp(...args),
    }));

    const { confirmPhoneOtp } = await import("@mobile/auth/firebasePhoneAuth");

    await expect(
      confirmPhoneOtp(
        { confirm, verificationId: "web-sdk-verification-id" },
        "123456",
      ),
    ).resolves.toEqual({ idToken: "web-firebase-id-token" });
    expect(confirm).toHaveBeenCalledWith("123456");
    expect(confirmNativePhoneOtp).not.toHaveBeenCalled();
  });
});

describe("invisible captcha wiring (source signals)", () => {
  it("the auth screen does not mount or preload an always-visible captcha", async () => {
    const { readFileSync } = await import("node:fs");
    const { resolve } = await import("node:path");
    const screenSource = readFileSync(
      resolve(__dirname, "../screens/CustomerAuthScreen.tsx"),
      "utf8",
    );

    expect(screenSource).not.toContain("RECAPTCHA_INLINE_CONTAINER_ID");
    expect(screenSource).not.toContain("preloadInlineRecaptcha");
  });
});
