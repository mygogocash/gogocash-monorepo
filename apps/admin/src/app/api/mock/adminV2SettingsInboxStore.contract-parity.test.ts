import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { escapeRegExp } from "@/lib/securityPrimitives";

import {
  ADMIN_V2_CATALOG_PRODUCT_STATUSES,
  ADMIN_V2_COMMERCE_ORDER_STATUSES,
  ADMIN_V2_COMMERCE_PAYMENT_STATUSES,
  ADMIN_V2_CUSTOM_ROLE_PERMISSIONS,
  ADMIN_V2_EMAIL_PREVIEW_BAD_FORMAT_CODE,
  ADMIN_V2_EMAIL_PREVIEW_BAD_LOCALE_CODE,
  ADMIN_V2_EMAIL_PREVIEW_FORMATS,
  ADMIN_V2_EMAIL_PREVIEW_NOT_FOUND_CODE,
  ADMIN_V2_EMAIL_SYSTEM_AUDIENCES,
  ADMIN_V2_EMAIL_WORD_LOCALES,
  ADMIN_V2_INBOX_MEMBER_NOT_FOUND_MESSAGE,
  ADMIN_V2_INBOX_NOTE_NOT_FOUND_MESSAGE,
  ADMIN_V2_INBOX_PHOTO_NOT_FOUND_MESSAGE,
  ADMIN_V2_INBOX_SAVED_REPLY_BODY_MAX_LENGTH,
  ADMIN_V2_INBOX_SAVED_REPLY_NOT_FOUND_MESSAGE,
  ADMIN_V2_INBOX_THREAD_NOT_FOUND_MESSAGE,
  ADMIN_V2_RESERVED_ROLE_IDS,
  SUPPORT_STAFF_TEXT_MAX,
} from "@gogocash/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { handleMockApiRequest } from "@/lib/mockApiCore";
import { __resetMockAdminV2SettingsInboxStoreForTest } from "@/lib/mockAdminV2SettingsInboxStore";
import { __resetMockLegalDocumentsForTest } from "@/lib/mockLegalDocuments";
import { __resetRolesForTest } from "@/lib/rbac/roleStore";

/**
 * #4380: the Phase 6 mock answers the contract in
 * `packages/contracts/src/admin-v2-settings-inbox-store.ts` in its exact
 * shape, and its fixed lists match the API source. Both are parsed from
 * source, as the member activity check does (#3477); the sanity checks make a
 * rename fail here instead of silently matching nothing.
 */

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../..",
);
const read = (path: string) => readFileSync(resolve(REPO_ROOT, path), "utf8");

// The API's copy catalog, which the subject check below runs, imports this
// module by the API's own `src/` alias; serve it the API's real file.
vi.mock(
  "src/utils/bangkok-day",
  async () =>
    await import(
      /* @vite-ignore */ resolve(REPO_ROOT, "apps/api/src/utils/bangkok-day.ts")
    ),
);

const CONTRACT = read(
  "packages/contracts/src/admin-v2-settings-inbox-store.ts",
);
const SHARED = read("packages/contracts/src/admin-v2-shared.ts");
const LEGAL = read("packages/contracts/src/legal-documents.ts");
const API_ORDER_SCHEMA = read("apps/api/src/catalog/schemas/order.schema.ts");
const API_PRODUCT_SCHEMA = read(
  "apps/api/src/catalog/schemas/catalog-product.schema.ts",
);
const API_LEGAL_LOCALES = read("apps/api/src/legal-documents/legal-locales.ts");
const API_EVENT_CATALOG = read(
  "apps/api/src/notification/notification-event.catalog.ts",
);
const API_SYSTEM_EMAILS = read("apps/api/src/email/system-email.catalog.ts");
const API_ADMIN_EMAILS_SERVICE = read(
  "apps/api/src/notification-campaign/admin-emails.service.ts",
);
const API_EMAIL_PREVIEW_SERVICE = read(
  "apps/api/src/notification-campaign/admin-email-preview.service.ts",
);
const API_OPS_ALERT_CATALOG = read(
  "apps/api/src/ops-alert/ops-alert-event.catalog.ts",
);
const API_USER_ADMIN_SCHEMA = read(
  "apps/api/src/admin/user-admin/schemas/user-admin.schema.ts",
);
const API_BUILT_IN_ROLES = read(
  "apps/api/src/admin/roles/built-in-admin-roles.ts",
);

type Fields = { required: string[]; optional: string[] };
type Obj = Record<string, unknown>;

function fields(source: string, name: string): Fields {
  const block = source.match(
    new RegExp(`export interface ${name}(?:<[^>]*>)? \\{([\\s\\S]*?)\\n\\}`),
  );
  expect(block, `${name} not found in the contract`).toBeTruthy();
  const required: string[] = [];
  const optional: string[] = [];
  for (const m of block![1]!.matchAll(
    /^ {2}([A-Za-z_][A-Za-z0-9_]*)(\?)?:/gm,
  )) {
    (m[2] ? optional : required).push(m[1]!);
  }
  return { required: required.sort(), optional: optional.sort() };
}

function expectShape(value: unknown, f: Fields, label: string) {
  expect(
    typeof value === "object" && value !== null && !Array.isArray(value),
    label,
  ).toBe(true);
  const keys = Object.keys(value as object);
  for (const key of f.required)
    expect(keys, `${label} lacks ${key}`).toContain(key);
  for (const key of keys)
    expect(
      [...f.required, ...f.optional],
      `${label} has extra ${key}`,
    ).toContain(key);
}

/** The quoted words of a source block, in order. */
function quoted(block: string): string[] {
  return [...block.matchAll(/'([a-z_.]+)'/g)].map((m) => m[1]!);
}

function call(
  method: string,
  path: string,
  body?: unknown,
  query: Record<string, string> = {},
) {
  return handleMockApiRequest({
    method,
    path: path.split("/"),
    searchParams: new URLSearchParams(query),
    body,
    role: "super_admin",
  });
}

const API_SRC = resolve(REPO_ROOT, "apps/api/src");
/** A method signature line: optional modifiers, a name, then "(". */
const METHOD_START =
  /^\s*(?:(?:public|private|protected|async|static)\s+)*[A-Za-z_$][\w$]*\s*\(/gm;

/** The API's source files, recursively; spec and test files define no routes. */
function apiSourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return apiSourceFiles(path);
    const code =
      entry.name.endsWith(".ts") && !/[.-](spec|test)\.ts$/.test(entry.name);
    return code ? [path] : [];
  });
}

/**
 * The permissions `@RequirePermission` names on a handler that `@Roles` lists
 * `superadmin` for. A handler's decorators sit between the method signature
 * before them and its own signature.
 */
