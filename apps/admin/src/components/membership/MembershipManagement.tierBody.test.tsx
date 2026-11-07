// @vitest-environment happy-dom
/**
 * #5547: the classic Membership page saves and adds a tier with the API's own
 * fields only, mapped from the pop-up by the redesign page's `checkTierDraft`,
 * and an Edit sends only what changed since the pop-up opened (house rule 2).
 * The HTTP layer is faked at the admin client, so the classic read and the
 * redesign's tier calls run as they do in the app, on the app's own query
 * client (only the retry delay is zeroed), and each body is held against the
 * DTO in the API's own source.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { QueryClientProvider, type QueryClient } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
} from "@gogocash/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
  delete: vi.fn(),
  perms: {
    apiRole: "superadmin" as string | undefined,
    canMutateThbList: true,
  },
  // `toast(...)` itself is the plain toast, with no success mark.
  toasts: Object.assign(vi.fn(), { error: vi.fn(), success: vi.fn() }),
}));

vi.mock("@/lib/axios/client", () => ({
  default: { get: h.get, post: h.post, put: h.put, delete: h.delete },
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => h.perms,
}));
vi.mock("react-hot-toast", () => ({ default: h.toasts }));

import MembershipManagement from "./MembershipManagement";
import { makeQueryClient } from "@/lib/query/queryClient";

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);
const API_DTO = readFileSync(
  resolve(REPO_ROOT, "apps/api/src/admin/membership/dto/membership.dto.ts"),
  "utf8",
);

const PLUS_ID = "64f2a1c9e3b07d5a1c2e9f99";

/** The fields every tier DTO declares, in the API's order. */
const DTO_FIELDS = [
  "name",
  "price",
  "currency",
  "benefits",
  "cashback_bonus_percent",
  "is_active",
  "sort_order",
];

const WAITING = "Waiting on the server";
const PRICE_RULE =
  "A saved price shows at once for everyone on this tier, current members included: the server keeps no price per member. It changes no charge; what members pay is set with the billing provider.";

type Row = Record<string, unknown>;

/** GET /admin/membership/tiers as the API answers: raw documents, no count. */
function plusRow(over: Row = {}): Row {
  return {
    _id: PLUS_ID,
    name: "GoGoPass Plus",
    price: 49,
    currency: "THB",
    benefits: ["More cashback on every order"],
    cashback_bonus_percent: 20,
    is_active: true,
    sort_order: 0,
    ...over,
  };
}

/** The tiers on the server; a test changes them as another admin would. */
let rows: Row[] = [];
let tierReads = 0;
/** While set, every tiers read waits for it. */
let holdTiers: Promise<void> | null = null;

function held(): { release: () => void } {
  let release = () => {};
  holdTiers = new Promise<void>((resolve) => {
    release = () => {
      holdTiers = null;
      resolve();
    };
  });
  return { release };
}

/** House rule 2: the app's own client; only the retry delay is zeroed. */
function testClient(): QueryClient {
  const client = makeQueryClient();
  const defaults = client.getDefaultOptions();
  client.setDefaultOptions({
    ...defaults,
    queries: { ...defaults.queries, retryDelay: 0 },
  });
  return client;
}

function renderScreen(client: QueryClient = testClient()) {
  return render(
    <QueryClientProvider client={client}>
      <MembershipManagement />
    </QueryClientProvider>,
  );
}

/** Exactly one match, or a loud failure: a rename must not pass silently. */
function captureOnce(source: string, pattern: RegExp): RegExpMatchArray {
  const found = [...source.matchAll(new RegExp(pattern.source, "g"))];
  expect(found, `${pattern.source} must match exactly once`).toHaveLength(1);
  return found[0]!;
}

/**
 * Each field of one DTO class with its validators, read from the API's
 * source in order (the `@ApiProperty` docs left out).
 */
function dtoFields(name: string): Record<string, string[]> {
  const block = captureOnce(
    API_DTO,
    new RegExp(`\\nexport class ${name} \\{\\n([\\s\\S]*?)\\n\\}\\n`),
  )[1]!;
  const fields: Record<string, string[]> = {};
  for (const m of block.matchAll(
    /((?: {2}@[^\n]+\n)+) {2}([a-z_]+)\??: [^;\n]+;/g,
  )) {
    fields[m[2]!] = m[1]!
      .trim()
      .split(/\n\s*/)
      .filter((line) => !line.startsWith("@ApiProperty"));
  }
  return fields;
}

