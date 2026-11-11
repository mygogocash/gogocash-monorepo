// @vitest-environment happy-dom
/**
 * Page 83, boards 2A to 2D · Account settings (#4335, #5110). The real
 * performAdminSignOut runs here, over the BFF transport this admin uses
 * (isAdminDirectApiEnabled is always false). Only the edges are fakes: the
 * session, NextAuth's signOut and apiClient, each in the shape it really has.
 */
import {
  act,
  cleanup,
  createEvent,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sessionUser = vi.hoisted(() => ({
  name: "analyst",
  email: "analyst@gogocash.co" as string | undefined,
  role: "viewer",
}));
const update = vi.hoisted(() => vi.fn());
const signOut = vi.hoisted(() => vi.fn());
const getProfile = vi.hoisted(() => vi.fn());
const updateProfile = vi.hoisted(() => vi.fn());
const changePassword = vi.hoisted(() => vi.fn());
const logoutBffAdminSession = vi.hoisted(() => vi.fn());
const logoutDirectAdminSession = vi.hoisted(() => vi.fn());
const transport = vi.hoisted(() => ({ direct: false }));
const theme = vi.hoisted(() => ({
  theme: "light" as "light" | "dark",
  hasExplicitPreference: false,
  toggleTheme: vi.fn(),
  setTheme: vi.fn(),
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    status: "authenticated",
    data: { user: sessionUser },
    update,
  }),
  signOut,
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    getProfile,
    updateProfile,
    changePassword,
    logoutDirectAdminSession,
    logoutBffAdminSession,
  },
}));

// Always false in this admin (lib/adminDirectApi.ts). One test turns it on to
// pin the dormant direct branch's marker.
vi.mock("@/lib/adminDirectApi", () => ({
  isAdminDirectApiEnabled: () => transport.direct,
}));

vi.mock("@/context/ThemeContext", () => ({
  useTheme: () => theme,
}));

// performAdminSignOut (lib/adminSignOut.ts) is deliberately not mocked.
import AccountSettingsPage from "./AccountSettingsPage";

const SIGN_IN_AFTER_CHANGE = "/signin?passwordChanged=1";
// Why the boxes take no second change after an accepted one (#5147).
const PASSWORD_LOCKED =
  "The password boxes stay locked until you sign in with your new password.";
const PASSWORD_BOXES = [
  "Current password",
  "New password",
  "Confirm new password",
];

// How apiClient.request throws a refusal (lib/api.ts): through the BFF, an
// Error carrying the API's words and status; in static mock mode, a plain
// { message, status, errors } object.
const refusedThroughApi = (message: string) =>
  Object.assign(new Error(message), { status: 400, errors: undefined });
const refusedByMock = (message: string) => ({
  message,
  status: 400,
  errors: undefined,
});

// How apiClient.logoutBffAdminSession throws (lib/api.ts).
const BFF_OFFLINE =
  "Couldn't confirm server sign-out. Check your connection and try again.";
const BFF_UNCONFIRMED =
  "Server sign-out could not be confirmed. Your session was kept so you can retry.";
const bffOffline = () => Object.assign(new Error(BFF_OFFLINE), { status: 0 });
const bffUnconfirmed = () =>
  Object.assign(new Error(BFF_UNCONFIRMED), { status: 503 });

// The page's direct branch assigns window.location.href. Every test answers
// that with this spy, so neither the page nor a mutant can navigate happy-dom.
const realLocation = window.location;
const opened = vi.fn();

const box = (label: string) => screen.getByLabelText(label) as HTMLInputElement;

function submitPasswords(current: string, next: string, confirm = next) {
  fireEvent.change(box("Current password"), { target: { value: current } });
  fireEvent.change(box("New password"), { target: { value: next } });
  fireEvent.change(box("Confirm new password"), {
    target: { value: confirm },
  });
  fireEvent.submit(
    screen.getByRole("button", { name: "Update password" }).closest("form")!,
  );
}

async function openPage() {
  render(<AccountSettingsPage />);
  await waitFor(() => expect(getProfile).toHaveBeenCalled());
}

type ProfileAnswer = { _id: string; username: string; email: string };

/** Holds GET /admin/profile until the test answers it (#5147). */
function holdProfile() {
  let answer: (profile: ProfileAnswer) => void = () => {};
  getProfile.mockImplementationOnce(
    () =>
      new Promise<ProfileAnswer>((resolve) => {
        answer = resolve;
      }),
  );
  return (profile: ProfileAnswer) => answer(profile);
}