function superadminRoutePermissions(): string[] {
  const found = new Set<string>();
  for (const file of apiSourceFiles(API_SRC)) {
    const source = readFileSync(file, "utf8");
    const starts = [...source.matchAll(METHOD_START)].map((m) => m.index!);
    for (const roles of source.matchAll(/^\s*@Roles\(([^)]*)\)/gm)) {
      if (!/['"]superadmin['"]/.test(roles[1]!)) continue;
      const at = roles.index!;
      const from = Math.max(0, ...starts.filter((start) => start < at));
      const to = Math.min(
        source.length,
        ...starts.filter((start) => start > at),
      );
      const block = source.slice(from, to);
      for (const perm of block.matchAll(
        /^\s*@RequirePermission\(\s*['"]([^'"]+)['"]\s*\)/gm,
      )) {
        found.add(perm[1]!);
      }
    }
  }
  return [...found].sort();
}

const ORDER = "665f0c0ffee00000000000d1";
const PRODUCT = "665f0c0ffee00000000000e1";

/** Every route this module owns, with a body where it takes one. */
const ROUTES: [string, string, unknown?][] = [
  ["GET", "admin/commerce/orders"],
  ["PUT", `admin/commerce/orders/${ORDER}/status`, { status: "processing" }],
  ["GET", "admin/catalog/products"],
  ["PUT", `admin/catalog/products/${PRODUCT}`, { inventory_quantity: 5 }],
  ["GET", "admin/catalog/shops/slug-check"],
  ["GET", "admin/legal-documents"],
  ["GET", "admin/roles"],
  [
    "POST",
    "admin/roles",
    { label: "Support lead", permissions: ["inbox:view"] },
  ],
  ["PUT", "admin/roles/support_lead", { label: "Support leads" }],
  ["DELETE", "admin/roles/support_lead"],
  ["GET", "admin/emails/catalog"],
  ["GET", "admin/emails/templates/withdrawal.paid/preview"],
];

describe("Admin v2 Phase 6 mock matches the contract (#4380)", () => {
  beforeEach(() => {
    __resetMockAdminV2SettingsInboxStoreForTest();
    __resetMockLegalDocumentsForTest();
    __resetRolesForTest();
  });
  afterEach(() => vi.unstubAllEnvs());

  it("parses the contract's field lists", () => {
    expect(fields(CONTRACT, "AdminV2CommerceOrder").required).toContain(
      "history",
    );
    expect(fields(CONTRACT, "AdminV2CommerceOrder").required).toContain(
      "memberName",
    );
    expect(
      fields(CONTRACT, "AdminV2LegalDocumentDefinition").required,
    ).toContain("market");
    expect(fields(CONTRACT, "AdminV2Role").required).toContain("adminCount");
    expect(fields(CONTRACT, "AdminV2EmailCatalogEvent").required).toContain(
      "words",
    );
    expect(
      fields(CONTRACT, "AdminV2SettingsInboxStoreErrorBody").optional,
    ).toEqual(["code", "current_stock"]);
  });

  it("orders: rows, items, history steps, actors and member names", async () => {
    const res = await call("GET", "admin/commerce/orders");
    expect(res.status).toBe(200);
    const rows = res.body as Obj[];
    expect(Array.isArray(rows)).toBe(true);
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expectShape(row, fields(CONTRACT, "AdminV2CommerceOrder"), "order");
      for (const item of row.items as Obj[]) {
        expectShape(item, fields(CONTRACT, "AdminV2CommerceOrderItem"), "item");
      }
      for (const step of row.history as Obj[]) {
        expectShape(
          step,
          fields(CONTRACT, "AdminV2OrderHistoryEntry"),
          "history entry",
        );
        expectShape(step.actor, fields(CONTRACT, "AdminV2OrderActor"), "actor");
      }
      expectShape(
        row.memberName,
        fields(SHARED, "AdminV2MemberName"),
        "memberName",
      );
    }
    expect(rows.some((row) => (row.history as unknown[]).length >= 2)).toBe(
      true,
    );
  });

  it("order status change answers an order", async () => {
    const res = await call("PUT", `admin/commerce/orders/${ORDER}/status`, {
      status: "processing",
    });
    expect(res.status).toBe(200);
    expectShape(res.body, fields(CONTRACT, "AdminV2CommerceOrder"), "order");
  });

  it("statuses match the API schema", () => {
    const orderStatuses = API_ORDER_SCHEMA.match(
      /default: 'pending_payment',\s*enum: \[([\s\S]*?)\]/,
    );
    const paymentStatuses = API_ORDER_SCHEMA.match(
      /default: 'unpaid',\s*enum: \[([\s\S]*?)\]/,
    );
    const productStatuses = API_PRODUCT_SCHEMA.match(
      /export type CatalogProductStatus =([^;]+);/,
    );
    expect(orderStatuses).toBeTruthy();
    expect(paymentStatuses).toBeTruthy();
    expect(productStatuses).toBeTruthy();
    expect(quoted(orderStatuses![1]!)).toEqual([
      ...ADMIN_V2_COMMERCE_ORDER_STATUSES,
    ]);
    expect(quoted(paymentStatuses![1]!)).toEqual([
      ...ADMIN_V2_COMMERCE_PAYMENT_STATUSES,
    ]);
    expect(quoted(productStatuses![1]!)).toEqual([
      ...ADMIN_V2_CATALOG_PRODUCT_STATUSES,
    ]);
  });

  it("products, and a stale save answers the conflict body", async () => {
    const list = await call("GET", "admin/catalog/products");
    expect(list.status).toBe(200);
    for (const row of list.body as Obj[]) {
      expectShape(row, fields(CONTRACT, "AdminV2CatalogProduct"), "product");
      for (const variant of row.variants as Obj[]) {
        expectShape(
          variant,
          fields(CONTRACT, "AdminV2CatalogProductVariant"),
          "variant",
        );
      }
    }
    const first = await call("PUT", `admin/catalog/products/${PRODUCT}`, {
      inventory_quantity: 40,
      expected_updated_at: "2026-10-28T09:30:00.000Z",
    });
    expect(first.status).toBe(200);
    expectShape(
      first.body,
      fields(CONTRACT, "AdminV2CatalogProduct"),
      "saved product",
    );
    const stale = await call("PUT", `admin/catalog/products/${PRODUCT}`, {
      inventory_quantity: 38,
      expected_updated_at: "2026-10-28T09:30:00.000Z",
    });
    expect(stale.status).toBe(409);
    expectShape(
      stale.body,
      fields(CONTRACT, "AdminV2SettingsInboxStoreErrorBody"),
      "conflict",
    );
    const conflict = stale.body as Obj;
    expect(conflict.code).toBe("CATALOG_PRODUCT_CHANGED");
    expectShape(
      conflict.current_stock,
      fields(CONTRACT, "AdminV2CatalogProductCurrentStock"),
      "current_stock",
    );
  });

  it("shop name check", async () => {
    const res = await call("GET", "admin/catalog/shops/slug-check", undefined, {
      slug: "gadgethub",
    });
    expect(res.status).toBe(200);
    expectShape(
      res.body,
      fields(CONTRACT, "AdminV2ShopSlugCheck"),
      "slug check",
    );
  });

  it("legal library", async () => {
    const res = await call("GET", "admin/legal-documents");
    expect(res.status).toBe(200);
    expectShape(
      res.body,
      fields(CONTRACT, "AdminV2LegalDocumentsResponse"),
      "legal library",
    );
    const library = res.body as { documents: Obj[]; revisions: Obj[] };
    for (const doc of library.documents) {
      expectShape(
        doc,
        fields(CONTRACT, "AdminV2LegalDocumentDefinition"),
        "document",
      );
    }
    for (const revision of library.revisions) {
      expectShape(
        revision,
        fields(CONTRACT, "AdminV2LegalRevision"),
        "revision",
      );
      expectShape(
        revision.navigation,
        fields(LEGAL, "LegalDocumentNavigation"),
        "navigation",
      );
    }
  });

  it("every launch market's own version reports its market", async () => {
    const block = API_LEGAL_LOCALES.match(
      /const LEGAL_LOCALES: Record<string, LegalLocale> = \{([\s\S]*?)\n\};/,
    );
    expect(block).toBeTruthy();
    const markets = [...block![1]!.matchAll(/^ {2}([A-Z]{2}):/gm)].map(
      (m) => m[1]!,
    );
    expect(markets).toContain("TH");
    const variants = markets.filter((market) => market !== "TH");
    for (const market of variants) {
      const created = await call("POST", "admin/legal-documents", {
        slug: `cookie-notice-${market.toLowerCase()}`,
        type: "general",
        title: `Cookies ${market}`,
        version: "1.0",
        effectiveAt: "2026-11-01T00:00:00.000Z",
        markdown: "# Cookies",
        navigation: {
          profile: false,
          footer: true,
          labelEn: "Cookies",
          labelTh: "คุกกี้",
          order: 30,
        },
      });
      expect(created.status, market).toBe(200);
    }
    const library = (await call("GET", "admin/legal-documents")).body as {
      documents: Obj[];
    };
    for (const market of variants) {
      const doc = library.documents.find(
        (item) => item.slug === `cookie-notice-${market.toLowerCase()}`,
      );
      expect(doc?.market, market).toBe(market);
    }
    expect(
      library.documents.find((item) => item.slug === "terms-of-service")
        ?.market,
    ).toBeNull();
  });

  it("roles", async () => {
    const list = await call("GET", "admin/roles");
    expect(list.status).toBe(200);
    expectShape(list.body, fields(CONTRACT, "AdminV2RolesResponse"), "roles");
    for (const role of (list.body as { data: Obj[] }).data) {
      expectShape(role, fields(CONTRACT, "AdminV2Role"), "role");
    }
    const created = await call("POST", "admin/roles", {
      label: "Support lead",
      permissions: ["inbox:view"],
    });
    expect(created.status).toBe(201);
    expectShape(created.body, fields(CONTRACT, "AdminV2Role"), "created role");
  });

  it("message catalog matches the API's 18 messages", async () => {
    const res = await call("GET", "admin/emails/catalog");
    expect(res.status).toBe(200);
    expectShape(
      res.body,
      fields(CONTRACT, "AdminV2EmailCatalogResponse"),
      "catalog",
    );
    const events = (res.body as { events: Obj[] }).events;
    for (const event of events) {
      expectShape(event, fields(CONTRACT, "AdminV2EmailCatalogEvent"), "event");
      const words = event.words as Record<string, Obj>;
      expect(Object.keys(words).sort()).toEqual(
        [...ADMIN_V2_EMAIL_WORD_LOCALES].sort(),
      );
      for (const locale of ADMIN_V2_EMAIL_WORD_LOCALES) {
        expectShape(
          words[locale],
          fields(CONTRACT, "AdminV2EmailWords"),
          `${locale} words`,
        );
        expectShape(
          words[locale]!.push,
          fields(CONTRACT, "AdminV2EmailPushWords"),
          `${locale} push`,
        );
      }
    }
    const keys = API_EVENT_CATALOG.match(
      /export const NOTIFICATION_EVENT_KEYS = \[([\s\S]*?)\] as const;/,
    );
    expect(keys).toBeTruthy();
    expect(quoted(keys![1]!)).toEqual(events.map((event) => event.key));
    const channelsByName: Record<string, string[]> = {
      EMAIL_ONLY: ["email"],
      EMAIL_AND_LINE: ["email", "line"],
      EMAIL_PUSH_AND_LINE: ["email", "push", "line"],
    };
    for (const event of events) {
      const key = String(event.key);
      const source = API_EVENT_CATALOG.match(
        new RegExp(
          `'${escapeRegExp(key)}': \\{\\s*key: '[^']+',\\s*category: '(\\w+)',\\s*channels: (\\w+),\\s*alwaysSend: (true|false),\\s*label: '([^']+)'`,
        ),
      );
      expect(source, key).toBeTruthy();
      const [, category, channels, alwaysSend, label] = source!;
      expect(event.category, key).toBe(category);
      expect(event.channels, key).toEqual(channelsByName[channels!]);
      expect(event.always_send, key).toBe(alwaysSend === "true");
      expect(event.label, key).toBe(label);
    }
  });

  it("message catalog (#5723): sent_by_code, system emails and the ops count match the API source", async () => {
    const res = await call("GET", "admin/emails/catalog");
    const body = res.body as {
      events: Obj[];
      system_emails: Obj[];
      ops_alert_count: number;
    };

    // `sent_by_code` per event, from NOTIFICATION_EVENT_SENT_BY_CODE.
    const sentMap = API_EVENT_CATALOG.match(
      /export const NOTIFICATION_EVENT_SENT_BY_CODE: [\s\S]*?= \{([\s\S]*?)\n\};/,
    );
    expect(sentMap, "NOTIFICATION_EVENT_SENT_BY_CODE").toBeTruthy();
    const sentByKey = Object.fromEntries(
      [...sentMap![1]!.matchAll(/^\s*'([a-z_.]+)': (true|false),/gm)].map(
        (m) => [m[1]!, m[2] === "true"],
      ),
    );
    expect(Object.keys(sentByKey)).toHaveLength(body.events.length);
    for (const event of body.events) {
      const key = String(event.key);
      expect(event.sent_by_code, key).toBe(sentByKey[key]);
    }

    // System emails, from email/system-email.catalog.ts, in order.
    const rows = [
      ...API_SYSTEM_EMAILS.matchAll(
        /\{\s*key: '([^']+)',\s*label: '([^']+)',\s*audience: '(\w+)',\s*when:\s*(?:'([^']*)'|"([^"]*)"),\s*languages: \[([^\]]*)\],\s*sentFrom: \[([^\]]*)\],?\s*\}/g,
      ),
    ].map((m) => ({
      key: m[1]!,
      label: m[2]!,
      audience: m[3]!,
      when: m[4] ?? m[5]!,
      languages: [...m[6]!.matchAll(/'([a-z]+)'/g)].map((l) => l[1]!),
      sent_by_code: m[7]!.trim().length > 0,
    }));
    expect(rows.length, "rows parsed from the API source").toBe(10);
    expect(body.system_emails).toEqual(rows);
    for (const email of body.system_emails) {
      expectShape(
        email,
        fields(CONTRACT, "AdminV2EmailSystemEmail"),
        String(email.key),
      );
      expect(ADMIN_V2_EMAIL_SYSTEM_AUDIENCES).toContain(email.audience);
    }

    // Ops alerts, from OPS_ALERT_EVENT_KEYS.
    const opsKeys = API_OPS_ALERT_CATALOG.match(
      /export const OPS_ALERT_EVENT_KEYS = \[([\s\S]*?)\] as const;/,
    );
    expect(opsKeys, "OPS_ALERT_EVENT_KEYS").toBeTruthy();
    expect(body.ops_alert_count).toBe(
      [...opsKeys![1]!.matchAll(/'[a-z_.]+'/g)].length,
    );
  });

  it("message catalog (#5723 review L4): each subject, in every language, is what the API renders", async () => {
    // The API's own copy catalog, run on the catalog's sample values. It
    // imports nothing but `@gogocash/contracts`, so it runs here as it is.
    const copy = (await import(
      /* @vite-ignore */ resolve(
        REPO_ROOT,
        "apps/api/src/notification/notification-copy.catalog.ts",
      )
    )) as {
      renderNotificationCopy: (
        key: string,
        vars: Record<string, string>,
        locale: string,
      ) => { locale: string; subject: string };
    };
    const varsBlock = API_ADMIN_EMAILS_SERVICE.match(
      /const CATALOG_SAMPLE_VARS: NotificationEventVars = \{([\s\S]*?)\n\};/,
    );
    expect(varsBlock, "CATALOG_SAMPLE_VARS").toBeTruthy();
    const vars = Object.fromEntries(
      [...varsBlock![1]!.matchAll(/^\s*(\w+): '([^']*)',/gm)].map((m) => [
        m[1]!,
        m[2]!,
      ]),
    );
    expect(Object.keys(vars).length, "sample values parsed").toBeGreaterThan(5);

    const res = await call("GET", "admin/emails/catalog");
    const events = (res.body as { events: Obj[] }).events;
    expect(events.length).toBeGreaterThan(0);
    const differences: string[] = [];
    for (const event of events) {
      const words = event.words as Record<string, Obj>;
      for (const locale of ADMIN_V2_EMAIL_WORD_LOCALES) {
        const rendered = copy.renderNotificationCopy(
          String(event.key),
          vars,
          locale,
        );
        const mock = words[locale]!;
        if (
          mock.subject !== rendered.subject ||
          mock.locale !== rendered.locale
        ) {
          differences.push(
            `${String(event.key)} ${locale}: mock ${JSON.stringify([mock.locale, mock.subject])}, API ${JSON.stringify([rendered.locale, rendered.subject])}`,
          );
        }
      }
    }
    expect(differences).toEqual([]);
  });

  it("message preview (#5723 slice 2.2): every message, language and format answers the contract's shape with the catalog's words", async () => {
    const catalog = await call("GET", "admin/emails/catalog");
    const events = (catalog.body as { events: Obj[] }).events;
    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      const key = String(event.key);
      const words = event.words as Record<string, Obj>;
      for (const locale of ADMIN_V2_EMAIL_WORD_LOCALES) {
        for (const format of ADMIN_V2_EMAIL_PREVIEW_FORMATS) {
          const res = await call(
            "GET",
            `admin/emails/templates/${key}/preview`,
            undefined,
            { locale, format },
          );
          const label = `${key} ${locale} ${format}`;
          expect(res.status, label).toBe(200);
          expectShape(res.body, fields(CONTRACT, "AdminV2EmailPreview"), label);
          const preview = res.body as Obj;
          expect(preview, label).toMatchObject({
            key,
            locale,
            format,
            rendered_locale: words[locale]!.locale,
            subject: words[locale]!.subject,
          });
          const body = String(preview.body);
          for (const line of words[locale]!.lines as string[]) {
            expect(body, label).toContain(
              format === "html"
                ? line.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
                : line,
            );
          }
          if (format === "html") {
            expect(body.startsWith("<!DOCTYPE html"), label).toBe(true);
            expect(body, label).not.toMatch(/<script/i);
          } else {
            expect(body, label).not.toContain("<");
            // As the API's text part, a sign-off follows the lines.
            const lines = words[locale]!.lines as string[];
            const paragraphs = body.split("\n\n");
            expect(paragraphs.slice(0, lines.length), label).toEqual(lines);
            expect(paragraphs.length, label).toBe(lines.length + 1);
            expect(paragraphs.at(-1)!.trim(), label).not.toBe("");
          }
        }
      }
    }
  });

  it("message preview (#5723 slice 2.2): leaving locale and format out answers English HTML, as the API does", async () => {
    const res = await call(
      "GET",
      "admin/emails/templates/withdrawal.paid/preview",
    );
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ locale: "en", format: "html" });
    expect(API_EMAIL_PREVIEW_SERVICE).toMatch(
      /const DEFAULT_LOCALE: AdminV2EmailWordLocale = 'en';/,
    );
    expect(API_EMAIL_PREVIEW_SERVICE).toMatch(
      /const DEFAULT_FORMAT: AdminV2EmailPreviewFormat = 'html';/,
    );
  });

  it("message preview (#5723 slice 2.2): refuses as the API does, with its codes and words", async () => {
    const apiRefusal = (code: string) => {
      const found = API_EMAIL_PREVIEW_SERVICE.match(
        new RegExp(
          `new (\\w+)Exception\\(\\{\\s*code: '${code}',\\s*message: '([^']+)',`,
        ),
      );
      expect(found, code).toBeTruthy();
      const status = ({ NotFound: 404, BadRequest: 400 } as const)[
        found![1]! as "NotFound" | "BadRequest"
      ];
      expect(status, code).toBeDefined();
      return { status, message: found![2]! };
    };
    const cases: [string, Record<string, string | string[]>, string][] = [
      ["otp.email_verification", {}, ADMIN_V2_EMAIL_PREVIEW_NOT_FOUND_CODE],
      ["__proto__", {}, ADMIN_V2_EMAIL_PREVIEW_NOT_FOUND_CODE],
      [
        "withdrawal.paid",
        { locale: "fr" },
        ADMIN_V2_EMAIL_PREVIEW_BAD_LOCALE_CODE,
      ],
      [
        "withdrawal.paid",
        { locale: "" },
        ADMIN_V2_EMAIL_PREVIEW_BAD_LOCALE_CODE,
      ],
      [
        "withdrawal.paid",
        { locale: ["en", "th"] },
        ADMIN_V2_EMAIL_PREVIEW_BAD_LOCALE_CODE,
      ],
      [
        "withdrawal.paid",
        { format: "pdf" },
        ADMIN_V2_EMAIL_PREVIEW_BAD_FORMAT_CODE,
      ],
      // The key is checked first.
      [
        "nope",
        { locale: "fr", format: "pdf" },
        ADMIN_V2_EMAIL_PREVIEW_NOT_FOUND_CODE,
      ],
    ];
    for (const [key, query, code] of cases) {
      const searchParams = new URLSearchParams();
      for (const [name, value] of Object.entries(query)) {
        for (const one of Array.isArray(value) ? value : [value]) {
          searchParams.append(name, one);
        }
      }
      const res = await handleMockApiRequest({
        method: "GET",
        path: ["admin", "emails", "templates", key, "preview"],
        searchParams,
        body: undefined,
        role: "super_admin",
      });
      const expected = apiRefusal(code);
      const label = `${key} ${JSON.stringify(query)}`;
      expect(res.status, label).toBe(expected.status);
      expect(res.body, label).toMatchObject({
        statusCode: expected.status,
        code,
        message: expected.message,
      });
    }
  });

  it("message preview (#5723 slice 2.2): a viewer may preview; a custom role needs notification:view", async () => {
    const as = (role: string) =>
      handleMockApiRequest({
        method: "GET",
        path: ["admin", "emails", "templates", "withdrawal.paid", "preview"],
        searchParams: new URLSearchParams(),
        body: undefined,
        role,
      });
    expect((await as("viewer")).status).toBe(200);
    const created = await call("POST", "admin/roles", {
      label: "Inbox only",
      permissions: ["inbox:view"],
    });
    expect(created.status).toBe(201);
    expect((await as(String((created.body as Obj).id))).status).toBe(403);
    const reader = await call("POST", "admin/roles", {
      label: "Message reader",
      permissions: ["notification:view"],
    });
    expect(reader.status).toBe(201);
    expect((await as(String((reader.body as Obj).id))).status).toBe(200);
  });

  it("reserved role ids cover the API's own role vocabulary", () => {
    expect(
      ADMIN_V2_RESERVED_ROLE_IDS,
      "the contract exports ADMIN_V2_RESERVED_ROLE_IDS",
    ).toBeDefined();
    const keysOf = (source: string, declaration: RegExp) => {
      const block = source.match(declaration);
      expect(block, "declaration not found in the API source").toBeTruthy();
      return [...block![1]!.matchAll(/^\s*([a-z_]+):/gm)].map((m) => m[1]!);
    };
    const ranked = keysOf(
      API_USER_ADMIN_SCHEMA,
      /const ROLE_RANK: Record<AdminRole, number> = \{([\s\S]*?)\};/,
    );
    const mapped = keysOf(
      API_BUILT_IN_ROLES,
      /const API_ROLE_TO_UI: Record<string, BuiltInAdminRoleId> = \{([\s\S]*?)\};/,
    );
    expect(ranked).toEqual(
      expect.arrayContaining(["viewer", "support", "approver", "superadmin"]),
    );
    expect(mapped).toEqual(
      expect.arrayContaining(["superadmin", "support", "approver", "viewer"]),
    );
    for (const id of [...ranked, ...mapped]) {
      expect(ADMIN_V2_RESERVED_ROLE_IDS, id).toContain(id);
    }
  });

  it("a custom role is never given a permission a Super Admin route checks (D6)", () => {
    const checked = superadminRoutePermissions();
    expect(checked).toEqual(
      expect.arrayContaining(["brands:manage", "fee:manage", "sponsor:manage"]),
    );
    const exposed = checked.filter((permission) =>
      ADMIN_V2_CUSTOM_ROLE_PERMISSIONS.includes(permission),
    );
    expect(exposed).toEqual([]);
  });

  it("every one of the 12 routes refuses in the API's envelope", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:refused");
    for (const [method, path, body] of ROUTES) {
      const res = await call(method, path, body);
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(Object.keys(res.body as object).sort(), path).toEqual([
        "message",
        "path",
        "statusCode",
        "timestamp",
      ]);
      const envelope = res.body as Obj;
      expect(envelope.statusCode).toBe(403);
      expect(typeof envelope.message).toBe("string");
      expect(envelope.path).toBe(`/${path}`);
    }
  });

  it("every one of the 12 routes answers the drawn error", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:error");
    for (const [method, path, body] of ROUTES) {
      const res = await call(method, path, body);
      expect(res.status, `${method} ${path}`).toBe(500);
      expect(res.body).toEqual({
        statusCode: 500,
        message: "Internal server error",
        timestamp: expect.any(String),
        path: `/${path}`,
      });
    }
  });
});

