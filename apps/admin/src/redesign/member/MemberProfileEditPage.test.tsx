// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import MemberProfileEditPage from "./MemberProfileEditPage";
import { memberLinks } from "./memberLinks";
import type { MemberUser } from "./memberModel";

const h = vi.hoisted(() => ({
  push: vi.fn(),
  update: vi.fn(),
  sendOtp: vi.fn(),
  verifyOtp: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: h.push }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock("react-hot-toast", () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));
vi.mock("@/lib/api/withdrawUserContactApi", () => ({
  updateWithdrawUserProfile: h.update,
  sendWithdrawUserContactOtp: h.sendOtp,
  verifyWithdrawUserContactOtp: h.verifyOtp,
}));

const user: MemberUser = {
  _id: "66f1c2a9e4b07d3a1c5e8f20",
  username: "somchai.p",
  fullName: "Somchai Jaidee",
  emails: ["somchai@example.com"],
  mobiles: ["+66812345678"],
  emailVerified: true,
  phoneVerified: true,
  gender: "Male",
  birthdate: "1994-05-12",
};

const links = memberLinks("66f1c2a9e4b07d3a1c5e8f20", null, true);

function renderPage(patch: Partial<MemberUser> = {}) {
  return render(
    <MemberProfileEditPage
      user={{ ...user, ...patch }}
      userId="66f1c2a9e4b07d3a1c5e8f20"
      chip={{ initials: "SJ", text: "Somchai Jaidee · somchai.p" }}
      deleted={false}
      links={links}
      showMockOtpHint={false}
    />,
  );
}

function emailBlock() {
  return screen
    .getByText("Email addresses")
    .closest("[data-edit-rows]") as HTMLElement;
}

beforeEach(() => {
  h.update.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("MemberProfileEditPage as board 2B draws it (owner, 25 Oct 2026)", () => {
  it("header > back to Profile details, the title, the chip and Cancel", () => {
    renderPage();
    expect(
      screen
        .getByRole("link", { name: "Profile details" })
        .getAttribute("href"),
    ).toBe(links.profile);
    const title = screen.getByRole("heading", {
      level: 1,
      name: "Edit profile details",
    });
    const row = title.parentElement as HTMLElement;
    expect(within(row).getByText("Somchai Jaidee · somchai.p")).toBeTruthy();
    expect(
      within(row).getByRole("link", { name: "Cancel" }).getAttribute("href"),
    ).toBe(links.profile);
  });

  it("user id > read only, with its line and a copy button", () => {
    renderPage();
    expect(
      screen.getByText("User ID can't be changed from this screen."),
    ).toBeTruthy();
    expect(screen.getByText("66f1c2a9e4b07d3a1c5e8f20")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy user ID" })).toBeTruthy();
  });

  it("emails > a row per address, Verified and Remove, then + Add email", () => {
    renderPage();
    const block = emailBlock();
    expect(
      within(block).getByText(
        "Up to 20 · empty rows ignored · new emails need OTP",
      ),
    ).toBeTruthy();
    expect(
      (within(block).getByLabelText("Email address 1") as HTMLInputElement)
        .value,
    ).toBe("somchai@example.com");
    expect(within(block).getByText("Verified")).toBeTruthy();
    expect(within(block).getByRole("button", { name: "Remove" })).toBeTruthy();
    fireEvent.click(within(block).getByRole("button", { name: "+ Add email" }));
    expect(within(block).getByLabelText("Email address 2")).toBeTruthy();
  });

  it("a new email > Unverified, the code row, and the banner", () => {
    renderPage();
    expect(
      screen.queryByText(/Unverified email or phone changes will not be saved/),
    ).toBeNull();
    const block = emailBlock();
    fireEvent.change(within(block).getByLabelText("Email address 1"), {
      target: { value: "somchai.work@example.com" },
    });
    expect(within(block).getByText("Unverified")).toBeTruthy();
    expect(
      within(block).getByRole("button", { name: "Send OTP" }),
    ).toBeTruthy();
    // The board's 112px code box, Verify beside it, not a full-width field.
    const code = within(block).getByLabelText("One-time code");
    expect(code.className.split(/\s+/)).toContain("w-28");
    expect(code.className.split(/\s+/)).not.toContain("w-full");
    expect(within(block).getByRole("button", { name: "Verify" })).toBeTruthy();
    expect(
      within(block).getByText(
        "Send a code to this address, then enter it to verify.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Unverified email or phone changes will not be saved. You can still save other profile fields and verified contact changes.",
      ),
    ).toBeTruthy();
  });

  it("save > off until something changes, then sends the classic page's body and returns", async () => {
    renderPage();
    const save = screen.getByRole("button", { name: "Save changes" });
    expect((save as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Full name"), {
      target: { value: "Somchai J." },
    });
    expect((save as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(h.push).toHaveBeenCalledWith(links.profile));
    expect(h.update).toHaveBeenCalledWith({
      userId: "66f1c2a9e4b07d3a1c5e8f20",
      emails: ["somchai@example.com"],
      mobiles: ["+66812345678"],
      fullName: "Somchai J.",
      gender: "Male",
      birthdate: "1994-05-12",
    });
  });

  it("birth date > typed dd/mm/yyyy; a date that does not exist holds the save", () => {
    renderPage();
    const birth = screen.getByLabelText("Birth date") as HTMLInputElement;
    expect(birth.value).toBe("12/05/1994");
    fireEvent.change(birth, { target: { value: "31/02/1994" } });
    expect(screen.getByText("Use dd/mm/yyyy, e.g. 12/05/1994.")).toBeTruthy();
    expect(
      (
        screen.getByRole("button", {
          name: "Save changes",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });
});