beforeEach(() => {
  transport.direct = false;
  sessionUser.email = "analyst@gogocash.co";
  getProfile.mockResolvedValue({
    _id: "a4",
    username: "analyst",
    email: "analyst@gogocash.co",
  });
  updateProfile.mockResolvedValue({
    _id: "a4",
    username: "Kunanon",
    email: "analyst@gogocash.co",
  });
  // The API's answer to an accepted change (user-admin-service.ts).
  changePassword.mockResolvedValue({
    message: "Password updated. Please sign in again.",
  });
  logoutBffAdminSession.mockResolvedValue(undefined);
  logoutDirectAdminSession.mockResolvedValue(undefined);
  signOut.mockResolvedValue(undefined);
  window.localStorage.setItem("mock_authenticated", "true");
  theme.theme = "light";
  theme.hasExplicitPreference = false;
  theme.toggleTheme.mockReset();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: { ...realLocation, href: "" },
  });
  Object.defineProperty(window.location, "href", {
    configurable: true,
    set: opened,
    get: () => "",
  });
});

afterEach(() => {
  cleanup();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: realLocation,
  });
  vi.clearAllMocks();
  window.localStorage.clear();
});

describe("2A · Account settings (page 83, #4335)", () => {
  it("shows three parts and keeps each Save off until that part changes", async () => {
    render(<AccountSettingsPage />);
    await waitFor(() => expect(getProfile).toHaveBeenCalled());

    expect(
      screen.getByRole("heading", { level: 1, name: "Account settings" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "Display name" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "Password" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { level: 2, name: "Appearance" }),
    ).toBeInTheDocument();

    expect(
      screen.getByRole("button", { name: "Save display name" }),
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Update password" }),
    ).toBeDisabled();

    fireEvent.change(screen.getByRole("textbox", { name: "Display name" }), {
      target: { value: "Kunanon" },
    });
    expect(
      screen.getByRole("button", { name: "Save display name" }),
    ).toBeEnabled();
    expect(
      screen.getByRole("button", { name: "Update password" }),
    ).toBeDisabled();

    fireEvent.change(screen.getByLabelText("Current password"), {
      target: { value: "wrong" },
    });
    expect(
      screen.getByRole("button", { name: "Update password" }),
    ).toBeEnabled();

    expect(
      screen.getByText("Changing your password signs you out of this session."),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        "Light or dark. This is saved in this browser, not on the account.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("radiogroup", { name: "Appearance" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Light" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("radio", { name: "Dark" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });

  it("a Save that is off with nothing changed > says 'No changes yet' beside it and names it as the button's description; the hint goes when the part changes (#5705 P2-18)", async () => {
    render(<AccountSettingsPage />);
    await waitFor(() => expect(getProfile).toHaveBeenCalled());

    const hints = screen.getAllByText("No changes yet");
    expect(hints).toHaveLength(2);
    const save = screen.getByRole("button", { name: "Save display name" });
    const update = screen.getByRole("button", { name: "Update password" });
    expect(save).toHaveAccessibleDescription("No changes yet");
    expect(update).toHaveAccessibleDescription("No changes yet");

    fireEvent.change(screen.getByRole("textbox", { name: "Display name" }), {
      target: { value: "Kunanon" },
    });
    expect(screen.getAllByText("No changes yet")).toHaveLength(1);
    expect(save).not.toHaveAttribute("aria-describedby");
    fireEvent.change(screen.getByLabelText("Current password"), {
      target: { value: "wrong" },
    });
    expect(screen.queryByText("No changes yet")).toBeNull();
  });

  it("given a viewer > then the page loads with own-account edits only", async () => {
    render(<AccountSettingsPage />);
    await waitFor(() => expect(getProfile).toHaveBeenCalled());

    // Own display name and password only — no role/markets decision controls.
    expect(
      screen.getByRole("textbox", { name: "Display name" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: /^role$/i })).toBeNull();
    expect(screen.queryByRole("textbox", { name: /^markets$/i })).toBeNull();
    expect(
      screen.getByRole("textbox", { name: "Display name" }),
    ).toHaveAccessibleName("Display name");
    for (const name of [
      "Current password",
      "New password",
      "Confirm new password",
    ]) {
      expect(screen.getByLabelText(name)).toHaveAccessibleName(name);
    }
    expect(
      screen.getByRole("button", { name: "Save display name" }),
    ).toHaveAccessibleName("Save display name");
    expect(
      screen.getByRole("button", { name: "Update password" }),
    ).toHaveAccessibleName("Update password");
    expect(
      screen.getByRole("radiogroup", { name: "Appearance" }),
    ).toHaveAccessibleName("Appearance");
  });
});

describe("2B · Display name saved (page 83, #4335)", () => {
  it("shows the green confirmation after a successful save", async () => {
    render(<AccountSettingsPage />);
    await waitFor(() => expect(getProfile).toHaveBeenCalled());

    fireEvent.change(screen.getByRole("textbox", { name: "Display name" }), {
      target: { value: "Kunanon" },
    });
    fireEvent.submit(
      screen
        .getByRole("button", { name: "Save display name" })
        .closest("form")!,
    );

    await waitFor(() => {
      expect(updateProfile).toHaveBeenCalledWith({ username: "Kunanon" });
    });
    expect(update).toHaveBeenCalledWith({ name: "Kunanon" });
    expect(screen.getByRole("status")).toHaveTextContent("Display name saved.");
  });

  it("given the server refuses the new name > then its words, never Display name saved., and the session name stays", async () => {
    updateProfile.mockRejectedValueOnce(
      refusedThroughApi("Display name must be between 2 and 80 characters"),
    );
    await openPage();

    fireEvent.change(screen.getByRole("textbox", { name: "Display name" }), {
      target: { value: "Kunanon" },
    });
    fireEvent.submit(
      screen
        .getByRole("button", { name: "Save display name" })
        .closest("form")!,
    );

    await waitFor(() => {
      expect(
        screen.getByText("Display name must be between 2 and 80 characters"),
      ).toBeInTheDocument();
    });
    expect(screen.queryByText("Display name saved.")).toBeNull();
    expect(update).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Display name" })).toHaveValue(
      "Kunanon",
    );
  });
});

describe("2C · Password not changed (page 83, #4335)", () => {
  it.each([
    ["through the API", refusedThroughApi],
    ["from the mock", refusedByMock],
  ])(
    "given a wrong current password (%s) > then the server's words, nothing revoked, nobody signed out, and the boxes keep their values",
    async (_via, refused) => {
      changePassword.mockRejectedValueOnce(
        refused("Current password is incorrect"),
      );
      await openPage();
      submitPasswords("wrong-secret", "new-secret1");

      await waitFor(() => {
        expect(
          screen.getByText("Current password is incorrect"),
        ).toBeInTheDocument();
      });
      expect(changePassword.mock.calls).toEqual([
        [{ currentPassword: "wrong-secret", password: "new-secret1" }],
      ]);
      expect(logoutBffAdminSession).not.toHaveBeenCalled();
      expect(logoutDirectAdminSession).not.toHaveBeenCalled();
      expect(signOut).not.toHaveBeenCalled();
      expect(window.localStorage.getItem("mock_authenticated")).toBe("true");
      expect(box("Current password")).toHaveValue("wrong-secret");
      expect(box("New password")).toHaveValue("new-secret1");
      expect(box("Confirm new password")).toHaveValue("new-secret1");
      expect(box("Current password")).toHaveAttribute("aria-invalid", "true");
      expect(screen.queryByText(/Password updated/)).toBeNull();
      expect(
        screen.queryByRole("button", { name: "Finish signing out" }),
      ).toBeNull();
      // The admin can correct a box and try again (#5147).
      const button = screen.getByRole("button", { name: "Update password" });
      expect(button).toBeEnabled();
      expect(button).toHaveTextContent("Update password");
    },
  );

  it.each([
    [
      "a new password under 8 characters",
      "short",
      "short",
      "New password must be at least 8 characters.",
    ],
    [
      "a confirmation that does not match",
      "new-secret1",
      "new-secret2",
      "New password and confirmation do not match.",
    ],
  ])(
    "given %s > then the page says so and sends nothing",
    async (_case, next, confirm, words) => {
      await openPage();
      submitPasswords("old-secret", next, confirm);

      expect(await screen.findByText(words)).toBeInTheDocument();
      expect(changePassword).not.toHaveBeenCalled();
      expect(logoutBffAdminSession).not.toHaveBeenCalled();
      expect(signOut).not.toHaveBeenCalled();
    },
  );

  it("given Update password while the change is on its way > then the button says Updating… and stays off", async () => {
    let accept: (value: { message: string }) => void = () => {};
    changePassword.mockImplementationOnce(
      () =>
        new Promise<{ message: string }>((resolve) => {
          accept = resolve;
        }),
    );
    await openPage();
    submitPasswords("old-secret", "new-secret1");

    const button = screen.getByRole("button", { name: "Update password" });
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent("Updating…");
    await act(async () => {
      accept({ message: "Password updated. Please sign in again." });
    });
    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
    expect(changePassword).toHaveBeenCalledTimes(1);
  });
});

describe("2D · Signed out after a password change (page 83, #4335, #5110)", () => {
  it("given a changed password > then the change, then the BFF revoke, then NextAuth signOut to exactly /signin?passwordChanged=1; the mock flag is cleared and the boxes are empty", async () => {
    await openPage();
    submitPasswords("old-secret", "new-secret1");

    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
    expect(signOut.mock.calls).toEqual([
      [{ callbackUrl: SIGN_IN_AFTER_CHANGE }],
    ]);
    expect(changePassword.mock.calls).toEqual([
      [{ currentPassword: "old-secret", password: "new-secret1" }],
    ]);
    expect(logoutBffAdminSession).toHaveBeenCalledTimes(1);
    expect(changePassword.mock.invocationCallOrder[0]).toBeLessThan(
      logoutBffAdminSession.mock.invocationCallOrder[0],
    );
    expect(logoutBffAdminSession.mock.invocationCallOrder[0]).toBeLessThan(
      signOut.mock.invocationCallOrder[0],
    );
    expect(logoutDirectAdminSession).not.toHaveBeenCalled();
    expect(opened).not.toHaveBeenCalled();
    expect(window.localStorage.getItem("mock_authenticated")).toBeNull();
    await waitFor(() => {
      for (const label of PASSWORD_BOXES) expect(box(label)).toHaveValue("");
    });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("given the direct transport > then the direct session is revoked and the browser opens /signin?passwordChanged=1", async () => {
    transport.direct = true;
    await openPage();
    submitPasswords("old-secret", "new-secret1");

    await waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
    expect(opened).toHaveBeenCalledWith(SIGN_IN_AFTER_CHANGE);
    expect(logoutDirectAdminSession).toHaveBeenCalledTimes(1);
    expect(logoutDirectAdminSession.mock.invocationCallOrder[0]).toBeLessThan(
      opened.mock.invocationCallOrder[0],
    );
    expect(logoutBffAdminSession).not.toHaveBeenCalled();
    expect(signOut).not.toHaveBeenCalled();
    expect(window.localStorage.getItem("mock_authenticated")).toBeNull();
  });

  it.each([
    ["offline", bffOffline, BFF_OFFLINE],
    ["a 503", bffUnconfirmed, BFF_UNCONFIRMED],
  ])(
    "given the change is accepted but the BFF sign-out cannot be confirmed (%s) > then Password updated, then the sign-out's words and why the boxes are locked, no box marked invalid, this browser's session kept, and Finish signing out",
    async (_case, failure, words) => {
      logoutBffAdminSession.mockRejectedValueOnce(failure());
      await openPage();
      submitPasswords("old-secret", "new-secret1");

      const alert = await screen.findByRole("alert");
      expect(alert.textContent).toBe(
        `Password updated. Please sign in again. ${words} ${PASSWORD_LOCKED}`,
      );
      expect(changePassword).toHaveBeenCalledTimes(1);
      expect(logoutBffAdminSession).toHaveBeenCalledTimes(1);
      expect(signOut).not.toHaveBeenCalled();
      expect(window.localStorage.getItem("mock_authenticated")).toBe("true");
      for (const label of PASSWORD_BOXES) {
        expect(box(label)).toHaveValue("");
        expect(box(label)).not.toHaveAttribute("aria-invalid");
      }
      expect(
        screen.getByRole("button", { name: "Update password" }),
      ).toBeDisabled();
      expect(
        screen.getByRole("button", { name: "Finish signing out" }),
      ).toBeEnabled();
    },
  );

  it("given the BFF revoke succeeds but NextAuth's sign-out fails > then Password updated, then the page's words, never NextAuth's raw message", async () => {
    signOut.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await openPage();
    submitPasswords("old-secret", "new-secret1");

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      `Password updated. Please sign in again. Couldn't finish signing out. Check your connection and try again. ${PASSWORD_LOCKED}`,
    );
    expect(screen.queryByText(/Failed to fetch/)).toBeNull();
    expect(logoutBffAdminSession).toHaveBeenCalledTimes(1);
    expect(signOut.mock.calls).toEqual([
      [{ callbackUrl: SIGN_IN_AFTER_CHANGE }],
    ]);
    expect(window.localStorage.getItem("mock_authenticated")).toBeNull();
    expect(
      screen.getByRole("button", { name: "Finish signing out" }),
    ).toBeEnabled();
  });

  it("given Finish signing out after an unconfirmed sign-out > then it signs out again, busy until done, NextAuth last, to /signin?passwordChanged=1, and never resends the password", async () => {
    let finishRevoke: () => void = () => {};
    logoutBffAdminSession
      .mockRejectedValueOnce(bffOffline())
      .mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            finishRevoke = resolve;
          }),
      );
    await openPage();
    submitPasswords("old-secret", "new-secret1");
    await screen.findByRole("alert");

    fireEvent.click(screen.getByRole("button", { name: "Finish signing out" }));

    expect(logoutBffAdminSession).toHaveBeenCalledTimes(2);
    const finish = screen.getByRole("button", { name: "Finish signing out" });
    expect(finish).toBeDisabled();
    expect(finish).toHaveTextContent("Signing out…");
    await act(async () => {
      finishRevoke();
    });
    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
    expect(signOut.mock.calls).toEqual([
      [{ callbackUrl: SIGN_IN_AFTER_CHANGE }],
    ]);
    expect(logoutBffAdminSession.mock.invocationCallOrder[1]).toBeLessThan(
      signOut.mock.invocationCallOrder[0],
    );
    expect(window.localStorage.getItem("mock_authenticated")).toBeNull();
    expect(changePassword).toHaveBeenCalledTimes(1);
    expect(logoutDirectAdminSession).not.toHaveBeenCalled();
  });
});

describe("2A · The name box keeps what the admin typed (page 83, #5147)", () => {
  it("given the admin types before the profile answer lands > then the box keeps the typed name and Save sends it", async () => {
    const answerProfile = holdProfile();
    await openPage();
    const nameBox = screen.getByRole("textbox", { name: "Display name" });

    fireEvent.change(nameBox, { target: { value: "Kunanon" } });
    await act(async () => {
      answerProfile({
        _id: "a4",
        username: "Somchai Ops",
        email: "analyst@gogocash.co",
      });
    });

    expect(nameBox).toHaveValue("Kunanon");
    const save = screen.getByRole("button", { name: "Save display name" });
    expect(save).toBeEnabled();
    fireEvent.submit(save.closest("form")!);
    await waitFor(() => expect(updateProfile).toHaveBeenCalledTimes(1));
    expect(updateProfile).toHaveBeenCalledWith({ username: "Kunanon" });
  });

  it("given nothing typed > then the box shows the session's name, then the API's once it lands, and Save stays off", async () => {
    const answerProfile = holdProfile();
    await openPage();
    const nameBox = screen.getByRole("textbox", { name: "Display name" });
    expect(nameBox).toHaveValue("analyst");

    await act(async () => {
      answerProfile({
        _id: "a4",
        username: "Somchai Ops",
        email: "analyst@gogocash.co",
      });
    });

    expect(nameBox).toHaveValue("Somchai Ops");
    expect(
      screen.getByRole("button", { name: "Save display name" }),
    ).toBeDisabled();
  });

  it("given a save lands before a stale profile answer > then the box keeps the saved name and Save stays off", async () => {
    const answerProfile = holdProfile();
    await openPage();
    const nameBox = screen.getByRole("textbox", { name: "Display name" });

    fireEvent.change(nameBox, { target: { value: "Kunanon " } });
    fireEvent.submit(
      screen
        .getByRole("button", { name: "Save display name" })
        .closest("form")!,
    );
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Display name saved.",
    );
    expect(updateProfile).toHaveBeenCalledWith({ username: "Kunanon" });
    expect(nameBox).toHaveValue("Kunanon");

    await act(async () => {
      answerProfile({
        _id: "a4",
        username: "analyst",
        email: "analyst@gogocash.co",
      });
    });

    expect(nameBox).toHaveValue("Kunanon");
    expect(
      screen.getByRole("button", { name: "Save display name" }),
    ).toBeDisabled();
  });
});

