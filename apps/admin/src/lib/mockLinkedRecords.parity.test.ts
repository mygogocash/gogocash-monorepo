import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/axios/client", () => ({
  default: { get: vi.fn(), post: vi.fn() },
}));

import client from "@/lib/axios/client";
import { universalSearch } from "@/lib/api/universalSearchApi";
import {
  LINKED_RECORDS_SAMPLE_1A,
  LINKED_RECORDS_SAMPLE_1E,
  LINKED_RECORDS_SAMPLE_MEMBER_ID,
  LINKED_RECORDS_SAMPLE_PARTIAL_QUERY,
} from "@/lib/mockLinkedRecords";

/**
 * The sample bodies pass through the page's own client unchanged, so no
 * field of the mock is misspelt or dropped on the way to the page.
 */
describe("mockLinkedRecords: parity with the linked-search client", () => {
  beforeEach(() => {
    vi.mocked(client.post).mockReset();
  });

  it("reads back field for field (1A and 1E)", async () => {
    for (const [query, body] of [
      [LINKED_RECORDS_SAMPLE_MEMBER_ID, LINKED_RECORDS_SAMPLE_1A],
      [LINKED_RECORDS_SAMPLE_PARTIAL_QUERY, LINKED_RECORDS_SAMPLE_1E],
    ] as const) {
      vi.mocked(client.post).mockResolvedValue({ data: body });
      await expect(universalSearch(query, { limit: 10 })).resolves.toEqual(
        body,
      );
    }
  });
});
