import { createHmac } from "node:crypto";

import type { PostgresGatherResult } from "./gather-postgres.ts";
import type { ParitySectionName } from "./sections.ts";

/** Value-free description: HMAC member id, backend, and per-section counts. */
export function describePostgresGather(
  result: PostgresGatherResult,
  hmacKey: Buffer,
): {
  readonly user: string;
  readonly backend: "postgres";
  readonly sections: readonly { name: ParitySectionName; count: number }[];
} {
  return {
    user: createHmac("sha256", hmacKey)
      .update(result.user_id)
      .digest("hex"),
    backend: "postgres",
    sections: [...result.sections].map(([name, rows]) => ({
      name,
      count: rows.length,
    })),
  };
}
