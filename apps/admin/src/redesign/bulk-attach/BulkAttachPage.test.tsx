// @vitest-environment happy-dom
/**
 * Page 43 · Bulk attach Impact links (#4231): one render test per drawn board
 * (1A to 1E), the Super Admin gate, the server's refusals in its own words,
 * and Escape with focus back on the opener.
 */
import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { resetCountUp } from "../ui/CountUp";
import { RISE_CLASS, resetRiseOnce } from "../ui/riseOnce";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  previewImpactFile: vi.fn(),
  applyImpactFile: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  apiRole: "superadmin" as string | undefined,
  role: "super_admin" as string,
  ready: true,
}));

vi.mock("./bulkAttachApi", () => ({
  previewImpactFile: api.previewImpactFile,
  applyImpactFile: api.applyImpactFile,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => perms.role !== "viewer",
    canMutateGlobal: true,
    apiRole: perms.apiRole,
    role: perms.role,
    ready: perms.ready,
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import { stubPhoneWidth, unstubPhoneWidth } from "../testing/narrowViewport";
import { cardHeadings, cardNamed, cardParts } from "../testing/stackedCards";
import BulkAttachPage from "./BulkAttachPage";
import {
  FIXTURE_ADDRESS_AND_LIVE_PREVIEW,
  FIXTURE_ADDRESS_PREVIEW,
  FIXTURE_ALL_INVALID_PREVIEW,
  FIXTURE_ALL_UNMATCHED_PREVIEW,
  FIXTURE_APPLIED,
  FIXTURE_CLASH_PREVIEW,
  FIXTURE_CLASH_TICKED_PREVIEW,
  FIXTURE_CSV,
  FIXTURE_FILE_ROWS,
  FIXTURE_LIVE_ADDRESS_PREVIEW,
  FIXTURE_LIVE_ONLY_PREVIEW,
  FIXTURE_NOTHING_PREVIEW,
  FIXTURE_PREVIEW,
  FIXTURE_RATES_APPLIED,
  FIXTURE_RATES_CSV,
  FIXTURE_RATES_PREVIEW,
  tickedOn,
} from "./bulkAttachFixtures";
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import type { BulkAttachTrackingPreviewResponse } from "@/lib/api";

const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";

function renderPage() {
  const client = makeTestQueryClient();
  const tree = () => (
    <QueryClientProvider client={client}>
      <BulkAttachPage />
    </QueryClientProvider>
  );
  const result = render(tree());
  /** Draws the page again, as a new answer about the session or role does. */
  return { ...result, redraw: () => result.rerender(tree()) };
}

/**
 * The server's two dry runs: step 2 asks with the tick off, and the 1B pop-up
 * asks again with it on (by default, the same file with no address clash).
 */
function serve(
  off: BulkAttachTrackingPreviewResponse,
  on: BulkAttachTrackingPreviewResponse = tickedOn(off),
) {
  api.previewImpactFile.mockImplementation(
    (_rows: unknown, changeLiveAddresses?: boolean) =>
      Promise.resolve(changeLiveAddresses ? on : off),
  );
}

function chooseFile(text: string, name = "impact-campaigns-oct.csv") {
  const input = screen.getByLabelText("Impact CSV file");
  const file = new File([text], name, { type: "text/csv" });
  fireEvent.change(input, { target: { files: [file] } });
}

async function dryRunShown() {
  await screen.findByRole("table", { name: "Dry run" });
}

beforeEach(() => {
  perms.apiRole = "superadmin";
  perms.role = "super_admin";
  perms.ready = true;
  api.previewImpactFile.mockResolvedValue(FIXTURE_PREVIEW);
  api.applyImpactFile.mockResolvedValue(FIXTURE_APPLIED);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("BulkAttachPage: drawn states", () => {
  it("before a file: step 1 asks for the file and nothing is sent", () => {
    renderPage();
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Bulk attach Impact links",
      }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "Link many brands to their Impact campaigns at once from a CSV file. Check the dry run first; only matched rows are saved.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("heading", { level: 2, name: /Choose the Impact file/ }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "A CSV with brand_name, and tracking_link, slug or default_rate. A link or a rate needs campaign_id.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Choose a CSV file" }),
    ).toBeTruthy();
    expect(api.previewImpactFile).not.toHaveBeenCalled();
  });

  it("1A Bulk attach Impact links: the file read, the dry run and the Apply button", async () => {
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();

    expect(api.previewImpactFile).toHaveBeenCalledTimes(1);
    expect(api.previewImpactFile).toHaveBeenCalledWith(FIXTURE_FILE_ROWS);

    expect(screen.getByText("impact-campaigns-oct.csv")).toBeTruthy();
    expect(
      screen.getByText(
        "7 rows read · columns brand_name, campaign_id, tracking_link, slug, commission_type, default_rate",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Choose another file" }),
    ).toBeTruthy();

    expect(
      screen.getByRole("heading", { level: 2, name: /Check what will happen/ }),
    ).toBeTruthy();
    expect(screen.getByText("A dry run: nothing is saved yet.")).toBeTruthy();
    // Each frame label also names a row's outcome in the table below.
    expect(screen.getAllByText("Will link")).toHaveLength(2);
    expect(screen.getAllByText("Will update the rate")).toHaveLength(2);
    expect(screen.getByText("Skipped")).toBeTruthy();
    expect(
      screen.getByText(
        "1 already linked, 1 not found, 1 address clash, 1 with errors in the file",
      ),
    ).toBeTruthy();

    const table = screen.getByRole("table", { name: "Dry run" });
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((cell) => cell.textContent);
    expect(headers).toEqual([
      "Name in the file",
      "Brand found",
      "Impact campaign",
      "Rate",
      "What happens",
    ]);
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(7);
    expect(within(rows[0]!).getByText("Will link")).toBeTruthy();
    expect(within(rows[5]!).getByText("5.00%")).toBeTruthy();
    expect(within(rows[0]!).getByText("5001")).toBeTruthy();
    expect(within(rows[1]!).getByText("Will update the rate")).toBeTruthy();
    expect(within(rows[2]!).getByText("Already linked")).toBeTruthy();
    expect(
      within(rows[3]!).getByText("Address clash: uniqlo is used"),
    ).toBeTruthy();
    expect(within(rows[4]!).getByText("No brand found")).toBeTruthy();
    expect(within(rows[4]!).getByText("None")).toBeTruthy();
    expect(
      within(rows[5]!).getByText("Will link and update the rate"),
    ).toBeTruthy();
    expect(
      within(rows[6]!).getByText("Not an Impact tracking link"),
    ).toBeTruthy();
    expect(within(rows[6]!).queryByText("None")).toBeNull();

    // Decision 2: a row with no brand found links to Create brand.
    const create = within(rows[4]!).getByRole("link", {
      name: "Create brand Zalora",
    });
    expect(create).toHaveAttribute("href", "/brands/create-brand?name=Zalora");

    expect(
      screen.getByRole("heading", { level: 2, name: /Apply/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Link 2 brands and update 2 rates" }),
    ).toBeTruthy();
    expect(screen.getByText("Skipped rows are left as they are.")).toBeTruthy();
    expect(api.applyImpactFile).not.toHaveBeenCalled();
  });

  it("while the dry run runs, step 2 shows its loading blocks", async () => {
    api.previewImpactFile.mockReturnValue(new Promise(() => {}));
    renderPage();
    chooseFile(FIXTURE_CSV);
    expect(await screen.findByText("Running the dry run")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Link / })).toBeNull();
  });

  it("1B Confirm address changes: lists the live addresses, tick off by default", async () => {
    serve(FIXTURE_LIVE_ADDRESS_PREVIEW);
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();

    await userEvent.click(screen.getByRole("button", { name: "Link 1 brand" }));
    const dialog = screen.getByRole("dialog", {
      name: "2 live shop addresses would change",
    });
    expect(
      within(dialog).getByText(
        "These brands are live; members may have their shop page saved.",
      ),
    ).toBeTruthy();
    expect(within(dialog).getByText("Samsonite")).toBeTruthy();
    expect(within(dialog).getByText("samsonite → samsonite-th")).toBeTruthy();
    expect(within(dialog).getByText("Ray-Ban")).toBeTruthy();
    expect(within(dialog).getByText("rayban → ray-ban")).toBeTruthy();
    const tick = within(dialog).getByRole("checkbox", {
      name: /Change these 2 shop addresses too/,
    });
    expect(tick).not.toBeChecked();
    expect(
      within(dialog).getByText(
        "Leave it off to link them and keep the old addresses.",
      ),
    ).toBeTruthy();
    expect(api.applyImpactFile).not.toHaveBeenCalled();

    // Off: link only, the old addresses stay.
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Link 1 brand" }),
    );
    await waitFor(() => {
      expect(api.applyImpactFile).toHaveBeenCalledWith(
        FIXTURE_FILE_ROWS,
        false,
      );
    });
  });

  it("1B: the tick changes the addresses too, and the button says so", async () => {
    serve(FIXTURE_LIVE_ADDRESS_PREVIEW);
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    await userEvent.click(screen.getByRole("button", { name: "Link 1 brand" }));
    const dialog = screen.getByRole("dialog");
    await userEvent.click(
      within(dialog).getByRole("checkbox", {
        name: /Change these 2 shop addresses too/,
      }),
    );
    await userEvent.click(
      within(dialog).getByRole("button", {
        name: "Link 1 brand and change 2 shop addresses",
      }),
    );
    await waitFor(() => {
      expect(api.applyImpactFile).toHaveBeenCalledWith(FIXTURE_FILE_ROWS, true);
    });
  });

  it.each([
    { tick: false, confirm: "Link 1 brand" },
    { tick: true, confirm: "Link 1 brand and change 2 shop addresses" },
  ])(
    "1B to 1C: confirming with the tick $tick closes the pop-up, shows Applied and sends one apply",
    async ({ tick, confirm }) => {
      serve(FIXTURE_LIVE_ADDRESS_PREVIEW);
      renderPage();
      chooseFile(FIXTURE_CSV);
      await dryRunShown();
      await userEvent.click(
        screen.getByRole("button", { name: "Link 1 brand" }),
      );
      const dialog = screen.getByRole("dialog");
      if (tick) await userEvent.click(within(dialog).getByRole("checkbox"));
      await userEvent.click(
        within(dialog).getByRole("button", { name: confirm }),
      );

      expect(
        await screen.findByRole("heading", { level: 2, name: "Applied" }),
      ).toBeTruthy();
      // The pop-up is gone with its confirm, so no second apply can be sent.
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(screen.queryByRole("button", { name: confirm })).toBeNull();
      expect(api.applyImpactFile).toHaveBeenCalledTimes(1);
      expect(api.applyImpactFile).toHaveBeenCalledWith(FIXTURE_FILE_ROWS, tick);
    },
  );

  it("1B: with the tick on, the button counts what the server would then write, and names the row it skips", async () => {
    serve(FIXTURE_CLASH_PREVIEW, FIXTURE_CLASH_TICKED_PREVIEW);
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    await userEvent.click(
      screen.getByRole("button", { name: "Change 1 shop address" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "1 live shop address would change",
    });
    // The pop-up asks the dry run again with the tick on.
    expect(api.previewImpactFile).toHaveBeenLastCalledWith(
      FIXTURE_FILE_ROWS,
      true,
    );
    expect(
      await within(dialog).findByText(
        "With the tick on, 1 row is skipped: Nike TH (Address clash: bags is in the file twice).",
      ),
    ).toBeTruthy();
    await userEvent.click(within(dialog).getByRole("checkbox"));
    // Not "Change 2 shop addresses": Samsonite takes bags, so Nike TH is skipped.
    expect(
      within(dialog).queryByRole("button", { name: "Change 2 shop addresses" }),
    ).toBeNull();
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Change 1 shop address" }),
    );
    await waitFor(() => {
      expect(api.applyImpactFile).toHaveBeenCalledWith(FIXTURE_FILE_ROWS, true);
    });
  });

  it("1B: the tick-on dry run is asked once per file, not on every opening", async () => {
    serve(FIXTURE_LIVE_ADDRESS_PREVIEW);
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    const apply = screen.getByRole("button", { name: "Link 1 brand" });
    await userEvent.click(apply);
    await userEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", {
        name: "Cancel",
      }),
    );
    await userEvent.click(apply);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(api.previewImpactFile).toHaveBeenCalledTimes(2);
    expect(api.previewImpactFile).toHaveBeenNthCalledWith(
      2,
      FIXTURE_FILE_ROWS,
      true,
    );
  });

  it("1B: until the tick-on dry run answers, the ticked button waits", async () => {
    let answer: (value: BulkAttachTrackingPreviewResponse) => void = () => {};
    api.previewImpactFile.mockImplementation(
      (_rows: unknown, changeLiveAddresses?: boolean) =>
        changeLiveAddresses
          ? new Promise<BulkAttachTrackingPreviewResponse>((resolve) => {
              answer = resolve;
            })
          : Promise.resolve(FIXTURE_LIVE_ADDRESS_PREVIEW),
    );
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    await userEvent.click(screen.getByRole("button", { name: "Link 1 brand" }));
    const dialog = screen.getByRole("dialog");
    const tick = within(dialog).getByRole("checkbox");
    await userEvent.click(tick);
    expect(
      within(dialog).getByRole("button", { name: "Checking the addresses…" }),
    ).toBeDisabled();
    // With the tick off, the button does not wait.
    await userEvent.click(tick);
    expect(
      within(dialog).getByRole("button", { name: "Link 1 brand" }),
    ).toBeEnabled();
    await userEvent.click(tick);
    answer(tickedOn(FIXTURE_LIVE_ADDRESS_PREVIEW));
    expect(
      await within(dialog).findByRole("button", {
        name: "Link 1 brand and change 2 shop addresses",
      }),
    ).toBeEnabled();
  });

  it("1B: a tick-on dry run that failed says so, and Check again asks it again", async () => {
    let tickOnCalls = 0;
    api.previewImpactFile.mockImplementation(
      (_rows: unknown, changeLiveAddresses?: boolean) => {
        if (!changeLiveAddresses) {
          return Promise.resolve(FIXTURE_LIVE_ADDRESS_PREVIEW);
        }
        tickOnCalls += 1;
        return tickOnCalls === 1
          ? Promise.reject({ message: "Internal server error", status: 500 })
          : Promise.resolve(tickedOn(FIXTURE_LIVE_ADDRESS_PREVIEW));
      },
    );
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    await userEvent.click(screen.getByRole("button", { name: "Link 1 brand" }));
    const dialog = screen.getByRole("dialog");
    const tick = within(dialog).getByRole("checkbox");
    await userEvent.click(tick);
    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toBe(
      "Could not check what the tick changes. Internal server error",
    );
    expect(
      within(dialog).getByRole("button", {
        name: "Could not check the addresses",
      }),
    ).toBeDisabled();
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Check again" }),
    );
    expect(
      await within(dialog).findByRole("button", {
        name: "Link 1 brand and change 2 shop addresses",
      }),
    ).toBeEnabled();
    expect(within(dialog).queryByRole("alert")).toBeNull();
    // The button that had focus is gone: focus goes back to the tick.
    expect(document.activeElement).toBe(tick);
    expect(tickOnCalls).toBe(2);
  });

  it("1B: focus starts on the tick, and Tab and Shift+Tab stay inside the pop-up", async () => {
    serve(FIXTURE_LIVE_ADDRESS_PREVIEW);
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    await userEvent.click(screen.getByRole("button", { name: "Link 1 brand" }));
    const dialog = screen.getByRole("dialog");
    expect(document.activeElement).toBe(within(dialog).getByRole("checkbox"));

    const close = within(dialog).getByRole("button", { name: "Close" });
    const confirm = within(dialog).getByRole("button", {
      name: "Link 1 brand",
    });
    confirm.focus();
    await userEvent.tab();
    expect(document.activeElement).toBe(close);
    await userEvent.tab({ shift: true });
    expect(document.activeElement).toBe(confirm);
  });

  it("1B: a focus move behind the pop-up (Cmd/Ctrl+K, a script) comes back to the tick (#5210)", async () => {
    serve(FIXTURE_LIVE_ADDRESS_PREVIEW);
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    const apply = screen.getByRole("button", { name: "Link 1 brand" });
    await userEvent.click(apply);
    const tick = within(screen.getByRole("dialog")).getByRole("checkbox");
    expect(document.activeElement).toBe(tick);
    apply.focus();
    expect(document.activeElement).toBe(tick);
  });

  it("1B: the pop-up is described by its line, and a press on the backdrop does not close it", async () => {
    serve(FIXTURE_LIVE_ADDRESS_PREVIEW);
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    await userEvent.click(screen.getByRole("button", { name: "Link 1 brand" }));
    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAccessibleDescription(
      "These brands are live; members may have their shop page saved.",
    );
    fireEvent.mouseDown(dialog.parentElement!);
    fireEvent.click(dialog.parentElement!);
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(api.applyImpactFile).not.toHaveBeenCalled();
  });

  it("1B: while the apply runs, focus holds on the pop-up itself", async () => {
    serve(FIXTURE_LIVE_ADDRESS_PREVIEW);
    api.applyImpactFile.mockReturnValue(new Promise(() => {}));
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    await userEvent.click(screen.getByRole("button", { name: "Link 1 brand" }));
    const dialog = screen.getByRole("dialog");
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Link 1 brand" }),
    );
    await waitFor(() => expect(document.activeElement).toBe(dialog));
    expect(dialog).toHaveAttribute("aria-busy", "true");
  });

  it("1B: an address that is not live changes with the tick off, and the tick adds the live one", async () => {
    serve(FIXTURE_ADDRESS_AND_LIVE_PREVIEW);
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    await userEvent.click(
      screen.getByRole("button", { name: "Change 1 shop address" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "1 live shop address would change",
    });
    expect(
      within(dialog).getByText(
        "Leave it off to save the other changes and keep the old addresses.",
      ),
    ).toBeTruthy();
    expect(
      within(dialog).getByRole("button", { name: "Change 1 shop address" }),
    ).toBeEnabled();
    await userEvent.click(
      within(dialog).getByRole("checkbox", {
        name: /Change this shop address too/,
      }),
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Change 2 shop addresses" }),
    );
    await waitFor(() => {
      expect(api.applyImpactFile).toHaveBeenCalledWith(FIXTURE_FILE_ROWS, true);
    });
  });

  it("1A: a file that only changes an address that is not live names it on Apply", async () => {
    api.previewImpactFile.mockResolvedValue(FIXTURE_ADDRESS_PREVIEW);
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    await userEvent.click(
      screen.getByRole("button", { name: "Change 1 shop address" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => {
      expect(api.applyImpactFile).toHaveBeenCalledWith(
        FIXTURE_FILE_ROWS,
        false,
      );
    });
  });

  it("1B: Escape closes the pop-up, sends nothing, and focus returns to Apply", async () => {
    serve(FIXTURE_LIVE_ADDRESS_PREVIEW);
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    const apply = screen.getByRole("button", { name: "Link 1 brand" });
    await userEvent.click(apply);
    expect(screen.getByRole("dialog")).toBeTruthy();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(apply);
    expect(api.applyImpactFile).not.toHaveBeenCalled();
  });

  it("1B: Close and Cancel each close the pop-up without sending", async () => {
    serve(FIXTURE_LIVE_ADDRESS_PREVIEW);
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    await userEvent.click(screen.getByRole("button", { name: "Link 1 brand" }));
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Link 1 brand" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(api.applyImpactFile).not.toHaveBeenCalled();
  });

  it("1B: a file that only changes live addresses says nothing else is saved", async () => {
    serve(FIXTURE_LIVE_ONLY_PREVIEW);
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    await userEvent.click(
      screen.getByRole("button", { name: "Change 1 shop address" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "1 live shop address would change",
    });
    expect(within(dialog).getByText("uniqlo-th → uniqlo")).toBeTruthy();
    expect(
      within(dialog).getByText(
        "Nothing else in the file would be saved, so with it off there is nothing to apply.",
      ),
    ).toBeTruthy();
    expect(within(dialog).queryByText(/Leave it off to link them/)).toBeNull();
    const confirm = within(dialog).getByRole("button", {
      name: "Nothing to apply",
    });
    expect(confirm).toBeDisabled();
    await userEvent.click(confirm);
    expect(api.applyImpactFile).not.toHaveBeenCalled();

    await userEvent.click(
      within(dialog).getByRole("checkbox", {
        // Nothing else is saved, so the tick does not say "too".
        name: /^Change this shop address (?!too)/,
      }),
    );
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Change 1 shop address" }),
    );
    await waitFor(() => {
      expect(api.applyImpactFile).toHaveBeenCalledWith(FIXTURE_FILE_ROWS, true);
    });
  });

  it("1B: while the apply runs, nothing in the pop-up can change or close it", async () => {
    serve(FIXTURE_LIVE_ADDRESS_PREVIEW);
    api.applyImpactFile.mockReturnValue(new Promise(() => {}));
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    await userEvent.click(screen.getByRole("button", { name: "Link 1 brand" }));
    const dialog = screen.getByRole("dialog");
    const confirm = within(dialog).getByRole("button", {
      name: "Link 1 brand",
    });
    await userEvent.click(confirm);
    await waitFor(() => expect(confirm).toBeDisabled());
    expect(within(dialog).getByRole("checkbox")).toBeDisabled();
    expect(
      within(dialog).getByRole("button", { name: "Cancel" }),
    ).toBeDisabled();
    expect(
      within(dialog).getByRole("button", { name: "Close" }),
    ).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await userEvent.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBe(dialog);
    fireEvent.click(confirm);
    expect(api.applyImpactFile).toHaveBeenCalledTimes(1);
  });

  it("1B: the pop-up's Close is the 36px close", async () => {
    serve(FIXTURE_LIVE_ADDRESS_PREVIEW);
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    await userEvent.click(screen.getByRole("button", { name: "Link 1 brand" }));
    expect(
      within(screen.getByRole("dialog"))
        .getByRole("button", { name: "Close" })
        .className.split(" "),
    ).toEqual(expect.arrayContaining(["h-9", "w-9"]));
  });

  it("Apply sends once: it and Choose another file wait while the apply runs", async () => {
    api.applyImpactFile.mockReturnValue(new Promise(() => {}));
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    const apply = screen.getByRole("button", {
      name: "Link 2 brands and update 2 rates",
    });
    await userEvent.click(apply);
    await waitFor(() => expect(apply).toBeDisabled());
    fireEvent.click(apply);
    expect(api.applyImpactFile).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole("button", { name: "Choose another file" }),
    ).toBeDisabled();
  });

  it("while the apply runs, Apply says Applying… and step 3 is busy", async () => {
    api.applyImpactFile.mockReturnValue(new Promise(() => {}));
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    const apply = screen.getByRole("button", {
      name: "Link 2 brands and update 2 rates",
    });
    expect(apply.closest("[aria-busy]")).toBeNull();
    await userEvent.click(apply);
    await waitFor(() => expect(apply).toHaveAccessibleName("Applying…"));
    expect(apply).toBeDisabled();
    expect(apply.closest('[aria-busy="true"]')).not.toBeNull();
  });

  it("a failed apply that lands after another file was read shows no error on it", async () => {
    let fail!: (error: unknown) => void;
    api.applyImpactFile.mockReturnValue(
      new Promise((_, reject) => {
        fail = reject;
      }),
    );
    renderPage();
    chooseFile(FIXTURE_CSV, "a.csv");
    await dryRunShown();
    await userEvent.click(
      screen.getByRole("button", { name: "Link 2 brands and update 2 rates" }),
    );
    chooseFile(FIXTURE_CSV, "b.csv");
    await screen.findByText("b.csv");
    await dryRunShown();
    fail({ message: FORBIDDEN, status: 403 });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(FORBIDDEN)).toBeNull();
  });

  it("choosing a file clears the picker, so the same file can be chosen again", async () => {
    renderPage();
    const input = screen.getByLabelText("Impact CSV file") as HTMLInputElement;
    const cleared: unknown[] = [];
    Object.defineProperty(input, "value", {
      configurable: true,
      get: () => "",
      set: (value: unknown) => {
        cleared.push(value);
      },
    });
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    expect(cleared).toEqual([""]);
  });

  it("an apply that lands after another file was read does not replace its dry run", async () => {
    let land!: (answer: typeof FIXTURE_APPLIED) => void;
    api.applyImpactFile.mockReturnValue(
      new Promise((resolve) => {
        land = resolve;
      }),
    );
    renderPage();
    chooseFile(FIXTURE_CSV, "a.csv");
    await dryRunShown();
    await userEvent.click(
      screen.getByRole("button", { name: "Link 2 brands and update 2 rates" }),
    );
    chooseFile(FIXTURE_CSV, "b.csv");
    await screen.findByText("b.csv");
    await dryRunShown();
    land(FIXTURE_APPLIED);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("heading", { name: "Applied" })).toBeNull();
    expect(screen.getByRole("table", { name: "Dry run" })).toBeTruthy();
  });

  it("focus moves to the step-1 button after a read, and to Applied after an apply", async () => {
    renderPage();
    const choose = screen.getByRole("button", { name: "Choose a CSV file" });
    vi.spyOn(
      screen.getByLabelText("Impact CSV file") as HTMLInputElement,
      "click",
    ).mockImplementation(() => {});
    await userEvent.click(choose);
    expect(document.activeElement).toBe(choose);
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Choose another file" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Link 2 brands and update 2 rates" }),
    );
    const heading = await screen.findByRole("heading", {
      level: 2,
      name: "Applied",
    });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it("focus moves to Choose another file when 1E or 1D replaces the steps", async () => {
    api.previewImpactFile.mockResolvedValue(FIXTURE_NOTHING_PREVIEW);
    renderPage();
    vi.spyOn(
      screen.getByLabelText("Impact CSV file") as HTMLInputElement,
      "click",
    ).mockImplementation(() => {});
    await userEvent.click(
      screen.getByRole("button", { name: "Choose a CSV file" }),
    );
    chooseFile(FIXTURE_CSV);
    await screen.findByText("Nothing to apply");
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Choose another file" }),
      ),
    );

    await userEvent.click(
      screen.getByRole("button", { name: "Choose another file" }),
    );
    chooseFile("name,slug\nNike TH,nike\n");
    await screen.findByText("This file cannot be read");
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Choose another file" }),
      ),
    );
  });

  it("1C names the shop addresses the apply changed", async () => {
    api.applyImpactFile.mockResolvedValue({
      ...FIXTURE_APPLIED,
      slug_updated: [
        {
          brand_id: "b-nike",
          brand_name: "Nike TH",
          previous_shop_slug: "nike",
          shop_slug: "nike-th",
        },
      ],
    });
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    await userEvent.click(
      screen.getByRole("button", { name: "Link 2 brands and update 2 rates" }),
    );
    expect(
      await screen.findByText(
        "Changed 1 shop address. Saved in Platform activity. Linked brands show on Brands now.",
      ),
    ).toBeTruthy();
  });

  it("1C Applied: linked, rates updated and skipped from the server's answer", async () => {
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    await userEvent.click(
      screen.getByRole("button", { name: "Link 2 brands and update 2 rates" }),
    );

    expect(
      await screen.findByRole("heading", { level: 2, name: "Applied" }),
    ).toBeTruthy();
    expect(api.applyImpactFile).toHaveBeenCalledWith(FIXTURE_FILE_ROWS, false);
    expect(screen.getByText("Linked")).toBeTruthy();
    expect(screen.getByText("Rates updated")).toBeTruthy();
    expect(screen.getByText("Listed below with the reason")).toBeTruthy();
    expect(
      screen.getByText(
        "Saved in Platform activity. Linked brands show on Brands now.",
      ),
    ).toBeTruthy();
    // The row the server could not save, in its own words.
    expect(screen.getByText("1 row was not saved")).toBeTruthy();
    expect(
      screen.getByText("Puma TH: Impact integration not found."),
    ).toBeTruthy();

    const skipped = screen.getByRole("table", { name: "Skipped rows" });
    const rows = within(skipped).getAllByRole("row").slice(1);
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringContaining("Sephora TH"),
      expect.stringContaining("Uniqlo"),
      expect.stringContaining("Zalora"),
      expect.stringContaining("Bad Link"),
    ]);
    expect(
      within(skipped).getByRole("link", { name: "Create brand Zalora" }),
    ).toHaveAttribute("href", "/brands/create-brand?name=Zalora");
    // The steps are gone; the next file starts again.
    expect(screen.queryByRole("table", { name: "Dry run" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Choose another file" }),
    ).toBeTruthy();
  });

  it("1C: when every row the apply tried failed, it says nothing was saved", async () => {
    api.applyImpactFile.mockResolvedValue({
      ...FIXTURE_APPLIED,
      attached: [],
      commission_updated: [],
      slug_updated: [],
      errors: [
        {
          row_index: 0,
          brand_id: "b-nike",
          brand_name: "Nike TH",
          reason: "The member rate is above the ceiling.",
        },
        {
          row_index: 5,
          brand_id: "b-puma",
          brand_name: "Puma TH",
          reason: "Impact integration not found.",
        },
      ],
    });
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    await userEvent.click(
      screen.getByRole("button", { name: "Link 2 brands and update 2 rates" }),
    );
    const heading = await screen.findByRole("heading", {
      level: 2,
      name: "Nothing was saved",
    });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    expect(screen.queryByRole("heading", { name: "Applied" })).toBeNull();
    expect(screen.queryByText(/Saved in Platform activity/)).toBeNull();
    expect(screen.getByText("2 rows were not saved")).toBeTruthy();
    expect(
      screen.getByText("Nike TH: The member rate is above the ceiling."),
    ).toBeTruthy();
    expect(screen.getByRole("table", { name: "Skipped rows" })).toBeTruthy();
  });

  it("1D Wrong columns: names the missing column and sends nothing", async () => {
    renderPage();
    chooseFile("name,campaign_id,tracking_link\nNike TH,1,https://x.test/1\n");
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("This file cannot be read")).toBeTruthy();
    expect(
      within(alert).getByText(
        'impact-campaigns-oct.csv has no column "brand_name". The file needs brand_name, and tracking_link, slug or default_rate. tracking_link needs campaign_id, and default_rate needs commission_type and campaign_id.',
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Choose another file" }),
    ).toBeTruthy();
    expect(api.previewImpactFile).not.toHaveBeenCalled();
    expect(screen.queryByRole("table", { name: "Dry run" })).toBeNull();
  });

  it("1D: a rate the reader cannot take exactly is named and nothing is sent", async () => {
    renderPage();
    chooseFile(
      'brand_name,campaign_id,commission_type,default_rate,currency\nNike TH,5001,flat,"1,290",THB\n',
      "rates.csv",
    );
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText("This file cannot be read")).toBeTruthy();
    expect(
      within(alert).getByText(
        /^rates\.csv has a value that is not a number: row 2 \(Nike TH\) default_rate "1,290"\./,
      ),
    ).toBeTruthy();
    expect(api.previewImpactFile).not.toHaveBeenCalled();
  });

  it("1E Nothing to apply: the empty state, why, the rows and Choose another file", async () => {
    api.previewImpactFile.mockResolvedValue(FIXTURE_NOTHING_PREVIEW);
    renderPage();
    chooseFile(FIXTURE_CSV);
    expect(await screen.findByText("Nothing to apply")).toBeTruthy();
    expect(
      screen.getByText(
        "None of the 2 rows in the file would change anything: 1 already linked, 1 not found. Each row below says why.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Choose another file" }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Link / })).toBeNull();
    const table = screen.getByRole("table", { name: "Dry run" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(within(rows[0]!).getByText("Already linked")).toBeTruthy();
    expect(within(rows[1]!).getByText("No brand found")).toBeTruthy();
    expect(
      within(rows[1]!).getByRole("link", { name: "Create brand Zalora" }),
    ).toHaveAttribute("href", "/brands/create-brand?name=Zalora");
  });

  it("1E: a file where every row is invalid names the errors, never 'already linked'", async () => {
    api.previewImpactFile.mockResolvedValue(FIXTURE_ALL_INVALID_PREVIEW);
    renderPage();
    chooseFile(FIXTURE_CSV);
    expect(await screen.findByText("Nothing to apply")).toBeTruthy();
    expect(
      screen.getByText(
        "None of the 2 rows in the file would change anything: 2 with errors in the file. Each row below says why.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/already linked/)).toBeNull();
    const table = screen.getByRole("table", { name: "Dry run" });
    expect(
      within(table).getByText("The campaign ID does not match the link"),
    ).toBeTruthy();
    expect(within(table).getByText("Not an Impact tracking link")).toBeTruthy();
  });

  it("1E: every row with no brand found keeps its Create brand link", async () => {
    api.previewImpactFile.mockResolvedValue(FIXTURE_ALL_UNMATCHED_PREVIEW);
    renderPage();
    chooseFile(FIXTURE_CSV);
    expect(await screen.findByText("Nothing to apply")).toBeTruthy();
    expect(
      screen
        .getAllByRole("link", { name: /^Create brand / })
        .map((link) => link.getAttribute("aria-label")),
    ).toEqual(["Create brand Nike TH", "Create brand Zalora"]);
    // Create brand opens with the file's name, ready for the form to read.
    expect(
      screen.getByRole("link", { name: "Create brand Nike TH" }),
    ).toHaveAttribute("href", "/brands/create-brand?name=Nike%20TH");
  });

  it("a file of more than 25 rows gets the pager", async () => {
    const many: BulkAttachTrackingPreviewResponse = {
      ...FIXTURE_NOTHING_PREVIEW,
      already_has_link: [],
      unmatched: Array.from({ length: 30 }, (_, index) => ({
        ...FIXTURE_NOTHING_PREVIEW.unmatched[0]!,
        row_index: index,
        brand_name: `Brand ${index + 1}`,
      })),
    };
    api.previewImpactFile.mockResolvedValue(many);
    renderPage();
    chooseFile(FIXTURE_CSV);
    const table = await screen.findByRole("table", { name: "Dry run" });
    expect(within(table).getAllByRole("row").slice(1)).toHaveLength(25);
    expect(
      screen.getByRole("navigation", { name: "Dry run pages" }),
    ).toBeTruthy();

    // Page 2, then a larger page size: back to page 1 with every row.
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    expect(within(table).getAllByRole("row").slice(1)).toHaveLength(5);
    await userEvent.selectOptions(screen.getByRole("combobox"), "50");
    expect(within(table).getAllByRole("row").slice(1)).toHaveLength(30);
  });

  it("a flat rate says the member rate is set by hand, in the dry run and in 1C (round 3, M1)", async () => {
    serve(FIXTURE_RATES_PREVIEW);
    api.applyImpactFile.mockResolvedValue(FIXTURE_RATES_APPLIED);
    renderPage();
    chooseFile(FIXTURE_RATES_CSV, "rates.csv");
    await dryRunShown();
    const table = screen.getByRole("table", { name: "Dry run" });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(within(rows[0]!).getByText("1,290.00 THB")).toBeTruthy();
    expect(
      within(rows[0]!).getByText(
        "Member rate not changed: set it by hand on the brand",
      ),
    ).toBeTruthy();
    expect(within(rows[1]!).getByText("7.00%")).toBeTruthy();
    expect(
      within(rows[1]!).getByText("Members get 4.90% after the 30% fee"),
    ).toBeTruthy();
    // The rate frame says one of the two is not a member rate.
    expect(screen.getByText("1 member rate to set by hand")).toBeTruthy();

    await userEvent.click(
      screen.getByRole("button", { name: "Update 2 rates" }),
    );
    await screen.findByRole("heading", { level: 2, name: "Applied" });
    expect(
      screen.getByText("Member rate not changed for 1 brand"),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "A flat rate is an amount, so the member rate stays as it was. Set it by hand on each brand.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Adidas TH").tagName).toBe("LI");
    expect(screen.queryByText("Sephora TH")).toBeNull();
    expect(screen.getByText("1 member rate to set by hand")).toBeTruthy();
  });

  it("1D: a rates file with no campaign_id is named, since no rate could find its link (round 3, M2)", async () => {
    renderPage();
    chooseFile(
      "brand_name,commission_type,default_rate\nAdidas TH,percent,7\n",
      "rates.csv",
    );
    const alert = await screen.findByRole("alert");
    expect(
      within(alert).getByText(
        /^rates\.csv has no column "campaign_id" beside "default_rate"\./,
      ),
    ).toBeTruthy();
    expect(api.previewImpactFile).not.toHaveBeenCalled();
  });

  it("the Impact campaign's name is drawn greyed, waiting on the server (round 3, M3)", async () => {
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    const waiting = screen.getByRole("group", {
      name: "Impact campaign names",
    });
    expect(within(waiting).getByText("Waiting on the server")).toBeTruthy();
    expect(within(waiting).getByText("Impact campaign names")).toBeTruthy();
  });

  it("a failed apply runs the dry run again before Apply is offered (round 3, L2)", async () => {
    api.applyImpactFile.mockRejectedValueOnce({
      message: "Internal server error",
      status: 500,
    });
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    let answer!: (preview: BulkAttachTrackingPreviewResponse) => void;
    api.previewImpactFile.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Link 2 brands and update 2 rates" }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(
      "Internal server error Some rows may already be saved, so the dry run runs again: check it before you apply.",
    );
    // No Apply until the new dry run answers.
    expect(api.previewImpactFile).toHaveBeenCalledTimes(2);
    expect(api.previewImpactFile).toHaveBeenLastCalledWith(FIXTURE_FILE_ROWS);
    expect(screen.queryByRole("button", { name: /^Link / })).toBeNull();
    expect(screen.getByText("Running the dry run")).toBeTruthy();
    // Apply had focus and is gone: focus goes to the file chooser.
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Choose another file" }),
      ),
    );
    answer(FIXTURE_PREVIEW);
    await dryRunShown();
    expect(
      screen.getByRole("button", { name: "Link 2 brands and update 2 rates" }),
    ).toBeEnabled();
    expect(screen.getByRole("alert").textContent).toMatch(
      /Some rows may already be saved/,
    );
    expect(api.applyImpactFile).toHaveBeenCalledTimes(1);
  });

  it("a failed apply from the pop-up closes it and runs the dry run again (round 3, L2)", async () => {
    serve(FIXTURE_LIVE_ADDRESS_PREVIEW);
    api.applyImpactFile.mockRejectedValueOnce({ message: "", status: 0 });
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    await userEvent.click(screen.getByRole("button", { name: "Link 1 brand" }));
    const dialog = screen.getByRole("dialog");
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Link 1 brand" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect((await screen.findByRole("alert")).textContent).toMatch(
      /Some rows may already be saved/,
    );
    await dryRunShown();
    expect(
      api.previewImpactFile.mock.calls.filter(([, ticked]) => !ticked),
    ).toHaveLength(2);
    // The pop-up asks the tick-on dry run again for the new answer.
    await userEvent.click(screen.getByRole("button", { name: "Link 1 brand" }));
    await waitFor(() =>
      expect(
        api.previewImpactFile.mock.calls.filter(([, ticked]) => ticked),
      ).toHaveLength(2),
    );
  });

  it("step 1 names the rows left out for a blank brand_name (round 3, L3)", async () => {
    renderPage();
    chooseFile("brand_name,slug\nNike TH,nike\n,orphan\n");
    await dryRunShown();
    expect(
      screen.getByText("1 row has no brand_name and is left out: row 3"),
    ).toBeTruthy();
    expect(api.previewImpactFile).toHaveBeenCalledWith([
      { brand_name: "Nike TH", slug: "nike" },
    ]);
  });

  it("a file the browser cannot read is named in 1D, and nothing is sent (round 3, L4)", async () => {
    renderPage();
    const input = screen.getByLabelText("Impact CSV file");
    const file = new File(["x"], "cloud-only.csv", { type: "text/csv" });
    Object.defineProperty(file, "text", {
      value: () => Promise.reject(new Error("NotReadableError")),
    });
    fireEvent.change(input, { target: { files: [file] } });
    const alert = await screen.findByRole("alert");
    expect(
      within(alert).getByText(
        "Could not read cloud-only.csv. Choose it again.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Choose another file" }),
    ).toBeTruthy();
    expect(api.previewImpactFile).not.toHaveBeenCalled();
  });

  it("1C: an apply that only changed an address reads Applied (round 3, L6)", async () => {
    serve(FIXTURE_ADDRESS_PREVIEW);
    api.applyImpactFile.mockResolvedValue({
      preview: FIXTURE_ADDRESS_PREVIEW,
      attached: [],
      commission_updated: [],
      slug_updated: [
        {
          brand_id: "b-nike",
          brand_name: "Nike TH",
          previous_shop_slug: "nike",
          shop_slug: "nike-th",
        },
      ],
      skipped: [],
      errors: [],
    });
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    await userEvent.click(
      screen.getByRole("button", { name: "Change 1 shop address" }),
    );
    expect(
      await screen.findByRole("heading", { level: 2, name: "Applied" }),
    ).toBeTruthy();
    expect(screen.queryByText("Nothing was saved")).toBeNull();
    expect(
      screen.getByText(
        "Changed 1 shop address. Saved in Platform activity. Linked brands show on Brands now.",
      ),
    ).toBeTruthy();
  });

  it("1C, then Choose another file, shows the new file's dry run (round 3, L6)", async () => {
    renderPage();
    chooseFile(FIXTURE_CSV, "a.csv");
    await dryRunShown();
    await userEvent.click(
      screen.getByRole("button", { name: "Link 2 brands and update 2 rates" }),
    );
    await screen.findByRole("heading", { level: 2, name: "Applied" });
    vi.spyOn(
      screen.getByLabelText("Impact CSV file") as HTMLInputElement,
      "click",
    ).mockImplementation(() => {});
    await userEvent.click(
      screen.getByRole("button", { name: "Choose another file" }),
    );
    chooseFile(FIXTURE_CSV, "b.csv");
    await screen.findByText("b.csv");
    await dryRunShown();
    expect(screen.queryByRole("heading", { name: "Applied" })).toBeNull();
    expect(
      screen.getByRole("button", { name: "Link 2 brands and update 2 rates" }),
    ).toBeTruthy();
  });

  it("while the dry run runs, step 2 is busy (round 3, L9)", async () => {
    api.previewImpactFile.mockReturnValue(new Promise(() => {}));
    renderPage();
    chooseFile(FIXTURE_CSV);
    const loading = await screen.findByText("Running the dry run");
    expect(loading.closest('[aria-busy="true"]')).not.toBeNull();
  });

  it("Choose another file opens the file picker", async () => {
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    const input = screen.getByLabelText("Impact CSV file") as HTMLInputElement;
    const click = vi.spyOn(input, "click");
    await userEvent.click(
      screen.getByRole("button", { name: "Choose another file" }),
    );
    expect(click).toHaveBeenCalledTimes(1);
  });
});

