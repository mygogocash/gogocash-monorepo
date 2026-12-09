/** @vitest-environment happy-dom */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import LegalMarkdownPreview from "./LegalMarkdownPreview";

describe("LegalMarkdownPreview", () => {
  it("opens external links with noopener noreferrer and drops unsafe schemes", () => {
    render(
      <LegalMarkdownPreview
        markdown={
          "Read [Terms](https://gogocash.co/terms) or [Bad](javascript:alert(1))."
        }
      />,
    );

    const safeLink = screen.getByRole("link", { name: "Terms" });
    expect(safeLink).toHaveAttribute("href", "https://gogocash.co/terms");
    expect(safeLink).toHaveAttribute("target", "_blank");
    expect(safeLink).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.queryByRole("link", { name: "Bad" })).toBeNull();
  });
});
