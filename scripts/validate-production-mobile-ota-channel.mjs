#!/usr/bin/env node

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const PRODUCTION_OTA_CHANNELS = new Set([
  "production",
  "production-closed",
]);

export function validateProductionMobileOtaChannel(
  payload,
  expectedChannel,
) {
  if (!PRODUCTION_OTA_CHANNELS.has(expectedChannel)) {
    throw new Error("Expected channel must be production or production-closed.");
  }

  const channel = payload?.currentPage;
  if (!channel || channel.name !== expectedChannel) {
    throw new Error("EAS channel lookup returned the wrong production lane.");
  }
  if (channel.isPaused !== false) {
    throw new Error(
      `EAS channel ${expectedChannel} must exist and be active before publishing.`,
    );
  }
  if (
    !Array.isArray(channel.updateBranches) ||
    channel.updateBranches.length !== 1 ||
    channel.updateBranches[0]?.name !== expectedChannel
  ) {
    throw new Error(
      `EAS channel ${expectedChannel} must map only to branch ${expectedChannel}.`,
    );
  }

  return { branch: expectedChannel, channel: expectedChannel };
}

function isDirectExecution() {
  return (
    process.argv[1] &&
    path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  );
}

if (isDirectExecution()) {
  try {
    const expectedChannel = process.argv[2] ?? "";
    const payload = JSON.parse(fs.readFileSync(0, "utf8"));
    const result = validateProductionMobileOtaChannel(
      payload,
      expectedChannel,
    );
    console.log(
      `[production-mobile-ota-channel] ${result.channel} maps only to active branch ${result.branch}`,
    );
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