describe("BulkAttachPage: who may apply, and the server's words", () => {
  it("a viewer loads the page, is told who can run it, and cannot choose a file", async () => {
    perms.apiRole = "support";
    perms.role = "viewer";
    renderPage();
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Bulk attach Impact links",
      }),
    ).toBeTruthy();
    // Said before a file is chosen, so the refusal is not a surprise.
    expect(
      screen.getByText(
        "Only a Super Admin can run the dry run and apply. Ask one to link these brands.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Choose a CSV file" }),
    ).toBeDisabled();
    // Even a file that reaches the picker is not read or sent.
    chooseFile(FIXTURE_CSV);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.previewImpactFile).not.toHaveBeenCalled();
    expect(screen.queryByText("impact-campaigns-oct.csv")).toBeNull();
  });

  it("a dry run the server refuses (403) shows its words, with no Try again", async () => {
    api.previewImpactFile.mockRejectedValue({
      message: FORBIDDEN,
      status: 403,
    });
    renderPage();
    chooseFile(FIXTURE_CSV);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(`Could not load the dry run. ${FORBIDDEN}`);
    // A refusal does not change on a second try.
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Link / })).toBeNull();
  });

  it("a file the server refuses whole (400) shows its words, with no Try again", async () => {
    const refused = "rows.6.tracking_link must be a URL address";
    api.previewImpactFile.mockRejectedValue({ message: refused, status: 400 });
    renderPage();
    chooseFile(FIXTURE_CSV);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(`Could not load the dry run. ${refused}`);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("a Super Admin sees no role notice", async () => {
    renderPage();
    expect(screen.queryByText(/Only a Super Admin/)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Choose a CSV file" }),
    ).toBeEnabled();
  });

  it("while the role loads, no role notice shows and no file can be chosen", async () => {
    perms.ready = false;
    perms.apiRole = undefined;
    renderPage();
    expect(screen.queryByText(/Only a Super Admin/)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Choose a CSV file" }),
    ).toBeDisabled();
  });

  it("when the role answer is lost after a dry run, Apply, the role line and the chooser wait for it", async () => {
    const page = renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    expect(
      screen.getByRole("button", { name: "Choose another file" }),
    ).toBeEnabled();
    perms.ready = false;
    page.redraw();
    expect(
      screen.queryByRole("button", {
        name: "Link 2 brands and update 2 rates",
      }),
    ).toBeNull();
    expect(screen.queryByText(/Only a Super Admin/)).toBeNull();
    expect(
      screen.getByRole("button", { name: "Choose another file" }),
    ).toBeDisabled();
  });

  it("a chooser drawn before the role changed opens no file picker", async () => {
    const page = renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    await userEvent.click(
      screen.getByRole("button", { name: "Link 2 brands and update 2 rates" }),
    );
    await screen.findByRole("heading", { level: 2, name: "Applied" });
    perms.apiRole = "support";
    perms.role = "viewer";
    page.redraw();
    const input = screen.getByLabelText("Impact CSV file") as HTMLInputElement;
    const click = vi.spyOn(input, "click");
    await userEvent.click(
      screen.getByRole("button", { name: "Choose another file" }),
    );
    expect(click).not.toHaveBeenCalled();
  });

  it("a dry run that failed for another reason offers Try again, which sends it again", async () => {
    api.previewImpactFile.mockRejectedValueOnce({
      message: "Internal server error",
      status: 500,
    });
    renderPage();
    chooseFile(FIXTURE_CSV);
    expect(await screen.findByText("Could not load the dry run")).toBeTruthy();
    expect(screen.getByText("Internal server error")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    await dryRunShown();
    expect(api.previewImpactFile).toHaveBeenCalledTimes(2);
    expect(api.previewImpactFile).toHaveBeenLastCalledWith(FIXTURE_FILE_ROWS);
  });

  it("other roles cannot choose a file, so no dry run or Apply is drawn", async () => {
    perms.apiRole = "approver";
    perms.role = "admin";
    renderPage();
    expect(
      screen.getByRole("button", { name: "Choose a CSV file" }),
    ).toBeDisabled();
    chooseFile(FIXTURE_CSV);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(api.previewImpactFile).not.toHaveBeenCalled();
    expect(screen.queryByRole("table", { name: "Dry run" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Link / })).toBeNull();
  });

  it("a refused apply shows the server's words and keeps the dry run", async () => {
    api.applyImpactFile.mockRejectedValue({ message: FORBIDDEN, status: 403 });
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    await userEvent.click(
      screen.getByRole("button", { name: "Link 2 brands and update 2 rates" }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe(FORBIDDEN);
    expect(screen.getByRole("table", { name: "Dry run" })).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "Applied" })).toBeNull();
  });

  it("a refused apply from the pop-up shows the words inside it", async () => {
    serve(FIXTURE_LIVE_ADDRESS_PREVIEW);
    api.applyImpactFile.mockRejectedValue({ message: FORBIDDEN, status: 403 });
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    await userEvent.click(screen.getByRole("button", { name: "Link 1 brand" }));
    const dialog = screen.getByRole("dialog");
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Link 1 brand" }),
    );
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      FORBIDDEN,
    );
    // Once, inside the pop-up: not again on the page behind it.
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it("Cancel after a refused apply closes the pop-up and clears the words", async () => {
    serve(FIXTURE_LIVE_ADDRESS_PREVIEW);
    api.applyImpactFile.mockRejectedValue({ message: FORBIDDEN, status: 403 });
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    await userEvent.click(screen.getByRole("button", { name: "Link 1 brand" }));
    const dialog = screen.getByRole("dialog");
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Link 1 brand" }),
    );
    await within(dialog).findByRole("alert");
    await userEvent.click(
      within(dialog).getByRole("button", { name: "Cancel" }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(FORBIDDEN)).toBeNull();
  });
});

