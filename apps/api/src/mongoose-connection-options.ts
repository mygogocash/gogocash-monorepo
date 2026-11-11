import type { ConnectOptions } from 'mongoose';

/**
 * Shared by AppModule and the quest provisional-score operator runtime.
 * The sanitizeFilter proof spec spreads this same object.
 * Do not call `mongoose.set`: that would flip every script and e2e connection.
 */
export const mongooseConnectionOptions = {
  sanitizeFilter: true,
} as const satisfies Pick<ConnectOptions, 'sanitizeFilter'>;
