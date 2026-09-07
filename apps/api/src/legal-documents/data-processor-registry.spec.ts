import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { currentPrivacyNoticeMarkdown } from '../../../app/src/legal/currentPrivacyNoticeMarkdown';
import {
  DATA_PROCESSORS,
  processorNameTokens,
  type DataProcessor,
} from './data-processor-registry';

/** Repo root, from apps/api/src/legal-documents. */
const REPO_ROOT = join(__dirname, '..', '..', '..', '..');

const notice = currentPrivacyNoticeMarkdown.toLowerCase();

function isNamedInNotice(processor: DataProcessor): boolean {
  return processorNameTokens(processor).some((token) =>
    notice.includes(token.toLowerCase()),
  );
}

/**
 * #2231 — the processor table drifted behind the code and nothing turned red.
 *
 * These tests pin the bundled / live 3.2 notice. New processors still need
 * either a notice name or an explicit waiver.
 */
describe('data processor registry', () => {
  it('registers no processor twice', () => {
    const names = DATA_PROCESSORS.map((p) => p.name);
    expect(names).toHaveLength(new Set(names).size);
  });

  /** A registry pointing at deleted code is worse than no registry. */
  it('every registered integration path still exists', () => {
    const missing = DATA_PROCESSORS.filter(
      (p) => !existsSync(join(REPO_ROOT, p.integration)),
    ).map((p) => `${p.name} -> ${p.integration}`);
    expect(missing).toEqual([]);
  });

  it('every processor states what it receives', () => {
    const vague = DATA_PROCESSORS.filter(
      (p) => p.receives.trim().length < 10,
    ).map((p) => p.name);
    expect(vague).toEqual([]);
  });

  /** Marking something disclosed that the notice never names is the original bug. */
  it('every processor marked disclosed is actually named in the live notice', () => {
    const lying = DATA_PROCESSORS.filter(
      (p) => p.disclosure.state === 'disclosed' && !isNamedInNotice(p),
    ).map((p) => p.name);
    expect(lying).toEqual([]);
  });

  /** No silent waivers: an undisclosed processor must cite its tracking issue. */
  it('every undisclosed processor cites a tracking issue', () => {
    const untracked = DATA_PROCESSORS.filter(
      (p) =>
        p.disclosure.state === 'undisclosed' &&
        !/#\d+/.test(p.disclosure.trackedBy),
    ).map((p) => p.name);
    expect(untracked).toEqual([]);
  });

  /**
   * Forward guard: if a processor is still waived but already named in the
   * live notice, the waiver is stale and must flip to `disclosed`.
   */
  it('no undisclosed processor is already named in the notice', () => {
    const shouldFlip = DATA_PROCESSORS.filter(
      (p) => p.disclosure.state === 'undisclosed' && isNamedInNotice(p),
    ).map((p) => p.name);
    expect(shouldFlip).toEqual([]);
  });

  /**
   * After Privacy Notice 3.2 published, the #2231 set is disclosed. Adding a
   * new outbound processor without a notice name or a waiver fails here.
   */
  it('pins the live undisclosed set to empty after 3.2', () => {
    const undisclosedNames = DATA_PROCESSORS.filter(
      (p) => p.disclosure.state === 'undisclosed',
    )
      .map((p) => p.name)
      .sort();
    expect(undisclosedNames).toEqual([]);
  });
});
