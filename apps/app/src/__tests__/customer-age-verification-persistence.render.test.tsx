import { createElement } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { persistVerifiedBirthdate } from "@mobile/account/ageVerificationResource";
import { useStoredAgeVerification } from "@mobile/account/useStoredAgeVerification";
import { getMobileEnv } from "@mobile/config/env";
import { CustomerAgeVerificationScreen } from "@mobile/screens/CustomerAgeVerificationScreen";

// The bug: the age gate only ever set local React state, so a verified user was re-prompted on
// every visit. These drive the screen against a controllable "stored verification" + a controllable
// persist call, covering the four outcomes that matter: already verified (never ask again), a
// profile read that failed (ask, never assume), a save that worked, and a save that failed (tell
// the user instead of silently pretending).
vi.mock("@mobile/account/useStoredAgeVerification", () => ({
  useStoredAgeVerification: vi.fn(),
}));

vi.mock("@mobile/account/ageVerificationResource", () => ({
  persistVerifiedBirthdate: vi.fn(),
}));

const AGE_TEST_IDENTITY = {
  accessToken: "age-user-token",
  accountId: "age-user",
} as const;

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({
    _id: AGE_TEST_IDENTITY.accountId,
    access_token: AGE_TEST_IDENTITY.accessToken,
  }),
}));

vi.mock("@mobile/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/config/env")>();
  return { ...actual, getMobileEnv: vi.fn(actual.getMobileEnv) };
});

const BACKEND_ENV = {
  accountDataSource: "backend" as const,
  apiUrl: "https://api.test",
  appEnv: "staging",
  frontendUrl: "https://app.test",
  posthogHost: "",
  posthogKey: "",
  gaMeasurementId: "",
  sentryDsn: "",
};

function mockStored(state: {
  isLoading?: boolean;
  verifiedBirthdate?: string | null;
}): void {
  vi.mocked(useStoredAgeVerification).mockReturnValue({
    isLoading: state.isLoading ?? false,
    verifiedBirthdate: state.verifiedBirthdate ?? null,
  });
}

describe("CustomerAgeVerificationScreen (persisted verification)", () => {
  beforeEach(() => {
    vi.mocked(getMobileEnv).mockReturnValue(BACKEND_ENV);
    vi.mocked(persistVerifiedBirthdate).mockResolvedValue();
    mockStored({});
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("given a persisted verified birth date > then shows the verified state and never re-prompts", () => {
    mockStored({ verifiedBirthdate: "01-01-1990" });
    render(createElement(CustomerAgeVerificationScreen));

    expect(
      screen.getByText(
        "Your age is already verified. You will not be asked again.",
      ),
    ).toBeTruthy();
    /*
     * #1425 — a completed verification is a status, not a form.
     *
     * This used to assert a DISABLED "Birth date" input plus a disabled button
     * relabelled "Verification complete", which reads as an action the member
     * failed to finish. The form is no longer built once verified, so the
     * assertions move to what the member should now see: the outcome and the
     * date it was based on.
     */
    expect(screen.getByText("Verification complete")).toBeTruthy();
    expect(screen.getByText(/Verified birth date: /)).toBeTruthy();
    // No form controls remain — nothing to re-submit, nothing to disable.
    expect(screen.queryByLabelText("Birth date")).toBeNull();
    expect(screen.queryByText("Verify")).toBeNull();
  });

  it("given the profile read is still in flight > then does not prompt yet", () => {
    mockStored({ isLoading: true });
    render(createElement(CustomerAgeVerificationScreen));

    expect(screen.getByText("Checking your age verification…")).toBeTruthy();
  });

  it("given the profile read failed > then asks again instead of assuming verified", () => {
    // useStoredAgeVerification collapses every failure to verifiedBirthdate: null.
    mockStored({ verifiedBirthdate: null });
    render(createElement(CustomerAgeVerificationScreen));

    expect(screen.getByText("Verify")).toBeTruthy();
    fireEvent.click(screen.getByText("Verify"));
    expect(
      screen.getByText("Please enter your birth date, then tap Verify."),
    ).toBeTruthy();
  });

  it("given a valid birth date in backend mode > then persists the ISO birthdate", async () => {
    render(createElement(CustomerAgeVerificationScreen));

    fireEvent.change(screen.getByLabelText("Birth date"), {
      target: { value: "1990-01-01" },
    });
    fireEvent.click(screen.getByText("Verify"));

    await waitFor(() =>
      expect(persistVerifiedBirthdate).toHaveBeenCalledWith(
        "https://api.test",
        "1990-01-01",
        AGE_TEST_IDENTITY,
      ),
    );
    // Both the button label and the status line read "Verification complete" once the save lands.
    expect((await screen.findAllByText("Verification complete")).length).toBe(
      2,
    );
  });

  it("given the save fails > then tells the user and leaves them able to retry", async () => {
    vi.mocked(persistVerifiedBirthdate).mockRejectedValue(
      new Error("network down"),
    );
    render(createElement(CustomerAgeVerificationScreen));

    fireEvent.change(screen.getByLabelText("Birth date"), {
      target: { value: "1990-01-01" },
    });
    fireEvent.click(screen.getByText("Verify"));

    expect(
      await screen.findByText(
        "We could not save your verification. Please try again.",
      ),
    ).toBeTruthy();
    // Never claim success on a failed write: the control stays actionable.
    expect(screen.getByText("Verify")).toBeTruthy();
  });
});