/** Every key the page sent is a field the DTO declares. */
function expectDtoFields(name: string, body: unknown) {
  const declared = Object.keys(dtoFields(name));
  for (const key of Object.keys(body as object)) {
    expect(declared, `${name} has no field ${key}`).toContain(key);
  }
}

/** Edit, once the tiers are read and writes are on again. */
async function openEdit(): Promise<HTMLElement> {
  const edit = await screen.findByRole("button", { name: "Edit" });
  await waitFor(() => expect(edit).not.toHaveAttribute("aria-disabled"));
  fireEvent.click(edit);
  return screen.getByRole("dialog");
}

function heading(): HTMLElement {
  return screen.getByRole("heading", { name: "Membership tiers" });
}

beforeEach(() => {
  h.perms = { apiRole: "superadmin", canMutateThbList: true };
  rows = [plusRow()];
  tierReads = 0;
  holdTiers = null;
  h.get.mockImplementation(async (url: string) => {
    if (url === "/admin/membership/stats") {
      return { data: { active_memberships: 3, new_this_month: 1 } };
    }
    if (url === "/admin/membership/tiers") {
      tierReads += 1;
      if (holdTiers) await holdTiers;
      return { data: rows.map((row) => ({ ...row })) };
    }
    if (url === "/admin/membership/users") {
      return { data: { data: [], total: 0, page: 1, limit: 10 } };
    }
    throw new Error(`unexpected GET ${url}`);
  });
  h.put.mockResolvedValue({ data: {} });
  h.post.mockResolvedValue({ data: {} });
});

afterEach(() => {
  cleanup();
  // Reset, not clear: a queued answer a failed test left must not reach the
  // next test.
  vi.resetAllMocks();
});

