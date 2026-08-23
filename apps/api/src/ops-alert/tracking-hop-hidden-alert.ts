import { Logger } from '@nestjs/common';

import { digestOf } from './occurrence-digest';
import type { OpsAlertService } from './ops-alert.service';

const logger = new Logger('TrackingHopHiddenAlert');
const MAX_NAMED = 25;

export async function dispatchTrackingHopHiddenAlert(
  opsAlerts: OpsAlertService | undefined,
  input: { count: number; names: readonly string[]; reference: string },
): Promise<void> {
  if (!opsAlerts || input.count <= 0) return;
  try {
    const cleaned = input.names.map((name) => name.trim()).filter(Boolean);
    const named = cleaned.slice(0, MAX_NAMED);
    const extra = cleaned.length - named.length;
    const items =
      extra > 0 ? `${named.join(', ')}, and ${extra} more` : named.join(', ');
    await opsAlerts.dispatch({
      event: 'ops.affiliate.tracking_hop_hidden_batch',
      occurrenceId: digestOf([input.reference, String(input.count)]),
      vars: {
        count: String(input.count),
        items,
        reference: input.reference,
      },
      batchSize: input.count,
    });
  } catch (error) {
    logger.warn(
      `tracking hop hidden ops alert failed: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}
