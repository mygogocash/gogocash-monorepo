import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import BaselineReporter from "../../e2e/width-harness/baseline-reporter";
import {
  FINDING_ATTACHMENT,
  type HarnessFinding,
} from "../../e2e/width-harness/model";

/**
 * The width harness's baseline reporter (#5705 S8). The harness runs outside
 * CI, so these pin what its report claims: a partial run never replaces the
 * full baseline or claims widths it did not measure (review round 1, L5), and
 * a page the mock could not draw is never listed as passing (M1).
 */

const PROJECTS = ["390-light", "390-dark"];

function finding(
  url: string,
  project: string,
  extra: Partial<HarnessFinding> = {},
): HarnessFinding {
  const [width, theme] = project.split("-");
  return {
    url,
    width: Number(width),
    theme: theme as HarnessFinding["theme"],
    overflow: 0,
    culprits: [],
    controlsOutside: [],
    panel: null,
    mockErrors: [],
    mockGaps: [],
    pageErrors: [],
    ...extra,
  };
}

type Run = {
  url: string;
  project: string;
  status?: "passed" | "failed";
  extra?: Partial<HarnessFinding>;
};

function report(dir: string, expectedUrls: string[], runs: Run[]): void {
  const reporter = new BaselineReporter({
    outputDir: dir,
    expected: { urls: expectedUrls, projects: PROJECTS },
  });
  for (const run of runs) {
    const body = JSON.stringify(finding(run.url, run.project, run.extra));
    reporter.onTestEnd(
      {
        title: run.url,
        parent: { project: () => ({ name: run.project }) },
      } as never,
      {
        status: run.status ?? "passed",
        attachments: [
          {
            name: FINDING_ATTACHMENT,
            body: Buffer.from(body),
            contentType: "application/json",
          },
        ],
        errors:
          run.status === "failed" ? [{ message: "expect.soft failed" }] : [],
      } as never,
    );
  }
  reporter.onEnd({ status: "passed" } as never);
}

function everywhere(urls: string[], extra: Run["extra"] = {}): Run[] {
  return urls.flatMap((url) =>
    PROJECTS.map((project) => ({ url, project, extra })),
  );
}

/** The bullet list under one `## ` heading of the report. */
function section(markdown: string, heading: string): string {
  const start = markdown.indexOf(`## ${heading}`);
  if (start < 0) return "";
  const rest = markdown.slice(start + heading.length + 3);
  const end = rest.indexOf("\n## ");
  return end < 0 ? rest : rest.slice(0, end);
}

describe("width harness baseline reporter", () => {
  let dir = "";
  const read = (name: string) => fs.readFileSync(path.join(dir, name), "utf8");

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "width-harness-report-"));
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("names the widths and themes a full run measured, not a fixed list", () => {
    report(dir, ["/a", "/b"], everywhere(["/a", "/b"]));
    const md = read("baseline.md");
    expect(md).toContain("390 px");
    expect(md).toContain("light and dark");
    expect(md).not.toContain("768");
    expect(section(md, "Pages that pass everywhere")).toContain("`/a`");
    expect(section(md, "Pages that pass everywhere")).toContain("`/b`");
  });

  it("writes a partial run to its own file and leaves the full baseline alone", () => {
    fs.writeFileSync(path.join(dir, "baseline.md"), "FULL\n");
    fs.writeFileSync(path.join(dir, "baseline.json"), "[]\n");
    // `--project 390-dark`: one of the two projects, so no page was measured
    // everywhere.
    report(
      dir,
      ["/a", "/b"],
      [
        { url: "/a", project: "390-dark" },
        { url: "/b", project: "390-dark" },
      ],
    );
    expect(read("baseline.md")).toBe("FULL\n");
    expect(read("baseline.json")).toBe("[]\n");
    const md = read("baseline-partial.md");
    expect(md).toContain("Partial run");
    expect(md).toContain("390-dark");
    expect(md).not.toContain("pass everywhere");
    expect(md).not.toContain("light and dark");
  });

  it("treats a run that skipped a page (--grep) as partial", () => {
    report(dir, ["/a", "/b"], everywhere(["/a"]));
    expect(fs.existsSync(path.join(dir, "baseline.md"))).toBe(false);
    expect(read("baseline-partial.md")).toContain("1 of 2 pages");
  });

  it("lists a page the mock draws only in part as partly measured, never as passing", () => {
    report(
      dir,
      ["/a", "/b"],
      [
        ...everywhere(["/a"]),
        ...everywhere(["/b"], {
          mockErrors: ["GET /brand"],
          mockGaps: ["GET /brand"],
        }),
      ],
    );
    const md = read("baseline.md");
    const partly = section(md, "Partly measured on the mock");
    expect(partly).toContain("`/b`");
    expect(partly).toContain("GET /brand");
    expect(section(md, "Pages that pass everywhere")).toContain("`/a`");
    expect(section(md, "Pages that pass everywhere")).not.toContain("`/b`");
  });

  it("names a read the mock could not answer, and an uncaught page error, as the page's problem", () => {
    report(
      dir,
      ["/a"],
      [
        {
          url: "/a",
          project: "390-light",
          status: "failed",
          extra: { mockErrors: ["GET /admin/untagged-orders/weekly"] },
        },
        {
          url: "/a",
          project: "390-dark",
          status: "failed",
          extra: { pageErrors: ["boom"] },
        },
      ],
    );
    const failing = section(read("baseline.md"), "Pages that fail");
    expect(failing).toContain(
      "the mock could not answer GET /admin/untagged-orders/weekly",
    );
    expect(failing).toContain("the page threw: boom");
    expect(failing).not.toContain("did not finish");
  });

  it("names a declared mock gap the mock now answers, so routes.ts is kept honest", () => {
    report(
      dir,
      ["/a"],
      [
        {
          url: "/a",
          project: "390-light",
          status: "failed",
          extra: { mockGaps: ["GET /brand"] },
        },
        { url: "/a", project: "390-dark" },
      ],
    );
    expect(section(read("baseline.md"), "Pages that fail")).toContain(
      "the mock now answers GET /brand: drop it from mockGaps",
    );
  });

  it("leaves out a test that is not one of its pages, such as phone-top's checks", () => {
    // `phone-top.spec.ts` shares the harness config (#5707), and its titles
    // name no page: "/withdraw top of page at 360", skipped in 6 of 8
    // projects (PR #5808 review round 1, L4).
    report(
      dir,
      ["/a"],
      [
        ...everywhere(["/a"]),
        {
          url: "/withdraw top of page at 360",
          project: "390-light",
          status: "failed",
        },
      ],
    );
    const md = read("baseline.md");
    expect(md).not.toContain("top of page");
    expect(section(md, "Pages that pass everywhere")).toContain("`/a`");
    const rows = JSON.parse(read("baseline.json")) as { url: string }[];
    expect(rows.map((row) => row.url)).toEqual(["/a", "/a"]);
  });
});
