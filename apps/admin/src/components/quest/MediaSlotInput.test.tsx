// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MediaSlotInput } from "./MediaSlotInput";
import { QUEST_BANNER_FIELDS } from "./questBannerFields";

afterEach(cleanup);

const heroField = QUEST_BANNER_FIELDS.find(
  (field) => field.slotKey === "banner_en",
)!;

function renderSlot(overrides: Partial<Parameters<typeof MediaSlotInput>[0]>) {
  return render(
    <MediaSlotInput
      field={heroField}
      currentUrl={null}
      provenance={undefined}
      file={null}
      creatingNew={false}
      disabled={false}
      onSelect={() => {}}
      {...overrides}
    />,
  );
}

describe("MediaSlotInput", () => {
  describe("the three states", () => {
    it("reports Set with provenance when a managed asset backs the slot", () => {
      renderSlot({
        currentUrl: "https://cdn.example.com/hero.png",
        provenance: {
          sha256: "c".repeat(64),
          original_name: "hero-july.png",
          uploaded_at: "2026-07-01T00:00:00.000Z",
        },
      });

      expect(screen.getByText("Set")).toBeInTheDocument();
      expect(screen.getByText(/hero-july\.png/)).toBeInTheDocument();
    });

    it("reports Legacy when an image exists with no provenance recorded", () => {
      renderSlot({
        currentUrl: "https://cdn.example.com/old-hero.png",
        provenance: undefined,
      });

      expect(screen.getByText("Legacy")).toBeInTheDocument();
      expect(screen.queryByText("Set")).not.toBeInTheDocument();
    });

    it("reports Unset when there is no image at all", () => {
      renderSlot({ currentUrl: null, provenance: undefined });

      expect(screen.getByText("Unset")).toBeInTheDocument();
      expect(screen.queryByRole("img")).not.toBeInTheDocument();
    });

    // The distinction the old `hasExistingBanner` flag could not make: it
    // conflated "no image" with "an image we know nothing about".
    it("separates Legacy from Unset even though both lack provenance", () => {
      const { unmount } = renderSlot({ currentUrl: "https://cdn/x.png" });
      expect(screen.getByText("Legacy")).toBeInTheDocument();
      unmount();

      renderSlot({ currentUrl: null });
      expect(screen.getByText("Unset")).toBeInTheDocument();
    });
  });

  describe("selecting a file", () => {
    it("passes the chosen file to onSelect", () => {
      const onSelect = vi.fn();
      renderSlot({ onSelect });
      const file = new File(["x"], "new-hero.png", { type: "image/png" });

      fireEvent.change(screen.getByLabelText(heroField.label), {
        target: { files: [file] },
      });

      expect(onSelect).toHaveBeenCalledWith(file);
    });

    it("passes null when the selection is cleared", () => {
      const onSelect = vi.fn();
      renderSlot({ onSelect });

      fireEvent.change(screen.getByLabelText(heroField.label), {
        target: { files: [] },
      });

      expect(onSelect).toHaveBeenCalledWith(null);
    });

    it("previews the pending file alongside the current image", () => {
      renderSlot({
        currentUrl: "https://cdn.example.com/hero.png",
        file: new File(["x"], "new-hero.png", { type: "image/png" }),
      });

      expect(screen.getByAltText(/new/i)).toBeInTheDocument();
      expect(screen.getByAltText(/current/i)).toBeInTheDocument();
    });
  });

  describe("the dimension check", () => {
    // Deliberately a warning, never a gate: the API performs no dimension
    // check, so blocking here would stop a legitimate upload on the one
    // surface an operator cannot work around.
    it("warns with the delta when the pending image is the wrong size", () => {
      renderSlot({
        file: new File(["x"], "small.png", { type: "image/png" }),
      });

      const preview = screen.getByAltText(/new/i);
      Object.defineProperty(preview, "naturalWidth", { value: 600 });
      Object.defineProperty(preview, "naturalHeight", { value: 400 });
      fireEvent.load(preview);

      expect(screen.getByRole("status")).toHaveTextContent(
        `600×400px, expected ${heroField.width}×${heroField.height}px`,
      );
    });

    it("keeps the input enabled when the size is wrong", () => {
      renderSlot({
        file: new File(["x"], "small.png", { type: "image/png" }),
      });

      const preview = screen.getByAltText(/new/i);
      Object.defineProperty(preview, "naturalWidth", { value: 600 });
      Object.defineProperty(preview, "naturalHeight", { value: 400 });
      fireEvent.load(preview);

      expect(screen.getByLabelText(heroField.label)).not.toBeDisabled();
    });

    it("says nothing when the pending image matches the slot spec", () => {
      renderSlot({
        file: new File(["x"], "right.png", { type: "image/png" }),
      });

      const preview = screen.getByAltText(/new/i);
      Object.defineProperty(preview, "naturalWidth", {
        value: heroField.width,
      });
      Object.defineProperty(preview, "naturalHeight", {
        value: heroField.height,
      });
      fireEvent.load(preview);

      expect(screen.queryByRole("status")).not.toBeInTheDocument();
    });
  });

  describe("contracts other tests depend on", () => {
    // QuestTable.tabs.test.tsx queries both of these.
    it("keeps the aria-label and the quest-campaign id", () => {
      renderSlot({});

      const input = screen.getByLabelText(heroField.label);
      expect(input).toHaveAttribute(
        "id",
        `quest-campaign-${heroField.draftKey}`,
      );
    });

    it("marks the slot required only while creating a new campaign", () => {
      const { unmount } = renderSlot({ creatingNew: true });
      expect(screen.getByLabelText(heroField.label)).toBeRequired();
      unmount();

      renderSlot({ creatingNew: false });
      expect(screen.getByLabelText(heroField.label)).not.toBeRequired();
    });

    it("disables the input when presentation editing is not permitted", () => {
      renderSlot({ disabled: true });

      expect(screen.getByLabelText(heroField.label)).toBeDisabled();
    });
  });
});