/* ---------- Customer inbox (#4380 slice 2, #4273) ---------- */

const API_INBOX_SERVICE = read(
  "apps/api/src/support-inbox/support-inbox.service.ts",
);
const API_CHANNEL_ROUTER = read(
  "apps/api/src/support-inbox/support-channel-router.ts",
);
const API_INBOX_CONTROLLER = read(
  "apps/api/src/support-inbox/admin-support-inbox.controller.ts",
);
/** #4273 slice 2: notes for admins and saved replies. */
const API_NOTES_SERVICE = read(
  "apps/api/src/support-inbox/support-inbox-notes.service.ts",
);
const API_NOTES_CONTROLLER = read(
  "apps/api/src/support-inbox/admin-support-inbox-notes.controller.ts",
);
const CHAT = "66f6a1b2c3d4e5f6a7b8c9d0";
const LINE_CHAT = "507f1f77bcf86cd7994390aa";
const MEMBER = "66f6a1b2c3d4e5f6a7b8c9d1";
const PAGED = { paged: "1" };
/**
 * The thread keys #4273 added to the API's `serializeThread`; `memberName`
 * came earlier with #4959. Q5 now holds the serializer to every contract key.
 */
const NEW_THREAD_KEYS = [
  "alertsMuted",
  "block",
  "following",
  "lastMessage",
  "topic",
  "unread",
];