describe("MembershipManagement tier body (#5547)", () => {
  it("the API's tier DTOs declare these fields, with validators the page's values pass", () => {
    const save = dtoFields("UpdateMembershipTierDto");
    const add = dtoFields("CreateMembershipTierDto");
    expect(Object.keys(save)).toEqual(DTO_FIELDS);
    expect(Object.keys(add)).toEqual(DTO_FIELDS);
    // The page sends a trimmed name, a price and a percent of at most 2
    // decimals and never below 0, benefits as strings and is_active as a
    // boolean; a new tier adds "THB".
    for (const dto of [save, add]) {
      expect(dto.price).toEqual(["@IsOptional()", "@IsNumber()", "@Min(0)"]);
      expect(dto.currency).toEqual(["@IsOptional()", "@IsString()"]);
      expect(dto.benefits).toEqual([
        "@IsOptional()",
        "@IsArray()",
        "@IsString({ each: true })",
      ]);
      expect(dto.cashback_bonus_percent).toEqual([
        "@IsOptional()",
        "@IsNumber()",
        "@Min(0)",
      ]);
      expect(dto.is_active).toEqual([
        "@IsOptional()",
        "@IsBoolean()",
        "@Transform(({ value }) => value === true || value === 'true')",
      ]);
    }
    expect(save.name).toEqual(["@IsOptional()", "@IsString()"]);
    expect(add.name).toEqual(["@IsString()"]);
  });

  it("Save sends only the fields the admin changed, and says it saved only after the tiers are read again", async () => {
    renderScreen();
    const dialog = await openEdit();
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "  GoGoPass Plus+  " },
    });
    fireEvent.change(screen.getByLabelText("Monthly THB"), {
      target: { value: "59.50" },
    });
    fireEvent.change(screen.getByLabelText("Cashback %"), {
      target: { value: "12.5" },
    });
    const reread = held();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(h.put).toHaveBeenCalledTimes(1));
    const [url, body] = h.put.mock.calls[0]!;
    expect(url).toBe(`/admin/membership/tiers/${PLUS_ID}`);
    // The name is trimmed, "59.50" is 59.5, and the On switch and the
    // benefits were not touched, so they are not sent.
    expect(body).toEqual({
      name: "GoGoPass Plus+",
      price: 59.5,
      cashback_bonus_percent: 12.5,
    });
    expectDtoFields("UpdateMembershipTierDto", body);

    // House rule 2: no "Saved" while the tiers are still being read.
    await waitFor(() => expect(tierReads).toBe(2));
    expect(h.toasts.success).not.toHaveBeenCalled();
    expect(dialog.isConnected).toBe(true);
    reread.release();
    await waitFor(() => expect(h.toasts.success).toHaveBeenCalledWith("Saved"));
    expect(h.post).not.toHaveBeenCalled();
  });

  it("an Edit never sends the benefits, however they are stored", async () => {
    rows = [
      plusRow({
        benefits: [
          " Free shipping ",
          "Line one\nLine two",
          "",
          "Dup",
          "Dup",
          { icon: "star", label: "Gold" },
        ],
      }),
    ];
    renderScreen();
    await openEdit();
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "GoGoPass Plus 2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(h.put).toHaveBeenCalledTimes(1));
    expect(h.put.mock.calls[0]![1]).toEqual({ name: "GoGoPass Plus 2" });
  });

  it("Add sends only the API's fields, with THB, and no member count", async () => {
    renderScreen();
    const add = await screen.findByRole("button", { name: "+ Add tier" });
    await waitFor(() => expect(add).not.toHaveAttribute("aria-disabled"));
    fireEvent.click(add);
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Gold" },
    });
    fireEvent.change(screen.getByLabelText("Monthly THB"), {
      target: { value: "99.99" },
    });
    fireEvent.change(screen.getByLabelText("Cashback %"), {
      target: { value: "0" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(h.post).toHaveBeenCalledTimes(1));
    const [url, body] = h.post.mock.calls[0]!;
    expect(url).toBe("/admin/membership/tiers");
    expect(body).toEqual({
      name: "Gold",
      price: 99.99,
      currency: "THB",
      benefits: [],
      cashback_bonus_percent: 0,
      is_active: true,
    });
    expectDtoFields("CreateMembershipTierDto", body);
    expect(h.put).not.toHaveBeenCalled();
  });

  it("names the pop-up by its heading", async () => {
    renderScreen();
    await openEdit();

    expect(screen.getByRole("dialog", { name: "Tier" })).toBeTruthy();
  });

  it("shows the fields the API does not keep read only and empty, with Waiting on the server", async () => {
    renderScreen();
    await openEdit();

    for (const label of [
      "Description",
      "Annual THB",
      "Max / month THB",
      "Color",
    ]) {
      const field = screen.getByLabelText(label);
      expect(field, label).toBeDisabled();
      expect(field, label).toHaveValue("");
      expect(field, label).toHaveAccessibleDescription(WAITING);
    }
    // The fields the API keeps are open.
    expect(screen.getByLabelText("Name")).toHaveValue("GoGoPass Plus");
    expect(screen.getByRole("checkbox", { name: "Active" })).toBeChecked();
    for (const label of ["Name", "Monthly THB", "Cashback %"]) {
      expect(screen.getByLabelText(label), label).toBeEnabled();
    }
  });

  it("takes decimals as text with a decimal keypad, filled as stored", async () => {
    renderScreen();
    await openEdit();

    for (const [label, stored] of [
      ["Monthly THB", "49"],
      ["Cashback %", "20"],
    ] as const) {
      const field = screen.getByLabelText(label);
      expect(field, label).toHaveAttribute("type", "text");
      expect(field, label).toHaveAttribute("inputmode", "decimal");
      expect(field, label).toHaveValue(stored);
    }
  });

  it("says what a saved price does, under the price, as the redesign page does", async () => {
    renderScreen();
    const dialog = await openEdit();

    expect(dialog.textContent).toContain(PRICE_RULE);
  });

  it("opens a price or a percent the read has no number for empty, so Save asks for one and never sends a faked 0", async () => {
    rows = [plusRow({ price: null, cashback_bonus_percent: "7.5" })];
    renderScreen();
    await openEdit();
    const price = screen.getByLabelText("Monthly THB");
    const cashback = screen.getByLabelText("Cashback %");
    expect(price).toHaveValue("");
    expect(cashback).toHaveValue("");

    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(price).toHaveAccessibleDescription(
        "Enter a price like 49 or 49.50, or 0 for free.",
      ),
    );
    expect(cashback).toHaveAccessibleDescription(
      "Enter a percent like 20 or 12.5, or 0 for none.",
    );
    expect(h.put).not.toHaveBeenCalled();

    fireEvent.change(price, { target: { value: "59" } });
    fireEvent.change(cashback, { target: { value: "7.5" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(h.put).toHaveBeenCalledTimes(1));
    expect(h.put.mock.calls[0]![1]).toEqual({
      price: 59,
      cashback_bonus_percent: 7.5,
    });
  });

  // Money is cut to 2 decimals, never rounded (#3106): the page refuses a
  // third decimal instead of sending one, and a number too long to store.
  it.each([
    ["Monthly THB", "49.999", "Enter a price like 49 or 49.50, or 0 for free."],
    ["Monthly THB", "-5", "Enter a price like 49 or 49.50, or 0 for free."],
    [
      "Monthly THB",
      "9".repeat(309),
      "Enter a price like 49 or 49.50, or 0 for free.",
    ],
    ["Cashback %", "", "Enter a percent like 20 or 12.5, or 0 for none."],
  ])(
    "sends nothing for %s %j, and says why beside the field",
    async (label, value, words) => {
      renderScreen();
      await openEdit();
      const field = screen.getByLabelText(label);
      fireEvent.change(field, { target: { value } });
      fireEvent.click(screen.getByRole("button", { name: "Save" }));

      await waitFor(() => expect(field).toHaveAccessibleDescription(words));
      expect(field).toHaveAttribute("aria-invalid", "true");
      expect(h.put).not.toHaveBeenCalled();
    },
  );

  it("turning GoGoPass Plus Off reaches the API's refusal, and its words show in the pop-up with focus (#5535)", async () => {
    h.put.mockRejectedValueOnce({
      status: 409,
      data: {
        statusCode: 409,
        message: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
        code: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
        timestamp: "2026-11-05T05:00:00.000Z",
        path: `/admin/membership/tiers/${PLUS_ID}`,
      },
    });
    renderScreen();
    const dialog = await openEdit();
    fireEvent.click(screen.getByRole("checkbox", { name: "Active" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(h.put).toHaveBeenCalledTimes(1));
    expect(h.put.mock.calls[0]![1]).toEqual({ is_active: false });
    const alert = await screen.findByRole("alert");
    expect(dialog.contains(alert)).toBe(true);
    expect(alert.textContent).toBe(
      ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
    );
    await waitFor(() => expect(document.activeElement).toBe(alert));
    // A browser focuses a paragraph only with a tabindex (happy-dom does
    // without one), so the attribute is what keeps rule 8 true.
    expect(alert).toHaveAttribute("tabindex", "-1");
    expect(screen.getByRole("button", { name: "Save" })).toBeTruthy();
    expect(h.toasts.error).not.toHaveBeenCalled();
  });

  it("a Save with nothing changed sends nothing, says so, and moves focus to the tiers heading", async () => {
    renderScreen();
    await openEdit();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    // A plain toast: nothing was saved, so no success mark (#5547).
    await waitFor(() =>
      expect(h.toasts).toHaveBeenCalledWith(
        "You changed nothing on GoGoPass Plus, so nothing was saved.",
      ),
    );
    expect(h.toasts.success).not.toHaveBeenCalled();
    expect(h.put).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(heading()));
    expect(heading()).toHaveAttribute("tabindex", "-1");
  });

  it("a Save with nothing changed names the tier trimmed, as the page compares it (#5547)", async () => {
    rows = [plusRow({ name: "Basic " })];
    renderScreen();
    await openEdit();
    const name = screen.getByLabelText("Name");
    expect(name).toHaveValue("Basic ");
    fireEvent.change(name, { target: { value: "Basic" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(h.toasts).toHaveBeenCalledWith(
        "You changed nothing on Basic, so nothing was saved.",
      ),
    );
    expect(h.put).not.toHaveBeenCalled();
  });

  it("keeps the pop-up's fields off while the tiers are read again after a save, so nothing typed is lost (#5547)", async () => {
    renderScreen();
    await openEdit();
    fireEvent.change(screen.getByLabelText("Monthly THB"), {
      target: { value: "59" },
    });
    const reread = held();
    const save = screen.getByRole("button", { name: "Save" });
    save.focus();
    fireEvent.click(save);

    await waitFor(() => expect(tierReads).toBe(2));
    await waitFor(() => {
      for (const label of ["Name", "Monthly THB", "Cashback %"]) {
        expect(screen.getByLabelText(label), label).toBeDisabled();
      }
      expect(screen.getByRole("checkbox", { name: "Active" })).toBeDisabled();
    });
    // Save keeps focus meanwhile (aria-disabled, never disabled).
    expect(document.activeElement).toBe(save);
    reread.release();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("when the tiers cannot be read again after a save, the error view takes focus, never <body> (#5547)", async () => {
    renderScreen();
    await openEdit();
    fireEvent.change(screen.getByLabelText("Monthly THB"), {
      target: { value: "59" },
    });
    // From here on every tiers read fails, the retries included.
    const answer = h.get.getMockImplementation()!;
    h.get.mockImplementation(async (url: string) => {
      if (url === "/admin/membership/tiers") {
        throw { status: 503, data: { statusCode: 503, message: "No answer" } };
      }
      return answer(url);
    });
    const save = screen.getByRole("button", { name: "Save" });
    save.focus();
    fireEvent.click(save);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load membership");
    const view = alert.parentElement!;
    await waitFor(() => expect(document.activeElement).toBe(view));
    // A browser focuses a div only with a tabindex (happy-dom does without).
    expect(view).toHaveAttribute("tabindex", "-1");
    // The save itself landed; focus stays on the error view.
    await waitFor(() => expect(h.toasts.success).toHaveBeenCalledWith("Saved"));
    expect(document.activeElement).toBe(view);
  });

  it("when Try again brings the page back, focus moves to the tiers heading, never <body> (#5547)", async () => {
    // The tiers read fails, the retries included, until Try again.
    const answer = h.get.getMockImplementation()!;
    let tiersDown = true;
    h.get.mockImplementation(async (url: string) => {
      if (url === "/admin/membership/tiers" && tiersDown) {
        throw { status: 503, data: { statusCode: 503, message: "No answer" } };
      }
      return answer(url);
    });
    renderScreen();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not load membership",
    );

    tiersDown = false;
    const retry = screen.getByRole("button", { name: "Try again" });
    // A browser focuses the button it clicks; the page then replaces it.
    retry.focus();
    fireEvent.click(retry);
    expect(await screen.findByText("GoGoPass Plus")).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(heading()));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("leaves focus the admin put outside the page when a read fails and when it comes back (#5547)", async () => {
    // The tiers read fails, the retries included, until Try again.
    const answer = h.get.getMockImplementation()!;
    let tiersDown = true;
    h.get.mockImplementation(async (url: string) => {
      if (url === "/admin/membership/tiers" && tiersDown) {
        throw { status: 503, data: { statusCode: 503, message: "No answer" } };
      }
      return answer(url);
    });
    render(
      <>
        <input aria-label="Outside the page" />
        <QueryClientProvider client={testClient()}>
          <MembershipManagement />
        </QueryClientProvider>
      </>,
    );
    const outside = screen.getByLabelText("Outside the page");
    outside.focus();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Could not load membership",
    );
    await act(async () => {});
    expect(document.activeElement).toBe(outside);

    // Try again, then the admin moves on before the page comes back.
    tiersDown = false;
    const retry = screen.getByRole("button", { name: "Try again" });
    retry.focus();
    fireEvent.click(retry);
    outside.focus();
    expect(await screen.findByText("GoGoPass Plus")).toBeInTheDocument();
    await act(async () => {});
    expect(document.activeElement).toBe(outside);
  });

  it("after a save, focus moves to the tiers heading, never to <body>", async () => {
    renderScreen();
    await openEdit();
    fireEvent.change(screen.getByLabelText("Monthly THB"), {
      target: { value: "59" },
    });
    const save = screen.getByRole("button", { name: "Save" });
    save.focus();
    fireEvent.click(save);

    await waitFor(() => expect(h.toasts.success).toHaveBeenCalledWith("Saved"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(heading()));
    expect(document.activeElement).not.toBe(document.body);
  });

  it("a visit reads the tiers again, writes wait for that read, and an Edit never puts back another admin's change", async () => {
    const client = testClient();
    const first = renderScreen(client);
    await openEdit();
    first.unmount();
    expect(tierReads).toBe(1);

    // Another admin saves meanwhile.
    rows = [
      plusRow({
        price: 79,
        cashback_bonus_percent: 25,
        benefits: ["New benefit"],
      }),
    ];
    const reread = held();
    renderScreen(client);
    // The cache draws at once, but the visit reads again, and Add, Edit and
    // Delete stay off until that read lands.
    const edit = await screen.findByRole("button", { name: "Edit" });
    await waitFor(() => expect(tierReads).toBe(2));
    for (const name of ["+ Add tier", "Edit", "Delete"]) {
      expect(screen.getByRole("button", { name }), name).toHaveAttribute(
        "aria-disabled",
        "true",
      );
    }
    fireEvent.click(edit);
    expect(screen.queryByRole("dialog")).toBeNull();

    reread.release();
    await openEdit();
    expect(screen.getByLabelText("Monthly THB")).toHaveValue("79");
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "GoGoPass Plus 2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(h.put).toHaveBeenCalledTimes(1));
    expect(h.put.mock.calls[0]![1]).toEqual({ name: "GoGoPass Plus 2" });
  });
});

describe("MembershipManagement tier controls by role (#5547, house rule 7)", () => {
  // #5287 (founder, 6 Nov 2026): the tiers are one THB list, so Thailand's.
  it("a Super Admin whose markets leave out Thailand sees the tiers but no Add, Edit or Delete, and why", async () => {
    h.perms = { apiRole: "superadmin", canMutateThbList: false };
    renderScreen();

    expect(await screen.findByText("GoGoPass Plus")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Only admins whose markets include Thailand can change tiers: one THB tier list serves every country.",
      ),
    ).toBeInTheDocument();
    for (const name of ["+ Add tier", "Edit", "Delete"]) {
      expect(screen.queryByRole("button", { name }), name).toBeNull();
    }
  });

  it("a Thailand team Super Admin gets Add, Edit and Delete, though it is no worldwide writer", async () => {
    h.perms = {
      apiRole: "superadmin",
      canMutateGlobal: false,
      canMutateThbList: true,
    } as typeof h.perms;
    renderScreen();

    expect(
      await screen.findByRole("button", { name: "+ Add tier" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete" })).toBeInTheDocument();
    expect(
      screen.queryByText(/can change tiers: one THB tier list/),
    ).toBeNull();
  });

  it("an admin who is not a Super Admin gets the API's refusal for the tiers, and no tier control", async () => {
    h.perms = { apiRole: "admin", canMutateThbList: true };
    // The API's class guard (`@Roles('superadmin')`) refuses every
    // membership read for this role.
    h.get.mockImplementation(async () => {
      throw {
        status: 403,
        data: {
          statusCode: 403,
          message:
            "You don't have permission for this action. Ask an administrator if you need access.",
        },
      };
    });
    renderScreen();

    expect(
      await screen.findByText("Could not load membership"),
    ).toBeInTheDocument();
    for (const name of ["+ Add tier", "Edit", "Delete"]) {
      expect(screen.queryByRole("button", { name }), name).toBeNull();
    }
  });

  it("an admin who is not a Super Admin gets no tier control even where the read succeeds (the admin mock does not check the read's role)", async () => {
    h.perms = { apiRole: "admin", canMutateThbList: true };
    renderScreen();

    expect(await screen.findByText("GoGoPass Plus")).toBeInTheDocument();
    for (const name of ["+ Add tier", "Edit", "Delete"]) {
      expect(screen.queryByRole("button", { name }), name).toBeNull();
    }
    expect(
      screen.queryByText(/can change tiers: one THB tier list/),
    ).toBeNull();
  });

  it("a head-office Super Admin gets Add, Edit and Delete", async () => {
    renderScreen();

    expect(
      await screen.findByRole("button", { name: "+ Add tier" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete" })).toBeInTheDocument();
    expect(
      screen.queryByText(/can change tiers: one THB tier list/),
    ).toBeNull();
  });
});
