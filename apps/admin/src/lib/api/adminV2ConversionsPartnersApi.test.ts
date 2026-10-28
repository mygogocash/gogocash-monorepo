import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  addMissingOrderClaimNote,
  clearStuckReservationRows,
  exportConversionListCsv,
  getMissingOrderClaim,
  getMissingOrderList,
  getMissingOrderStageStats,
  getSavedRejectionNotes,
  getStuckReservationRows,
  getUnmappedRejectionNotes,
  mapRejectionNoteType,
  submitMissingOrderClaim,
} from "@/lib/api/adminV2ConversionsPartnersApi";
import client from "@/lib/axios/client";

vi.mock("@/lib/axios/client", () => ({
  default: { get: vi.fn(), post: vi.fn(), put: vi.fn() },
}));

const get = vi.mocked(client.get);
const post = vi.mocked(client.post);
const put = vi.mocked(client.put);

type Reply = Awaited<ReturnType<typeof client.get>>;
/** An axios reply: only `data` matters to the client. */
const reply = (data: unknown) => ({ data }) as Reply;

beforeEach(() => vi.clearAllMocks());

describe("admin v2 Conversions and Partners client (#4376)", () => {
  it("reads the unsorted rejection notes with the query as params", async () => {
    const response = { items: [] };
    get.mockResolvedValue(reply(response));
    await expect(getUnmappedRejectionNotes({ limit: 5 })).resolves.toEqual(
      response,
    );
    expect(get).toHaveBeenCalledWith("/admin/rejection-reasons/unmapped", {
      params: { limit: 5 },
    });
  });

  it("reads the saved rejection notes with the query as params", async () => {
    const response = { items: [] };
    get.mockResolvedValue(reply(response));
    await expect(getSavedRejectionNotes({ limit: 3 })).resolves.toEqual(
      response,
    );
    expect(get).toHaveBeenCalledWith("/admin/rejection-reasons/mapped", {
      params: { limit: 3 },
    });
  });

  it("posts a rejection note type with the note and the type", async () => {
    const response = {
      note_key: "duplicate order",
      type: "repeat",
      previous_type: null,
    };
    post.mockResolvedValue(reply(response));
    await expect(
      mapRejectionNoteType({ note: "Duplicate order.", type: "repeat" }),
    ).resolves.toEqual(response);
    expect(post).toHaveBeenCalledWith("/admin/rejection-reasons/map", {
      note: "Duplicate order.",
      type: "repeat",
    });
  });

  it("reads the stuck tracking links", async () => {
    const response = { rows: [] };
    get.mockResolvedValue(reply(response));
    await expect(getStuckReservationRows()).resolves.toEqual(response);
    expect(get).toHaveBeenCalledWith("/admin/affiliate/stuck-reservations");
  });

  it("posts the reservation IDs to clear and returns cleared and refused", async () => {
    const response = { cleared: 0, refused: [] };
    post.mockResolvedValue(reply(response));
    await expect(
      clearStuckReservationRows({ reservation_ids: ["rsv_1"] }),
    ).resolves.toEqual(response);
    expect(post).toHaveBeenCalledWith(
      "/admin/affiliate/stuck-reservations/clear",
      { reservation_ids: ["rsv_1"] },
    );
  });

  it("reads the export with the filters as params and as text", async () => {
    get.mockResolvedValue(reply("\uFEFFa,b\n"));
    await exportConversionListCsv({ status: "approved" });
    expect(get).toHaveBeenCalledWith(
      "/admin/conversion-all/export",
      expect.objectContaining({
        params: { status: "approved" },
        responseType: "text",
      }),
    );
  });

  it("leaves CSV text that is already raw unchanged", async () => {
    get.mockResolvedValue(reply("\uFEFFa,b\n"));
    await expect(exportConversionListCsv({})).resolves.toBe("\uFEFFa,b\n");
  });

  it("unwraps the JSON string literal the mock route answers", async () => {
    get.mockResolvedValue(reply(JSON.stringify("\uFEFFa,b\n1,2\n")));
    await expect(exportConversionListCsv({})).resolves.toBe("\uFEFFa,b\n1,2\n");
  });

  it("reads the missing-order list with the query as params", async () => {
    const response = {
      data: [],
      meta: { total: 0, page: 2, limit: 20, totalPages: 0 },
    };
    get.mockResolvedValue(reply(response));
    await expect(getMissingOrderList({ page: 2, limit: 20 })).resolves.toEqual(
      response,
    );
    expect(get).toHaveBeenCalledWith("/admin/missing-orders", {
      params: { page: 2, limit: 20 },
    });
  });

  it("reads the missing-order stage stats", async () => {
    const response = { totalOpen: 4 };
    get.mockResolvedValue(reply(response));
    await expect(getMissingOrderStageStats()).resolves.toEqual(response);
    expect(get).toHaveBeenCalledWith("/admin/missing-orders/stats");
  });

  it("reads one claim by an encoded ID", async () => {
    get.mockResolvedValue(reply({ id: "mo/new" }));
    await expect(getMissingOrderClaim("mo/new")).resolves.toEqual({
      id: "mo/new",
    });
    expect(get).toHaveBeenCalledWith("/admin/missing-orders/mo%2Fnew");
  });

  it("puts the submit for one claim with an empty body", async () => {
    put.mockResolvedValue(reply({ id: "mo_new", status: "under_review" }));
    await expect(submitMissingOrderClaim("mo_new")).resolves.toEqual({
      id: "mo_new",
      status: "under_review",
    });
    expect(put).toHaveBeenCalledWith("/admin/missing-orders/mo_new/submit", {});
  });

  it("posts a note on one claim", async () => {
    post.mockResolvedValue(reply({ id: "mo_rejected" }));
    await expect(
      addMissingOrderClaimNote("mo_rejected", { text: "Called the member" }),
    ).resolves.toEqual({ id: "mo_rejected" });
    expect(post).toHaveBeenCalledWith(
      "/admin/missing-orders/mo_rejected/notes",
      {
        text: "Called the member",
      },
    );
  });
});
