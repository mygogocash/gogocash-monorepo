// @vitest-environment happy-dom
/**
 * #5547: the classic Membership page saves and adds a tier with the API's own
 * fields only, mapped from the pop-up by the redesign page's `checkTierDraft`.
 * Its old camelCase body got the API's 400 on every save and add
 * (`forbidNonWhitelisted`). The HTTP layer is faked at the admin client, so
 * the classic reads and the redesign's tier calls run as they do in the app,
 * and each body is held against the DTO in the API's own source.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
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
    canMutateGlobal: true,
  },
  toasts: { error: vi.fn(), success: vi.fn() },
}));

vi.mock("@/lib/axios/client", () => ({
  default: { get: h.get, post: h.post, put: h.put, delete: h.delete },
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => h.perms,
}));
vi.mock("react-hot-toast", () => ({ default: h.toasts }));

import MembershipManagement from "./MembershipManagement";

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);
const API_DTO = readFileSync(
  resolve(REPO_ROOT, "apps/api/src/admin/membership/dto/membership.dto.ts"),
  "utf8",
);

const PLUS_ID = "64f2a1c9e3b07d5a1c2e9f99";

/** GET /admin/membership/tiers as the API answers: raw documents, no count. */
const TIERS = [
  {
    _id: PLUS_ID,
    name: "GoGoPass Plus",
    price: 49,
    currency: "THB",
    benefits: ["More cashback on every order"],
    cashback_bonus_percent: 20,
    is_active: true,
    sort_order: 0,
  },
];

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

function renderScreen() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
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

async function openEdit() {
  fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
}

beforeEach(() => {
  h.perms = { apiRole: "superadmin", canMutateGlobal: true };
  h.get.mockImplementation(async (url: string) => {
    if (url === "/admin/membership/stats") {
      return { data: { active_memberships: 3, new_this_month: 1 } };
    }
    if (url === "/admin/membership/tiers") return { data: TIERS };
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
  vi.clearAllMocks();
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

  it("Save sends only the API's fields, mapped from the pop-up, and the benefits as they were", async () => {
    renderScreen();
    await openEdit();
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "  GoGoPass Plus+  " },
    });
    fireEvent.change(screen.getByLabelText("Monthly THB"), {
      target: { value: "59.50" },
    });
    fireEvent.change(screen.getByLabelText("Cashback %"), {
      target: { value: "12.5" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(h.put).toHaveBeenCalledTimes(1));
    const [url, body] = h.put.mock.calls[0]!;
    expect(url).toBe(`/admin/membership/tiers/${PLUS_ID}`);
    expect(body).toEqual({
      name: "GoGoPass Plus+",
      price: 59.5,
      benefits: ["More cashback on every order"],
      cashback_bonus_percent: 12.5,
      is_active: true,
    });
    expectDtoFields("UpdateMembershipTierDto", body);
    await waitFor(() => expect(h.toasts.success).toHaveBeenCalledWith("Saved"));
    expect(h.post).not.toHaveBeenCalled();
  });

  it("Add sends only the API's fields, with THB, and no member count", async () => {
    renderScreen();
    const add = await screen.findByRole("button", { name: "+ Add tier" });
    await waitFor(() => expect(add).toBeEnabled());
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
    // The fields the API keeps are open, filled from the tier.
    expect(screen.getByLabelText("Name")).toHaveValue("GoGoPass Plus");
    expect(screen.getByLabelText("Monthly THB")).toHaveValue(49);
    expect(screen.getByLabelText("Cashback %")).toHaveValue(20);
    expect(screen.getByRole("checkbox", { name: "Active" })).toBeChecked();
    for (const label of ["Name", "Monthly THB", "Cashback %"]) {
      expect(screen.getByLabelText(label), label).toBeEnabled();
    }
  });

  // Money is cut to 2 decimals, never rounded (#3106): the page refuses a
  // third decimal instead of sending one.
  it.each([
    ["Monthly THB", "49.999", "Enter a price like 49 or 49.50, or 0 for free."],
    ["Monthly THB", "-5", "Enter a price like 49 or 49.50, or 0 for free."],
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

  it("turning GoGoPass Plus Off reaches the API's refusal, and its words show (#5535)", async () => {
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
    await openEdit();
    fireEvent.click(screen.getByRole("checkbox", { name: "Active" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(h.toasts.error).toHaveBeenCalledWith(
        ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
      ),
    );
    expect(h.put.mock.calls[0]![1]).toMatchObject({ is_active: false });
    expect(h.put.mock.calls[0]![1]).not.toHaveProperty("isActive");
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  });
});

describe("MembershipManagement tier controls by role (#5547, house rule 7)", () => {
  it("a Super Admin limited to some countries sees the tiers but no Add, Edit or Delete, and why", async () => {
    h.perms = { apiRole: "superadmin", canMutateGlobal: false };
    renderScreen();

    expect(await screen.findByText("GoGoPass Plus")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Country teams cannot change tiers: one tier list serves every country.",
      ),
    ).toBeInTheDocument();
    for (const name of ["+ Add tier", "Edit", "Delete"]) {
      expect(screen.queryByRole("button", { name }), name).toBeNull();
    }
  });

  it("an admin who is not a Super Admin gets no tier control", async () => {
    h.perms = { apiRole: "admin", canMutateGlobal: true };
    renderScreen();

    expect(await screen.findByText("GoGoPass Plus")).toBeInTheDocument();
    for (const name of ["+ Add tier", "Edit", "Delete"]) {
      expect(screen.queryByRole("button", { name }), name).toBeNull();
    }
    expect(screen.queryByText(/Country teams cannot change tiers/)).toBeNull();
  });

  it("a head-office Super Admin gets Add, Edit and Delete", async () => {
    renderScreen();

    expect(
      await screen.findByRole("button", { name: "+ Add tier" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete" })).toBeInTheDocument();
    expect(screen.queryByText(/Country teams cannot change tiers/)).toBeNull();
  });
});
