import { describe, expect, it } from "vitest";

import manifestJson from "../../../packages/api-contract/route-manifest.json" with { type: "json" };
import ownersJson from "../../../packages/api-contract/owners.json" with { type: "json" };
import { parseRouteManifestV2 } from "../../../packages/api-contract/src/manifest.ts";
import { type OwnerWorker, workerFor } from "../../../packages/api-contract/src/owner-workers.ts";
import {
  ENVIRONMENTS,
  type Environment,
  OWNERS_SCHEMA,
  type OwnersFile,
  parseOwners,
  resolveOwner,
} from "../../../packages/api-contract/src/owners.ts";
import { createApp } from "../src/app.ts";

// Owner routing (GR2): an op owners.json gives to the customer Worker must be one the Worker
// serves. "Served" means the concrete path gets anything but the router's own Cannot <METHOD>
// <path> 404 (packages/workers-kernel notFoundResponse).

const MANIFEST = parseRouteManifestV2(manifestJson);
const app = createApp();

/** The ops owners.json routes to a Worker in a lane, that workerFor assigns to that Worker. */
function routedTo(owners: OwnersFile, lane: Environment, worker: OwnerWorker): string[] {
  return MANIFEST.routes
    .filter((route) => resolveOwner(owners, lane, route.op) === "workers" && workerFor(route) === worker)
    .map((route) => route.op);
}

/** An owners file that routes the given ops to workers in preview, and every other op to nest. */
function ownersWithPreview(ops: Record<string, "nest" | "workers">): unknown {
  return {
    schema: OWNERS_SCHEMA,
    environments: {
      preview: { default: "nest", ops },
      staging: { default: "nest", ops: {} },
      production: { default: "nest", ops: {} },
    },
  };
}

/** Whether the customer Worker serves the op: its concrete path gets anything but the router's own 404. */
async function served(op: string): Promise<boolean> {
  const [method, template] = op.split(" ");
  const path = template.replace(/\{[A-Za-z0-9_]+\}/g, "x");
  const response = await app.request(path, { method });
  if (response.status !== 404) return true;
  const body = (await response.json().catch(() => null)) as { message?: unknown } | null;
  return body?.message !== `Cannot ${method} ${path}`;
}

describe("the ops owners.json gives to the customer Worker", () => {
  it("are all served, in every lane (owners.json routes none to it yet)", async () => {
    const owners = parseOwners(ownersJson, MANIFEST);
    for (const lane of ENVIRONMENTS) {
      for (const op of routedTo(owners, lane, "customer-api")) {
        expect(await served(op), `${lane}: ${op}`).toBe(true);
      }
    }
  });

  it("report an op the Worker does not serve: a public route no customer Worker answers", async () => {
    const owners = parseOwners(ownersWithPreview({ "GET /webhooks/facebook-messenger": "workers" }), MANIFEST);
    const unserved: string[] = [];
    for (const op of routedTo(owners, "preview", "customer-api")) {
      if (!(await served(op))) unserved.push(op);
    }
    expect(unserved).toEqual(["GET /webhooks/facebook-messenger"]);
  });

  it("pass a routed op the Worker serves", async () => {
    const owners = parseOwners(ownersWithPreview({ "GET /home-layout": "workers" }), MANIFEST);
    expect(routedTo(owners, "preview", "customer-api")).toEqual(["GET /home-layout"]);
    expect(await served("GET /home-layout")).toBe(true);
  });
});
