// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import toast from "react-hot-toast";
import { afterEach, describe, expect, it, vi } from "vitest";

import MemberLinkForm from "./MemberLinkForm";

const api = vi.hoisted(() => ({
  requestAdminMyCashbackClaim: vi.fn(),
  verifyAdminMyCashbackClaim: vi.fn(),
}));

vi.mock("@/lib/api/adminMyCashbackClaimApi", () => api);
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: "admin",
    can: () => true,
    isHq: true,
  }),
}));
vi.mock("react-hot-toast", () => ({
  default: { success: vi.fn(), error: vi.fn() },
}));

const REF_ID = "11111111-1111-4111-8111-111111111111";
const LIST_HREF = "/withdraw/u1";

function clientAnswer(
  status: number,
  message: string,
  headers: Record<string, string> = {},
) {
  return { status, data: { message }, headers };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function renderForm() {
  render(
    <MemberLinkForm
      userId="u1"
      linked={false}
      showMockOtpHint={false}
      listHref={LIST_HREF}
      onLinked={() => {}}
    />,
  );
  return screen
    .getByRole("heading", { name: "Link MyCashback account" })
    .closest("section") as HTMLElement;
}

function fill(target = "ada@example.com", code = "123456") {
  fireEvent.change(screen.getByLabelText("MyCashback email"), {
    target: { value: target },
  });
  fireEvent.change(screen.getByLabelText("Code"), {
    target: { value: code },
  });
}

type Action = "send" | "verify";

const ABOUT: Record<Action, string> = {
  send: "Could not send a code to this MyCashback account.",
  verify: "Could not link this MyCashback account.",
};

function reject(action: Action, error: unknown) {
  const fn =
    action === "send"
      ? api.requestAdminMyCashbackClaim
      : api.verifyAdminMyCashbackClaim;
  fn.mockRejectedValue(error);
}

async function run(action: Action) {
  const block = renderForm();
  fill();
  fireEvent.click(
    screen.getByRole("button", {
      name: action === "send" ? "Send OTP" : "Link",
    }),
  );
  return block;
}

describe("a failed MyCashback link uses the error kit", () => {
  it.each(["send", "verify"] as const)(
    "%s 403 shows the server's words and no Try again",
    async (action) => {
      reject(action, clientAnswer(403, "You cannot link this account."));
      const block = await run(action);
      const alert = await within(block).findByRole("alert");
      expect(alert.textContent?.startsWith(ABOUT[action])).toBe(true);
      expect(alert).toHaveTextContent("You cannot link this account.");
      expect(alert.className).toContain("text-ggc-ink-muted");
      expect(
        within(block).queryByRole("button", { name: "Try again" }),
      ).toBeNull();
      expect(toast.error).not.toHaveBeenCalled();
      expect(screen.getByLabelText("MyCashback email")).toHaveValue(
        "ada@example.com",
      );
      await waitFor(() => {
        expect(document.activeElement).not.toBe(document.body);
      });
    },
  );

  it.each(["send", "verify"] as const)(
    "%s 401 says the session ended and the draft stays",
    async (action) => {
      reject(action, clientAnswer(401, "jwt expired"));
      const block = await run(action);
      const alert = await within(block).findByRole("alert");
      expect(alert).toHaveTextContent("Your session ended.");
      expect(alert).toHaveTextContent("Your draft stays on this page.");
      expect(alert.textContent).not.toContain("jwt expired");
      expect(within(block).getByRole("link", { name: /Sign in/ })).toBeTruthy();
    },
  );

  it.each(["send", "verify"] as const)(
    "%s 404 offers Back to the list",
    async (action) => {
      reject(action, clientAnswer(404, "No such member"));
      const block = await run(action);
      const alert = await within(block).findByRole("alert");
      expect(alert).toHaveTextContent("It was moved or removed.");
      expect(
        within(block).getByRole("link", { name: "Back to the list" }),
      ).toHaveAttribute("href", LIST_HREF);
      expect(
        within(block).queryByRole("button", { name: "Try again" }),
      ).toBeNull();
    },
  );

  it.each(["send", "verify"] as const)(
    "%s 409 offers Reload",
    async (action) => {
      reject(action, clientAnswer(409, "The link changed."));
      const block = await run(action);
      const alert = await within(block).findByRole("alert");
      expect(alert).toHaveTextContent(
        "Someone changed it since you opened it.",
      );
      const fn =
        action === "send"
          ? api.requestAdminMyCashbackClaim
          : api.verifyAdminMyCashbackClaim;
      fireEvent.click(within(block).getByRole("button", { name: "Reload" }));
      await waitFor(() => expect(fn).toHaveBeenCalledTimes(2));
      expect(
        within(block).queryByRole("button", { name: "Try again" }),
      ).toBeNull();
    },
  );

  it("send 422 names the email and focuses it", async () => {
    reject("send", clientAnswer(422, "target must be an email"));
    const block = await run("send");
    const alert = await within(block).findByRole("alert");
    expect(alert).toHaveTextContent("Not done: MyCashback email needs a fix.");
    await waitFor(() => {
      expect(screen.getByLabelText("MyCashback email")).toHaveFocus();
    });
    expect(
      within(block).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("verify 422 names the code and focuses it", async () => {
    reject("verify", clientAnswer(422, "code must be 6 digits"));
    const block = await run("verify");
    const alert = await within(block).findByRole("alert");
    expect(alert).toHaveTextContent("Not done: Code needs a fix.");
    await waitFor(() => {
      expect(screen.getByLabelText("Code")).toHaveFocus();
    });
  });

  it.each(["send", "verify"] as const)(
    "%s 5xx shows the reference and that it may have been saved",
    async (action) => {
      reject(
        action,
        clientAnswer(500, "Link store down", { "x-request-id": REF_ID }),
      );
      const block = await run(action);
      const alert = await within(block).findByRole("alert");
      expect(alert).toHaveTextContent(
        "The server had a problem. It may have been saved.",
      );
      const ref = within(block).getByText(`Ref: ${REF_ID}`);
      expect(alert.contains(ref)).toBe(false);
      expect(
        within(block).getByRole("button", { name: "Try again" }),
      ).toBeTruthy();
    },
  );

  it.each(["send", "verify"] as const)(
    "%s offline says you are offline",
    async (action) => {
      vi.stubGlobal("navigator", { ...navigator, onLine: false });
      reject(action, new Error("Failed to fetch"));
      const block = await run(action);
      expect(await within(block).findByText("You are offline.")).toBeTruthy();
      expect(within(block).queryByRole("alert")).toBeNull();
      await waitFor(() => {
        expect(document.activeElement).not.toBe(document.body);
      });
    },
  );

  it("send 429 stays in the status region that was already there", async () => {
    let rejectSend: (error: unknown) => void = () => {};
    api.requestAdminMyCashbackClaim.mockReturnValue(
      new Promise((_resolve, reject) => {
        rejectSend = reject;
      }),
    );
    const block = renderForm();
    const region = within(block).getAllByRole("status").at(0)!;
    fill();
    const field = screen.getByLabelText("MyCashback email");
    fireEvent.click(screen.getByRole("button", { name: "Send OTP" }));
    field.focus();
    rejectSend(clientAnswer(429, "Slow down.", { "retry-after": "3" }));
    await waitFor(() => {
      expect(region).toHaveTextContent("Too many requests right now.");
    });
    expect(region.isConnected).toBe(true);
    expect(field).toHaveFocus();
    expect(
      within(block).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });

  it("verify 429 stays in its own status region", async () => {
    let rejectVerify: (error: unknown) => void = () => {};
    api.verifyAdminMyCashbackClaim.mockReturnValue(
      new Promise((_resolve, reject) => {
        rejectVerify = reject;
      }),
    );
    const block = renderForm();
    const region = within(block).getAllByRole("status").at(1)!;
    fill();
    const field = screen.getByLabelText("Code");
    fireEvent.click(screen.getByRole("button", { name: "Link" }));
    field.focus();
    rejectVerify(clientAnswer(429, "Slow down.", { "retry-after": "3" }));
    await waitFor(() => {
      expect(region).toHaveTextContent("Too many requests right now.");
    });
    expect(region.isConnected).toBe(true);
    expect(field).toHaveFocus();
  });

  it("an empty send still asks for the contact and does not use the kit", async () => {
    const block = renderForm();
    fireEvent.click(screen.getByRole("button", { name: "Send OTP" }));
    expect(toast.error).toHaveBeenCalledWith(
      "Enter the MyCashback email or phone.",
    );
    expect(within(block).queryByRole("alert")).toBeNull();
    expect(api.requestAdminMyCashbackClaim).not.toHaveBeenCalled();
  });

  it("a conflicted link still says so and does not use the kit", async () => {
    api.verifyAdminMyCashbackClaim.mockResolvedValue({
      linked: [],
      alreadyLinked: [],
      conflicted: ["ada@example.com"],
    });
    const block = await run("verify");
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "That MyCashback account is already linked to a different user.",
      ),
    );
    expect(within(block).queryByRole("alert")).toBeNull();
  });
});
