import { describe, expect, it, vi } from "vitest";

import type { AdminApiClient } from "@admin/api/client";
import { listAdminAccounts, listRoles } from "@admin/api/adminUsersApi";

function clientReturning(body: unknown) {
  const request = vi.fn().mockResolvedValue(body);
  return {
    request,
    login: vi.fn(),
    logout: vi.fn(),
  } as unknown as AdminApiClient & {
    request: ReturnType<typeof vi.fn>;
  };
}

const admins = [
  { _id: "a1", username: "ops", email: "ops@gogocash.co", role: "support" },
  {
    _id: "a2",
    username: "root",
    email: "root@gogocash.co",
    role: "super_admin",
  },
];

describe("listAdminAccounts", () => {
  it("hits /admin — not /admin/users or /admin/admins", async () => {
    // Either wrong guess is a silent 404 that renders as "no admins".
    const client = clientReturning({ data: admins });
    await listAdminAccounts(client, { page: 0, pageSize: 20, search: "" });
    const path = (client.request.mock.calls[0] as [string])[0];
    expect(path).toMatch(/^\/admin\?/);
    // HQ / omitted countrySet does not invent a market filter.
    expect(path).not.toContain("market=");
  });

  it("does not fetch when the country assignment is empty", async () => {
    const client = clientReturning({ data: admins });
    await expect(
      listAdminAccounts(client, { page: 0, pageSize: 20, search: "" }, []),
    ).resolves.toEqual({ rows: [], total: 0 });
    expect(client.request).not.toHaveBeenCalled();
  });

  it("does not send market for a country assignment", async () => {
    const client = clientReturning({ data: admins });
    await listAdminAccounts(client, { page: 0, pageSize: 20, search: "" }, [
      "TH",
    ]);
    const path = (client.request.mock.calls[0] as [string])[0];
    expect(path).toMatch(/^\/admin\?/);
    expect(path).not.toContain("market=");
  });

  it("converts the 0-indexed page to the API's 1-indexed page", async () => {
    const client = clientReturning({ data: admins });
    await listAdminAccounts(client, { page: 0, pageSize: 20, search: "" });
    expect((client.request.mock.calls[0] as [string])[0]).toContain("page=1");
    await listAdminAccounts(client, { page: 2, pageSize: 20, search: "" });
    expect((client.request.mock.calls[1] as [string])[0]).toContain("page=3");
  });

  it("omits a whitespace-only search", async () => {
    const client = clientReturning({ data: admins });
    await listAdminAccounts(client, { page: 0, pageSize: 20, search: "  " });
    expect((client.request.mock.calls[0] as [string])[0]).not.toContain(
      "search",
    );
  });

  it("reads total from the pagination envelope", async () => {
    const client = clientReturning({
      data: admins,
      pagination: { page: 1, limit: 20, total: 9, totalPages: 1 },
    });
    await expect(
      listAdminAccounts(client, { page: 0, pageSize: 20, search: "" }),
    ).resolves.toEqual({ rows: admins, total: 9 });
  });

  it("normalises a missing envelope", async () => {
    await expect(
      listAdminAccounts(clientReturning({}), {
        page: 0,
        pageSize: 20,
        search: "",
      }),
    ).resolves.toEqual({ rows: [], total: 0 });
  });
});

describe("listRoles", () => {
  const roles = [
    { id: "super_admin", label: "Super Admin", system: true },
    {
      id: "custom_ops",
      label: "Ops",
      system: false,
      description: "Read-only ops",
    },
  ];

  it("hits /admin/roles", async () => {
    const client = clientReturning({ data: roles });
    await listRoles(client);
    expect(client.request).toHaveBeenCalledWith("/admin/roles");
  });

  it("derives total from the row count — the endpoint sends no pagination", async () => {
    // Inventing a page envelope the server does not send would be a lie the UI
    // then paginates against.
    await expect(listRoles(clientReturning({ data: roles }))).resolves.toEqual({
      rows: roles,
      total: 2,
    });
  });

  it("returns an empty set rather than crashing on a shape change", async () => {
    await expect(listRoles(clientReturning({}))).resolves.toEqual({
      rows: [],
      total: 0,
    });
    await expect(listRoles(clientReturning({ data: "nope" }))).resolves.toEqual(
      {
        rows: [],
        total: 0,
      },
    );
  });

  it("propagates auth failure rather than showing an empty role list", async () => {
    const client = {
      request: vi.fn().mockRejectedValue(new Error("Not signed in.")),
      login: vi.fn(),
      logout: vi.fn(),
    } as unknown as AdminApiClient;
    await expect(listRoles(client)).rejects.toThrow(/not signed in/i);
  });
});
