import { describe, expect, it } from "vitest";

import { BodyNotPortedError, readNestBody } from "../src/admin/body.ts";

// Until S3 ports Nest's body parsers, a request that may carry a body is refused, never half-read.
describe("readNestBody", () => {
  it("reads no body for GET and HEAD", async () => {
    for (const method of ["GET", "HEAD"]) expect(await readNestBody(new Request("https://admin-api.invalid/x", { method }))).toBeUndefined();
  });

  it("refuses every other method, body or not", async () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
      await expect(readNestBody(new Request("https://admin-api.invalid/x", { method }))).rejects.toBeInstanceOf(BodyNotPortedError);
    }
  });
});
