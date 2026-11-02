/**
 * Page 43 · Bulk attach Impact links (#4231): the request bodies the page
 * sends. The page tests mock this wrapper, so these pin the one flag that
 * keeps live shop addresses unchanged without the 1B tick.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { apiClient } from "@/lib/api";

import { applyImpactFile, previewImpactFile } from "./bulkAttachApi";
import {
  FIXTURE_APPLIED,
  FIXTURE_FILE_ROWS,
  FIXTURE_PREVIEW,
} from "./bulkAttachFixtures";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("bulkAttachApi: what goes to the server", () => {
  it("the dry run never asks to change live shop addresses", async () => {
    const preview = vi
      .spyOn(apiClient, "previewBulkAttachTracking")
      .mockResolvedValue(FIXTURE_PREVIEW);
    await expect(previewImpactFile(FIXTURE_FILE_ROWS)).resolves.toBe(
      FIXTURE_PREVIEW,
    );
    expect(preview).toHaveBeenCalledTimes(1);
    expect(preview).toHaveBeenCalledWith({
      rows: FIXTURE_FILE_ROWS,
      confirm_visible_slug_overwrite: false,
    });
  });

  it("the 1B pop-up asks the dry run again with the tick on", async () => {
    const preview = vi
      .spyOn(apiClient, "previewBulkAttachTracking")
      .mockResolvedValue(FIXTURE_PREVIEW);
    await previewImpactFile(FIXTURE_FILE_ROWS, true);
    expect(preview).toHaveBeenCalledWith({
      rows: FIXTURE_FILE_ROWS,
      confirm_visible_slug_overwrite: true,
    });
  });

  it("the apply with the tick off keeps the live shop addresses", async () => {
    const commit = vi
      .spyOn(apiClient, "commitBulkAttachTracking")
      .mockResolvedValue(FIXTURE_APPLIED);
    await expect(applyImpactFile(FIXTURE_FILE_ROWS, false)).resolves.toBe(
      FIXTURE_APPLIED,
    );
    expect(commit).toHaveBeenCalledWith({
      rows: FIXTURE_FILE_ROWS,
      confirm_visible_slug_overwrite: false,
    });
  });

  it("the apply with the tick on changes them", async () => {
    const commit = vi
      .spyOn(apiClient, "commitBulkAttachTracking")
      .mockResolvedValue(FIXTURE_APPLIED);
    await applyImpactFile(FIXTURE_FILE_ROWS, true);
    expect(commit).toHaveBeenCalledWith({
      rows: FIXTURE_FILE_ROWS,
      confirm_visible_slug_overwrite: true,
    });
  });
});
