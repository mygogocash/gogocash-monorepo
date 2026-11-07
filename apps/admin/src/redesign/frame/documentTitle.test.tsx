// @vitest-environment happy-dom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import PageHeader from "../PageHeader";
import { documentTitle, useDocumentTitle } from "./documentTitle";

afterEach(() => {
  cleanup();
  document.title = "";
});

function Titled(props: { heading: string; record?: string | null }) {
  useDocumentTitle(props.heading, props.record);
  return null;
}

describe("documentTitle (#5705 P1-8, WCAG 2.4.2)", () => {
  it("given a heading > then '<heading> | GoGoCash Admin'", () => {
    expect(documentTitle("Withdraw requests")).toBe(
      "Withdraw requests | GoGoCash Admin",
    );
  });

  it("given a heading and a record name > then '<heading> · <record> | GoGoCash Admin'", () => {
    expect(documentTitle("Brands", "Acme Coffee")).toBe(
      "Brands · Acme Coffee | GoGoCash Admin",
    );
  });

  it.each([null, undefined, "", "   "])(
    "given the record %j > then no separator shows",
    (record) => {
      expect(documentTitle("Brands", record)).toBe("Brands | GoGoCash Admin");
    },
  );
});

describe("useDocumentTitle", () => {
  it("sets the title and follows a changed record", () => {
    const view = render(<Titled heading="Brands" />);
    expect(document.title).toBe("Brands | GoGoCash Admin");
    view.rerender(<Titled heading="Brands" record="Acme Coffee" />);
    expect(document.title).toBe("Brands · Acme Coffee | GoGoCash Admin");
    view.unmount();
    render(<Titled heading="Roles" />);
    expect(document.title).toBe("Roles | GoGoCash Admin");
  });
});

describe("PageHeader sets the document title from its one heading", () => {
  it("given a title > then the tab title matches the H1", () => {
    render(<PageHeader title="Fee structure" icon="receipt" />);
    expect(document.title).toBe("Fee structure | GoGoCash Admin");
  });

  it("given a record name > then it follows the heading in the title only", () => {
    const view = render(
      <PageHeader title="Brand" record="Acme Coffee" icon="store" />,
    );
    expect(document.title).toBe("Brand · Acme Coffee | GoGoCash Admin");
    expect(view.getByRole("heading", { level: 1 }).textContent).toBe("Brand");
  });
});