describe("2B to 2D · One save and one password change at a time (page 83, #5147)", () => {
  it("given two name submits before the page re-renders > then one save is sent", async () => {
    let accept: (value: ProfileAnswer) => void = () => {};
    updateProfile.mockImplementationOnce(
      () =>
        new Promise<ProfileAnswer>((resolve) => {
          accept = resolve;
        }),
    );
    await openPage();
    fireEvent.change(screen.getByRole("textbox", { name: "Display name" }), {
      target: { value: "Kunanon" },
    });
    const form = screen
      .getByRole("button", { name: "Save display name" })
      .closest("form")!;

    // Both submits run before React re-renders, as two requestSubmit() calls
    // in one task would, so both see the page as not busy.
    const dropped = createEvent.submit(form);
    await act(async () => {
      fireEvent.submit(form);
      fireEvent(form, dropped);
    });

    expect(updateProfile).toHaveBeenCalledTimes(1);
    // The dropped submit still stops the browser posting the form (#5147).
    expect(dropped.defaultPrevented).toBe(true);
    await act(async () => {
      accept({ _id: "a4", username: "Kunanon", email: "analyst@gogocash.co" });
    });
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Display name saved.",
    );
    expect(updateProfile).toHaveBeenCalledTimes(1);
  });

  it("given a refused name > then the next submit saves the corrected name", async () => {
    updateProfile
      .mockRejectedValueOnce(
        refusedThroughApi("Display name must be between 2 and 80 characters"),
      )
      .mockResolvedValueOnce({
        _id: "a4",
        username: "Kunanon J",
        email: "analyst@gogocash.co",
      });
    await openPage();
    const nameBox = screen.getByRole("textbox", { name: "Display name" });
    const form = screen
      .getByRole("button", { name: "Save display name" })
      .closest("form")!;

    fireEvent.change(nameBox, { target: { value: "Kunanon" } });
    fireEvent.submit(form);
    expect(
      await screen.findByText(
        "Display name must be between 2 and 80 characters",
      ),
    ).toBeInTheDocument();

    fireEvent.change(nameBox, { target: { value: "Kunanon J" } });
    fireEvent.submit(form);

    expect(await screen.findByRole("status")).toHaveTextContent(
      "Display name saved.",
    );
    expect(updateProfile.mock.calls).toEqual([
      [{ username: "Kunanon" }],
      [{ username: "Kunanon J" }],
    ]);
  });

  it("given two password submits before the page re-renders > then one change is sent", async () => {
    let accept: (value: { message: string }) => void = () => {};
    changePassword.mockImplementationOnce(
      () =>
        new Promise<{ message: string }>((resolve) => {
          accept = resolve;
        }),
    );
    await openPage();
    fireEvent.change(box("Current password"), {
      target: { value: "old-secret" },
    });
    fireEvent.change(box("New password"), { target: { value: "new-secret1" } });
    fireEvent.change(box("Confirm new password"), {
      target: { value: "new-secret1" },
    });
    const form = screen
      .getByRole("button", { name: "Update password" })
      .closest("form")!;

    // As above: both submits see the page as not busy.
    const dropped = createEvent.submit(form);
    await act(async () => {
      fireEvent.submit(form);
      fireEvent(form, dropped);
    });

    expect(changePassword).toHaveBeenCalledTimes(1);
    // The dropped submit still stops the browser posting the passwords.
    expect(dropped.defaultPrevented).toBe(true);
    await act(async () => {
      accept({ message: "Password updated. Please sign in again." });
    });
    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
    expect(changePassword).toHaveBeenCalledTimes(1);
    expect(logoutBffAdminSession).toHaveBeenCalledTimes(1);
  });

  it("given a refused change > then the next submit sends the corrected change", async () => {
    changePassword.mockRejectedValueOnce(
      refusedThroughApi("Current password is incorrect"),
    );
    await openPage();
    submitPasswords("wrong-secret", "new-secret1");
    expect(
      await screen.findByText("Current password is incorrect"),
    ).toBeInTheDocument();

    submitPasswords("old-secret", "new-secret1");

    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
    expect(changePassword.mock.calls).toEqual([
      [{ currentPassword: "wrong-secret", password: "new-secret1" }],
      [{ currentPassword: "old-secret", password: "new-secret1" }],
    ]);
  });
});

