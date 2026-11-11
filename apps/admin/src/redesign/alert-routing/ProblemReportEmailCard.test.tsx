// @vitest-environment happy-dom
/**
 * The "Problem report email" setting on Alert routing (#5710 E7). One global
 * setting, the rule of the other global settings (#5326): a head-office Super
 * Admin reads, saves and removes it; a Super Admin who is a region lead or a
 * country team reads it with a note and no controls; every other role learns
 * only whether an address is set, and the page never asks for the address.
 */
import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AxiosError, AxiosHeaders } from "axios";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  fetchProblemReportAvailability: vi.fn(),
  fetchProblemReportEmail: vi.fn(),
  saveProblemReportEmail: vi.fn(),
  perms: {
    apiRole: "superadmin" as string | undefined,
    scope: "hq" as "hq" | "region" | "country",
    ready: true,
  },
}));

vi.mock("@/lib/problemReportsApi", () => ({
  fetchProblemReportAvailability: h.fetchProblemReportAvailability,
  fetchProblemReportEmail: h.fetchProblemReportEmail,
  saveProblemReportEmail: h.saveProblemReportEmail,
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: h.perms.apiRole,
    canChangeGlobalSetting: h.perms.scope === "hq",
    ready: h.perms.ready,
  }),
}));

import { renderWithAppQueryClient } from "@/redesign/testing/appQueryClient";
import {
  knownProblemReportAvailability,
  loadProblemReportAvailability,
  resetProblemReportSendForTests,
} from "../ui/problemReportSend";
import ProblemReportEmailCard from "./ProblemReportEmailCard";

const ADDRESS = "ops@gogocash.co";
const HEAD_OFFICE_NOTE =
  "Head office sets this for every country, so it is read only here.";

function refusal(status: number, body: Record<string, unknown>) {
  return new AxiosError(
    `Request failed with status code ${status}`,
    AxiosError.ERR_BAD_REQUEST,
    undefined,
    undefined,
    {
      status,
      statusText: "",
      data: { statusCode: status, timestamp: "now", path: "/x", ...body },
      headers: new AxiosHeaders(),
      config: { headers: new AxiosHeaders() },
    },
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  resetProblemReportSendForTests();
  h.perms.apiRole = "superadmin";
  h.perms.scope = "hq";
  h.perms.ready = true;
  h.fetchProblemReportEmail.mockResolvedValue({
    email: ADDRESS,
    updated_at: "2026-11-09T03:00:00.000Z",
  });
  h.fetchProblemReportAvailability.mockResolvedValue({ available: true });
  h.saveProblemReportEmail.mockImplementation(async (email: string | null) => ({
    email,
    updated_at: "2026-11-10T04:00:00.000Z",
  }));
});

afterEach(() => cleanup());

// The section is named by its heading ("Problem report email") too, so the
// field is found as the textbox.
const field = () =>
  screen.getByRole("textbox", { name: "Problem report email" });
const saveButton = () => screen.getByRole("button", { name: "Save" });

