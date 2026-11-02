/**
 * Transactions (page 16, #4199): the two calls the page makes besides the
 * typed list read, Export and Flag, sent as the API reads them.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import client from "@/lib/axios/client";

import {
  exportTransactionsCsv,
  getTransactionRecord,
  setTransactionFlag,
} from "./transactionsApi";

vi.mock("@/lib/axios/client", () => ({
  default: { get: vi.fn(), put: vi.fn() },
}));

const get = vi.mocked(client.get);
const put = vi.mocked(client.put);

type Reply = Awaited<ReturnType<typeof client.get>>;
const reply = (data: unknown) => ({ data }) as Reply;

beforeEach(() => vi.clearAllMocks());

describe("Export", () => {
  it("sends the list's filters to the export route", async () => {
    get.mockResolvedValue(reply("_id,type\n1,conversion"));
    await exportTransactionsCsv({ type: "conversion", range: "7d" });
    expect(get).toHaveBeenCalledWith("/admin/transactions/export", {
      params: { type: "conversion", range: "7d" },
    });
  });

  it("given the API's text/csv > then that text, without a byte-order mark", async () => {
    get.mockResolvedValue(reply("\uFEFF_id,type\n1,conversion"));
    await expect(exportTransactionsCsv({})).resolves.toBe(
      "_id,type\n1,conversion",
    );
  });

  it("given the admin mock's { csv } > then its text", async () => {
    get.mockResolvedValue(reply({ csv: "id,userId\ntx_1,u1" }));
    await expect(exportTransactionsCsv({})).resolves.toBe("id,userId\ntx_1,u1");
  });

  it("given no file in the answer > then it fails, never an empty file", async () => {
    get.mockResolvedValue(reply({ ok: true }));
    await expect(exportTransactionsCsv({})).rejects.toThrow(
      "The server sent no file.",
    );
  });
});

describe("the stored record", () => {
  it("reads one transaction by its id, encoded, and returns the answer as it came", async () => {
    get.mockResolvedValue(reply({ _id: "a/b", flagged: true, raw: {} }));
    await expect(getTransactionRecord("a/b")).resolves.toEqual({
      _id: "a/b",
      flagged: true,
      raw: {},
    });
    expect(get).toHaveBeenCalledWith("/admin/transactions/a%2Fb");
  });
});

describe("Flag and Remove flag", () => {
  it("sends the type, the flag and the note, as the API's DTO reads them", async () => {
    put.mockResolvedValue(reply({ ok: true }));
    await setTransactionFlag({
      id: "665f0c0ffee0000000000c01",
      type: "conversion",
      flagged: true,
      reason: "Member says it was cancelled",
    });
    expect(put).toHaveBeenCalledWith(
      "/admin/transactions/665f0c0ffee0000000000c01/flag",
      {
        type: "conversion",
        flagged: true,
        reason: "Member says it was cancelled",
      },
    );
  });

  it("returns the server's answer as it came", async () => {
    put.mockResolvedValue(reply({ _id: "x", flagged: false }));
    await expect(
      setTransactionFlag({
        id: "x",
        type: "withdrawal",
        flagged: false,
        reason: "Checked",
      }),
    ).resolves.toEqual({ _id: "x", flagged: false });
  });

  it("puts an id that is not plain into the path encoded", async () => {
    put.mockResolvedValue(reply({}));
    await setTransactionFlag({
      id: "a/b",
      type: "conversion",
      flagged: true,
      reason: "r",
    });
    expect(put.mock.calls[0]?.[0]).toBe("/admin/transactions/a%2Fb/flag");
  });
});
