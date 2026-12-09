// @vitest-environment happy-dom
import { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import WithdrawUserContactEditor from "./WithdrawUserContactEditor";
import {
  ADMIN_EMAIL_SAVE_DISABLED_CODE,
  ADMIN_EMAIL_SAVE_DISABLED_MESSAGE,
  withdrawUserContactErrorMessage,
} from "@/lib/api/withdrawUserContactApi";
import { handleMockApiRequest } from "@/lib/mockApiCore";
import {
  createContactRow,
  type WithdrawUserEditDraft,
} from "@/lib/withdrawUserContactState";

function EditorHarness({
  initialEmail = "member@example.com",
}: {
  initialEmail?: string;
}) {
  const [userDraft, setUserDraft] = useState<WithdrawUserEditDraft>({
    emailRows: [createContactRow(initialEmail)],
    mobileRows: [createContactRow("+66812345678")],
    fullName: "Member",
    gender: "",
    birthdate: "",
  });

  return (
    <WithdrawUserContactEditor
      userId="u1"
      showMockOtpHint={false}
      userDraft={userDraft}
      setUserDraft={setUserDraft}
      initialEmails={new Set(initialEmail ? [initialEmail] : [])}
      initialMobiles={new Set(["+66812345678"])}
      initialEmailVerified={Boolean(initialEmail)}
      initialMobileVerified
    />
  );
}

describe("WithdrawUserContactEditor (#6335 Option A Part 2)", () => {
  it("shows the refusal explanation, disables adding/editing email, and still lets Remove clear a stored email", () => {
    render(<EditorHarness initialEmail="member@example.com" />);

    expect(
      screen.getByText(ADMIN_EMAIL_SAVE_DISABLED_MESSAGE),
    ).toBeInTheDocument();

    const emailInput = document.getElementById(
      "wd-user-email-0",
    ) as HTMLInputElement;
    expect(emailInput).toBeDisabled();
    expect(emailInput.value).toBe("member@example.com");

    const addEmailButton = screen.getByRole("button", { name: "+ Add email" });
    expect(addEmailButton).toBeDisabled();

    const removeButtons = screen.getAllByRole("button", { name: "Remove" });
    expect(removeButtons[0]).toBeEnabled();
    fireEvent.click(removeButtons[0]);

    const confirmRemove = within(screen.getByRole("dialog")).getByRole(
      "button",
      { name: "Remove" },
    );
    fireEvent.click(confirmRemove);

    expect(
      (document.getElementById("wd-user-email-0") as HTMLInputElement).value,
    ).toBe("");
    expect(screen.getAllByRole("button", { name: "Remove" })[0]).toBeDisabled();
  });

  it("surfaces the API ADMIN_EMAIL_SAVE_DISABLED refusal instead of a generic error", () => {
    expect(
      withdrawUserContactErrorMessage(
        {
          status: 400,
          data: {
            code: ADMIN_EMAIL_SAVE_DISABLED_CODE,
            message: ADMIN_EMAIL_SAVE_DISABLED_MESSAGE,
          },
        },
        "Failed to send OTP",
      ),
    ).toBe(ADMIN_EMAIL_SAVE_DISABLED_MESSAGE);

    expect(
      withdrawUserContactErrorMessage(
        {
          status: 400,
          data: { code: ADMIN_EMAIL_SAVE_DISABLED_CODE },
        },
        "Failed to send OTP",
      ),
    ).toBe(ADMIN_EMAIL_SAVE_DISABLED_MESSAGE);
  });

  it("matches the server ADMIN_EMAIL_SAVE_DISABLED refusal in mockApiCore while allowing clear and unchanged saves", async () => {
    const otpRes = await handleMockApiRequest({
      method: "POST",
      path: ["withdraw", "send-user-contact-otp"],
      searchParams: new URLSearchParams(),
      body: { userId: "u1", channel: "email", target: "new@example.com" },
      role: "super_admin",
    });
    expect(otpRes.status).toBe(400);
    expect(otpRes.body).toMatchObject({
      code: ADMIN_EMAIL_SAVE_DISABLED_CODE,
      message: ADMIN_EMAIL_SAVE_DISABLED_MESSAGE,
    });

    const changeRes = await handleMockApiRequest({
      method: "POST",
      path: ["withdraw", "update-withdraw-user"],
      searchParams: new URLSearchParams(),
      body: { userId: "u1", emails: ["changed@example.com"] },
      role: "super_admin",
    });
    expect(changeRes.status).toBe(400);
    expect(changeRes.body).toMatchObject({
      code: ADMIN_EMAIL_SAVE_DISABLED_CODE,
      message: ADMIN_EMAIL_SAVE_DISABLED_MESSAGE,
    });

    const unchangedRes = await handleMockApiRequest({
      method: "POST",
      path: ["withdraw", "update-withdraw-user"],
      searchParams: new URLSearchParams(),
      body: {
        userId: "u1",
        emails: ["alice@example.com"],
        fullName: "AliceUpdated",
      },
      role: "super_admin",
    });
    expect(unchangedRes.status).toBe(200);

    const clearRes = await handleMockApiRequest({
      method: "POST",
      path: ["withdraw", "update-withdraw-user"],
      searchParams: new URLSearchParams(),
      body: { userId: "u1", emails: [] },
      role: "super_admin",
    });
    expect(clearRes.status).toBe(200);
    expect(
      (clearRes.body as { user: { emails: string[] } }).user.emails,
    ).toEqual([]);
  });
});
