/**
 * Which pull requests are reviewed, decided from data. main's classifier is
 * asked about the paths of the API's file list, and main's hidden-code scanner
 * reads the head blobs, fetched by SHA. Nothing from the pull request runs,
 * and no path is ever an argument of a command.
 */

import { isUtf8 } from 'node:buffer';
import { fileURLToPath } from 'node:url';

/**
 * The files of main's scripts folder that the reviewer loads. They run in the
 * review job, beside the token request credential, so each one is a protected
 * path: the reviewer never reviews a change to a file it runs.
 */
const TOOL = {
  classifier: 'risk-tier.mjs',
  config: 'risk-tier.config.json',
  scanner: 'check-hidden-code.mjs',
};
export const MAIN_TOOLS = Object.values(TOOL);

const PROTECTED_DIRS = [
  '.depot',
  '.github',
  '.claude',
  'scripts/ci',
  'scripts/ci-reviewer',
  'scripts/agent-hooks',
];

/**
 * main's recorded suites. A recorded-suite spec replays the recordings of the
 * recordings folder against a real database. The reviewer has no tool: it
 * cannot replay a recording and it cannot run a mutant, so a pass on such a
 * change would be a pass it cannot prove. That change is left to a seat
 * review. Both rules are fixed here, in main's code, and nothing in a pull
 * request can change them: the folder is the one main's planner reads
 * (RECORDED_ROOT in scripts/ci/mongo-specs.mjs), and the name is the one every
 * recorded suite of main has, on MongoDB and on Postgres.
 */
const RECORDINGS_ROOT = 'apps/api/src/test-support/recorded/';
const RECORDED_SPEC = /(?:^|\/)[^/]+\.recorded\.[a-z0-9-]+\.spec\.ts$/;

/** A reason is fixed words of main's code: lower-case words, with a colon after the first at most. */
const REASON = /^[a-z]+(?::? [a-z]+){0,5}$/;

function no(reason) {
  return { eligible: false, reason };
}

export function isProtectedPath(input) {
  if (typeof input !== 'string') return true;
  let value = input.replaceAll('\\', '/');
  while (value.startsWith('./')) value = value.slice(2);
  for (const root of PROTECTED_DIRS) {
    if (value === root || value.startsWith(`${root}/`)) return true;
  }
  if (value.startsWith('scripts/') && !value.slice('scripts/'.length).includes('/')) {
    const base = value.slice('scripts/'.length);
    if (/^risk-tier\./.test(base)) return true;
    if (MAIN_TOOLS.includes(base)) return true;
  }
  return false;
}

/**
 * True for a recording, and for a recorded-suite spec: a path whose change
 * needs a replay against a real database before anyone can call it a pass.
 */
export function needsReplay(input) {
  if (typeof input !== 'string') return true;
  return input.startsWith(RECORDINGS_ROOT) || RECORDED_SPEC.test(input);
}

/**
 * main's classifier and scanner, loaded from the checkout this file is in.
 * That checkout is main: the review job checks out nothing else.
 */
export async function loadMainTools() {
  const at = (name) => new URL(`../${name}`, import.meta.url);
  const risk = await import(at(TOOL.classifier).href);
  const hidden = await import(at(TOOL.scanner).href);
  const config = risk.loadConfig(fileURLToPath(at(TOOL.config)));
  return {
    classifyPaths: (paths) => risk.classifyPaths(paths, config),
    evaluateFounderLock: (paths) => risk.evaluateFounderLock(paths, config),
    scanText: hidden.scanText,
  };
}

/**
 * The clauses that need only the paths. `paths` holds both names of every
 * renamed file, so a rename out of a locked or higher-tier path counts as
 * touching that path. The paths are handed to main's functions as a list:
 * a path named like an option is a path.
 */
export function decidePaths(paths, tools) {
  if (!Array.isArray(paths) || paths.some((item) => typeof item !== 'string' || item.length === 0)) {
    return no('eligibility unknown');
  }
  let classified;
  let lock;
  try {
    classified = tools.classifyPaths(paths);
    lock = tools.evaluateFounderLock(paths);
  } catch {
    return no('eligibility unknown');
  }
  const tier = classified?.tier;
  if (tier !== 'low' && tier !== 'medium' && tier !== 'high') return no('eligibility unknown');
  if (typeof classified.founderLocked !== 'boolean' || typeof lock?.blocked !== 'boolean') {
    return no('eligibility unknown');
  }
  if (tier === 'high') return no('tier');
  if (classified.founderLocked) return no('founder locked');
  if (lock.blocked) {
    if (lock.reason === 'locked') return no('founder-lock');
    // main's gate reads at most 100 unique paths, and a renamed file is two.
    if (lock.reason === 'too-many-files') return no('incomplete: file cap');
    return no('eligibility unknown');
  }
  if (paths.some((item) => isProtectedPath(item))) return no('protected path');
  // A recording or a recorded-suite spec in the diff: added, changed, removed,
  // or either name of a renamed file. Code that only moves calls behind the
  // layer, and an inventory that was regenerated, are not on that list.
  if (paths.some((item) => needsReplay(item))) return no('needs replay and mutants: seat review');
  return { eligible: true };
}

/**
 * The title and the description are prose the model reads. main's scanner
 * reads them as prose too: a run of invisible characters, or a bidirectional
 * control, is text that a person who opens the pull request cannot see.
 */
export function scanDescription(title, body, scanText) {
  if (typeof title !== 'string' || typeof body !== 'string' || typeof scanText !== 'function') {
    return no('eligibility unknown');
  }
  try {
    for (const [name, text] of [['title.md', title], ['description.md', body]]) {
      const findings = scanText(name, text);
      if (!Array.isArray(findings)) return no('eligibility unknown');
      if (findings.length > 0) return no('hidden text in description');
    }
  } catch {
    return no('eligibility unknown');
  }
  return { eligible: true };
}

/** The reason an error of the reader carries, when it is one of main's fixed reasons. */
function readerReason(error) {
  const reason = error?.reason;
  return typeof reason === 'string' && REASON.test(reason) ? reason : 'error: github';
}

/**
 * main's hidden-code scanner on the head content of every changed file. The
 * content is fetched by its blob SHA and scanned as data. The scanner's rules
 * depend on the name of a file, so a renamed file is scanned under its new
 * name and under its old one, and a file whose lines did not change is still
 * scanned under the name it has now. Content that is not text ends the review:
 * the scan runs first, so a NUL byte in a file node loads is reported as what
 * it is.
 */
export async function scanHeadBlobs(files, readBlob, scanText) {
  if (!Array.isArray(files) || typeof readBlob !== 'function' || typeof scanText !== 'function') {
    return no('eligibility unknown');
  }
  for (const file of files) {
    if (typeof file?.path !== 'string' || (file.previousPath !== null && typeof file.previousPath !== 'string')) {
      return no('eligibility unknown');
    }
    // A removed file has no head content.
    if (!file.head) continue;
    let bytes;
    try {
      bytes = await readBlob(file.head.sha);
    } catch (error) {
      return no(readerReason(error));
    }
    if (!Buffer.isBuffer(bytes)) return no('error: github');
    const names = file.previousPath === null ? [file.path] : [file.path, file.previousPath];
    try {
      const text = bytes.toString('utf8');
      for (const name of names) {
        const findings = scanText(name, text);
        if (!Array.isArray(findings)) return no('eligibility unknown');
        if (findings.length > 0) return no('hidden code');
      }
    } catch {
      return no('eligibility unknown');
    }
    if (bytes.includes(0) || !isUtf8(bytes)) return no('incomplete: binary');
  }
  return { eligible: true };
}
