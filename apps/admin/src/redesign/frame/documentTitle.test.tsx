// @vitest-environment happy-dom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import PageHeader from "../PageHeader";
import { documentTitle, useDocumentTitle } from "./documentTitle";

afterEach(() => {
  cleanup();
  document.head.querySelectorAll("title").forEach((node) => node.remove());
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

/** What Next does on a soft navigation: the route's metadata title again. */
function routeWritesTitle(text: string): void {
  document.head.querySelectorAll("title").forEach((node) => node.remove());
  const node = document.createElement("title");
  node.textContent = text;
  document.head.appendChild(node);
}

/** MutationObserver answers after the current task's microtasks. */
async function headSettles(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("useDocumentTitle keeps the heading's title after a soft navigation (#5705 review round 1, H1)", () => {
  it("given the route writes its metadata <title> again while the heading stays > then the heading's title comes back", async () => {
    routeWritesTitle("Withdraw requests | GoGoCash Admin");
    render(<Titled heading="Pending" record="Withdraw requests" />);
    expect(document.title).toBe("Pending · Withdraw requests | GoGoCash Admin");
    // Withdraw > Pending, then the Awaiting tab: only the query changed.
    routeWritesTitle("Withdraw requests | GoGoCash Admin");
    await headSettles();
    expect(document.title).toBe("Pending · Withdraw requests | GoGoCash Admin");
  });

  it("given the route rewrites the text of its <title> > then the heading's title comes back", async () => {
    routeWritesTitle("Members | GoGoCash Admin");
    render(<Titled heading="Activity" />);
    const node = document.head.querySelector("title");
    if (!node) throw new Error("no <title>");
    node.textContent = "GoGoCash Admin";
    await headSettles();
    expect(document.title).toBe("Activity | GoGoCash Admin");
  });

  it("given the heading goes > then the route's latest title shows, not the heading's", async () => {
    routeWritesTitle("Withdraw requests | GoGoCash Admin");
    const view = render(<Titled heading="Pending" />);
    // The next route's title lands while the old heading is still mounted.
    routeWritesTitle("Brand page | GoGoCash Admin");
    await headSettles();
    view.unmount();
    expect(document.title).toBe("Brand page | GoGoCash Admin");
  });

  it("given the next route's title lands in the same task the heading goes > then that title stays", () => {
    routeWritesTitle("Withdraw requests | GoGoCash Admin");
    const view = render(<Titled heading="Pending" />);
    routeWritesTitle("Brand page | GoGoCash Admin");
    view.unmount();
    expect(document.title).toBe("Brand page | GoGoCash Admin");
  });

  it("given the heading goes and nothing new was written > then the route's own title comes back", () => {
    routeWritesTitle("Withdraw requests | GoGoCash Admin");
    const view = render(<Titled heading="Pending" />);
    view.unmount();
    expect(document.title).toBe("Withdraw requests | GoGoCash Admin");
  });

  it("given two headings at once > then the newest one shows, they never take turns, and the older one is back when it goes", async () => {
    routeWritesTitle("Members | GoGoCash Admin");
    let writes = 0;
    const counter = new MutationObserver((records) => {
      writes += records.length;
    });
    const outer = render(<Titled heading="Profile details" />);
    const inner = render(<Titled heading="Page not found" />);
    expect(document.title).toBe("Page not found | GoGoCash Admin");
    counter.observe(document.head, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    routeWritesTitle("Members | GoGoCash Admin");
    await headSettles();
    expect(document.title).toBe("Page not found | GoGoCash Admin");
    // The route's write, then one put-back; a tug of war would keep going.
    expect(writes).toBeLessThanOrEqual(4);
    counter.disconnect();
    inner.unmount();
    expect(document.title).toBe("Profile details | GoGoCash Admin");
    outer.unmount();
    expect(document.title).toBe("Members | GoGoCash Admin");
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
