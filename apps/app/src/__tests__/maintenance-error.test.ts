import { describe, expect, it } from "vitest";

import {
  MAINTENANCE_CLICKOUT_HTTP_STATUS,
  MAINTENANCE_ERROR_CODE,
  MAINTENANCE_HTTP_STATUS,
} from "@gogocash/contracts";
import { ApiError } from "@mobile/api/client";
import { isMaintenanceError } from "@mobile/api/maintenanceError";

/**
 * #3041 — the app half of the maintenance contract (#3040 is the server half).
 * The installed app ships first, by OTA, so it must already recognise the
 * refusal the day the server starts sending it.
 */
describe("isMaintenanceError (#3041)", () => {
  it("pins the contract the server emits", () => {
    expect(MAINTENANCE_ERROR_CODE).toBe("MAINTENANCE");
    expect(MAINTENANCE_HTTP_STATUS).toBe(503);
    expect(MAINTENANCE_CLICKOUT_HTTP_STATUS).toBe(504);
  });

  it.each([503, 504])(
    "recognises a %i carrying the MAINTENANCE code",
    (status) => {
      expect(
        isMaintenanceError(new ApiError("x", status, "MAINTENANCE", 120)),
      ).toBe(true);
    },
  );

  it("tolerates whichever 5xx the edge rule ends up emitting", () => {
    expect(isMaintenanceError(new ApiError("x", 500, "MAINTENANCE"))).toBe(
      true,
    );
    expect(isMaintenanceError(new ApiError("x", 599, "MAINTENANCE"))).toBe(
      true,
    );
  });

  it("reads the shape, so the leaf copy module can ask without the client", () => {
    expect(isMaintenanceError({ code: "MAINTENANCE", status: 503 })).toBe(true);
  });

  // A bare 503 on the mint is the permanent `provider_started` fence. Reading
  // it as maintenance would offer a retry that can never work.
  it("does not treat a 503 without the code as maintenance", () => {
    expect(isMaintenanceError(new ApiError("x", 503))).toBe(false);
    expect(
      isMaintenanceError(new ApiError("x", 503, "SERVICE_UNAVAILABLE")),
    ).toBe(false);
  });

  it("ignores the code outside 5xx", () => {
    expect(isMaintenanceError(new ApiError("x", 429, "MAINTENANCE"))).toBe(
      false,
    );
    expect(isMaintenanceError(new ApiError("x", 422, "MAINTENANCE"))).toBe(
      false,
    );
    expect(isMaintenanceError(new ApiError("x", 0, "MAINTENANCE"))).toBe(false);
  });

  it("requires the exact code", () => {
    expect(isMaintenanceError({ code: "maintenance", status: 503 })).toBe(
      false,
    );
  });

  it("answers false for anything that is not an error shape", () => {
    expect(isMaintenanceError(null)).toBe(false);
    expect(isMaintenanceError(undefined)).toBe(false);
    expect(isMaintenanceError("MAINTENANCE")).toBe(false);
    expect(isMaintenanceError(new Error("MAINTENANCE"))).toBe(false);
  });
});
