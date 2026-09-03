import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export type ExternalHeartbeatResult = 'pinged' | 'skipped' | 'failed';

/** Long enough for a round trip, short enough never to hold a cron tick open. */
const PING_TIMEOUT_MS = 5_000;

/**
 * The outside half of the dead man's switch.
 *
 * `SchedulerHealthyDigestService` sends a daily "everything is running fine"
 * note so that its ABSENCE is the warning. That only works if a person notices
 * an email that did not arrive — which is a poor thing to rely on, and gets
 * worse the longer nothing goes wrong.
 *
 * This closes it. Every time the note is genuinely sent, we ping an outside
 * monitor. The monitor expects to hear from us daily and raises the alarm when
 * it does not. It runs on somebody else's infrastructure, so it still works in
 * the one case none of our own alarms survive: our machine is gone.
 *
 * Deliberately vendor-neutral — it POSTs to whatever https URL is configured.
 * Any heartbeat monitor that accepts a URL ping works, and switching provider
 * is an environment-variable change, not a code change.
 */
@Injectable()
export class ExternalHeartbeatService {
  private readonly logger = new Logger(ExternalHeartbeatService.name);

  constructor(private readonly config: ConfigService) {}

  /**
   * Never throws and never returns a rejected promise.
   *
   * This is the last step of a job whose real work is already done. An error
   * escaping here would be reported as a failed digest tick — turning a missed
   * ping into a false report that the note itself failed.
   */
  async ping(): Promise<ExternalHeartbeatResult> {
    const url = (
      this.config.get<string>('env.OPS_HEARTBEAT_PING_URL') ?? ''
    ).trim();
    if (!url) return 'skipped';

    // https only. The URL carries the credential in its path, so plain http
    // would put it on the wire in clear text; anything unparseable is a
    // configuration mistake, not a reason to post somewhere unverified.
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      this.logger.warn(
        'OPS_HEARTBEAT_PING_URL is not a valid URL; skipping the heartbeat ping.',
      );
      return 'skipped';
    }
    if (parsed.protocol !== 'https:') {
      this.logger.warn(
        'OPS_HEARTBEAT_PING_URL is not https; skipping the heartbeat ping.',
      );
      return 'skipped';
    }

    try {
      const res = await fetch(url, {
        method: 'POST',
        signal: AbortSignal.timeout(PING_TIMEOUT_MS),
      });
      if (!res.ok) {
        // Status only. The URL is the credential and the monitor echoes nothing
        // worth keeping, so neither goes in the log line.
        this.logger.warn(
          `Heartbeat monitor rejected the ping with status ${res.status}.`,
        );
        return 'failed';
      }
      return 'pinged';
    } catch (error) {
      // The error message can contain the URL — Node puts the request target in
      // connection errors — so the message is NOT logged. Losing the detail is
      // the cheaper mistake: a missed ping raises the outside alarm within the
      // hour, while a leaked URL lets anyone silence it for good.
      this.logger.warn(
        `Heartbeat ping did not complete (${
          error instanceof Error ? error.name : 'unknown error'
        }). The outside monitor will report this as a missed check-in.`,
      );
      return 'failed';
    }
  }
}