describe("2B to 2D · A refusal on this page sends nothing and keeps the form usable (page 83, #5147)", () => {
  it("given a name under 2 characters > then the page says so, sends nothing, and the next submit saves the corrected name", async () => {
    await openPage();
    const nameBox = screen.getByRole("textbox", { name: "Display name" });
    const form = screen
      .getByRole("button", { name: "Save display name" })
      .closest("form")!;

    fireEvent.change(nameBox, { target: { value: "K" } });
    fireEvent.submit(form);
    expect(
      await screen.findByText("Display name must be at least 2 characters."),
    ).toBeInTheDocument();
    expect(updateProfile).not.toHaveBeenCalled();

    fireEvent.change(nameBox, { target: { value: "Kunanon" } });
    fireEvent.submit(form);

    expect(await screen.findByRole("status")).toHaveTextContent(
      "Display name saved.",
    );
    expect(updateProfile.mock.calls).toEqual([[{ username: "Kunanon" }]]);
  });

  it("given a new password the page refuses > then the next submit sends the corrected change", async () => {
    await openPage();
    submitPasswords("old-secret", "short");
    expect(
      await screen.findByText("New password must be at least 8 characters."),
    ).toBeInTheDocument();
    expect(changePassword).not.toHaveBeenCalled();

    submitPasswords("old-secret", "new-secret1");

    await waitFor(() => expect(signOut).toHaveBeenCalledTimes(1));
    expect(changePassword.mock.calls).toEqual([
      [{ currentPassword: "old-secret", password: "new-secret1" }],
    ]);
  });
});