describe("a head-office Super Admin", () => {
  it("reads the address and asks for nothing else, with Save off until something changes", async () => {
    renderWithAppQueryClient(<ProblemReportEmailCard />);

    await waitFor(() => expect(field()).toHaveValue(ADDRESS));

    expect(h.fetchProblemReportEmail).toHaveBeenCalledTimes(1);
    expect(h.fetchProblemReportAvailability).not.toHaveBeenCalled();
    expect(saveButton()).toBeDisabled();
    expect(saveButton()).toHaveAccessibleDescription("No changes yet");
    expect(
      screen.getByRole("button", { name: "Remove the problem report email" }),
    ).toBeEnabled();
    expect(screen.queryByText(HEAD_OFFICE_NOTE)).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Problem report email" }),
    ).toBeInTheDocument();
  });

  it("refuses text that is not one address, names the field, focuses it, and sends nothing", async () => {
    renderWithAppQueryClient(<ProblemReportEmailCard />);
    await waitFor(() => expect(field()).toHaveValue(ADDRESS));
    const user = userEvent.setup();

    for (const bad of ["not an email", "a@b.co, c@d.co", "Somchai <a@b.co>"]) {
      await user.clear(field());
      await user.type(field(), bad);
      await user.click(saveButton());

      expect(
        screen.getByText(
          "Enter one email address, for example reports@example.com.",
        ),
      ).toBeInTheDocument();
      expect(field()).toHaveAttribute("aria-invalid", "true");
      expect(document.activeElement).toBe(field());
      expect(h.saveProblemReportEmail).not.toHaveBeenCalled();
    }
    // Typing again takes the red away.
    await user.type(field(), "x");
    expect(field()).not.toHaveAttribute("aria-invalid", "true");
  });

  it("saves a trimmed address once, re-reads before it says so, and makes the next open ask again", async () => {
    // The panel had been told Send is offered.
    await loadProblemReportAvailability();
    expect(knownProblemReportAvailability()).toBe(true);
    renderWithAppQueryClient(<ProblemReportEmailCard />);
    await waitFor(() => expect(field()).toHaveValue(ADDRESS));
    h.fetchProblemReportEmail.mockResolvedValue({
      email: "reports@gogocash.co",
      updated_at: "2026-11-10T04:00:00.000Z",
    });
    const user = userEvent.setup();

    await user.clear(field());
    await user.type(field(), "  reports@gogocash.co  ");
    expect(saveButton()).toBeEnabled();
    await user.click(saveButton());

    await screen.findByText("Problem report email saved.");
    expect(h.saveProblemReportEmail).toHaveBeenCalledTimes(1);
    expect(h.saveProblemReportEmail).toHaveBeenCalledWith(
      "reports@gogocash.co",
    );
    // The read ran again before the notice, and the field shows what was stored.
    expect(h.fetchProblemReportEmail).toHaveBeenCalledTimes(2);
    expect(field()).toHaveValue("reports@gogocash.co");
    expect(screen.getByText("Problem report email saved.")).toHaveAttribute(
      "role",
      "status",
    );
    expect(knownProblemReportAvailability()).toBeNull();
    expect(saveButton()).toBeDisabled();
  });

  it("sends one write however many times Save is pressed while it runs", async () => {
    renderWithAppQueryClient(<ProblemReportEmailCard />);
    await waitFor(() => expect(field()).toHaveValue(ADDRESS));
    let finish: (value: {
      email: string;
      updated_at: string;
    }) => void = () => {};
    h.saveProblemReportEmail.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const user = userEvent.setup();
    await user.clear(field());
    await user.type(field(), "reports@gogocash.co");

    await user.click(saveButton());
    await user.click(screen.getByRole("button", { name: "Saving…" }));
    await user.type(field(), "{Enter}");

    expect(h.saveProblemReportEmail).toHaveBeenCalledTimes(1);
    expect(field()).toHaveAttribute("readonly");
    expect(field()).not.toBeDisabled();
    finish({
      email: "reports@gogocash.co",
      updated_at: "2026-11-10T04:00:00.000Z",
    });
    await screen.findByText("Problem report email saved.");
  });

  it("keeps focus on the pressed button while it saves, then puts it on the field, never on the page", async () => {
    renderWithAppQueryClient(<ProblemReportEmailCard />);
    await waitFor(() => expect(field()).toHaveValue(ADDRESS));
    let finish: (value: {
      email: string;
      updated_at: string;
    }) => void = () => {};
    h.saveProblemReportEmail.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const user = userEvent.setup();
    await user.clear(field());
    await user.type(field(), "reports@gogocash.co");

    await user.click(saveButton());

    const busy = screen.getByRole("button", { name: "Saving…" });
    expect(busy).toHaveAttribute("aria-disabled", "true");
    expect(busy).not.toBeDisabled();
    expect(document.activeElement).toBe(busy);
    finish({
      email: "reports@gogocash.co",
      updated_at: "2026-11-10T04:00:00.000Z",
    });
    await screen.findByText("Problem report email saved.");
    // Save is off again ("No changes yet"): focus moved to the field.
    expect(saveButton()).toBeDisabled();
    expect(document.activeElement).toBe(field());
    expect(document.activeElement).not.toBe(document.body);
  });

  it("does not take focus from an admin who moved on while it saved", async () => {
    renderWithAppQueryClient(
      <>
        <button type="button">Elsewhere</button>
        <ProblemReportEmailCard />
      </>,
    );
    await waitFor(() => expect(field()).toHaveValue(ADDRESS));
    let finish: (value: {
      email: string;
      updated_at: string;
    }) => void = () => {};
    h.saveProblemReportEmail.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const user = userEvent.setup();
    await user.clear(field());
    await user.type(field(), "reports@gogocash.co");
    await user.click(saveButton());
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    elsewhere.focus();

    finish({
      email: "reports@gogocash.co",
      updated_at: "2026-11-10T04:00:00.000Z",
    });
    await screen.findByText("Problem report email saved.");

    expect(document.activeElement).toBe(elsewhere);
  });

  it("removes the address, says Send is hidden until one is set, and leaves the field empty", async () => {
    renderWithAppQueryClient(<ProblemReportEmailCard />);
    await waitFor(() => expect(field()).toHaveValue(ADDRESS));
    h.fetchProblemReportEmail.mockResolvedValue({
      email: null,
      updated_at: null,
    });
    const user = userEvent.setup();

    await user.click(
      screen.getByRole("button", { name: "Remove the problem report email" }),
    );

    await screen.findByText(
      "Address removed. Send to Super Admin is hidden until one is set.",
    );
    expect(h.saveProblemReportEmail).toHaveBeenCalledWith(null);
    expect(field()).toHaveValue("");
    expect(
      screen.queryByRole("button", { name: "Remove the problem report email" }),
    ).toBeNull();
    // The Remove that was pressed is gone: focus is on the field.
    expect(document.activeElement).toBe(field());
    // A blank box is not a save: removing is its own button.
    expect(saveButton()).toBeDisabled();
  });

  it("shows a refusal in the server's words, with no Try again, and keeps what was typed", async () => {
    renderWithAppQueryClient(<ProblemReportEmailCard />);
    await waitFor(() => expect(field()).toHaveValue(ADDRESS));
    h.saveProblemReportEmail.mockRejectedValueOnce(
      refusal(403, {
        code: "GLOBAL_SETTING_COUNTRY_SCOPED",
        message:
          "This setting applies to every country, so only head office can change it. Nothing was saved.",
      }),
    );
    const user = userEvent.setup();
    await user.clear(field());
    await user.type(field(), "reports@gogocash.co");

    await user.click(saveButton());

    expect(
      await screen.findByText(
        "This setting applies to every country, so only head office can change it. Nothing was saved.",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByText("Problem report email saved.")).toBeNull();
    expect(field()).toHaveValue("reports@gogocash.co");
    // Still pressable, and still where the admin left focus.
    expect(document.activeElement).toBe(saveButton());
    expect(saveButton()).not.toHaveAttribute("aria-disabled");
  });

  it("offers Try again after a failure that may have saved, and it sends the same address", async () => {
    renderWithAppQueryClient(<ProblemReportEmailCard />);
    await waitFor(() => expect(field()).toHaveValue(ADDRESS));
    h.saveProblemReportEmail.mockRejectedValueOnce(
      new AxiosError("timeout of 10000ms exceeded", "ECONNABORTED"),
    );
    const user = userEvent.setup();
    await user.clear(field());
    await user.type(field(), "reports@gogocash.co");
    await user.click(saveButton());

    await user.click(await screen.findByRole("button", { name: "Try again" }));

    await screen.findByText("Problem report email saved.");
    expect(h.saveProblemReportEmail.mock.calls.map(([email]) => email)).toEqual(
      ["reports@gogocash.co", "reports@gogocash.co"],
    );
  });

  it("says the read failed and reads again on Try again", async () => {
    h.fetchProblemReportEmail.mockRejectedValueOnce(
      refusal(500, { message: "Internal server error" }),
    );
    renderWithAppQueryClient(<ProblemReportEmailCard />);

    await userEvent.click(
      await screen.findByRole("button", { name: "Try again" }),
    );

    await waitFor(() => expect(field()).toHaveValue(ADDRESS));
    expect(h.fetchProblemReportEmail).toHaveBeenCalledTimes(2);
  });

  it("a failed refetch after the address loaded keeps the address and shows the error", async () => {
    const view = renderWithAppQueryClient(<ProblemReportEmailCard />);
    await waitFor(() => expect(field()).toHaveValue(ADDRESS));
    h.fetchProblemReportEmail.mockRejectedValueOnce(
      refusal(500, { message: "Internal server error" }),
    );

    await act(async () => {
      await view.client
        .refetchQueries({ queryKey: ["admin", "problem-reports", "email"] })
        .catch(() => undefined);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(field()).toHaveValue(ADDRESS);
    const alert = screen.getByRole("alert");
    expect(
      alert.textContent?.startsWith("Could not load the problem report email."),
    ).toBe(true);
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
  });

  it("a save followed by a failed refetch does not present the address as saved", async () => {
    renderWithAppQueryClient(<ProblemReportEmailCard />);
    await waitFor(() => expect(field()).toHaveValue(ADDRESS));
    h.fetchProblemReportEmail.mockRejectedValueOnce(
      refusal(500, { message: "Internal server error" }),
    );
    const user = userEvent.setup();
    await user.clear(field());
    await user.type(field(), "reports@gogocash.co");
    await user.click(saveButton());

    await waitFor(() =>
      expect(h.saveProblemReportEmail).toHaveBeenCalledTimes(1),
    );
    expect(screen.queryByText("Problem report email saved.")).toBeNull();
    const alert = await screen.findByRole("alert");
    expect(
      alert.textContent?.startsWith("Could not load the problem report email."),
    ).toBe(true);
    expect(field()).toHaveValue("reports@gogocash.co");
    expect(saveButton()).toHaveAttribute("aria-disabled", "true");

    fireEvent.click(saveButton());
    expect(h.saveProblemReportEmail).toHaveBeenCalledTimes(1);
  });

  it("asks nothing before the session is known", () => {
    h.perms.ready = false;
    renderWithAppQueryClient(<ProblemReportEmailCard />);

    expect(h.fetchProblemReportEmail).not.toHaveBeenCalled();
    expect(h.fetchProblemReportAvailability).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox")).toBeNull();
  });
});

describe("a Super Admin who is not head office", () => {
  it.each(["region", "country"] as const)(
    "reads the address as text with the head-office sentence and no controls (%s)",
    async (scope) => {
      h.perms.scope = scope;
      renderWithAppQueryClient(<ProblemReportEmailCard />);

      await screen.findByText(ADDRESS);

      expect(screen.getByText(HEAD_OFFICE_NOTE)).toBeInTheDocument();
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
      expect(
        screen.queryByRole("button", {
          name: /Remove the problem report email/,
        }),
      ).toBeNull();
      expect(h.saveProblemReportEmail).not.toHaveBeenCalled();
    },
  );

  it("says when no address is set", async () => {
    h.perms.scope = "country";
    h.fetchProblemReportEmail.mockResolvedValue({
      email: null,
      updated_at: null,
    });
    renderWithAppQueryClient(<ProblemReportEmailCard />);

    await screen.findByText(
      "No address is set. Send to Super Admin is hidden.",
    );

    expect(screen.getByText(HEAD_OFFICE_NOTE)).toBeInTheDocument();
  });
});

describe("every other role", () => {
  it.each(["viewer", "support", "approver", "accountant", undefined])(
    "learns only whether an address is set, and the address is never asked for (%s)",
    async (role) => {
      h.perms.apiRole = role;
      renderWithAppQueryClient(<ProblemReportEmailCard />);

      await screen.findByText("An address is set.");

      expect(h.fetchProblemReportAvailability).toHaveBeenCalledTimes(1);
      expect(h.fetchProblemReportEmail).not.toHaveBeenCalled();
      expect(document.body).not.toHaveTextContent(ADDRESS);
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
      expect(
        screen.getByText(
          "Only a Super Admin can see the address, and head office sets it for every country.",
        ),
      ).toBeInTheDocument();
    },
  );

  it("says when none is set", async () => {
    h.perms.apiRole = "viewer";
    h.fetchProblemReportAvailability.mockResolvedValue({ available: false });
    renderWithAppQueryClient(<ProblemReportEmailCard />);

    await screen.findByText(
      "No address is set. Send to Super Admin is hidden.",
    );
  });

  it("says the read failed and reads again on Try again", async () => {
    h.perms.apiRole = "viewer";
    h.fetchProblemReportAvailability.mockRejectedValueOnce(
      refusal(500, { message: "Internal server error" }),
    );
    renderWithAppQueryClient(<ProblemReportEmailCard />);
    const retry = await screen.findByRole("button", { name: "Try again" });

    await userEvent.click(retry);

    await screen.findByText("An address is set.");
    expect(
      within(document.body).queryByRole("button", { name: "Try again" }),
    ).toBeNull();
  });
});
