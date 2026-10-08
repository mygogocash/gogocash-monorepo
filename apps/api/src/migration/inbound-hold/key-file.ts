import {
  closeSync,
  constants,
  fstatSync,
  openSync,
  readFileSync,
} from 'node:fs';

import { parseHoldKey } from './crypto';
import { InboundHoldError } from './hold';

/**
 * Read the 32-byte hold key from a regular 0600 file of ≥ 64 hex characters.
 * Same custody shape as the parity / precheck HMAC key files. The path and
 * the key are never returned to callers as loggable strings beyond the Buffer.
 */
export function readHoldKeyFile(path: string | undefined): Buffer {
  if (!path) {
    throw new InboundHoldError(
      'HOLD_KEY_MISSING',
      'INBOUND_HOLD_KEY_FILE is required when the hold is on.',
    );
  }
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile()) {
      throw new InboundHoldError(
        'HOLD_KEY_MISSING',
        'INBOUND_HOLD_KEY_FILE must be a regular file.',
      );
    }
    if ((stat.mode & 0o077) !== 0) {
      throw new InboundHoldError(
        'HOLD_KEY_MISSING',
        'INBOUND_HOLD_KEY_FILE must be mode 0600.',
      );
    }
    const hex = readFileSync(fd, 'utf8');
    return parseHoldKey(hex);
  } catch (error) {
    if (error instanceof InboundHoldError) throw error;
    throw new InboundHoldError(
      'HOLD_KEY_MISSING',
      'INBOUND_HOLD_KEY_FILE could not be read.',
    );
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
