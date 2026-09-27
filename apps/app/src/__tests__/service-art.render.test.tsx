import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { ServiceTile } from "@mobile/components/v2/ServiceTile";
import { resetSessionEntrances } from "@mobile/components/v2/useSessionEntrance";
import { ThemePreferenceOverride } from "@mobile/theme/ThemeProvider";

/*
 * The v2 service tile draws the service's own illustrated art (not a glyph),
 * keeps it out of the accessibility tree, keeps its label, and shows a
 * neutral, accent-free silhouette when the service is "Soon".
 */

const REGISTRY_IDS = [
  "shop",
  "travel",
  "deals",
  "quest",
  "favorite",
  "golink",
  "more",
  "membership",
  "gototrack",
  "spend",
  "credit-score",
  "referral",
] as const;

function Tile({
  id,
  disabled = false,
  onPress = () => undefined,
}: {
  id: string;
  disabled?: boolean;
  onPress?: () => void;
}) {
  return (
    <ServiceTile
      accessibilityLabel={disabled ? `${id}, Coming soon` : id}
      badge={disabled ? "Soon" : undefined}
      disabled={disabled}
      entranceKey="service-art-test"
      id={id}
      index={0}
      label={`Label ${id}`}
      onPress={onPress}
      testID={`tile-${id}`}
    />
  );
}

beforeEach(() => {
  resetSessionEntrances();
});

describe("v2 ServiceTile art", () => {
  it("given every registry service > then each tile mounts its own art", () => {
    render(
      <>
        {REGISTRY_IDS.map((id) => (
          <Tile id={id} key={id} />
        ))}
      </>,
    );
    for (const id of REGISTRY_IDS) {
      const tile = screen.getByTestId(`tile-${id}`);
      expect(within(tile).getByTestId(`service-art-${id}`)).toBeTruthy();
      expect(within(tile).getByText(`Label ${id}`)).toBeTruthy();
    }
  });

  it("given an unknown service id > then the tile draws the neutral More art", () => {
    render(<Tile id="brand-new-service" />);
    const tile = screen.getByTestId("tile-brand-new-service");
    expect(within(tile).getByTestId("service-art-more")).toBeTruthy();
  });

  it("given the art > then it is decorative: hidden from assistive tech, the tile keeps its name", () => {
    render(<Tile id="gototrack" />);
    const art = screen.getByTestId("service-art-gototrack");
    expect(art.getAttribute("aria-hidden")).toBe("true");
    expect(art.textContent).toBe("");
    expect(screen.getByRole("button", { name: "gototrack" })).toBeTruthy();
  });

  it("given a coming-soon service > then its art is the neutral silhouette and the tile stays inert", () => {
    const onPress = vi.fn();
    render(<Tile disabled id="golink" onPress={onPress} />);
    const tile = screen.getByTestId("tile-golink");
    expect(within(tile).getByTestId("service-art-golink-disabled")).toBeTruthy();
    expect(within(tile).queryByTestId("service-art-golink")).toBeNull();
    expect(within(tile).getByText("Soon")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "golink, Coming soon" }));
    expect(onPress).not.toHaveBeenCalled();
  });

  it("given dark mode > then the same art mounts (only the plate re-tints)", () => {
    render(
      <ThemePreferenceOverride preference="dark">
        <Tile id="favorite" />
      </ThemePreferenceOverride>,
    );
    expect(screen.getByTestId("service-art-favorite")).toBeTruthy();
  });
});