/** Every inbox route the module owns: method, path, body, query. */
const INBOX_ROUTES: [string, string, unknown?, Record<string, string>?][] = [
  ["GET", "admin/customer-inbox", undefined, PAGED],
  ["GET", `admin/customer-inbox/${CHAT}`, undefined, PAGED],
  ["POST", `admin/customer-inbox/${CHAT}/unread`],
  ["POST", `admin/customer-inbox/${CHAT}/following`, { following: true }],
  ["POST", `admin/customer-inbox/${CHAT}/alerts`, { muted: true }],
  ["POST", `admin/customer-inbox/${CHAT}/block`, { reason: "Spam" }],
  ["DELETE", `admin/customer-inbox/${CHAT}/block`],
  ["POST", `admin/customer-inbox/${CHAT}/read`],
  ["POST", `admin/customer-inbox/${CHAT}/send`, { body: "Hello" }],
  ["GET", `admin/customer-inbox/${CHAT}/attachments/att_receipt_1`],
  ["GET", `admin/customer-inbox/members/${MEMBER}/notes`],
  ["POST", `admin/customer-inbox/members/${MEMBER}/notes`, { text: "Called" }],
  ["DELETE", `admin/customer-inbox/members/${MEMBER}/notes/note_1`],
  ["GET", "admin/customer-inbox/saved-replies"],
  [
    "POST",
    "admin/customer-inbox/saved-replies",
    { title: "Hi", body: "Hello" },
  ],
  [
    "PUT",
    "admin/customer-inbox/saved-replies/reply_1",
    { title: "Hi", body: "Hello" },
  ],
  ["DELETE", "admin/customer-inbox/saved-replies/reply_1"],
];

