import { beforeEach, describe, expect, it, vi } from "vitest";

const mockClient = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("@/lib/axios/client", () => ({ default: mockClient }));

import {
  REJECTION_REASON_TYPE_OPTIONS,
  UNMAPPED_REJECTION_NOTES_LIMIT,
  listUnmappedRejectionNotes,
  mapRejectionNote,
} from "./rejectionReasonsApi";

describe("rejectionReasonsApi (#3131)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("offers the seven reason types in the API's order, shop_decided included (#5455)", () => {
    expect(REJECTION_REASON_TYPE_OPTIONS.map((option) => option.value)).toEqual(
      [
        "cancelled_or_returned",
        "another_link",
        "item_no_earn",
        "shop_cant_find",
        "repeat",
        "shop_decided",
        "other",
      ],
    );
    expect(
      REJECTION_REASON_TYPE_OPTIONS.find(
        (option) => option.value === "shop_decided",
      )?.label,
    ).toBe("Shop's decision (fraud check)");
    for (const option of REJECTION_REASON_TYPE_OPTIONS) {
      expect(option.label.trim()).not.toBe("");
    }
  });

  it("reads the unsorted notes and keeps only well-formed rows", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        items: [
          {
            note_key: "customer changed mind",
            sample_note: "Customer changed mind.",
            source: "involve",
            sightings: 4,
            first_seen_at: "2026-10-01T02:00:00.000Z",
            last_seen_at: "2026-10-20T09:30:00.000Z",
            example_conversion_ids: [101, "102", "not a number"],
          },
          { sample_note: "no key" },
          "not a row",
        ],
      },
    });

    const rows = await listUnmappedRejectionNotes();

    expect(mockClient.get).toHaveBeenCalledWith(
      "/admin/rejection-reasons/unmapped",
      { params: { limit: UNMAPPED_REJECTION_NOTES_LIMIT } },
    );
    expect(rows).toEqual([
      {
        noteKey: "customer changed mind",
        sampleNote: "Customer changed mind.",
        source: "involve",
        sightings: 4,
        firstSeenAt: "2026-10-01T02:00:00.000Z",
        lastSeenAt: "2026-10-20T09:30:00.000Z",
        exampleConversionIds: [101, 102],
      },
    ]);
  });

  it("treats a body with no items as an empty list", async () => {
    mockClient.get.mockResolvedValueOnce({ data: {} });
    await expect(listUnmappedRejectionNotes()).resolves.toEqual([]);
  });

  it("saves a type for a note through the map route", async () => {
    mockClient.post.mockResolvedValueOnce({
      data: {
        note_key: "customer changed mind",
        type: "cancelled_or_returned",
        previous_type: null,
      },
    });

    const saved = await mapRejectionNote({
      note: "customer changed mind",
      type: "cancelled_or_returned",
    });

    expect(mockClient.post).toHaveBeenCalledTimes(1);
    expect(mockClient.post).toHaveBeenCalledWith(
      "/admin/rejection-reasons/map",
      { note: "customer changed mind", type: "cancelled_or_returned" },
    );
    expect(saved).toEqual({
      noteKey: "customer changed mind",
      type: "cancelled_or_returned",
      previousType: null,
    });
  });
});
