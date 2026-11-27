// The GitHub Apps whose check runs a gate may trust, read from the one list
// in .depot/check-run-apps.json (26 Nov 2026).
//
// A pull request job's token creates and edits check runs as Depot Code
// Access, app 219785, and every job token is made from that app's
// installation (probes #7054 and #7057). So a check run from 219785 proves
// nothing. The list names Depot's five Depot Checks apps, whose tokens no job
// holds. A gate counts a check run only when its app id is on the list, and
// 219785 is refused even when the list names it. A list that is missing,
// empty or unreadable refuses everything. The list sits under .depot, so
// automerge never merges a change to it.
//
// Every caller runs from a checkout and reads that checkout's copy, the one
// its own code came with. Shell and workflow readers check the list with the
// same rules in jq; scripts/ci-workflows.test.mjs holds them to it.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/** The list, read from the checkout this file is in. */
export const CHECK_RUN_APPS_FILE = fileURLToPath(new URL('../../.depot/check-run-apps.json', import.meta.url));

/** Depot Code Access: every job token is made from its installation. */
export const JOB_TOKEN_APP_ID = 219785;

/** A list that cannot be read or used. Its message is safe to print. */
export class CheckRunAppsError extends Error {}

/** The accepted app ids in the list file's text, or a CheckRunAppsError. */
export function parseCheckRunApps(text) {
  let config;
  try {
    config = JSON.parse(text);
  } catch {
    throw new CheckRunAppsError('the accepted check-run app list is not JSON');
  }
  const ids = config?.acceptedCheckApps;
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new CheckRunAppsError('the accepted check-run app list (acceptedCheckApps) is missing or empty');
  }
  if (!ids.every((id) => Number.isSafeInteger(id) && id > 0)) {
    throw new CheckRunAppsError('the accepted check-run app list holds something other than an app id');
  }
  if (ids.includes(JOB_TOKEN_APP_ID)) {
    throw new CheckRunAppsError(
      `the accepted check-run app list holds ${JOB_TOKEN_APP_ID}, Depot Code Access, which every job token can write as`,
    );
  }
  return Object.freeze([...ids]);
}

/** The accepted app ids from the list file, or a CheckRunAppsError when it cannot be read or used. */
export function loadCheckRunApps(file = CHECK_RUN_APPS_FILE) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    throw new CheckRunAppsError('the accepted check-run app list (.depot/check-run-apps.json) cannot be read');
  }
  return parseCheckRunApps(text);
}

/** True only for a check run whose app is on `apps`, a list loadCheckRunApps returned. */
export const isAcceptedApp = (run, apps) => apps.includes(run?.app?.id);

/** Why runs that came only from other apps read as missing, for a log line. */
export function otherApps(runs) {
  const ids = [...new Set(runs.map((run) => run?.app?.id ?? 'none'))];
  const known = ids.includes(JOB_TOKEN_APP_ID)
    ? ` (${JOB_TOKEN_APP_ID} is Depot Code Access: a fallback or a forgery)`
    : '';
  return `only from app ${ids.join(', ')}, not on the accepted list${known}`;
}
