import { beforeEach, describe, expect, it, vi } from "vitest";

import client from "@/lib/axios/client";
import {
  mergeMemberAccounts,
  previewMemberMerge,
} from "@/lib/api/adminV2MemberMergeApi";

vi.mock("@/lib/axios/client", () => ({
  default: { get: vi.fn(), post: vi.fn() },
}));

const get = vi.mocked(client.get);
const post = vi.mocked(client.post);
const reply = (data: unknown) => ({ data });

beforeEach(() => vi.clearAllMocks());

describe("admin v2 member merge client (#4379)", () => {
  it("previewMemberMerge asks for the two accounts by query", async () => {
    const fixture = { member: { userId: "u1" }, other: { userId: "u4" } };
    get.mockResolvedValue(reply(fixture) as never);
    await expect(previewMemberMerge("u1", "u4")).resolves.toEqual(fixture);
    expect(get).toHaveBeenCalledWith("/admin/member-merges/preview", {
      params: { userId: "u1", otherUserId: "u4" },
    });
  });

  it("previewMemberMerge passes an id with a slash as a query param", async () => {
    get.mockResolvedValue(reply({}) as never);
    await previewMemberMerge("a/b", "u4");
    expect(get).toHaveBeenCalledWith("/admin/member-merges/preview", {
      params: { userId: "a/b", otherUserId: "u4" },
    });
  });

  it("mergeMemberAccounts posts the body, including the merge id", async () => {
    const body = {
      keptUserId: "u1",
      closedUserId: "u4",
      reason: "One person, two sign-ups.",
      mergeId: "merge-1",
      confirmed: true,
    };
    const fixture = { mergeId: "merge-1", duplicate: false };
    post.mockResolvedValue(reply(fixture) as never);
    await expect(mergeMemberAccounts(body)).resolves.toEqual(fixture);
    // A stuck upload ends after two minutes as a network error, so the page
    // offers Try again with the same mergeId instead of "Merging…" forever.
    expect(post).toHaveBeenCalledWith("/admin/member-merges", body, {
      timeout: 120_000,
    });
  });
});