describe("2D · After an accepted change the password form takes no second one (page 83, #5147)", () => {
  it("given an accepted change whose sign-out could not be confirmed > then the boxes are locked, Update password stays off and names why, and a further submit sends nothing", async () => {
    logoutBffAdminSession
      .mockRejectedValueOnce(bffOffline())
      .mockRejectedValueOnce(bffOffline());
    await openPage();
    submitPasswords("old-secret", "new-secret1");

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      `Password updated. Please sign in again. ${BFF_OFFLINE} ${PASSWORD_LOCKED}`,
    );
    for (const label of PASSWORD_BOXES) {
      expect(box(label)).toHaveAttribute("readonly");
      expect(box(label)).toHaveAccessibleDescription(alert.textContent!);
    }
    const update = screen.getByRole("button", { name: "Update password" });
    expect(update).toBeDisabled();
    expect(update).toHaveAccessibleDescription(alert.textContent!);

    // A script (or a form that ignores readonly) fills the boxes and submits.
    const form = update.closest("form")!;
    fireEvent.change(box("Current password"), {
      target: { value: "old-secret" },
    });
    fireEvent.change(box("New password"), {
      target: { value: "newer-secret" },
    });
    fireEvent.change(box("Confirm new password"), {
      target: { value: "newer-secret" },
    });
    expect(
      screen.getByRole("button", { name: "Update password" }),
    ).toBeDisabled();
    const resend = createEvent.submit(form);
    await act(async () => {
      fireEvent(form, resend);
    });
    expect(resend.defaultPrevented).toBe(true);
    expect(changePassword).toHaveBeenCalledTimes(1);

    // Finish signing out fails again: the form stays locked.
    fireEvent.click(screen.getByRole("button", { name: "Finish signing out" }));
    await waitFor(() => expect(logoutBffAdminSession).toHaveBeenCalledTimes(2));
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Finish signing out" }),
      ).toBeEnabled(),
    );
    for (const label of PASSWORD_BOXES) {
      expect(box(label)).toHaveAttribute("readonly");
    }
    await act(async () => {
      fireEvent.submit(form);
    });
    expect(changePassword).toHaveBeenCalledTimes(1);
    expect(signOut).not.toHaveBeenCalled();
  });

  it("given an accepted change whose sign-out could not be confirmed > then focus lands on Finish signing out, never <body>, and comes back there after each failed retry", async () => {
    logoutBffAdminSession
      .mockRejectedValueOnce(bffOffline())
      .mockRejectedValueOnce(bffOffline());
    await openPage();
    fireEvent.change(box("Current password"), {
      target: { value: "old-secret" },
    });
    fireEvent.change(box("New password"), { target: { value: "new-secret1" } });
    fireEvent.change(box("Confirm new password"), {
      target: { value: "new-secret1" },
    });
    // A mouse or Space press leaves focus on Update password, which then
    // turns off.
    const updateButton = screen.getByRole("button", {
      name: "Update password",
    });
    updateButton.focus();
    fireEvent.submit(updateButton.closest("form")!);

    await screen.findByRole("alert");
    const finish = screen.getByRole("button", { name: "Finish signing out" });
    await waitFor(() => expect(document.activeElement).toBe(finish));
    expect(document.activeElement).not.toBe(document.body);

    // Focus moves away, Finish signing out fails again: focus comes back.
    box("Current password").focus();
    fireEvent.click(finish);
    await waitFor(() => expect(logoutBffAdminSession).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(finish).toBeEnabled());
    await waitFor(() => expect(document.activeElement).toBe(finish));
  });

  it.each([
    [
      "the admin is typing in Display name",
      () => {
        const nameBox = screen.getByRole("textbox", { name: "Display name" });
        nameBox.focus();
        fireEvent.change(nameBox, { target: { value: "Kunanon" } });
        return nameBox;
      },
      () => screen.getByRole("textbox", { name: "Display name" }),
    ],
    [
      "focus has fallen to <body>",
      () => {
        (document.activeElement as HTMLElement | null)?.blur();
        expect(document.activeElement).toBe(document.body);
        return document.body;
      },
      () => screen.getByRole("button", { name: "Finish signing out" }),
    ],
  ])(
    "given the sign-out fails while %s > then focus stays where the admin is working, else lands on Finish signing out",
    async (_case, placeFocus, expectedFocus) => {
      let failSignOut: (error: unknown) => void = () => {};
      logoutBffAdminSession.mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            failSignOut = reject;
          }),
      );
      await openPage();
      submitPasswords("old-secret", "new-secret1");
      await waitFor(() =>
        expect(logoutBffAdminSession).toHaveBeenCalledTimes(1),
      );
      placeFocus();

      await act(async () => {
        failSignOut(bffOffline());
      });

      await screen.findByRole("alert");
      expect(
        screen.getByRole("button", { name: "Finish signing out" }),
      ).toBeEnabled();
      await act(async () => {});
      expect(document.activeElement).toBe(expectedFocus());
    },
  );

  it("given nothing changed yet > then the boxes take input and Update password names no reason", async () => {
    await openPage();
    for (const label of PASSWORD_BOXES) {
      expect(box(label)).not.toHaveAttribute("readonly");
      expect(box(label)).not.toHaveAttribute("aria-describedby");
    }
    const update = screen.getByRole("button", { name: "Update password" });
    // Only the "No changes yet" hint describes it, never a locked reason
    // (#5705 P2-18).
    expect(update).toHaveAccessibleDescription("No changes yet");
  });
});

