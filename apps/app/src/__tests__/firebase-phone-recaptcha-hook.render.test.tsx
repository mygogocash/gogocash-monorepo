import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const clearPhoneOtpRecaptcha = vi.fn();
const sendPhoneOtp = vi.fn();
const warmPhoneOtpRecaptcha = vi.fn();

const loadFirebasePhoneAuth = vi.fn();

// The hook reaches firebasePhoneAuth (and the Firebase JS SDK) only through
// this lazy loader, which keeps the SDK out of the web entry chunk.
vi.mock("@mobile/auth/loadFirebaseAuth", () => ({
  loadFirebasePhoneAuth: () => loadFirebasePhoneAuth(),
}));

import { useFirebasePhoneRecaptcha } from "@mobile/auth/useFirebasePhoneRecaptcha";

describe("useFirebasePhoneRecaptcha (web)", () => {
  beforeEach(() => {
    clearPhoneOtpRecaptcha.mockReset();
    sendPhoneOtp.mockReset();
    warmPhoneOtpRecaptcha.mockReset();
    sendPhoneOtp.mockResolvedValue({ confirm: vi.fn() });
    loadFirebasePhoneAuth.mockReset();
    loadFirebasePhoneAuth.mockResolvedValue({
      clearPhoneOtpRecaptcha: (owner?: object) => clearPhoneOtpRecaptcha(owner),
      sendPhoneOtp: (...args: unknown[]) => sendPhoneOtp(...args),
      warmPhoneOtpRecaptcha: (owner?: object) => warmPhoneOtpRecaptcha(owner),
    });
  });

  // The hook caches the module once loaded, so this case must run first,
  // while the module is still unresolved.
  it("skips the warm but still clears when unmounted before the module loads", async () => {
    const hook = renderHook(() => useFirebasePhoneRecaptcha());
    hook.unmount();

    await waitFor(() => expect(clearPhoneOtpRecaptcha).toHaveBeenCalledTimes(1));
    expect(clearPhoneOtpRecaptcha.mock.calls[0]?.[0]).toBeDefined();
    expect(warmPhoneOtpRecaptcha).not.toHaveBeenCalled();
  });

  it("warms recaptcha on mount so send is not the first widget load", async () => {
    const hook = renderHook(() => useFirebasePhoneRecaptcha());
    await waitFor(() => expect(warmPhoneOtpRecaptcha).toHaveBeenCalledTimes(1));
    const owner = warmPhoneOtpRecaptcha.mock.calls[0]?.[0];
    expect(owner).toBeDefined();

    hook.unmount();
    expect(clearPhoneOtpRecaptcha).toHaveBeenCalledExactlyOnceWith(owner);
  });

  it("starts the send synchronously once the module is loaded", async () => {
    const hook = renderHook(() => useFirebasePhoneRecaptcha());
    await waitFor(() => expect(warmPhoneOtpRecaptcha).toHaveBeenCalledTimes(1));

    void hook.result.current.sendPhoneOtpWithRecaptcha("+66812345678");

    expect(sendPhoneOtp).toHaveBeenCalledTimes(1);
    expect(sendPhoneOtp.mock.calls[0]?.slice(0, 2)).toEqual([
      "+66812345678",
      undefined,
    ]);
    expect(loadFirebasePhoneAuth).not.toHaveBeenCalled();
    hook.unmount();
  });

  it("clears only its owned verifier when an older auth screen unmounts", async () => {
    const first = renderHook(() => useFirebasePhoneRecaptcha());
    const second = renderHook(() => useFirebasePhoneRecaptcha());

    await act(async () => {
      await first.result.current.sendPhoneOtpWithRecaptcha("+66811111111");
      await second.result.current.sendPhoneOtpWithRecaptcha("+66822222222");
    });

    const firstOwner = sendPhoneOtp.mock.calls[0]?.[2];
    const secondOwner = sendPhoneOtp.mock.calls[1]?.[2];
    expect(firstOwner).toBeDefined();
    expect(secondOwner).toBeDefined();
    expect(firstOwner).not.toBe(secondOwner);

    expect(clearPhoneOtpRecaptcha).not.toHaveBeenCalled();
    first.unmount();

    expect(clearPhoneOtpRecaptcha).toHaveBeenCalledExactlyOnceWith(firstOwner);

    second.unmount();

    expect(clearPhoneOtpRecaptcha).toHaveBeenNthCalledWith(2, secondOwner);
  });
});
