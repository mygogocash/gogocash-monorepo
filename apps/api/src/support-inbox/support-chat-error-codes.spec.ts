import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { SUPPORT_CHAT_ERROR_CODES } from '@gogocash/contracts';

/**
 * Plan 2026-09-27 §5: clients map the `code` of a support error body to
 * localized copy, from the shared `SUPPORT_CHAT_ERROR_CODES` list. A code the
 * API sends but the contract does not list reaches the app as an unknown
 * error, so every coded HTTP error in this module must be in that list.
 */
describe('support chat error codes', () => {
  const sources = readdirSync(__dirname).filter(
    (name) => name.endsWith('.ts') && !name.endsWith('.spec.ts'),
  );
  // `codedError(409, 'CODE', …)` and `{ statusCode, code: 'CODE', … }`
  // bodies. Internal Error classes (`readonly code = …`) are not HTTP bodies.
  const patterns = [
    /codedError\(\s*\d+,\s*'([A-Z][A-Z0-9_]+)'/g,
    /\bcode:\s*'([A-Z][A-Z0-9_]+)'/g,
  ];
  const emitted = new Map<string, string>();
  for (const name of sources) {
    const text = readFileSync(join(__dirname, name), 'utf8');
    for (const pattern of patterns) {
      for (const match of text.matchAll(pattern)) {
        if (!emitted.has(match[1])) emitted.set(match[1], name);
      }
    }
  }

  it('finds the coded errors this module sends', () => {
    expect(emitted.get('SUPPORT_CHAT_DISABLED')).toBe(
      'support-chat-enabled.ts',
    );
    expect(emitted.get('SUPPORT_THREAD_GONE')).toBe('support-chat.service.ts');
    // #4273: the v2 inbox's block, refused on LINE and Messenger chats.
    expect(emitted.get('THREAD_BLOCK_FORBIDDEN')).toBe(
      'support-inbox.service.ts',
    );
  });

  it('lists every one of them in the shared contract', () => {
    const listed = new Set<string>(SUPPORT_CHAT_ERROR_CODES);
    const missing = [...emitted]
      .filter(([code]) => !listed.has(code))
      .map(([code, file]) => `${code} (${file})`);
    expect(missing).toEqual([]);
  });
});
