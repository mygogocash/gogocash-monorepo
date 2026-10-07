/**
 * The step registry. A step runs only if it is listed here; adding one is a
 * reviewed code change, never a flag or a file dropped into the image.
 */
import { createRegistry } from "../main.ts";
import { backfillGototrackDetectionRetention } from "./backfill-gototrack-detection-retention.ts";
import { g6RolesCreate } from "./g6-roles-create.ts";
import { g6RolesDrift } from "./g6-roles-drift.ts";
import { g6RolesRevoke } from "./g6-roles-revoke.ts";
import { imagesCoverage } from "./images-coverage.ts";
import { imagesOff } from "./images-off.ts";
import { imagesOn } from "./images-on.ts";
import { oplogRetention } from "./oplog-retention.ts";
import { oplogWindow } from "./oplog-window.ts";
import { preimageStorage } from "./preimage-storage.ts";
import { purgeIdentityDocuments } from "./purge-identity-documents.ts";
import { syncBarrier } from "./sync-barrier.ts";

export const registry = createRegistry([
  imagesOn,
  imagesOff,
  imagesCoverage,
  oplogRetention,
  oplogWindow,
  preimageStorage,
  purgeIdentityDocuments,
  backfillGototrackDetectionRetention,
  syncBarrier,
  g6RolesDrift,
  g6RolesCreate,
  g6RolesRevoke,
]);