/**
 * The one block of API source from `start` to the first `end` after it. The
 * start must occur exactly once, so every check inside binds to that site.
 */
function apiBlock(source: string, start: string, end: string): string {
  const at = source.indexOf(start);
  expect(at, `${start} is not in the API source`).toBeGreaterThanOrEqual(0);
  expect(source.indexOf(start, at + 1), `${start} occurs twice`).toBe(-1);
  const stop = source.indexOf(end, at + start.length);
  expect(stop, `${start} has no end`).toBeGreaterThan(at);
  return source.slice(at, stop);
}

/**
 * The keys of the object a method returns: its lines at six spaces, any
 * identifier, snake case included. A spread there hides keys, so it fails.
 */
function returnedKeys(block: string): string[] {
  expect(block, "a spread hides the returned keys").not.toMatch(/^ {6}\.\.\./m);
  return [...block.matchAll(/^ {6}([A-Za-z_$][\w$]*)[:,]/gm)]
    .map((m) => m[1]!)
    .sort();
}

/**
 * The decorators (and doc comment) of one handler: from the blank line above
 * its signature to the signature, which must occur exactly once.
 */
function handlerDecorators(source: string, signature: string): string {
  const at = source.indexOf(signature);
  expect(at, `${signature} is not in the API source`).toBeGreaterThanOrEqual(0);
  expect(source.indexOf(signature, at + 1), `${signature} occurs twice`).toBe(
    -1,
  );
  return source.slice(source.lastIndexOf("\n\n", at) + 2, at);
}