describe("2A · Both forms post, and a profile answer for another admin is ignored (page 83, #5147)", () => {
  // Defence in depth: AuthGuard draws a placeholder until the page has
  // loaded, so neither form exists before its script runs today.
  it("given the two forms > then both post, so a native submit could never put a password or name in the address", async () => {
    await openPage();
    for (const button of ["Save display name", "Update password"]) {
      expect(
        screen.getByRole("button", { name: button }).closest("form"),
      ).toHaveAttribute("method", "post");
    }
  });

  it.each([
    ["names another admin", "somchai@gogocash.co"],
    ["has no email", undefined],
  ])(
    "given a profile answer that %s > then the box keeps the session's name and Save stays off",
    async (_case, email) => {
      const answerProfile = holdProfile();
      await openPage();
      const nameBox = screen.getByRole("textbox", { name: "Display name" });

      await act(async () => {
        answerProfile({
          _id: "a9",
          username: "Somchai Ops",
          email: email as string,
        });
      });

      expect(nameBox).toHaveValue("analyst");
      expect(
        screen.getByRole("button", { name: "Save display name" }),
      ).toBeDisabled();
    },
  );

  it("given a session with no email > then a profile answer cannot be matched and the box keeps the session's name", async () => {
    sessionUser.email = undefined;
    const answerProfile = holdProfile();
    await openPage();

    await act(async () => {
      answerProfile({
        _id: "a4",
        username: "Somchai Ops",
        email: "analyst@gogocash.co",
      });
    });

    expect(screen.getByRole("textbox", { name: "Display name" })).toHaveValue(
      "analyst",
    );
  });

  it.each([
    ["in the answer", "analyst@gogocash.co", " Analyst@GoGoCash.co "],
    ["in the session", " Analyst@GoGoCash.co ", "analyst@gogocash.co"],
  ])(
    "given emails that differ only in case and spaces %s > then it is this admin's and the box shows the API's name",
    async (_where, sessionEmail, answerEmail) => {
      sessionUser.email = sessionEmail;
      const answerProfile = holdProfile();
      await openPage();

      await act(async () => {
        answerProfile({
          _id: "a4",
          username: "Somchai Ops",
          email: answerEmail,
        });
      });

      expect(screen.getByRole("textbox", { name: "Display name" })).toHaveValue(
        "Somchai Ops",
      );
    },
  );

  it("given an empty email on both the session and the answer > then they cannot be matched and the box keeps the session's name", async () => {
    sessionUser.email = "";
    const answerProfile = holdProfile();
    await openPage();

    await act(async () => {
      answerProfile({ _id: "a9", username: "Somchai Ops", email: "" });
    });

    expect(screen.getByRole("textbox", { name: "Display name" })).toHaveValue(
      "analyst",
    );
  });
});
