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

import { contrastRatio, drawnColour } from "@/redesign/testing/themeColours";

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

  it("user id > the label stacks over the value below 400px, and the copy column is 44px below 768px, so the button stays inside the box (#5789 review r1, L1)", () => {
    renderPage();
    const copy = screen.getByRole("button", { name: "Copy user ID" });
    // The value and its copy button share one line, as KeyValueList draws it.
    const line = copy.parentElement as HTMLElement;
    expect(line.className.split(/\s+/)).toEqual(
      expect.arrayContaining([
        "grid-cols-[minmax(0,1fr)_28px]",
        "max-md:grid-cols-[minmax(0,1fr)_44px]",
      ]),
    );
    expect(line.textContent).toContain("66f1c2a9e4b07d3a1c5e8f20");
    const row = line.parentElement as HTMLElement;
    expect(row.style.gridTemplateColumns).toBe("");
    expect(row.className.split(/\s+/)).toEqual(
      expect.arrayContaining([
        "grid-cols-1",
        "min-[400px]:grid-cols-[170px_minmax(0,1fr)]",
      ]),
    );
    expect(within(row).getByText("User ID")).toBeTruthy();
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

  it("remove > the board's #F3C2AE outline in light; in dark the outline is at least 3:1 on the button yet quieter than its word, which reads 4.5:1 (#5705)", () => {
    renderPage();
    const remove = within(emailBlock()).getByRole("button", { name: "Remove" });
    expect(drawnColour(remove, "border", "light")).toBe("#f3c2ae");
    const fill = drawnColour(remove, "bg", "dark");
    const line = contrastRatio(drawnColour(remove, "border", "dark"), fill);
    const word = contrastRatio(drawnColour(remove, "text", "dark"), fill);
    expect(word).toBeGreaterThanOrEqual(4.5);
    expect(line).toBeGreaterThanOrEqual(3);
    expect(line).toBeLessThan(word);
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
    fireEvent.change(screen.getByLabelText("Username"), {
      target: { value: "somchai.j" },
    });
    expect((save as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(h.push).toHaveBeenCalledWith(links.profile));
    // #5361: the untouched gender and birth date are not sent.
    expect(h.update).toHaveBeenCalledWith({
      userId: "66f1c2a9e4b07d3a1c5e8f20",
      emails: ["somchai@example.com"],
      mobiles: ["+66812345678"],
      fullName: "somchai.j",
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

// #5314: the API sends a member's `username`, never `fullName`, and stores a
// saved `fullName` as the username. The box started from `fullName` (always
// empty) and was always sent, so every save erased the username.
async function saveAndReadBody(): Promise<Record<string, unknown>> {
  const save = screen.getByRole("button", {
    name: "Save changes",
  }) as HTMLButtonElement;
  expect(save.disabled).toBe(false);
  fireEvent.click(save);
  await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
  return h.update.mock.calls[0][0] as Record<string, unknown>;
}

describe("MemberProfileEditPage > the username box (#5314)", () => {
  // The member as the API sends it: a username, no full name.
  const live: Partial<MemberUser> = { fullName: undefined };

  it("is labelled Username and starts from the member's username", () => {
    renderPage(live);
    const box = screen.getByLabelText("Username") as HTMLInputElement;
    expect(box.value).toBe("somchai.p");
    // No browser fill of the admin's own name, and the API's 200 limit.
    expect(box.getAttribute("autocomplete")).toBe("off");
    expect(box.maxLength).toBe(200);
    expect(screen.queryByLabelText("Full name")).toBeNull();
  });

  it("a gender-only save > sends no username", async () => {
    renderPage(live);
    fireEvent.change(screen.getByLabelText("Gender"), {
      target: { value: "Female" },
    });
    const body = await saveAndReadBody();
    expect(body).toMatchObject({ gender: "Female" });
    expect(body).not.toHaveProperty("fullName");
  });

  it("a birth-date-only save > sends no username", async () => {
    renderPage(live);
    fireEvent.change(screen.getByLabelText("Birth date"), {
      target: { value: "13/05/1994" },
    });
    const body = await saveAndReadBody();
    expect(body).toMatchObject({ birthdate: "1994-05-13" });
    expect(body).not.toHaveProperty("fullName");
  });

  it("a contact-only save > sends no username", async () => {
    renderPage(live);
    fireEvent.click(
      within(emailBlock()).getByRole("button", { name: "Remove" }),
    );
    const body = await saveAndReadBody();
    expect(body).toMatchObject({ emails: [], mobiles: ["+66812345678"] });
    expect(body).not.toHaveProperty("fullName");
  });

  it("an emptied box > Save stays off, and a later save sends no username", async () => {
    renderPage(live);
    fireEvent.change(screen.getByLabelText("Username"), {
      target: { value: "  " },
    });
    expect(
      (
        screen.getByRole("button", {
          name: "Save changes",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    fireEvent.change(screen.getByLabelText("Gender"), {
      target: { value: "Female" },
    });
    const body = await saveAndReadBody();
    expect(body).not.toHaveProperty("fullName");
  });

  it("a member with no username > the box starts empty and a gender-only save sends none", async () => {
    renderPage({ ...live, username: undefined });
    expect((screen.getByLabelText("Username") as HTMLInputElement).value).toBe(
      "",
    );
    fireEvent.change(screen.getByLabelText("Gender"), {
      target: { value: "Female" },
    });
    const body = await saveAndReadBody();
    expect(body).not.toHaveProperty("fullName");
  });
});

// #5361: the board opens the stored birth date from a lossy yyyy-mm-dd copy
// (a stored "12/05/1994" opens as a December date, one it cannot read opens
// empty), and every save sent it and the gender back. A save sends either one
// only when the admin changed it.
describe("MemberProfileEditPage > gender and birth date only when changed (#5361)", () => {
  const live: Partial<MemberUser> = { fullName: undefined };

  it("a username-only save > sends no gender and no birth date", async () => {
    renderPage(live);
    fireEvent.change(screen.getByLabelText("Username"), {
      target: { value: "somchai.j" },
    });
    const body = await saveAndReadBody();
    expect(body).toMatchObject({ fullName: "somchai.j" });
    expect(body).not.toHaveProperty("gender");
    expect(body).not.toHaveProperty("birthdate");
  });

  it("a contact-only save > sends no gender and no birth date", async () => {
    renderPage(live);
    fireEvent.click(
      within(emailBlock()).getByRole("button", { name: "Remove" }),
    );
    const body = await saveAndReadBody();
    expect(body).toMatchObject({ emails: [] });
    expect(body).not.toHaveProperty("gender");
    expect(body).not.toHaveProperty("birthdate");
  });

  it("a gender-only save > sends no birth date", async () => {
    renderPage(live);
    fireEvent.change(screen.getByLabelText("Gender"), {
      target: { value: "Female" },
    });
    const body = await saveAndReadBody();
    expect(body).toMatchObject({ gender: "Female" });
    expect(body).not.toHaveProperty("birthdate");
  });

  it("a birth-date-only save > sends no gender", async () => {
    renderPage(live);
    fireEvent.change(screen.getByLabelText("Birth date"), {
      target: { value: "13/05/1994" },
    });
    const body = await saveAndReadBody();
    expect(body).toMatchObject({ birthdate: "1994-05-13" });
    expect(body).not.toHaveProperty("gender");
  });

  it("a stored 12/05/1994 > survives a gender-only save", async () => {
    renderPage({ ...live, birthdate: "12/05/1994" });
    fireEvent.change(screen.getByLabelText("Gender"), {
      target: { value: "Female" },
    });
    const body = await saveAndReadBody();
    expect(body).toMatchObject({ gender: "Female" });
    expect(body).not.toHaveProperty("birthdate");
  });

  it("a stored birth date the board cannot read > survives a username-only save", async () => {
    renderPage({ ...live, birthdate: "31/12/1994" });
    fireEvent.change(screen.getByLabelText("Username"), {
      target: { value: "somchai.j" },
    });
    const body = await saveAndReadBody();
    expect(body).not.toHaveProperty("birthdate");
  });

  it("a cleared birth date > is sent empty, with no gender", async () => {
    renderPage(live);
    fireEvent.change(screen.getByLabelText("Birth date"), {
      target: { value: "" },
    });
    const body = await saveAndReadBody();
    expect(body).toMatchObject({ birthdate: "" });
    expect(body).not.toHaveProperty("gender");
  });
});

// #5361: the customer app stores gender lower case ("male", "unspecified"),
// which matched no option, so the select showed "Select gender" and an admin
// who went back to it cleared the member's gender.
describe("MemberProfileEditPage > a stored gender the options do not spell (#5361)", () => {
  const live: Partial<MemberUser> = { fullName: undefined };

  function changeUsername() {
    fireEvent.change(screen.getByLabelText("Username"), {
      target: { value: "somchai.j" },
    });
  }

  function pickGender(value: string) {
    fireEvent.change(screen.getByLabelText("Gender"), { target: { value } });
  }

  it("a stored lower-case gender > opens as its option, and untouched is not sent", async () => {
    renderPage({ ...live, gender: "male" });
    expect((screen.getByLabelText("Gender") as HTMLSelectElement).value).toBe(
      "Male",
    );
    changeUsername();
    const body = await saveAndReadBody();
    expect(body).not.toHaveProperty("gender");
  });

  it("another gender picked, then the stored one again > sends no gender", async () => {
    renderPage({ ...live, gender: "male" });
    pickGender("Female");
    pickGender("Male");
    changeUsername();
    const body = await saveAndReadBody();
    expect(body).not.toHaveProperty("gender");
  });

  it("a stored gender no option matches > offered as Current, and going back to it sends nothing", async () => {
    renderPage({ ...live, gender: "unspecified" });
    expect((screen.getByLabelText("Gender") as HTMLSelectElement).value).toBe(
      "unspecified",
    );
    expect(
      screen.getByRole("option", { name: "Current: unspecified" }),
    ).toBeTruthy();
    pickGender("Female");
    pickGender("unspecified");
    changeUsername();
    const body = await saveAndReadBody();
    expect(body).not.toHaveProperty("gender");
  });

  it("a deliberate clear > sends an empty gender", async () => {
    renderPage({ ...live, gender: "male" });
    pickGender("");
    const body = await saveAndReadBody();
    expect(body).toMatchObject({ gender: "" });
    expect(body).not.toHaveProperty("birthdate");
  });
});

// #5361: a stored yyyy-mm-dd that does not exist opens as text that fails to
// parse, which held Save off for a change to any other field.
describe("MemberProfileEditPage > a stored birth date that does not exist (#5361)", () => {
  const live: Partial<MemberUser> = { fullName: undefined };

  it("untouched > a username-only save is allowed and sends no birth date", async () => {
    renderPage({ ...live, birthdate: "1994-02-30" });
    fireEvent.change(screen.getByLabelText("Username"), {
      target: { value: "somchai.j" },
    });
    expect(screen.queryByText("Use dd/mm/yyyy, e.g. 12/05/1994.")).toBeNull();
    const body = await saveAndReadBody();
    expect(body).toMatchObject({ fullName: "somchai.j" });
    expect(body).not.toHaveProperty("birthdate");
  });

  it("typed back to another date that does not exist > Save stays off", () => {
    renderPage({ ...live, birthdate: "1994-02-30" });
    fireEvent.change(screen.getByLabelText("Username"), {
      target: { value: "somchai.j" },
    });
    fireEvent.change(screen.getByLabelText("Birth date"), {
      target: { value: "31/02/1994" },
    });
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
