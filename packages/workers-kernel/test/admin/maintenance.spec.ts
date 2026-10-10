import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { sanitisedErrorBody } from "../../src/admin/envelope.ts";
import {
  MAINTENANCE_MESSAGE,
  maintenanceGuard,
  readMaintenanceMode,
  routeMaintenance,
  type MaintenanceEnv,
  type MaintenanceMode,
  type RouteMaintenance,
} from "../../src/admin/maintenance.ts";
import { NestHttpException } from "../../src/admin/nest-exception.ts";
import { importNest, nestStringLiterals } from "./nest-source.ts";

const ON = { MAINTENANCE_MODE_ENABLED: "1" };

function thrown(run: () => void): NestHttpException {
  try {
    run();
  } catch (error) {
    if (error instanceof NestHttpException) return error;
    throw error;
  }
  throw new Error("expected the guard to refuse");
}

describe("readMaintenanceMode (common/maintenance-mode.ts)", () => {
  it("given every switch and retry value > then the API's own function reads the same mode", async () => {
    const nest = await importNest<{ readMaintenanceMode(env: MaintenanceEnv): MaintenanceMode }>("common/maintenance-mode.ts");
    for (const enabled of [undefined, "1", "true", "TRUE", "0", " 1", "1 ", ""]) {
      for (const retry of [undefined, "", "0", "1", "5", "300", "3600", "3601", "99999", "01", "1.5", "-5", " 60", "60 ", "abc", "1e3"]) {
        const env: MaintenanceEnv = { MAINTENANCE_MODE_ENABLED: enabled, MAINTENANCE_RETRY_AFTER_SECONDS: retry };
        expect(readMaintenanceMode(env), JSON.stringify(env)).toEqual(nest.readMaintenanceMode(env));
      }
    }
  });

  it("given no retry value, a malformed one or one over the cap > then 300 or 3600", () => {
    expect(readMaintenanceMode(ON)).toEqual({ enabled: true, retryAfterSeconds: 300 });
    expect(readMaintenanceMode({ ...ON, MAINTENANCE_RETRY_AFTER_SECONDS: "01" }).retryAfterSeconds).toBe(300);
    expect(readMaintenanceMode({ ...ON, MAINTENANCE_RETRY_AFTER_SECONDS: "99999" }).retryAfterSeconds).toBe(3600);
    expect(readMaintenanceMode({ MAINTENANCE_MODE_ENABLED: "true" }).enabled).toBe(false);
  });
});

describe("maintenanceGuard (common/maintenance.guard.ts)", () => {
  it("given maintenance off > then nothing is refused", () => {
    for (const maintenance of ["allow", "refuse", "clickout", "exempt"] as RouteMaintenance[]) {
      expect(() => maintenanceGuard({}, maintenance)).not.toThrow();
      expect(() => maintenanceGuard({ MAINTENANCE_MODE_ENABLED: "true" }, maintenance)).not.toThrow();
    }
  });

  it("given maintenance on > then reads and exempt routes pass", () => {
    expect(() => maintenanceGuard(ON, "allow")).not.toThrow();
    expect(() => maintenanceGuard(ON, "exempt")).not.toThrow();
  });

  it("given maintenance on and a write > then 503 MAINTENANCE with Retry-After, through the filter", () => {
    const error = thrown(() => maintenanceGuard({ ...ON, MAINTENANCE_RETRY_AFTER_SECONDS: "120" }, "refuse"));
    expect(error.getStatus()).toBe(503);
    expect(error.headers).toEqual({ "retry-after": "120" });
    expect(sanitisedErrorBody(error, "/admin/home-layout?market=TH")).toEqual({
      statusCode: 503,
      message: MAINTENANCE_MESSAGE,
      code: "MAINTENANCE",
      retry_after_seconds: 120,
      path: "/admin/home-layout?market=[redacted]",
    });
    // The filter's key order.
    expect(Object.keys(sanitisedErrorBody(error, "/x", "t"))).toEqual(["statusCode", "message", "code", "retry_after_seconds", "timestamp", "path"]);
  });

  it("given a click-out write > then 504 with the same body", () => {
    const error = thrown(() => maintenanceGuard(ON, "clickout"));
    expect(error.getStatus()).toBe(504);
    expect(error.headers).toEqual({ "retry-after": "300" });
    expect(sanitisedErrorBody(error, "/shop-now")).toMatchObject({ statusCode: 504, code: "MAINTENANCE", retry_after_seconds: 300 });
  });

  it("given the guard's source > then the message is the API's", () => {
    expect(nestStringLiterals("common/maintenance.guard.ts")).toContain(MAINTENANCE_MESSAGE);
  });
});

describe("routeMaintenance (audit/api-route-inventory.ts)", () => {
  it("given a method and the route marks > then the guard's decision", () => {
    expect(routeMaintenance("GET", {})).toBe("allow");
    expect(routeMaintenance("head", {})).toBe("allow");
    expect(routeMaintenance("GET", { adminWrite: true })).toBe("refuse");
    expect(routeMaintenance("GET", { writesOnGet: true, clickout: true })).toBe("clickout");
    expect(routeMaintenance("POST", {})).toBe("refuse");
    expect(routeMaintenance("POST", { exempt: true, clickout: true })).toBe("exempt");
  });

  it("given the 30 role-gated W1 ops > then the committed manifest records the same decision", () => {
    const manifest = JSON.parse(readFileSync(new URL("../../../api-contract/route-manifest.json", import.meta.url), "utf8")) as {
      routes: { op: string; method: string; maintenance: RouteMaintenance }[];
    };
    const ops = [
      "GET /admin/home-layout",
      "PUT /admin/home-layout",
      "GET /admin/app-chrome",
      "PATCH /admin/app-chrome",
      "GET /admin/auth-provider-availability",
      "PATCH /admin/auth-provider-availability",
      "GET /admin/app-open-popups",
      "PUT /admin/app-open-popups",
      "POST /admin/app-open-popups/media",
      "GET /admin/floating-widget/{market}",
      "PUT /admin/floating-widget/{market}",
      "POST /admin/floating-widget/media",
      "GET /admin/flash-sales",
      "POST /admin/flash-sales",
      "PUT /admin/flash-sales/{id}",
      "DELETE /admin/flash-sales/{id}",
      "GET /admin/countries",
      "POST /admin/countries",
      "GET /admin/landing-rails",
      "PUT /admin/landing-rails",
      "GET /admin/market-availability",
      "PATCH /admin/market-availability",
      "GET /admin/top-brands",
      "PUT /admin/top-brands",
      "GET /admin/banner-home",
      "POST /admin/banner-home",
      "GET /admin/banner-specific-page/{target}",
      "POST /admin/banner-specific-page/{target}",
      "GET /admin/banner-all-brand-page",
      "POST /admin/banner-all-brand-page",
    ];
    for (const op of ops) {
      const row = manifest.routes.find((route) => route.op === op);
      expect(row, op).toBeDefined();
      expect(routeMaintenance(row!.method, {}), op).toBe(row!.maintenance);
    }
  });
});
