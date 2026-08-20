import { describe, expect, it, vi } from "vitest";

import type { AdminApiClient } from "@admin/api/client";
import { getPartner, listPartners } from "@admin/api/partnersApi";

function clientReturning(body: unknown): AdminApiClient {
  return {
    login: vi.fn(),
    logout: vi.fn(),
    request: vi.fn().mockResolvedValue(body),
  } as unknown as AdminApiClient;
}

describe("listPartners", () => {
  const rows = [
    { partner_key: "minipay", display_name: "MiniPay", status: "active" },
    { partner_key: "acme", display_name: "Acme", status: "pending" },
  ];

  it("calls the admin partners endpoint", async () => {
    const client = clientReturning({ data: rows });
    await listPartners(client);
    expect(client.request).toHaveBeenCalledWith("/admin/partners");
  });

  it("unwraps a {data} envelope", async () => {
    await expect(
      listPartners(clientReturning({ data: rows })),
    ).resolves.toEqual(rows);
  });

  it("tolerates a bare array", async () => {
    await expect(listPartners(clientReturning(rows))).resolves.toEqual(rows);
  });

  it("returns [] rather than throwing on an unexpected shape", async () => {
    await expect(listPartners(clientReturning({}))).resolves.toEqual([]);
  });

  it("does not fetch when the country assignment is empty", async () => {
    const client = clientReturning({ data: rows });
    await expect(listPartners(client, [])).resolves.toEqual([]);
    expect(client.request).not.toHaveBeenCalled();
  });

  it("propagates auth failures instead of rendering an empty table", async () => {
    const client = {
      login: vi.fn(),
      logout: vi.fn(),
      request: vi.fn().mockRejectedValue(new Error("Not signed in.")),
    } as unknown as AdminApiClient;
    await expect(listPartners(client)).rejects.toThrow(/not signed in/i);
  });
});

describe("getPartner", () => {
  const partner = {
    partner_key: "minipay",
    display_name: "MiniPay",
    status: "active",
  };

  it("encodes the key into the path", async () => {
    // Partner keys are operator-supplied. An unencoded `/` or `?` would rewrite
    // the request into a different endpoint entirely.
    const client = clientReturning(partner);
    await getPartner(client, "a/b?c");
    expect(client.request).toHaveBeenCalledWith("/admin/partners/a%2Fb%3Fc");
  });

  it("returns the partner from a bare object", async () => {
    await expect(
      getPartner(clientReturning(partner), "minipay"),
    ).resolves.toEqual(partner);
  });

  it("unwraps a {data} envelope", async () => {
    await expect(
      getPartner(clientReturning({ data: partner }), "minipay"),
    ).resolves.toEqual(partner);
  });

  it("returns null for a response missing the identifying field", async () => {
    // A shape change must render "not found", never a blank detail screen
    // presented as though it were a real partner.
    await expect(
      getPartner(clientReturning({}), "minipay"),
    ).resolves.toBeNull();
    await expect(
      getPartner(clientReturning({ data: { display_name: "x" } }), "minipay"),
    ).resolves.toBeNull();
  });

  it("propagates auth failure", async () => {
    const client = {
      request: vi.fn().mockRejectedValue(new Error("Not signed in.")),
      login: vi.fn(),
      logout: vi.fn(),
    } as unknown as AdminApiClient;
    await expect(getPartner(client, "minipay")).rejects.toThrow(
      /not signed in/i,
    );
  });
});