describe("Admin v2 Phase 6 inbox mock matches the contract (#4380, #4273)", () => {
  beforeEach(() => __resetMockAdminV2SettingsInboxStoreForTest());
  afterEach(() => vi.unstubAllEnvs());

  it("Q1 parses the inbox types", () => {
    expect(INBOX_ROUTES).toHaveLength(17);
    expect(fields(CONTRACT, "AdminV2InboxThread").required).toEqual(
      expect.arrayContaining(NEW_THREAD_KEYS),
    );
    expect(fields(CONTRACT, "AdminV2InboxMessage").required).toContain(
      "attachments",
    );
    expect(fields(CONTRACT, "AdminV2InboxSendResult").optional).toContain(
      "deliveredVia",
    );
    expect(fields(CONTRACT, "AdminV2InboxSendResult").required).not.toContain(
      "deliveredVia",
    );
    expect(fields(CONTRACT, "AdminV2InboxListQuery").optional).toContain(
      "search",
    );
    expect(ADMIN_V2_INBOX_SAVED_REPLY_BODY_MAX_LENGTH).toBe(
      SUPPORT_STAFF_TEXT_MAX,
    );
    expect([
      ADMIN_V2_INBOX_MEMBER_NOT_FOUND_MESSAGE,
      ADMIN_V2_INBOX_NOTE_NOT_FOUND_MESSAGE,
      ADMIN_V2_INBOX_SAVED_REPLY_NOT_FOUND_MESSAGE,
      ADMIN_V2_INBOX_PHOTO_NOT_FOUND_MESSAGE,
    ]).toEqual([
      "User not found.",
      "Note not found.",
      "Saved reply not found.",
      "Photo not found.",
    ]);
  });

  it("Q2 list page, rows, names, last messages and a block", async () => {
    await call("POST", `admin/customer-inbox/${CHAT}/block`, {
      reason: "Spam",
    });
    const res = await call("GET", "admin/customer-inbox", undefined, PAGED);
    expect(res.status).toBe(200);
    expectShape(res.body, fields(CONTRACT, "AdminV2InboxThreadPage"), "page");
    const rows = (res.body as { items: Obj[] }).items;
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expectShape(row, fields(CONTRACT, "AdminV2InboxThread"), "row");
      expectShape(
        row.memberName,
        fields(SHARED, "AdminV2MemberName"),
        "memberName",
      );
      expectShape(
        row.lastMessage,
        fields(CONTRACT, "AdminV2InboxLastMessage"),
        "lastMessage",
      );
    }
    expectShape(
      rows.find((row) => row.id === CHAT)!.block,
      fields(CONTRACT, "AdminV2InboxBlock"),
      "block",
    );
  });

  it("Q3 thread view, messages, photos, contexts and the member card", async () => {
    const res = await call(
      "GET",
      `admin/customer-inbox/${CHAT}`,
      undefined,
      PAGED,
    );
    expect(res.status).toBe(200);
    expectShape(res.body, fields(CONTRACT, "AdminV2InboxThreadView"), "view");
    const view = res.body as { thread: Obj; messages: Obj[]; snapshot: Obj };
    expectShape(view.thread, fields(CONTRACT, "AdminV2InboxThread"), "thread");
    expectShape(
      view.snapshot,
      fields(CONTRACT, "AdminV2InboxSnapshot"),
      "snapshot",
    );
    const photos = view.messages.flatMap(
      (message) => message.attachments as Obj[],
    );
    const contexts = view.messages.flatMap((message) =>
      message.context ? [message.context] : [],
    );
    expect(photos.length).toBeGreaterThan(0);
    expect(contexts.length).toBeGreaterThan(0);
    for (const message of view.messages)
      expectShape(message, fields(CONTRACT, "AdminV2InboxMessage"), "message");
    for (const photo of photos)
      expectShape(
        photo,
        fields(CONTRACT, "AdminV2InboxAttachment"),
        "attachment",
      );
    for (const context of contexts)
      expectShape(
        context,
        fields(CONTRACT, "AdminV2InboxMessageContext"),
        "context",
      );
  });

  it("Q4 every inbox write and read answers its type", async () => {
    const shapes: [string, string, unknown, string][] = [
      [
        "POST",
        `admin/customer-inbox/${CHAT}/unread`,
        undefined,
        "AdminV2InboxUnreadResponse",
      ],
      [
        "POST",
        `admin/customer-inbox/${CHAT}/following`,
        { following: true },
        "AdminV2InboxFollowingResponse",
      ],
      [
        "POST",
        `admin/customer-inbox/${CHAT}/alerts`,
        { muted: true },
        "AdminV2InboxAlertsResponse",
      ],
      [
        "POST",
        `admin/customer-inbox/${CHAT}/block`,
        { reason: "Spam" },
        "AdminV2InboxBlockResponse",
      ],
      [
        "DELETE",
        `admin/customer-inbox/${CHAT}/block`,
        undefined,
        "AdminV2InboxBlockResponse",
      ],
      [
        "POST",
        `admin/customer-inbox/${CHAT}/send`,
        { body: "Hello" },
        "AdminV2InboxSendResult",
      ],
      [
        "GET",
        `admin/customer-inbox/${CHAT}/attachments/att_receipt_1`,
        undefined,
        "AdminV2InboxPhotoLink",
      ],
      [
        "GET",
        `admin/customer-inbox/members/${MEMBER}/notes`,
        undefined,
        "AdminV2InboxNotesResponse",
      ],
      [
        "POST",
        `admin/customer-inbox/members/${MEMBER}/notes`,
        { text: "Called" },
        "AdminV2InboxNote",
      ],
      [
        "DELETE",
        `admin/customer-inbox/members/${MEMBER}/notes/note_1`,
        undefined,
        "AdminV2InboxOkResponse",
      ],
      [
        "GET",
        "admin/customer-inbox/saved-replies",
        undefined,
        "AdminV2InboxSavedRepliesResponse",
      ],
      [
        "POST",
        "admin/customer-inbox/saved-replies",
        { title: "Hi", body: "Hello" },
        "AdminV2InboxSavedReply",
      ],
      [
        "PUT",
        "admin/customer-inbox/saved-replies/reply_1",
        { title: "Hi", body: "Hello" },
        "AdminV2InboxSavedReply",
      ],
      [
        "DELETE",
        "admin/customer-inbox/saved-replies/reply_1",
        undefined,
        "AdminV2InboxOkResponse",
      ],
    ];
    for (const [method, path, body, type] of shapes) {
      const res = await call(method, path, body);
      expect(res.status, `${method} ${path}`).toBeLessThan(300);
      expectShape(res.body, fields(CONTRACT, type), `${method} ${path}`);
    }
    const notes = await call(
      "GET",
      `admin/customer-inbox/members/${MEMBER}/notes`,
    );
    for (const note of (notes.body as { items: Obj[] }).items)
      expectShape(note, fields(CONTRACT, "AdminV2InboxNote"), "note");
    const replies = await call("GET", "admin/customer-inbox/saved-replies");
    for (const reply of (replies.body as { items: Obj[] }).items)
      expectShape(
        reply,
        fields(CONTRACT, "AdminV2InboxSavedReply"),
        "saved reply",
      );
    const blocked = await call("POST", `admin/customer-inbox/${CHAT}/block`, {
      reason: "Spam",
    });
    expectShape(
      (blocked.body as Obj).block,
      fields(CONTRACT, "AdminV2InboxBlock"),
      "block",
    );
    const refused = await call(
      "POST",
      `admin/customer-inbox/${LINE_CHAT}/block`,
      { reason: "Spam" },
    );
    expect(refused.status).toBe(409);
    expectShape(
      refused.body,
      fields(CONTRACT, "AdminV2SettingsInboxStoreErrorBody"),
      "block refusal",
    );
  });

  it("Q5 today's thread, message and send fields are the API's serializers", () => {
    const thread = apiBlock(
      API_INBOX_SERVICE,
      "  private serializeThread(\n    row: ThreadRow,\n    usernames: Map<string, string> = new Map(),\n    latest: ThreadLatest = NO_THREAD_LATEST,\n  ) {",
      "\n  }\n",
    );
    const lastMessage = apiBlock(
      API_INBOX_SERVICE,
      "  private serializeLastMessage(",
      "\n  }\n",
    );
    const block = apiBlock(
      API_INBOX_SERVICE,
      "  private serializeBlock(",
      "\n  }\n",
    );
    const message = apiBlock(
      API_INBOX_SERVICE,
      "  private serializeMessage(row: MessageRow) {",
      "\n  }\n",
    );
    const sent = apiBlock(
      API_INBOX_SERVICE,
      "  private sendResult(",
      "\n  }\n",
    );
    expect(returnedKeys(thread)).toEqual(
      fields(CONTRACT, "AdminV2InboxThread").required,
    );
    expect(returnedKeys(lastMessage)).toEqual(
      fields(CONTRACT, "AdminV2InboxLastMessage").required,
    );
    expect(returnedKeys(block)).toEqual(
      fields(CONTRACT, "AdminV2InboxBlock").required,
    );
    expect(returnedKeys(message)).toEqual(
      fields(CONTRACT, "AdminV2InboxMessage").required.filter(
        (key) => key !== "attachments",
      ),
    );
    expect(returnedKeys(sent)).toEqual(
      fields(CONTRACT, "AdminV2InboxSendResult").required,
    );
  });

  it("Q6 the not-found word and the Messenger refusal are the API's, at their sites", () => {
    const notFound = apiBlock(
      API_INBOX_SERVICE,
      "function threadNotFound(): NotFoundException {",
      "\n}\n",
    );
    expect(notFound).toContain(
      `return new NotFoundException('${ADMIN_V2_INBOX_THREAD_NOT_FOUND_MESSAGE}');`,
    );
    const gate = apiBlock(
      API_CHANNEL_ROUTER,
      "export function assertStaffReplyAllowed(",
      "\n}\n",
    );
    const messenger = apiBlock(
      gate,
      "    case 'messenger':",
      "    case 'in_app':",
    );
    expect(messenger).toContain(
      "if (!isMessengerWindowOpen(target.last_inbound_at, now)) {",
    );
    expect(messenger).toContain(
      "throw new ForbiddenException('Messenger 24-hour window has closed.');",
    );
  });

  it("Q7 through the mock API an editor writes the inbox; an accountant needs inbox:manage", async () => {
    const as = (role: string) =>
      handleMockApiRequest({
        method: "POST",
        path: `admin/customer-inbox/${CHAT}/unread`.split("/"),
        searchParams: new URLSearchParams(),
        body: undefined,
        role,
      });
    expect((await as("editor")).status).toBe(200);
    const refused = await as("accountant");
    expect(refused.status).toBe(403);
    expect((refused.body as Obj).message).toBe(
      'Forbidden: this action requires the "inbox:manage" permission.',
    );
  });

  it("Q8 every one of the 17 inbox routes refuses in the API's envelope", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:refused");
    for (const [method, path, body, query] of INBOX_ROUTES) {
      const res = await call(method, path, body, query);
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(Object.keys(res.body as object).sort(), path).toEqual([
        "message",
        "path",
        "statusCode",
        "timestamp",
      ]);
      expect((res.body as Obj).path).toBe(
        query ? `/${path}?paged=[redacted]` : `/${path}`,
      );
    }
  });

  it("Q9 every one of the 17 inbox routes answers the drawn error", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:error");
    for (const [method, path, body, query] of INBOX_ROUTES) {
      const res = await call(method, path, body, query);
      expect(res.status, `${method} ${path}`).toBe(500);
      expect(res.body).toEqual({
        statusCode: 500,
        message: "Internal server error",
        timestamp: expect.any(String),
        path: query ? `/${path}?paged=[redacted]` : `/${path}`,
      });
    }
  });

  it("Q10 the member card, the thread view and the list page are the API's answers", () => {
    const method = (signature: string) =>
      apiBlock(API_INBOX_SERVICE, signature, "\n  }\n");
    const snapshot = method("  private async snapshotForThread(");
    const view = apiBlock(
      method("  async getThreadPaged("),
      "\n    return {\n",
      "\n    };",
    );
    const page = apiBlock(
      method("  async listThreadsPaged("),
      "\n    return {\n",
      "\n    };",
    );
    expect(returnedKeys(snapshot)).toEqual(
      fields(CONTRACT, "AdminV2InboxSnapshot").required,
    );
    expect(returnedKeys(view)).toEqual(
      fields(CONTRACT, "AdminV2InboxThreadView").required,
    );
    expect(returnedKeys(page)).toEqual(
      fields(CONTRACT, "AdminV2InboxThreadPage").required,
    );
  });

  it("Q12 a note and a saved reply are the API's serializers, and so are their lists", () => {
    const method = (signature: string) =>
      apiBlock(API_NOTES_SERVICE, signature, "\n  }\n");
    expect(returnedKeys(method("  private serializeNote("))).toEqual(
      fields(CONTRACT, "AdminV2InboxNote").required,
    );
    expect(returnedKeys(method("  private serializeSavedReply("))).toEqual(
      fields(CONTRACT, "AdminV2InboxSavedReply").required,
    );
    expect(fields(CONTRACT, "AdminV2InboxNotesResponse").required).toEqual([
      "items",
    ]);
    expect(method("  async listMemberNotes(")).toContain(
      "return { items: rows.map((row) => this.serializeNote(row)) };",
    );
    expect(method("  async listSavedReplies(")).toMatch(
      /return \{\s+items: rows\s+\.map\(\(row\) => this\.serializeSavedReply\(row\)\)/,
    );
  });

  it("Q13 the API answers the notes and saved replies with the contract's statuses and words", () => {
    for (const [signature, route] of [
      ["  async listNotes(", "  @Get('members/:userId/notes')\n"],
      ["  async addNote(", "  @Post('members/:userId/notes')\n"],
      ["  async deleteNote(", "  @Delete('members/:userId/notes/:noteId')\n"],
      ["  async listSavedReplies(", "  @Get('saved-replies')\n"],
      ["  async addSavedReply(", "  @Post('saved-replies')\n"],
      ["  async updateSavedReply(", "  @Put('saved-replies/:id')\n"],
      ["  async deleteSavedReply(", "  @Delete('saved-replies/:id')\n"],
    ] as const) {
      const group = handlerDecorators(API_NOTES_CONTROLLER, signature);
      expect(group, signature).toContain(route);
      // POST answers 201, GET, PUT and DELETE 200: Nest's defaults.
      expect(group, signature).not.toContain("@HttpCode(");
    }
    const words = (name: string) =>
      apiBlock(API_NOTES_SERVICE, `function ${name}(`, "\n}\n");
    expect(words("memberNotFound")).toContain(
      "new NotFoundException(ADMIN_V2_INBOX_MEMBER_NOT_FOUND_MESSAGE)",
    );
    expect(words("noteNotFound")).toContain(
      "new NotFoundException(ADMIN_V2_INBOX_NOTE_NOT_FOUND_MESSAGE)",
    );
    expect(words("savedReplyNotFound")).toContain(
      "new NotFoundException(ADMIN_V2_INBOX_SAVED_REPLY_NOT_FOUND_MESSAGE)",
    );
    expect(words("savedRepliesFull")).toContain(
      "new ConflictException(ADMIN_V2_INBOX_SAVED_REPLIES_FULL_MESSAGE)",
    );
  });

  it("Q11 the API answers send with 201 and read with 204, at their handlers", () => {
    const sendGroup = handlerDecorators(API_INBOX_CONTROLLER, "  async send(");
    expect(sendGroup).toContain("  @Post(':threadId/send')\n");
    expect(sendGroup).not.toContain("@HttpCode(");
    const readGroup = handlerDecorators(
      API_INBOX_CONTROLLER,
      "  async markRead(",
    );
    expect(readGroup).toContain("  @Post(':threadId/read')\n");
    expect(readGroup.match(/@HttpCode\(/g)).toHaveLength(1);
    expect(readGroup).toContain("  @HttpCode(204)\n");
  });
});
