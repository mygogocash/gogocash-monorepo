import { Logger } from '@nestjs/common';
import { registerAs } from '@nestjs/config';
import {
  resolveDataStoreConfig,
  type ResolvedDataStoreConfig,
} from './data-store.config';

const logger = new Logger('EnvConfig');

/** Ops mailbox that receives internal operations alerts. */
const DEFAULT_OPS_ALERT_EMAIL = 'info@gogocash.co';

function validateEnv(): ResolvedDataStoreConfig {
  const missingInProd: string[] = [];
  if (!process.env.MONGO_URI) missingInProd.push('MONGO_URI');
  if (!process.env.JWT_SECRET) missingInProd.push('JWT_SECRET');

  // Shape, not presence: the default below means this is never unset, so the
  // only realistic failure is an override that is not an address (a bare mailbox
  // name, or a comma-separated list Resend would reject as one `to`). Fan-out
  // belongs in the mailbox, not in this app.
  const opsAlertEmail = process.env.OPS_ALERT_EMAIL?.trim();
  if (
    opsAlertEmail !== undefined &&
    !/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(opsAlertEmail)
  ) {
    missingInProd.push('OPS_ALERT_EMAIL (must be a single email address)');
  }

  if (process.env.NODE_ENV === 'production' && missingInProd.length > 0) {
    logger.error(
      `CRITICAL: Missing required production environment variables: ${missingInProd.join(', ')}`,
    );
  }

  try {
    return resolveDataStoreConfig(process.env);
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : 'Invalid data-store configuration';
    logger.error(message);
    throw error;
  }
}

export default registerAs('env', () => {
  const dataStore = validateEnv();

  return {
    PORT: process.env.PORT || 8080,
    DATA_STORE: dataStore.store,
    POSTGRES_PRODUCTION_ENABLED: dataStore.postgresProductionEnabled,
    POSTGRES_POOL_SIZE: dataStore.postgres?.poolSize,
    POSTGRES_STATEMENT_TIMEOUT_MS: dataStore.postgres?.statementTimeoutMs,
    POSTGRES_IDLE_IN_TRANSACTION_TIMEOUT_MS:
      dataStore.postgres?.idleInTransactionTimeoutMs,
    /**
     * Outside heartbeat monitor pinged after the daily "everything is running
     * fine" note is sent. Unset means no ping, which is the default everywhere
     * except production — a ping from a laptop would tell the monitor
     * production is alive when it is not.
     */
    OPS_HEARTBEAT_PING_URL: process.env.OPS_HEARTBEAT_PING_URL,
    MONGO_URI: process.env.MONGO_URI,
    JWT_SECRET: process.env.JWT_SECRET,
    JWT_ADMIN_SECRET: process.env.JWT_ADMIN_SECRET,
    INVOLVE_SECRET: process.env.INVOLVE_SECRET,
    INVOLVE_TRACKING_HOSTS: process.env.INVOLVE_TRACKING_HOSTS,
    /** Optimise Media affiliate network (loaded from Google Secret Manager in prod/staging). */
    OPTIMISE_API_KEY: process.env.OPTIMISE_API_KEY,
    OPTIMISE_CONTACT_ID: process.env.OPTIMISE_CONTACT_ID || '2442123',
    OPTIMISE_AGENCY_ID: process.env.OPTIMISE_AGENCY_ID,
    OPTIMISE_API_BASE:
      process.env.OPTIMISE_API_BASE ||
      'https://public.api.optimisemedia.com/v1',
    OPTIMISE_TRACKING_HOSTS: process.env.OPTIMISE_TRACKING_HOSTS,
    /**
     * Accesstrade Global affiliate network.
     */
    ACCESSTRADE_USERNAME: process.env.ACCESSTRADE_USERNAME,
    ACCESSTRADE_PASSWORD: process.env.ACCESSTRADE_PASSWORD,
    ACCESSTRADE_SITE_ID: process.env.ACCESSTRADE_SITE_ID,
    ACCESSTRADE_API_BASE:
      process.env.ACCESSTRADE_API_BASE || 'https://gurkha.accesstrade.in.th',
    ACCESSTRADE_TRACKING_HOSTS: process.env.ACCESSTRADE_TRACKING_HOSTS,
    /**
     * Impact.com affiliate network (skeleton).
     * Mint/postback stay gated until ≥1 Active Impact contract — set
     * IMPACT_ACTIVE_CONTRACT_GATE=1 only after portal proof. See
     * knowledge/cashback/impact-source.md.
     */
    IMPACT_ACCOUNT_SID: process.env.IMPACT_ACCOUNT_SID,
    IMPACT_AUTH_TOKEN: process.env.IMPACT_AUTH_TOKEN,
    IMPACT_ACTIVE_CONTRACT_GATE: process.env.IMPACT_ACTIVE_CONTRACT_GATE,
    // Email (Resend)
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    MAIL_FROM: process.env.MAIL_FROM || 'GoGoCash <noreply@gogocash.co>',
    // Recipient for internal operations alerts (new withdrawal requests, offers
    // awaiting review). Single-valued on purpose: info@gogocash.co is a
    // distribution mailbox, so adding recipients is a mailbox change, which keeps
    // one ledger row and one idempotency key per occurrence.
    OPS_ALERT_EMAIL: process.env.OPS_ALERT_EMAIL || DEFAULT_OPS_ALERT_EMAIL,
    // Public https URL of the logo rendered in branded transactional emails.
    // Must be reachable by recipients' mail clients; defaults to the R2 public
    // bucket (R2_PUBLIC_BASE_URL) path where the logo is published.
    EMAIL_LOGO_URL:
      process.env.EMAIL_LOGO_URL ||
      'https://media.gogocash.co/email/gogocash-logo.png',
    LINE_CHANNEL_ID: process.env.LINE_CHANNEL_ID,
    // LINE Login channel for the Play store SDK. Mini-app LIFF keeps
    // LINE_CHANNEL_ID (LIFF numeric prefix). Both client_ids are accepted.
    LINE_NATIVE_CHANNEL_ID: process.env.LINE_NATIVE_CHANNEL_ID,
    ADMIN_APP_URL: process.env.ADMIN_APP_URL || 'https://admin.gogocash.co',
    WEB_URL: process.env.WEB_APP_URL,
  };
});
