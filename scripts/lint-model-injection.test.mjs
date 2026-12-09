/**
 * Tests for scripts/lint-model-injection.mjs (#6395 Part 1): in a module that
 * has moved behind the data-access layer, only its `.mongo.adapter.ts` files
 * may reach MongoDB.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  EXCEPTIONS,
  MODULES_BEHIND_THE_LAYER,
  findViolations,
} from "./lint-model-injection.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const script = path.join(here, "lint-model-injection.mjs");
const srcRoot = path.resolve(here, "../apps/api/src");

function wholeApiModules() {
  return readdirSync(srcRoot, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() ||
        (entry.isFile() &&
          /\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(entry.name) &&
          !entry.name.endsWith(".d.ts")),
    )
    .map((entry) => entry.name)
    .sort();
}

function fixture(files) {
  const root = mkdtempSync(path.join(tmpdir(), "lint-model-injection-"));
  for (const [rel, text] of Object.entries(files)) {
    const full = path.join(root, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, text);
  }
  return root;
}

const SERVICE_WITH_MODEL = `import { InjectModel } from '@nestjs/mongoose';
export class WidgetService {
  constructor(@InjectModel(Widget.name) private readonly model: Model<Widget>) {}
}
`;

test("a model injected outside an adapter in a listed module is refused, with its line", () => {
  const root = fixture({ "widget/widget.service.ts": SERVICE_WITH_MODEL });
  try {
    assert.deepEqual(findViolations({ srcRoot: root, modules: ["widget"] }), [
      { file: "widget/widget.service.ts", line: 3, token: "@InjectModel(" },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("every way to reach MongoDB is caught: connection and model tokens too", () => {
  const root = fixture({
    "widget/a.service.ts":
      "export class A {\n  constructor(@InjectConnection() c: Connection) {}\n}\n",
    "widget/b.module.ts":
      "providers: [{ provide: getModelToken(Widget.name), useValue: {} }]\n",
    "widget/c.provider.ts": "inject: [getConnectionToken()]\n",
  });
  try {
    const tokens = findViolations({ srcRoot: root, modules: ["widget"] })
      .map((f) => f.token)
      .sort();
    assert.deepEqual(tokens, [
      "@InjectConnection(",
      "getConnectionToken(",
      "getModelToken(",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a token turned back into a MongoDB session outside an adapter is refused; inside the adapter it is allowed (#6395 Part 4)", () => {
  const root = fixture({
    "widget/widget.service.ts": [
      "import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';",
      "export class WidgetService {",
      "  go(tx) {",
      "    return this.audit.appendRequired({}, mongoSessionOf(tx));",
      "  }",
      "}",
      "",
    ].join("\n"),
    "widget/widget.mongo.adapter.ts": [
      "import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';",
      "export const read = (model, tx) => model.findOne({}).session(mongoSessionOf(tx));",
      "",
    ].join("\n"),
  });
  try {
    assert.deepEqual(findViolations({ srcRoot: root, modules: ["widget"] }), [
      { file: "widget/widget.service.ts", line: 4, token: "mongoSessionOf(" },
    ]);
    assert.deepEqual(
      findViolations({
        srcRoot: root,
        modules: ["widget"],
        exceptions: [
          {
            file: "widget/widget.service.ts",
            call: "mongoSessionOf(tx)",
            ticket: "#6402",
            why: "test",
          },
        ],
      }),
      [],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an adapter, a test file and a comment are allowed", () => {
  const root = fixture({
    "widget/widget.mongo.adapter.ts": SERVICE_WITH_MODEL,
    "widget/widget.service.spec.ts": SERVICE_WITH_MODEL,
    "widget/nested/widget.mongo.adapter.ts": SERVICE_WITH_MODEL,
    "widget/widget.service.ts":
      "// was @InjectModel(Widget.name) before the move\n/* getModelToken( */\nexport class WidgetService {}\n",
  });
  try {
    assert.deepEqual(
      findViolations({ srcRoot: root, modules: ["widget"] }),
      [],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a module that is not listed is not checked", () => {
  const root = fixture({ "other/other.service.ts": SERVICE_WITH_MODEL });
  try {
    assert.deepEqual(findViolations({ srcRoot: root, modules: [] }), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a named exception excuses that file and that call only", () => {
  const root = fixture({
    "ads/ads.service.ts": [
      "export class AdsService {",
      "  constructor(",
      "    @InjectModel(Point.name) private readonly points: Model<Point>,",
      "    @InjectModel(RewardedAdPermit.name) private readonly permits: Model<Permit>,",
      "  ) {}",
      "}",
      "const t = getModelToken(Point.name);",
      "",
    ].join("\n"),
    "ads/other.service.ts": SERVICE_WITH_MODEL,
  });
  try {
    const found = findViolations({
      srcRoot: root,
      modules: ["ads"],
      exceptions: [
        {
          file: "ads/ads.service.ts",
          call: "@InjectModel(Point.name)",
          ticket: "#6403",
          why: "test",
        },
      ],
    });
    assert.deepEqual(
      found.map((f) => `${f.file}:${f.line}:${f.token}`).sort(),
      [
        "ads/ads.service.ts:4:@InjectModel(",
        "ads/ads.service.ts:7:getModelToken(",
        "ads/other.service.ts:3:@InjectModel(",
      ],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a listed module whose folder is missing is a finding, not a pass", () => {
  const root = fixture({ "present/x.ts": "" });
  try {
    assert.deepEqual(findViolations({ srcRoot: root, modules: ["gone"] }), [
      { file: "gone", line: 0, token: "missing module folder" },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a nested folder entry covers only its folder, including the folders inside it (#6402)", () => {
  const root = fixture({
    "admin/scope/scope.service.ts": SERVICE_WITH_MODEL,
    "admin/scope/inner/inner.service.ts": SERVICE_WITH_MODEL,
    "admin/discover/discover.service.ts": SERVICE_WITH_MODEL,
    "admin/admin.service.ts": SERVICE_WITH_MODEL,
  });
  try {
    assert.deepEqual(
      findViolations({ srcRoot: root, modules: ["admin/scope"] }).map(
        (f) => f.file,
      ),
      ["admin/scope/inner/inner.service.ts", "admin/scope/scope.service.ts"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a file entry is scanned, and the folder around it is not (#6402)", () => {
  const root = fixture({
    "admin/admin.service.ts": SERVICE_WITH_MODEL,
    "admin/scope/scope.service.ts": SERVICE_WITH_MODEL,
  });
  try {
    assert.deepEqual(
      findViolations({
        srcRoot: root,
        modules: ["admin/admin.service.ts"],
      }).map((f) => `${f.file}:${f.line}:${f.token}`),
      ["admin/admin.service.ts:3:@InjectModel("],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("admin together with admin/scope is refused, and so is admin together with a file inside it (#6402)", () => {
  const root = fixture({
    "admin/scope/scope.service.ts": SERVICE_WITH_MODEL,
    "admin/admin.service.ts": SERVICE_WITH_MODEL,
    "admin/discover/discover.service.ts": SERVICE_WITH_MODEL,
  });
  try {
    // The folder already covers the nested entry, so each injection is
    // reported once, in name order. Listing the child as well is a finding,
    // in either order.
    const covered = [
      "admin/admin.service.ts:3:@InjectModel(",
      "admin/discover/discover.service.ts:3:@InjectModel(",
      "admin/scope/scope.service.ts:3:@InjectModel(",
    ];
    const files = (mods) =>
      findViolations({ srcRoot: root, modules: mods }).map(
        (f) => `${f.file}:${f.line}:${f.token}`,
      );
    assert.deepEqual(files(["admin", "admin/scope"]), [
      "admin:0:overlaps admin/scope",
      ...covered,
    ]);
    assert.deepEqual(files(["admin/scope", "admin"]), [
      "admin:0:overlaps admin/scope",
      ...covered,
    ]);
    assert.deepEqual(files(["admin", "admin/admin.service.ts"]), [
      "admin:0:overlaps admin/admin.service.ts",
      ...covered,
    ]);
    const run = spawnSync(
      process.execPath,
      [script, "--root", root, "--module", "admin", "--module", "admin/scope"],
      {
        encoding: "utf8",
      },
    );
    assert.equal(run.status, 1);
    assert.deepEqual(run.stderr.trim().split("\n"), [
      "lint-model-injection: admin:0 lists admin together with admin/scope, and a folder entry already covers that nested entry",
      "lint-model-injection: admin/admin.service.ts:3 uses @InjectModel( outside a .mongo.adapter.ts file",
      "lint-model-injection: admin/discover/discover.service.ts:3 uses @InjectModel( outside a .mongo.adapter.ts file",
      "lint-model-injection: admin/scope/scope.service.ts:3 uses @InjectModel( outside a .mongo.adapter.ts file",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a listed file that does not exist is a finding, even beside the folder that would cover it (#6402)", () => {
  const root = fixture({ "admin/scope/scope.service.ts": "export {}\n" });
  try {
    assert.deepEqual(
      findViolations({ srcRoot: root, modules: ["admin/missing.service.ts"] }),
      [
        {
          file: "admin/missing.service.ts",
          line: 0,
          token: "missing module file",
        },
      ],
    );
    assert.deepEqual(
      findViolations({ srcRoot: root, modules: ["admin/no-such"] }),
      [{ file: "admin/no-such", line: 0, token: "missing module folder" }],
    );
    // The overlap is a finding, and so is the file the parent scan cannot see.
    assert.deepEqual(
      findViolations({
        srcRoot: root,
        modules: ["admin", "admin/missing.service.ts"],
      }).map((f) => `${f.file}:${f.line}:${f.token}`),
      [
        "admin:0:overlaps admin/missing.service.ts",
        "admin/missing.service.ts:0:missing module file",
      ],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the command line exits 1 with one line per finding, and 0 when clean", () => {
  const root = fixture({
    "widget/widget.service.ts": SERVICE_WITH_MODEL,
    "clean/clean.service.ts": "export {}\n",
  });
  try {
    const bad = spawnSync(
      process.execPath,
      [script, "--root", root, "--module", "widget"],
      { encoding: "utf8" },
    );
    assert.equal(bad.status, 1);
    assert.equal(
      bad.stderr.trim(),
      "lint-model-injection: widget/widget.service.ts:3 uses @InjectModel( outside a .mongo.adapter.ts file",
    );
    const good = spawnSync(
      process.execPath,
      [script, "--root", root, "--module", "clean"],
      { encoding: "utf8" },
    );
    assert.equal(good.status, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the repository passes with its own list, and every exception names a ticket", () => {
  const run = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  // A folder (`admin/discover`) or one source file (`admin/admin.service.ts`).
  // A file's own name may carry capitals, as a few legacy files do
  // (`point/tasksService.ts`, #6403 Part 2b-2); a folder's may not.
  const entry =
    /^[a-z0-9-]+(\/[a-z0-9-]+)*(\/[a-zA-Z0-9][a-zA-Z0-9.-]*\.(ts|tsx|mts|cts|js|mjs|cjs))?$/;
  for (const mod of MODULES_BEHIND_THE_LAYER) assert.match(mod, entry);
  assert.match("admin/admin.service.ts", entry);
  assert.match("admin/scope/role.service.ts", entry);
  assert.match("point/tasksService.ts", entry);
  assert.doesNotMatch("admin/../scope", entry);
  assert.doesNotMatch("/admin/scope", entry);
  assert.doesNotMatch("point/../tasksService.ts", entry);
  assert.doesNotMatch("Point/tasksService.ts", entry);
  assert.doesNotMatch("point/.tasksService.ts", entry);
  for (const e of EXCEPTIONS) {
    assert.match(e.ticket, /^#\d+$/);
    assert.ok(e.why && e.file && e.call);
  }
});

test("the whole API scan finds violations outside Mongo adapters", () => {
  const findings = findViolations({
    srcRoot,
    modules: wholeApiModules(),
    exceptions: [],
  });
  assert.ok(findings.length > 0, "expected findings before the Stage 1 exit");
  for (const { file } of findings) {
    assert.doesNotMatch(file, /\.mongo\.adapter\.[^/]+$/);
  }
});

test("every fully moved folder that passes the lint has a folder entry (#8092)", () => {
  const shardRoot = path.resolve(here, "../docs/migration/call-sites");
  const totalsByModule = new Map();
  for (const entry of readdirSync(shardRoot, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const shardPath = path.join(entry.parentPath, entry.name);
    const { module, calls, moved } = JSON.parse(
      readFileSync(shardPath, "utf8"),
    );
    const totals = totalsByModule.get(module) ?? { calls: 0, movedCalls: 0 };
    totals.calls += calls;
    if (moved === true) totals.movedCalls += calls;
    totalsByModule.set(module, totals);
  }

  const findings = findViolations({
    srcRoot,
    modules: wholeApiModules(),
    exceptions: EXCEPTIONS,
  });
  const folderEntries = MODULES_BEHIND_THE_LAYER.filter(
    (entry) => !/\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(entry),
  );
  const uncovered = [];
  for (const [folder, { calls, movedCalls }] of totalsByModule) {
    if (calls <= 0 || calls !== movedCalls) continue;
    if (
      findings.some(
        ({ file }) => file === folder || file.startsWith(`${folder}/`),
      )
    )
      continue;
    if (
      folderEntries.some(
        (entry) => entry === folder || folder.startsWith(`${entry}/`),
      )
    )
      continue;
    uncovered.push(folder);
  }

  const messages = uncovered
    .sort()
    .map(
      (folder) =>
        `${folder} has every call in an adapter file and no lint finding, but no folder entry covers it: ` +
        `add the folder entry '${folder}' to MODULES_BEHIND_THE_LAYER in scripts/lint-model-injection.mjs ` +
        `and remove its file entries under ${folder}/`,
    );
  assert.equal(uncovered.length, 0, messages.join("\n"));
});

test(
  "the whole API is behind the layer, with no module list and no exceptions (#6407 Part 1B)",
  {
    todo: "Stage 1 exit: turns on in #6407 Part 1B",
  },
  () => {
    const findings = findViolations({
      srcRoot,
      modules: wholeApiModules(),
      exceptions: [],
    });
    const examples = findings
      .slice(0, 5)
      .map(({ file, line }) => `${file}:${line}`)
      .join(", ");
    assert.equal(
      findings.length,
      0,
      `expected no findings, found ${findings.length}: ${examples}`,
    );
  },
);

test("an exception that no longer matches anything is a finding", () => {
  const root = fixture({
    "ads/ads.service.ts": "export class AdsService {}\n",
  });
  try {
    assert.deepEqual(
      findViolations({
        srcRoot: root,
        modules: ["ads"],
        exceptions: [
          {
            file: "ads/ads.service.ts",
            call: "@InjectModel(Point.name)",
            ticket: "#6403",
            why: "test",
          },
        ],
      }),
      [
        {
          file: "ads/ads.service.ts",
          line: 0,
          token: "unused exception @InjectModel(Point.name)",
        },
      ],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a /* or // inside a string or a comment does not hide the code after it", () => {
  const root = fixture({
    "widget/a.service.ts": [
      "// GET /countries/*",
      "const ACCEPT = 'image/*';",
      "const URL = 'http://x'; const t = getModelToken(Widget.name);",
      "export class A {",
      "  constructor(@InjectModel(Widget.name) private readonly m: Model<Widget>) {}",
      "}",
      "/** a JSDoc that ends here */",
      "",
    ].join("\n"),
  });
  try {
    assert.deepEqual(
      findViolations({ srcRoot: root, modules: ["widget"] }).map(
        (f) => `${f.line}:${f.token}`,
      ),
      ["3:getModelToken(", "5:@InjectModel("],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a token inside a string or template literal is not a call", () => {
  const root = fixture({
    "widget/a.service.ts":
      "const help = 'use @InjectModel( only in adapters';\nconst t = `getModelToken(${x})`;\n",
  });
  try {
    assert.deepEqual(
      findViolations({ srcRoot: root, modules: ["widget"] }),
      [],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test(".tsx, .js, .mts and .cts files are scanned; .d.ts and adapters in any of them are not", () => {
  const root = fixture({
    "widget/a.tsx": SERVICE_WITH_MODEL,
    "widget/b.js": SERVICE_WITH_MODEL,
    "widget/c.mts": SERVICE_WITH_MODEL,
    "widget/d.cts": SERVICE_WITH_MODEL,
    "widget/e.d.ts": "export declare const x: typeof getModelToken;\n",
    "widget/f.mongo.adapter.js": SERVICE_WITH_MODEL,
    "widget/g.spec.tsx": SERVICE_WITH_MODEL,
  });
  try {
    assert.deepEqual(
      findViolations({ srcRoot: root, modules: ["widget"] })
        .map((f) => f.file)
        .sort(),
      ["widget/a.tsx", "widget/b.js", "widget/c.mts", "widget/d.cts"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("legal-documents is behind the layer (#6396 Part 7)", () => {
  assert.ok(MODULES_BEHIND_THE_LAYER.includes("legal-documents"));
});

test("the brand countries files are behind the layer and hold no named exception (#6464 Part 3)", () => {
  for (const file of [
    "brand/brand-countries.service.ts",
    "brand/brand-countries-backfill.ts",
  ]) {
    assert.ok(MODULES_BEHIND_THE_LAYER.includes(file), file);
  }
  assert.deepEqual(
    EXCEPTIONS.filter((e) => e.file.startsWith("brand/")),
    [],
  );
});

test("the brand category resolver is behind the layer and holds no named exception (#6464 Part 2)", () => {
  assert.ok(
    MODULES_BEHIND_THE_LAYER.includes("brand/brand-category-resolver.ts"),
  );
  assert.deepEqual(
    EXCEPTIONS.filter((e) => e.file === "brand/brand-category-resolver.ts"),
    [],
  );
});

test("legal-documents is behind the layer and holds no named exception (#6396 Part 8, #6402)", () => {
  assert.ok(MODULES_BEHIND_THE_LAYER.includes("legal-documents"));
  assert.deepEqual(
    EXCEPTIONS.filter((e) => e.file.startsWith("legal-documents/")),
    [],
  );
});

test("countries is behind the layer and holds no named exception (#6395)", () => {
  assert.ok(MODULES_BEHIND_THE_LAYER.includes("countries"));
  assert.deepEqual(
    EXCEPTIONS.filter((e) => e.file.startsWith("countries/")),
    [],
  );
});

test("a regular expression cannot hide a call (the legal-documents case)", () => {
  const root = fixture({
    "widget/a.service.ts": [
      "const FENCE = /^\\s*(?:```|~~~)/mu;",
      "const TRAIL = /\\/*$/;",
      "const QUOTE = /'/;",
      "const URL = /^https?:\\/\\//;",
      "export class A {",
      "  constructor(@InjectModel(Widget.name) private readonly m: Model<Widget>) {}",
      "}",
      "/** a JSDoc */",
      "",
    ].join("\n"),
  });
  try {
    assert.deepEqual(
      findViolations({ srcRoot: root, modules: ["widget"] }).map(
        (f) => `${f.line}:${f.token}`,
      ),
      ["6:@InjectModel("],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an alias, a namespace member, a bare call and a split decorator are calls", () => {
  const root = fixture({
    "widget/a.service.ts": [
      "import { InjectModel as IM, getModelToken as gmt } from '@nestjs/mongoose';",
      "import * as nm from '@nestjs/mongoose';",
      "export class A {",
      "  constructor(",
      "    @IM(Widget.name) private readonly a: Model<Widget>,",
      "    @nm.InjectConnection() private readonly c: Connection,",
      "    @InjectModel (",
      "      Other.name,",
      "    ) private readonly b: Model<Other>,",
      "  ) {}",
      "}",
      "const t = gmt(Widget.name);",
      "const d = InjectModel(Widget.name);",
      "",
    ].join("\n"),
  });
  try {
    assert.deepEqual(
      findViolations({ srcRoot: root, modules: ["widget"] }).map(
        (f) => `${f.line}:${f.token}`,
      ),
      [
        "5:@InjectModel(",
        "6:@InjectConnection(",
        "7:@InjectModel(",
        "12:getModelToken(",
        "13:InjectModel(",
      ],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("one exception excuses one call, not every copy of it", () => {
  const root = fixture({
    "ads/ads.service.ts":
      "const a = getModelToken(Point.name);\nconst b = getModelToken(Point.name);\n",
  });
  try {
    assert.deepEqual(
      findViolations({
        srcRoot: root,
        modules: ["ads"],
        exceptions: [
          {
            file: "ads/ads.service.ts",
            call: "getModelToken(Point.name)",
            ticket: "#6403",
            why: "test",
          },
        ],
      }).map((f) => `${f.line}:${f.token}`),
      ["2:getModelToken("],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("nested folders are scanned", () => {
  const root = fixture({ "widget/deep/er/x.service.ts": SERVICE_WITH_MODEL });
  try {
    assert.equal(
      findViolations({ srcRoot: root, modules: ["widget"] }).length,
      1,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("only the .mongo.adapter suffix and real test files are exempt", () => {
  const root = fixture({
    "widget/widget.adapter.ts": SERVICE_WITH_MODEL,
    "widget/latest-widget.service.ts": SERVICE_WITH_MODEL,
    "widget/mongo.helpers.ts": SERVICE_WITH_MODEL,
  });
  try {
    assert.deepEqual(
      findViolations({ srcRoot: root, modules: ["widget"] })
        .map((f) => f.file)
        .sort(),
      [
        "widget/latest-widget.service.ts",
        "widget/mongo.helpers.ts",
        "widget/widget.adapter.ts",
      ],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an exception for a call placed second excuses only that call, and not the same call in another file", () => {
  const root = fixture({
    "countries/countries.service.ts": [
      "export class CountriesService {",
      "  constructor(",
      "    @InjectModel(CountryEntry.name) private readonly entries: Model<CountryEntry>,",
      "    @InjectModel(AdminRegion.name) private readonly regions: Model<AdminRegion>,",
      "  ) {}",
      "}",
      "",
    ].join("\n"),
    "countries/other.service.ts": [
      "export class Other {",
      "  constructor(@InjectModel(AdminRegion.name) private readonly regions: Model<AdminRegion>) {}",
      "}",
      "",
    ].join("\n"),
  });
  try {
    assert.deepEqual(
      findViolations({
        srcRoot: root,
        modules: ["countries"],
        exceptions: [
          {
            file: "countries/countries.service.ts",
            call: "@InjectModel(AdminRegion.name)",
            ticket: "#6402",
            why: "test",
          },
        ],
      })
        .map((f) => `${f.file}:${f.line}:${f.token}`)
        .sort(),
      [
        "countries/countries.service.ts:3:@InjectModel(",
        "countries/other.service.ts:2:@InjectModel(",
      ],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an exception still matches after Prettier breaks the call and adds a trailing comma", () => {
  const root = fixture({
    "countries/countries.service.ts": [
      "export class CountriesService {",
      "  constructor(",
      "    @InjectModel(",
      "      AdminRegion.name,",
      "    )",
      "    private readonly regions: Model<AdminRegion>,",
      "  ) {}",
      "}",
      "",
    ].join("\n"),
  });
  try {
    assert.deepEqual(
      findViolations({
        srcRoot: root,
        modules: ["countries"],
        exceptions: [
          {
            file: "countries/countries.service.ts",
            call: "@InjectModel(AdminRegion.name)",
            ticket: "#6402",
            why: "test",
          },
        ],
      }),
      [],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("JSX text in a .tsx file is not a call; a call in its code is", () => {
  const root = fixture({
    "widget/help.tsx": [
      "export const Help = () => (",
      "  <p>Use @InjectModel(Widget.name) or getModelToken(x) only in adapters.</p>",
      ");",
      "const t = getModelToken(Widget.name);",
      "",
    ].join("\n"),
  });
  try {
    assert.deepEqual(
      findViolations({ srcRoot: root, modules: ["widget"] }).map(
        (f) => `${f.line}:${f.token}`,
      ),
      ["4:getModelToken("],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a file that does not parse is a finding, with the line of its first error", () => {
  const root = fixture({
    "widget/broken.service.ts": [
      "export class Broken {",
      "  constructor(@InjectModel(Widget.name) private readonly m: Model<Widget>) {}",
      "  method() { const = ; }",
      "}",
      "",
    ].join("\n"),
  });
  try {
    const found = findViolations({ srcRoot: root, modules: ["widget"] });
    assert.deepEqual(
      found.map((f) => `${f.line}:${f.token}`),
      ["3:syntax error", "2:@InjectModel("],
    );
    const run = spawnSync(
      process.execPath,
      [script, "--root", root, "--module", "widget"],
      { encoding: "utf8" },
    );
    assert.equal(run.status, 1);
    assert.deepEqual(run.stderr.trim().split("\n"), [
      "lint-model-injection: widget/broken.service.ts:3 does not parse (Variable declaration expected.), so a call could hide in it",
      "lint-model-injection: widget/broken.service.ts:2 uses @InjectModel( outside a .mongo.adapter.ts file",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a const alias, an indirect call and a bare reference are findings; a barrel that keeps the name is caught by its import", () => {
  const root = fixture({
    "widget/a.service.ts": [
      "import * as nm from '@nestjs/mongoose';",
      "import { InjectModel, getModelToken } from '../shared/mongo-barrel';",
      "const IM = InjectModel;",
      "const token = nm.getModelToken;",
      "export class A {",
      "  constructor(@IM(Widget.name) private readonly a: Model<Widget>) {}",
      "}",
      "const t1 = (0, getModelToken)(Widget.name);",
      "const t2 = (token)(Widget.name);",
      "const t3 = getModelToken.call(undefined, Widget.name);",
      "const t4 = IM.apply(undefined, [Widget.name]);",
      "const notACall = getModelToken;",
      "",
    ].join("\n"),
  });
  try {
    assert.deepEqual(
      findViolations({ srcRoot: root, modules: ["widget"] }).map(
        (f) => `${f.line}:${f.token}`,
      ),
      // #6395 Part 4 review 2: an alias is refused where it takes the name
      // (lines 3, 4 and 12), so its own calls (6, 9, 11) are not findings.
      [
        "3:InjectModel",
        "4:getModelToken",
        "8:getModelToken(",
        "10:getModelToken(",
        "12:getModelToken",
      ],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an exception names an indirect call by its arguments, without the this-argument", () => {
  const root = fixture({
    "ads/ads.service.ts":
      "const t = getModelToken.call(undefined, Point.name);\n",
  });
  try {
    assert.deepEqual(
      findViolations({
        srcRoot: root,
        modules: ["ads"],
        exceptions: [
          {
            file: "ads/ads.service.ts",
            call: "getModelToken.call(Point.name)",
            ticket: "#6403",
            why: "test",
          },
        ],
      }),
      [],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// #6395 Part 4 reviews 1 and 2: outside an adapter, any reference to one of
// the refused names other than its own import specifier is a finding, reported
// where the name is taken. Each row is checked for every refused name and holds
// exactly one reference; its finding is `line:token`, where the token ends in
// `(` when the reference is called.
const REFUSED = [
  "InjectModel",
  "InjectConnection",
  "getModelToken",
  "getConnectionToken",
  "mongoSessionOf",
  // #6557 Q2: the duplicate-key helpers are for adapters only, as the session is.
  "isMongoDuplicateKey",
  "duplicateIn",
  // #6557 Q2 review L2: the three older helpers of that name read 11000 for
  // a service, and never match a DuplicateKeyError, which has no code.
  "isDuplicateKeyError",
];
const imported = (n) => `import { ${n} } from 'x';`;
const REFERENCE_SPELLINGS = [
  // Review 1: aliases. Each is now refused where it takes the name.
  [
    "a destructuring rename of a namespace",
    (n) => [
      `import * as da from 'x';`,
      `const { ${n}: alias } = da;`,
      "alias(arg);",
    ],
    (n) => `2:${n}`,
  ],
  [
    "a destructuring rename of require(...)",
    (n) => [`const { ${n}: alias } = require('x');`, "alias(arg);"],
    (n) => `1:${n}`,
  ],
  [
    "a destructuring rename with a quoted key",
    (n) => [
      `import * as da from 'x';`,
      `const { '${n}': alias } = da;`,
      "alias(arg);",
    ],
    (n) => `2:${n}`,
  ],
  [
    "a destructuring rename with a computed key",
    (n) => [
      `import * as da from 'x';`,
      `const { ['${n}']: alias } = da;`,
      "alias(arg);",
    ],
    (n) => `2:${n}`,
  ],
  [
    "a string-literal element access",
    (n) => [`import * as da from 'x';`, `da['${n}'](arg);`],
    (n) => `2:${n}(`,
  ],
  [
    "a template-literal element access",
    (n) => [`import * as da from 'x';`, `da[\`${n}\`](arg);`],
    (n) => `2:${n}(`,
  ],
  [
    "a .bind(...) called at once",
    (n) => [imported(n), `${n}.bind(null)(arg);`],
    (n) => `2:${n}(`,
  ],
  [
    "a .bind(...) kept in a const",
    (n) => [imported(n), `const bound = ${n}.bind(null);`, "bound(arg);"],
    (n) => `2:${n}`,
  ],
  [
    "a plain assignment",
    (n) => [imported(n), "let alias;", `alias = ${n};`, "alias(arg);"],
    (n) => `3:${n}`,
  ],
  [
    "an assignment written after the call that uses it",
    (n) => [
      imported(n),
      "let alias;",
      "export const go = () => alias(arg);",
      `alias = ${n};`,
    ],
    (n) => `4:${n}`,
  ],
  [
    "an object property",
    (n) => [imported(n), `const o = { f: ${n} };`, "o.f(arg);"],
    (n) => `2:${n}`,
  ],
  [
    "an object property read by element access",
    (n) => [imported(n), `const o = { f: ${n} };`, "o['f'](arg);"],
    (n) => `2:${n}`,
  ],
  [
    "a property assigned on this",
    (n) => [
      imported(n),
      "export class A {",
      `  constructor() { this.f = ${n}; }`,
      "  go() { return this.f(arg); }",
      "}",
    ],
    (n) => `3:${n}`,
  ],
  // Review 2: a cast, `!` or `satisfies`, and every other kind of reference.
  [
    "an as-cast called at once",
    (n) => [imported(n), `(${n} as any)(arg);`],
    (n) => `2:${n}(`,
  ],
  [
    "a non-null assertion called",
    (n) => [imported(n), `${n}!(arg);`],
    (n) => `2:${n}(`,
  ],
  [
    "an angle-bracket cast called",
    (n) => [imported(n), `(<any>${n})(arg);`],
    (n) => `2:${n}(`,
  ],
  [
    "a satisfies called",
    (n) => [imported(n), `(${n} satisfies unknown)(arg);`],
    (n) => `2:${n}(`,
  ],
  [
    "a cast of a namespace member called",
    (n) => [`import * as da from 'x';`, `(da.${n} as any)(arg);`],
    (n) => `2:${n}(`,
  ],
  [
    "a cast kept in a const",
    (n) => [imported(n), `const ms = ${n} as F;`, "ms(arg);"],
    (n) => `2:${n}`,
  ],
  [
    "a satisfies kept in a const",
    (n) => [imported(n), `const ms = ${n} satisfies F;`, "ms(arg);"],
    (n) => `2:${n}`,
  ],
  [
    "a cast assigned on this",
    (n) => [
      imported(n),
      "export class A {",
      `  constructor() { this.f = ${n} as any; }`,
      "  go() { return this.f(arg); }",
      "}",
    ],
    (n) => `3:${n}`,
  ],
  [
    "a bare reference",
    (n) => [imported(n), `export const keep = ${n};`],
    (n) => `2:${n}`,
  ],
  [
    "a default value",
    (n) => [imported(n), `export function go(fn = ${n}) { return fn(arg); }`],
    (n) => `2:${n}`,
  ],
  [
    "an array element",
    (n) => [imported(n), `export const list = [${n}];`],
    (n) => `2:${n}`,
  ],
  [
    "a getter",
    (n) => [imported(n), "export class A {", `  get f() { return ${n}; }`, "}"],
    (n) => `3:${n}`,
  ],
  [
    "new",
    (n) => [imported(n), `export const made = new ${n}();`],
    (n) => `2:${n}`,
  ],
  [
    "an import-equals of a namespace member",
    (n) => [`import * as da from 'x';`, `import ms = da.${n};`, "ms(arg);"],
    (n) => `2:${n}`,
  ],
  [
    "a shorthand property",
    (n) => [imported(n), `export const o = { ${n} };`],
    (n) => `2:${n}`,
  ],
  ["an export", (n) => [imported(n), `export { ${n} };`], (n) => `2:${n}`],
  [
    "a typeof in a type",
    (n) => [imported(n), `export type T = typeof ${n};`],
    (n) => `2:${n}`,
  ],
  [
    "an element access by a const string",
    (n) => [`import * as da from 'x';`, `const K = '${n}';`, "da[K](arg);"],
    (n) => `2:${n}`,
  ],
];

for (const [spelling, lines, expected] of REFERENCE_SPELLINGS) {
  test(`${spelling} is a finding, for each refused name`, () => {
    for (const name of REFUSED) {
      const root = fixture({
        "widget/a.service.ts": `${lines(name).join("\n")}\n`,
        // The same property name with nothing refused behind it, in another file.
        "widget/b.service.ts":
          "const o = { f: () => 1 };\no.f(arg);\no['f'](arg);\n",
      });
      try {
        assert.deepEqual(
          findViolations({ srcRoot: root, modules: ["widget"] }).map(
            (f) => `${f.file}:${f.line}:${f.token}`,
          ),
          [`widget/a.service.ts:${expected(name)}`],
          `${spelling}, ${name}`,
        );
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });
}

// Review 2, Low 3: a key inside [...] is read only from a string or a
// variable holding one, never from the variable's own name.
test("an element access by a variable that is not a string, and a method that shares a stored key, are not findings", () => {
  const root = fixture({
    "widget/a.service.ts": [
      "import { mongoSessionOf } from 'x';",
      "const o = { f: mongoSessionOf, get: mongoSessionOf };",
      "const f = pick();",
      "handlers[f](tx);",
      "const cache = new Map();",
      "cache.get('a');",
      "",
    ].join("\n"),
  });
  try {
    assert.deepEqual(
      findViolations({ srcRoot: root, modules: ["widget"] }).map(
        (f) => `${f.line}:${f.token}`,
      ),
      ["2:mongoSessionOf", "2:mongoSessionOf"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an exception names a reference by its text, and excuses only that reference", () => {
  const root = fixture({
    "widget/a.service.ts": [
      "import { mongoSessionOf } from 'x';",
      "const a = mongoSessionOf as F;",
      "const b = mongoSessionOf;",
      "",
    ].join("\n"),
  });
  try {
    assert.deepEqual(
      findViolations({
        srcRoot: root,
        modules: ["widget"],
        exceptions: [
          {
            file: "widget/a.service.ts",
            call: "mongoSessionOfasF",
            ticket: "#6402",
            why: "test",
          },
        ],
      }).map((f) => `${f.line}:${f.token}`),
      ["3:mongoSessionOf"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a refused name used as a property key is not a finding; as an exact string it is", () => {
  const root = fixture({
    "widget/a.service.ts": [
      "const config = { InjectModel: 'text', mongoSessionOf: 1 };",
      "const { other: renamed } = config;",
      "renamed();",
      "config['notRefused']();",
      "const label = 'mongoSessionOf';",
      "const unrelated = (() => 1).bind(null);",
      "unrelated();",
      "",
    ].join("\n"),
  });
  try {
    // #6395 Part 4 review 3: `const label = 'mongoSessionOf'` (line 5).
    assert.deepEqual(
      findViolations({ srcRoot: root, modules: ["widget"] }).map(
        (f) => `${f.line}:${f.token}`,
      ),
      ["5:mongoSessionOf"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a name assigned two of the names is refused at each assignment", () => {
  const root = fixture({
    "widget/a.service.ts": [
      "import { InjectModel, getModelToken } from 'x';",
      "let x;",
      "x = InjectModel;",
      "x = getModelToken;",
      "const o = { f: getModelToken };",
      "o.f = InjectModel;",
      "x(a);",
      "o.f(a);",
      "",
    ].join("\n"),
  });
  try {
    assert.deepEqual(
      findViolations({ srcRoot: root, modules: ["widget"] }).map(
        (f) => `${f.line}:${f.token}`,
      ),
      ["3:InjectModel", "4:getModelToken", "5:getModelToken", "6:InjectModel"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a member, a qualified name or a destructuring key that only shares a local alias’s name is not a reference", () => {
  const root = fixture({
    "widget/a.service.ts": [
      "import { InjectModel as IM } from 'x';",
      "import * as cfg from 'y';",
      "const { IM: picked } = cfg;",
      "export type T = typeof cfg.IM;",
      "export const v = cfg.IM;",
      "",
    ].join("\n"),
  });
  try {
    assert.deepEqual(
      findViolations({ srcRoot: root, modules: ["widget"] }),
      [],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// #6395 Part 4 review 2, second round: destructuring assignments, keys behind
// brackets or casts, and keys held by variables. Each row is checked for all
// refused names and holds exactly one reference.
const NS = "import * as da from 'x';";
const MORE_REFERENCE_SPELLINGS = [
  // Medium: an object literal that is an assignment target reads its keys.
  [
    "a destructuring assignment",
    (n) => [NS, "let f;", `({ ${n}: f } = da);`, "f(arg);"],
    (n) => `3:${n}`,
  ],
  [
    "a destructuring assignment with a quoted key",
    (n) => [NS, "let f;", `({ '${n}': f } = da);`, "f(arg);"],
    (n) => `3:${n}`,
  ],
  [
    "a destructuring assignment with a computed key",
    (n) => [NS, "let f;", `({ ['${n}']: f } = da);`, "f(arg);"],
    (n) => `3:${n}`,
  ],
  [
    "a destructuring assignment in a for-of head",
    (n) => [NS, "let f;", `for ({ ${n}: f } of [da]) f(arg);`],
    (n) => `3:${n}`,
  ],
  [
    "a destructuring assignment in a for-in head",
    (n) => [NS, "let f;", `for ({ ${n}: f } in da) f(arg);`],
    (n) => `3:${n}`,
  ],
  [
    "a nested destructuring assignment",
    (n) => [NS, "let f;", `({ inner: { ${n}: f } } = holder);`, "f(arg);"],
    (n) => `3:${n}`,
  ],
  [
    "a destructuring assignment inside an array target",
    (n) => [NS, "let f;", `[{ ${n}: f }] = [da];`, "f(arg);"],
    (n) => `3:${n}`,
  ],
  [
    "a destructuring assignment with a default",
    (n) => [NS, "let f;", `({ ${n}: f = fallback } = da);`, "f(arg);"],
    (n) => `3:${n}`,
  ],
  // Low 1: brackets and casts around a key literal.
  [
    "a key cast as const",
    (n) => [NS, `da['${n}' as const](arg);`],
    (n) => `2:${n}(`,
  ],
  ["a key in brackets", (n) => [NS, `da[('${n}')](arg);`], (n) => `2:${n}(`],
  [
    "a key cast as keyof",
    (n) => [NS, `da['${n}' as keyof typeof da](arg);`],
    (n) => `2:${n}(`,
  ],
  [
    "a key under an angle-bracket cast",
    (n) => [NS, `da[<const>'${n}'](arg);`],
    (n) => `2:${n}(`,
  ],
  [
    "a key with satisfies",
    (n) => [NS, `da['${n}' satisfies string](arg);`],
    (n) => `2:${n}(`,
  ],
  [
    "a computed destructuring key cast as const",
    (n) => [NS, `const { ['${n}' as const]: f } = da;`, "f(arg);"],
    (n) => `2:${n}`,
  ],
  // Lows 2 and 3: a key held by a variable.
  [
    "an element access by a let string",
    (n) => [NS, `let K = '${n}';`, "da[K](arg);"],
    (n) => `2:${n}`,
  ],
  [
    "an element access by a var string",
    (n) => [NS, `var K = '${n}';`, "da[K](arg);"],
    (n) => `2:${n}`,
  ],
  [
    "an element access by a const string cast as const",
    (n) => [NS, `const K = '${n}' as const;`, "da[K](arg);"],
    (n) => `2:${n}`,
  ],
  [
    "an element access by a const that copies another",
    (n) => [NS, `const K = '${n}';`, "const J = K;", "da[J](arg);"],
    (n) => `2:${n}`,
  ],
  [
    "an element access by a const that another function declares again",
    (n) => [
      NS,
      `function a() { const K = '${n}'; return da[K](arg); }`,
      "function b() { const K = 'other'; return K; }",
    ],
    (n) => `2:${n}`,
  ],
  [
    "an element access by a variable assigned the string later",
    (n) => [NS, "let K;", `K = '${n}';`, "da[K](arg);"],
    (n) => `3:${n}`,
  ],
  [
    "an element access by a string enum member",
    (n) => [NS, `enum E { K = '${n}' }`, "da[E.K](arg);"],
    (n) => `2:${n}`,
  ],
];

for (const [spelling, lines, expected] of MORE_REFERENCE_SPELLINGS) {
  test(`${spelling} is a finding, for each refused name`, () => {
    for (const name of REFUSED) {
      const root = fixture({
        "widget/a.service.ts": `${lines(name).join("\n")}\n`,
      });
      try {
        assert.deepEqual(
          findViolations({ srcRoot: root, modules: ["widget"] }).map(
            (f) => `${f.file}:${f.line}:${f.token}`,
          ),
          [`widget/a.service.ts:${expected(name)}`],
          `${spelling}, ${name}`,
        );
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });
}

test("an object literal that is assigned or iterated over, not assigned to, declares its keys", () => {
  const root = fixture({
    "widget/a.service.ts": [
      "let o;",
      "o = { InjectModel: 1, mongoSessionOf: 2 };",
      "o = { 'getModelToken': 3, ['getConnectionToken']: 4 };",
      "for (const k of [{ InjectConnection: 5 }]) use(k);",
      "for (const k in { mongoSessionOf: 6 }) use(k);",
      "const pair = [{ getModelToken: 7 }];",
      "call({ InjectModel: 8 });",
      "",
    ].join("\n"),
  });
  try {
    assert.deepEqual(
      findViolations({ srcRoot: root, modules: ["widget"] }),
      [],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// #6395 Part 4 review 3: a string or template literal that is exactly one of
// the refused names is a finding wherever a value can be, so no holder, default,
// loop or initializer form can carry a key past the scan. Each row is checked
// for every refused name and holds exactly one such literal.
const STRING_SPELLINGS = [
  [
    "a string passed to Reflect.get",
    (n) => [NS, `Reflect.get(da, '${n}')(arg);`],
    (n) => `2:${n}`,
  ],
  [
    "a parameter default",
    (n) => [NS, `function g(K = '${n}') { return da[K](arg); }`],
    (n) => `2:${n}`,
  ],
  [
    "a destructuring declaration default",
    (n) => [NS, `const { K = '${n}' } = holder;`, "da[K](arg);"],
    (n) => `2:${n}`,
  ],
  [
    "an array destructuring declaration",
    (n) => [NS, `const [K] = ['${n}'];`, "da[K](arg);"],
    (n) => `2:${n}`,
  ],
  [
    "an array destructuring assignment",
    (n) => [NS, "let K;", `[K] = ['${n}'];`, "da[K](arg);"],
    (n) => `3:${n}`,
  ],
  [
    "a ??= assignment",
    (n) => [NS, "let K;", `K ??= '${n}';`, "da[K](arg);"],
    (n) => `3:${n}`,
  ],
  [
    "a ||= assignment",
    (n) => [NS, "let K = '';", `K ||= '${n}';`, "da[K](arg);"],
    (n) => `3:${n}`,
  ],
  [
    "a ternary initializer",
    (n) => [NS, `const K = flag ? '${n}' : 'x';`, "da[K](arg);"],
    (n) => `2:${n}`,
  ],
  [
    "a logical-or initializer",
    (n) => [NS, `const K = env.KEY || '${n}';`, "da[K](arg);"],
    (n) => `2:${n}`,
  ],
  [
    "a comma initializer",
    (n) => [NS, `const K = (0, '${n}');`, "da[K](arg);"],
    (n) => `2:${n}`,
  ],
  [
    "a for-of over a literal list",
    (n) => [NS, `for (const K of ['${n}']) da[K](arg);`],
    (n) => `2:${n}`,
  ],
  [
    "an enum member read by element access",
    (n) => [NS, `enum E { K = '${n}' }`, "da[E['K']](arg);"],
    (n) => `2:${n}`,
  ],
  [
    "an enum member that copies a sibling",
    (n) => [NS, `enum E { A = '${n}', B = A }`, "da[E.B](arg);"],
    (n) => `2:${n}`,
  ],
  [
    "an enum in a namespace",
    (n) => [
      NS,
      `namespace S { export enum E { K = '${n}' } }`,
      "da[S.E.K](arg);",
    ],
    (n) => `2:${n}`,
  ],
  [
    "an object holding the key",
    (n) => [NS, `const keys = { k: '${n}' } as const;`, "da[keys.k](arg);"],
    (n) => `2:${n}`,
  ],
  [
    "a static class field",
    (n) => [NS, `class C { static K = '${n}'; }`, "da[C.K](arg);"],
    (n) => `2:${n}`,
  ],
  [
    "an instance field read on this",
    (n) => [NS, `class S { key = '${n}'; go() { return da[this.key](arg); } }`],
    (n) => `2:${n}`,
  ],
  [
    "a namespace const",
    (n) => [NS, `namespace S { export const K = '${n}'; }`, "da[S.K](arg);"],
    (n) => `2:${n}`,
  ],
  [
    "a function that returns the key",
    (n) => [NS, `const key = () => '${n}';`, "da[key()](arg);"],
    (n) => `2:${n}`,
  ],
  [
    "a template literal without substitutions",
    (n) => [NS, `const K = \`${n}\`;`, "da[K](arg);"],
    (n) => `2:${n}`,
  ],
  [
    "a long chain of copies (the scan does not follow them, so it cannot overflow)",
    (n) => [
      NS,
      `const K0 = '${n}';`,
      ...Array.from({ length: 2000 }, (_, i) => `const K${i + 1} = K${i};`),
      "da[K2000](arg);",
    ],
    (n) => `2:${n}`,
  ],
];

for (const [spelling, lines, expected] of STRING_SPELLINGS) {
  test(`${spelling} is a finding, for each refused name`, () => {
    for (const name of REFUSED) {
      const root = fixture({
        "widget/a.service.ts": `${lines(name).join("\n")}\n`,
      });
      try {
        assert.deepEqual(
          findViolations({ srcRoot: root, modules: ["widget"] }).map(
            (f) => `${f.file}:${f.line}:${f.token}`,
          ),
          [`widget/a.service.ts:${expected(name)}`],
          `${spelling}, ${name}`,
        );
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    }
  });
}

test("a quoted key that declares something, a module path, a literal type, a longer string and a template with a substitution are not findings", () => {
  const root = fixture({
    "widget/a.service.ts": [
      "import thing from 'InjectModel';",
      "const o = { 'mongoSessionOf': 1, ['getModelToken']: 2 };",
      // Review 3, P9: the exemption holds through a cast in a computed key.
      "const p = { ['mongoSessionOf' as const]: 1 };",
      "export class A { 'InjectModel' = 1; 'getConnectionToken'() { return thing; } }",
      "export interface I { 'InjectConnection': number }",
      "export enum E { 'mongoSessionOf' = 1 }",
      "const longer = 'mongoSessionOfLabel';",
      "export type T = `${'mongoSessionOf'}` | Pick<A, 'getModelToken'>;",
      "let typed: 'InjectModel' | undefined;",
      "const built = `getModelToken ${o}`;",
      "",
    ].join("\n"),
  });
  try {
    assert.deepEqual(
      findViolations({ srcRoot: root, modules: ["widget"] }),
      [],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a string key read in an element access is one finding, reported as the call", () => {
  const root = fixture({
    "widget/a.service.ts": [
      NS,
      "da['mongoSessionOf' as const](tx);",
      "const { ['getModelToken']: g } = da;",
      "",
    ].join("\n"),
  });
  try {
    assert.deepEqual(
      findViolations({ srcRoot: root, modules: ["widget"] }).map(
        (f) => `${f.line}:${f.token}`,
      ),
      ["2:mongoSessionOf(", "3:getModelToken"],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// #6557 Q2: only adapters read MongoDB's duplicate-key codes. Outside a
// `.mongo.adapter.ts` file of a listed module, a numeric literal 11000 or
// 11001 is a finding: a service catches `DuplicateKeyError` inside a run, or
// reads a port's named result (`'duplicate'`) outside one.
test("a numeric literal 11000 or 11001 outside an adapter in a listed module is a finding, in any spelling", () => {
  const root = fixture({
    "widget/widget.service.ts": [
      "export function isDup(e) {",
      "  return e?.code === 11000;",
      "}",
      "const legacy = 11001;",
      "const separated = 11_000;",
      "const hex = 0x2af8;",
      "type DupError = { code: 11000 };",
      "const message = 'E11000 duplicate key';",
      "const asText = '11000';",
      "const other = 11002;",
      "const big = 11000n;",
      "// a comment that names 11000",
      "",
    ].join("\n"),
    "widget/widget.mongo.adapter.ts":
      "export const isDup = (e) => e?.code === 11000 || e?.code === 11001;\n",
    "widget/widget.service.spec.ts":
      "expect(error).toEqual({ code: 11000 });\n",
  });
  try {
    assert.deepEqual(findViolations({ srcRoot: root, modules: ["widget"] }), [
      { file: "widget/widget.service.ts", line: 2, token: "11000" },
      { file: "widget/widget.service.ts", line: 4, token: "11001" },
      { file: "widget/widget.service.ts", line: 5, token: "11000" },
      { file: "widget/widget.service.ts", line: 6, token: "11000" },
      { file: "widget/widget.service.ts", line: 7, token: "11000" },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a duplicate-key code in a module that is not listed is not a finding", () => {
  const root = fixture({
    "other/other.service.ts":
      "export const isDup = (e) => e?.code === 11000;\n",
  });
  try {
    assert.deepEqual(findViolations({ srcRoot: root, modules: [] }), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("test support in a testing/ folder may use the codes, as a stand-in for MongoDB; the refused names are still refused there", () => {
  const root = fixture({
    "widget/testing/fake-widget-store.ts": [
      "export const duplicate = () => Object.assign(new Error('E11000'), { code: 11000 });",
      "export class Fake {",
      "  constructor(@InjectModel(Widget.name) private readonly model: Model<Widget>) {}",
      "}",
      "",
    ].join("\n"),
    "widget/testing/nested/fidelity.ts":
      "export const read = (e) => e?.code === 11000;\n",
    "widget/testing-helpers.ts":
      "export const read = (e) => e?.code === 11000;\n",
  });
  try {
    assert.deepEqual(
      findViolations({ srcRoot: root, modules: ["widget"] })
        .map((f) => `${f.file}:${f.line}:${f.token}`)
        .sort(),
      [
        "widget/testing-helpers.ts:1:11000",
        "widget/testing/fake-widget-store.ts:3:@InjectModel(",
      ],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a named exception excuses one duplicate-key code in its file, and an unused one is a finding", () => {
  const root = fixture({
    "ads/ad-double-reversal.ts": [
      "export function go(error, session) {",
      "  if (session || error.code !== 11000) throw error;",
      "  return error.code === 11000;",
      "}",
      "",
    ].join("\n"),
    // #6557 Q2 review I1: named to be scanned before the exception's own
    // file, so an exception that excused a code anywhere in its module
    // would take this file's code first.
    "ads/a-other.service.ts":
      "export const isDup = (e) => e?.code === 11000;\n",
  });
  const exception = {
    file: "ads/ad-double-reversal.ts",
    call: "11000",
    ticket: "#6403",
    why: "test",
  };
  const found = (exceptions) =>
    findViolations({ srcRoot: root, modules: ["ads"], exceptions })
      .map((f) => `${f.file}:${f.line}:${f.token}`)
      .sort();
  try {
    assert.deepEqual(found([exception]), [
      "ads/a-other.service.ts:1:11000",
      "ads/ad-double-reversal.ts:3:11000",
    ]);
    assert.deepEqual(
      found([
        exception,
        {
          file: "ads/a-other.service.ts",
          call: "11001",
          ticket: "#6403",
          why: "test",
        },
      ]),
      [
        "ads/a-other.service.ts:0:unused exception 11001",
        "ads/a-other.service.ts:1:11000",
        "ads/ad-double-reversal.ts:3:11000",
      ],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("an exception for a code excuses nothing in another file of its module, whatever the order of the scan", () => {
  const root = fixture({
    "ads/ad-double-reversal.ts": "export const go = (error) => error;\n",
    "ads/a-other.service.ts":
      "export const isDup = (e) => e?.code === 11000;\n",
    "ads/z-other.service.ts":
      "export const isDup = (e) => e?.code === 11000;\n",
  });
  try {
    assert.deepEqual(
      findViolations({
        srcRoot: root,
        modules: ["ads"],
        exceptions: [
          {
            file: "ads/ad-double-reversal.ts",
            call: "11000",
            ticket: "#6403",
            why: "test",
          },
        ],
      })
        .map((f) => `${f.file}:${f.line}:${f.token}`)
        .sort(),
      [
        "ads/a-other.service.ts:1:11000",
        "ads/ad-double-reversal.ts:0:unused exception 11000",
        "ads/z-other.service.ts:1:11000",
      ],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the files of a module are scanned in name order, so the first match of an exception is the same on every file system", () => {
  const root = fixture({
    "widget/z.service.ts": "export const a = (e) => e?.code === 11000;\n",
    "widget/b.service.ts": "export const a = (e) => e?.code === 11000;\n",
    "widget/a/x.service.ts": "export const a = (e) => e?.code === 11000;\n",
    "widget/a.service.ts": "export const a = (e) => e?.code === 11000;\n",
  });
  try {
    assert.deepEqual(
      findViolations({ srcRoot: root, modules: ["widget"] }).map((f) => f.file),
      [
        "widget/a.service.ts",
        "widget/a/x.service.ts",
        "widget/b.service.ts",
        "widget/z.service.ts",
      ],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// #6557 Q2 review L2: three services export an `isDuplicateKeyError(err)`
// that reads 11000 (ops-alert, user/unique-contact-fields,
// involve/involve-tracking-liveness-errors). Imported into a listed module,
// it would carry the code past the literal rule, and around `run` it never
// matches a DuplicateKeyError, so a "duplicate" answer would become a 500.
test("an imported isDuplicateKeyError is refused outside an adapter; an adapter may use it", () => {
  const root = fixture({
    "widget/widget.service.ts": [
      "import { isDuplicateKeyError } from 'src/user/unique-contact-fields';",
      "export async function go(port) {",
      "  try {",
      "    return await port.run(() => undefined);",
      "  } catch (error) {",
      "    if (isDuplicateKeyError(error)) return 'duplicate';",
      "    throw error;",
      "  }",
      "}",
      "",
    ].join("\n"),
    "widget/widget.mongo.adapter.ts": [
      "import { isDuplicateKeyError } from 'src/user/unique-contact-fields';",
      "export const answer = (e) => (isDuplicateKeyError(e) ? 'duplicate' : 'other');",
      "",
    ].join("\n"),
  });
  try {
    assert.deepEqual(findViolations({ srcRoot: root, modules: ["widget"] }), [
      {
        file: "widget/widget.service.ts",
        line: 6,
        token: "isDuplicateKeyError(",
      },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the command line names a duplicate-key code and the rule it breaks", () => {
  const root = fixture({
    "widget/widget.service.ts":
      "export const isDup = (e) => e?.code === 11000;\n",
  });
  try {
    const run = spawnSync(
      process.execPath,
      [script, "--root", root, "--module", "widget"],
      { encoding: "utf8" },
    );
    assert.equal(run.status, 1);
    assert.equal(
      run.stderr.trim(),
      "lint-model-injection: widget/widget.service.ts:1 uses the duplicate-key code 11000 outside a .mongo.adapter.ts file (an adapter reads it; a service catches DuplicateKeyError or reads a named result)",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("every duplicate-key exception names its ticket: the one support-inbox read that a later part of #6468 still owns and the two reads of the kept resolver script store that #6423 ports", () => {
  const codes = EXCEPTIONS.filter((e) => /^\d+$/.test(e.call));
  assert.deepEqual(
    codes.map((e) => `${e.file} ${e.call} ${e.ticket}`),
    [
      "support-inbox/support-inbox.service.ts 11000 #6468",
      "tasks/legacy-reward-manifest-resolution.mongo.ts 11000 #6423",
      "tasks/legacy-reward-manifest-resolution.mongo.ts 11000 #6423",
    ],
  );
});

// #6557 Q1A: outside an adapter in a listed module, `.save(` is refused.
test("a .save( call outside an adapter in a listed module is refused; adapter, test, unlisted module, bare save(), and string literal are allowed", () => {
  const root = fixture({
    "widget/widget.service.ts": [
      "export class WidgetService {",
      "  async update(doc, tx) {",
      "    const label = 'save';",
      "    const cfg = { save: true };",
      "    function save() { return label || cfg; }",
      "    save();",
      "    await doc.save();",
      "    await this.doc.save({ session: tx });",
      "    await doc.save?.();",
      "    await (doc.save as any)();",
      "  }",
      "}",
      "",
    ].join("\n"),
    "widget/widget.mongo.adapter.ts":
      "export const saveDoc = (doc) => doc.save();\n",
    "widget/widget.service.spec.ts":
      "export const saveDoc = (doc) => doc.save();\n",
    "other/other.service.ts": "export const saveDoc = (doc) => doc.save();\n",
  });
  try {
    assert.deepEqual(findViolations({ srcRoot: root, modules: ["widget"] }), [
      { file: "widget/widget.service.ts", line: 7, token: ".save(" },
      { file: "widget/widget.service.ts", line: 8, token: ".save(" },
      { file: "widget/widget.service.ts", line: 9, token: ".save(" },
      { file: "widget/widget.service.ts", line: 10, token: ".save(" },
    ]);
    assert.deepEqual(
      findViolations({
        srcRoot: root,
        modules: ["widget"],
        exceptions: [
          {
            file: "widget/widget.service.ts",
            call: "doc.save()",
            ticket: "#6403",
            why: "test",
          },
          {
            file: "widget/widget.service.ts",
            call: "this.doc.save({session:tx})",
            ticket: "#6403",
            why: "test",
          },
          {
            file: "widget/widget.service.ts",
            call: "doc.save()",
            ticket: "#6403",
            why: "test",
          },
          {
            file: "widget/widget.service.ts",
            call: "(doc.saveasany)()",
            ticket: "#6403",
            why: "test",
          },
        ],
      }),
      [],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the command line names a .save( call outside a .mongo.adapter.ts file", () => {
  const root = fixture({
    "widget/widget.service.ts": "export const go = (doc) => doc.save();\n",
  });
  try {
    const run = spawnSync(
      process.execPath,
      [script, "--root", root, "--module", "widget"],
      { encoding: "utf8" },
    );
    assert.equal(run.status, 1);
    assert.equal(
      run.stderr.trim(),
      "lint-model-injection: widget/widget.service.ts:1 uses .save( outside a .mongo.adapter.ts file",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a doc['save']() element-access call outside an adapter is refused; adapters and tests stay allowed", () => {
  const root = fixture({
    "widget/widget.service.ts": [
      "export async function go(doc) {",
      "  await doc['save']();",
      "  await doc[`save`]();",
      "  await doc?.['save']();",
      "}",
      "",
    ].join("\n"),
    "widget/widget.mongo.adapter.ts":
      "export const saveDoc = (doc) => doc['save']();\n",
    "widget/widget.service.spec.ts":
      "export const saveDoc = (doc) => doc['save']();\n",
  });
  try {
    assert.deepEqual(findViolations({ srcRoot: root, modules: ["widget"] }), [
      { file: "widget/widget.service.ts", line: 2, token: ".save(" },
      { file: "widget/widget.service.ts", line: 3, token: ".save(" },
      { file: "widget/widget.service.ts", line: 4, token: ".save(" },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a doc[k]() call with 'save' held in a const outside an adapter is refused; non-const, shadowed, or bare 'save' stays allowed", () => {
  const root = fixture({
    "widget/widget.service.ts": [
      "const SAVE_KEY = 'save';",
      "const label = 'save';",
      "export async function go(doc) {",
      "  const localKey = 'save' as const;",
      "  let nonConst = 'save';",
      "  await doc[SAVE_KEY]();",
      "  await doc[localKey]();",
      "  await doc[nonConst]();",
      "  return label;",
      "}",
      "export async function shadowed(doc) {",
      "  const SAVE_KEY = 'other';",
      "  await doc[SAVE_KEY]();",
      "}",
      "",
    ].join("\n"),
    "widget/widget.mongo.adapter.ts":
      "const K = 'save'; export const saveDoc = (doc) => doc[K]();\n",
    "widget/widget.service.spec.ts":
      "const K = 'save'; export const saveDoc = (doc) => doc[K]();\n",
  });
  try {
    assert.deepEqual(findViolations({ srcRoot: root, modules: ["widget"] }), [
      { file: "widget/widget.service.ts", line: 6, token: ".save(" },
      { file: "widget/widget.service.ts", line: 7, token: ".save(" },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a doc.save.call( call outside an adapter is refused, and an exception drops the this-argument", () => {
  const root = fixture({
    "widget/widget.service.ts": [
      "export async function go(doc, tx) {",
      "  await doc.save.call(doc, { session: tx });",
      "}",
      "",
    ].join("\n"),
    "widget/widget.mongo.adapter.ts":
      "export const saveDoc = (doc) => doc.save.call(doc);\n",
    "widget/widget.service.spec.ts":
      "export const saveDoc = (doc) => doc.save.call(doc);\n",
  });
  try {
    assert.deepEqual(findViolations({ srcRoot: root, modules: ["widget"] }), [
      { file: "widget/widget.service.ts", line: 2, token: ".save(" },
    ]);
    assert.deepEqual(
      findViolations({
        srcRoot: root,
        modules: ["widget"],
        exceptions: [
          {
            file: "widget/widget.service.ts",
            call: "doc.save.call({session:tx})",
            ticket: "#6403",
            why: "test",
          },
        ],
      }),
      [],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a doc.save.apply( call outside an adapter is refused", () => {
  const root = fixture({
    "widget/widget.service.ts": [
      "export async function go(doc, tx) {",
      "  await doc.save.apply(doc, [{ session: tx }]);",
      "}",
      "",
    ].join("\n"),
    "widget/widget.mongo.adapter.ts":
      "export const saveDoc = (doc) => doc.save.apply(doc, []);\n",
    "widget/widget.service.spec.ts":
      "export const saveDoc = (doc) => doc.save.apply(doc, []);\n",
  });
  try {
    assert.deepEqual(findViolations({ srcRoot: root, modules: ["widget"] }), [
      { file: "widget/widget.service.ts", line: 2, token: ".save(" },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a doc.save.bind( call outside an adapter is refused, whether called at once or kept in a const", () => {
  const root = fixture({
    "widget/widget.service.ts": [
      "export async function go(doc) {",
      "  await doc.save.bind(doc)();",
      "  const bound = doc.save.bind(doc);",
      "  await bound();",
      "}",
      "",
    ].join("\n"),
    "widget/widget.mongo.adapter.ts":
      "export const saveDoc = (doc) => doc.save.bind(doc)();\n",
    "widget/widget.service.spec.ts":
      "export const saveDoc = (doc) => doc.save.bind(doc)();\n",
  });
  try {
    assert.deepEqual(findViolations({ srcRoot: root, modules: ["widget"] }), [
      { file: "widget/widget.service.ts", line: 2, token: ".save(" },
      { file: "widget/widget.service.ts", line: 3, token: ".save(" },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a destructured or catch binding that shadows a 'save' const is not reported, while the real doc[k]() call still is (#6583 F2)", () => {
  const root = fixture({
    "widget/widget.service.ts": [
      "const SAVE_KEY = 'save';",
      "const ARRAY_KEY = 'save';",
      "export async function shadowedObject(doc, obj) {",
      "  const { SAVE_KEY } = obj;",
      "  await doc[SAVE_KEY]();",
      "}",
      "export async function shadowedArray(doc, list) {",
      "  const [ARRAY_KEY] = list;",
      "  await doc[ARRAY_KEY]();",
      "}",
      "export async function shadowedParam(doc, { SAVE_KEY }) {",
      "  await doc[SAVE_KEY]();",
      "}",
      "export async function shadowedForOf(doc, items) {",
      "  for (const { SAVE_KEY } of items) await doc[SAVE_KEY]();",
      "}",
      "export async function shadowedCatch(doc, work) {",
      "  try {",
      "    await work();",
      "  } catch (SAVE_KEY) {",
      "    await doc[SAVE_KEY]();",
      "  }",
      "  try {",
      "    await work();",
      "  } catch ({ SAVE_KEY }) {",
      "    await doc[SAVE_KEY]();",
      "  }",
      "}",
      "export async function real(doc) {",
      "  await doc[SAVE_KEY]();",
      "  await doc[ARRAY_KEY]();",
      "}",
      "",
    ].join("\n"),
  });
  try {
    assert.deepEqual(findViolations({ srcRoot: root, modules: ["widget"] }), [
      { file: "widget/widget.service.ts", line: 30, token: ".save(" },
      { file: "widget/widget.service.ts", line: 31, token: ".save(" },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a doc[k as any]() call with 'save' held in a const is refused (#6583 F2, pins N19)", () => {
  const root = fixture({
    "widget/widget.service.ts": [
      "const k = 'save';",
      "export async function go(doc: any) {",
      "  await doc[k as any]();",
      "}",
      "",
    ].join("\n"),
  });
  try {
    assert.deepEqual(findViolations({ srcRoot: root, modules: ["widget"] }), [
      { file: "widget/widget.service.ts", line: 3, token: ".save(" },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a shadow hides a 'save' const only inside its own scope, and doc[k]() just outside it is still refused (#6557 R3)", () => {
  const root = fixture({
    "widget/widget.service.ts": [
      "const SAVE_KEY = 'save';",
      "const ARRAY_KEY = 'save';",
      "export async function blockDestructure(doc, obj, list, items) {",
      "  {",
      "    const { SAVE_KEY } = obj;",
      "    await doc[SAVE_KEY]();",
      "  }",
      "  await doc[SAVE_KEY]();",
      "  if (list) {",
      "    const [ARRAY_KEY] = list;",
      "    await doc[ARRAY_KEY]();",
      "  }",
      "  await doc[ARRAY_KEY]();",
      "  for (const { SAVE_KEY } of items) await doc[SAVE_KEY]();",
      "  await doc[SAVE_KEY]();",
      "}",
      "export async function nestedFunctionShadow(doc) {",
      "  async function inner(d, { SAVE_KEY }) {",
      "    await d[SAVE_KEY]();",
      "  }",
      "  await inner(doc, {});",
      "  await doc[SAVE_KEY]();",
      "}",
      "export async function catchIdentifierBoundary(doc, work) {",
      "  try {",
      "    await doc[SAVE_KEY]();",
      "    await work();",
      "  } catch (SAVE_KEY) {",
      "    await doc[SAVE_KEY]();",
      "  } finally {",
      "    await doc[SAVE_KEY]();",
      "  }",
      "  await doc[SAVE_KEY]();",
      "}",
      "export async function catchDestructureBoundary(doc, work) {",
      "  try {",
      "    await work();",
      "  } catch ({ SAVE_KEY }) {",
      "    await doc[SAVE_KEY]();",
      "  }",
      "  await doc[SAVE_KEY]();",
      "}",
      "export async function functionAndClassDeclBoundary(doc) {",
      "  {",
      "    function SAVE_KEY() {}",
      "    await doc[SAVE_KEY]();",
      "  }",
      "  await doc[SAVE_KEY]();",
      "  {",
      "    class SAVE_KEY {}",
      "    await doc[SAVE_KEY]();",
      "  }",
      "  await doc[SAVE_KEY]();",
      "}",
      "export async function siblingFunctionDecl(doc) {",
      "  function SAVE_KEY() {}",
      "  await doc[SAVE_KEY]();",
      "}",
      "export async function siblingClassDecl(doc) {",
      "  class ARRAY_KEY {}",
      "  await doc[ARRAY_KEY]();",
      "}",
      "export async function afterDeclarations(doc) {",
      "  await doc[SAVE_KEY]();",
      "  await doc[ARRAY_KEY]();",
      "}",
      "",
    ].join("\n"),
  });
  try {
    assert.deepEqual(findViolations({ srcRoot: root, modules: ["widget"] }), [
      { file: "widget/widget.service.ts", line: 8, token: ".save(" },
      { file: "widget/widget.service.ts", line: 13, token: ".save(" },
      { file: "widget/widget.service.ts", line: 15, token: ".save(" },
      { file: "widget/widget.service.ts", line: 22, token: ".save(" },
      { file: "widget/widget.service.ts", line: 26, token: ".save(" },
      { file: "widget/widget.service.ts", line: 31, token: ".save(" },
      { file: "widget/widget.service.ts", line: 33, token: ".save(" },
      { file: "widget/widget.service.ts", line: 41, token: ".save(" },
      { file: "widget/widget.service.ts", line: 48, token: ".save(" },
      { file: "widget/widget.service.ts", line: 53, token: ".save(" },
      { file: "widget/widget.service.ts", line: 64, token: ".save(" },
      { file: "widget/widget.service.ts", line: 65, token: ".save(" },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a var shadow inside a class static block does not hide a 'save' const outside it (#6557 R2)", () => {
  const root = fixture({
    "widget/widget.service.ts": [
      "const SAVE_KEY = 'save';",
      "const PLAIN_KEY = 'save';",
      "export class ModuleStatic {",
      "  static {",
      "    var { SAVE_KEY } = { SAVE_KEY: 'other' };",
      "    void docRef[SAVE_KEY]();",
      "  }",
      "  static {",
      "    var PLAIN_KEY = 'other';",
      "    void docRef[PLAIN_KEY]();",
      "  }",
      "}",
      "export async function afterModuleStatic(doc) {",
      "  await doc[SAVE_KEY]();",
      "  await doc[PLAIN_KEY]();",
      "}",
      "export async function fnWithOuterConst(doc, obj) {",
      "  class Inner {",
      "    static {",
      "      var { SAVE_KEY } = obj;",
      "      void doc[SAVE_KEY]();",
      "    }",
      "  }",
      "  await doc[SAVE_KEY]();",
      "}",
      "export async function fnWithLocalConst(doc, obj) {",
      "  const LOCAL_KEY = 'save';",
      "  class Inner {",
      "    static {",
      "      var { LOCAL_KEY } = obj;",
      "      void doc[LOCAL_KEY]();",
      "    }",
      "  }",
      "  await doc[LOCAL_KEY]();",
      "}",
      "",
    ].join("\n"),
  });
  try {
    assert.deepEqual(findViolations({ srcRoot: root, modules: ["widget"] }), [
      { file: "widget/widget.service.ts", line: 14, token: ".save(" },
      { file: "widget/widget.service.ts", line: 15, token: ".save(" },
      { file: "widget/widget.service.ts", line: 24, token: ".save(" },
      { file: "widget/widget.service.ts", line: 34, token: ".save(" },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("static block: a sibling static block and a method see the outer const", () => {
  const root = fixture({
    "widget/widget.service.ts": [
      "const k = 'save';",
      "export class ModuleStatic {",
      "  static {",
      "    var { k } = { k: 'other' };",
      "    void docRef[k]();",
      "  }",
      "  static {",
      "    void docRef[k]();",
      "  }",
      "  saved = docRef[k]();",
      "  run(doc) {",
      "    return doc[k]();",
      "  }",
      "}",
      "",
    ].join("\n"),
  });
  try {
    assert.deepEqual(findViolations({ srcRoot: root, modules: ["widget"] }), [
      { file: "widget/widget.service.ts", line: 8, token: ".save(" },
      { file: "widget/widget.service.ts", line: 10, token: ".save(" },
      { file: "widget/widget.service.ts", line: 12, token: ".save(" },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("catch pattern: try and finally", () => {
  const root = fixture({
    "widget/widget.service.ts": [
      "const k = 'save';",
      "export async function catchDestructureTryFinally(doc, work) {",
      "  try {",
      "    await doc[k]();",
      "    await work();",
      "  } catch ({ k }) {",
      "    await doc[k]();",
      "  } finally {",
      "    await doc[k]();",
      "  }",
      "  await doc[k]();",
      "}",
      "",
    ].join("\n"),
  });
  try {
    assert.deepEqual(findViolations({ srcRoot: root, modules: ["widget"] }), [
      { file: "widget/widget.service.ts", line: 4, token: ".save(" },
      { file: "widget/widget.service.ts", line: 9, token: ".save(" },
      { file: "widget/widget.service.ts", line: 11, token: ".save(" },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a service or module that uses a Postgres transaction helper is refused, and a postgres adapter may use it (#6408)", () => {
  const service = [
    "import { postgresClientOf, isPostgresUniqueViolation, postgresDuplicateIn } from 'src/data-access/postgres/transaction.postgres.adapter';",
    "export const read = (tx) => postgresClientOf(tx);",
    "export const unique = (error) => isPostgresUniqueViolation(error);",
    "export const duplicate = (tx, error) => postgresDuplicateIn(tx, error);",
    "",
  ].join("\n");
  const postgresAdapter = [
    "import { postgresClientOf, isPostgresUniqueViolation, postgresDuplicateIn } from 'src/data-access/postgres/transaction.postgres.adapter';",
    "export const read = (tx, error) => {",
    "  if (isPostgresUniqueViolation(error)) throw postgresDuplicateIn(tx, error);",
    "  return postgresClientOf(tx);",
    "};",
    "",
  ].join("\n");
  const mongoAdapter = [
    "import { postgresClientOf } from 'src/data-access/postgres/transaction.postgres.adapter';",
    "export const read = (tx) => postgresClientOf(tx);",
    "",
  ].join("\n");
  const root = fixture({
    "widget/widget.module.ts": mongoAdapter,
    "widget/widget.mongo.adapter.ts": mongoAdapter,
    "widget/widget.postgres.adapter.ts": postgresAdapter,
    "widget/widget.service.spec.ts": service,
    "widget/widget.service.ts": service,
  });
  try {
    assert.deepEqual(
      findViolations({ srcRoot: root, modules: ["widget"] }).map(
        (f) => `${f.file}:${f.line}:${f.token}`,
      ),
      [
        "widget/widget.module.ts:2:postgresClientOf(",
        "widget/widget.mongo.adapter.ts:2:postgresClientOf(",
        "widget/widget.service.ts:2:postgresClientOf(",
        "widget/widget.service.ts:3:isPostgresUniqueViolation(",
        "widget/widget.service.ts:4:postgresDuplicateIn(",
      ],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a postgres adapter that reads a Mongo session is refused (#6408)", () => {
  const root = fixture({
    "widget/widget.postgres.adapter.ts": [
      "import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';",
      "export const read = (tx) => mongoSessionOf(tx);",
      "",
    ].join("\n"),
  });
  try {
    assert.deepEqual(findViolations({ srcRoot: root, modules: ["widget"] }), [
      {
        file: "widget/widget.postgres.adapter.ts",
        line: 2,
        token: "mongoSessionOf(",
      },
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the command line names postgresClientOf outside a postgres adapter (#6408)", () => {
  const root = fixture({
    "widget/widget.service.ts": [
      "import { postgresClientOf } from 'src/data-access/postgres/transaction.postgres.adapter';",
      "export const read = (tx) => postgresClientOf(tx);",
      "",
    ].join("\n"),
  });
  try {
    const run = spawnSync(
      process.execPath,
      [script, "--root", root, "--module", "widget"],
      {
        encoding: "utf8",
      },
    );
    assert.equal(run.status, 1);
    assert.equal(
      run.stderr.trim(),
      "lint-model-injection: widget/widget.service.ts:2 uses postgresClientOf( outside a .postgres.adapter.ts file",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
