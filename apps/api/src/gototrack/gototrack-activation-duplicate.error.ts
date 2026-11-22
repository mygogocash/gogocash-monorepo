/**
 * The activation collection refused a second row for the same
 * (user, detection_event) pair (#6398 Part 6). The adapter maps the store's
 * duplicate-key error to this class so the service never reads error code 11000.
 */
export class GototrackActivationDuplicateError extends Error {
  constructor(options?: { cause?: unknown }) {
    super('GoGoTrack activation row already exists for this detection event.');
    this.name = 'GototrackActivationDuplicateError';
    if (options && 'cause' in options) {
      Object.defineProperty(this, 'cause', {
        value: options.cause,
        writable: true,
        configurable: true,
        enumerable: false,
      });
    }
  }
}