describe("Bulk attach: stacked cards below 768px (#5707 S12)", () => {
  afterEach(unstubPhoneWidth);

  it("at 390px > each dry-run row is a card headed by the name in the file, with brand found, campaign, rate and what happens as its facts, and Create brand stays in What happens", async () => {
    stubPhoneWidth(390);
    const { container } = renderPage();
    chooseFile(FIXTURE_CSV);
    await screen.findByRole("list", { name: "Dry run" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(cardHeadings(container, "Dry run")).toEqual([
      "Nike TH",
      "Adidas TH",
      "Sephora TH",
      "Uniqlo",
      "Zalora",
      "Puma TH",
      "Bad Link",
    ]);
    const zalora = cardParts(cardNamed(container, "Dry run", "Zalora"));
    // Under the step's h2 title.
    expect(zalora.level).toBe(3);
    expect(zalora.status).toBeNull();
    expect(zalora.facts).toEqual([
      "Brand found",
      "Impact campaign",
      "Rate",
      "What happens",
    ]);
    expect(zalora.fact("Brand found").textContent).toBe("None");
    expect(zalora.fact("Impact campaign").textContent).toContain("5005");
    expect(zalora.fact("What happens").textContent).toContain("No brand found");
    expect(
      within(zalora.fact("What happens")).getByRole("link", {
        name: "Create brand Zalora",
      }),
    ).toHaveAttribute("href", "/brands/create-brand?name=Zalora");
    expect(zalora.more).toEqual(["Name in the file"]);
    // Nothing on a row is a button, so no card has an action group.
    expect(zalora.actions).toBeNull();
  });

  it("at 390px > a name the file has on two rows gives two different headings, each with the row's place in the file", async () => {
    stubPhoneWidth(390);
    const twice = structuredClone(FIXTURE_PREVIEW);
    twice.commission_update[0]!.brand_name = "Nike TH";
    serve(twice);
    const { container } = renderPage();
    chooseFile(FIXTURE_CSV.replace("Adidas TH,", "Nike TH,"));
    await screen.findByRole("list", { name: "Dry run" });
    const headings = cardHeadings(container, "Dry run");
    expect(headings.slice(0, 3)).toEqual([
      "Nike TH, entry 1 in the file",
      "Nike TH, entry 2 in the file",
      "Sephora TH",
    ]);
    expect(new Set(headings).size).toBe(headings.length);
  });

  it("at 1280px > the table, not cards", async () => {
    stubPhoneWidth(1280);
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    expect(screen.queryByRole("list", { name: "Dry run" })).toBeNull();
  });
});

describe("BulkAttachPage: with motion-extras on, its answers are drawn still", () => {
  // The dry run and the apply answer an action, so their totals must neither
  // count up nor rise in (SummaryFrames `still`). The other tests run with the
  // piece off, where dropping `still` changes nothing.
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,motion-extras");
    resetRiseOnce();
    resetCountUp();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  /** No frame rises, and no figure is mid-count (CountUp's digits + words). */
  function expectStill() {
    expect(document.querySelector(`.${RISE_CLASS}`)).toBeNull();
    expect(
      document.querySelector("span[aria-hidden='true'] + .sr-only"),
    ).toBeNull();
  }

  it("the dry run's totals are drawn at once", async () => {
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    expect(screen.getAllByText("Will update the rate").length).toBeGreaterThan(
      0,
    );
    expectStill();
  });

  it("the apply's totals are drawn at once, even on a fresh visit", async () => {
    renderPage();
    chooseFile(FIXTURE_CSV);
    await dryRunShown();
    // A fresh session, so only `still` can keep the applied frames from moving.
    resetRiseOnce();
    resetCountUp();
    await userEvent.click(
      screen.getByRole("button", { name: "Link 2 brands and update 2 rates" }),
    );
    await screen.findByRole("heading", { level: 2, name: "Applied" });
    expectStill();
  });
});
