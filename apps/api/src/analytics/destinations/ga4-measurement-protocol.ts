import { Logger } from '@nestjs/common';

export interface GA4MeasurementProtocolConfig {
  measurementId?: string;
  apiSecret?: string;
}

export class GA4MeasurementProtocolDestination {
  private readonly logger = new Logger(GA4MeasurementProtocolDestination.name);
  private readonly measurementId = process.env.GA4_MEASUREMENT_ID;
  private readonly apiSecret = process.env.GA4_API_SECRET;

  async sendEvent(
    distinctId: string,
    event: string,
    properties: Record<string, unknown> = {},
  ): Promise<void> {
    if (!this.measurementId || !this.apiSecret) {
      return;
    }

    const endpoint = `https://www.google-analytics.com/mp/collect?measurement_id=${this.measurementId}&api_secret=${this.apiSecret}`;

    const clientId = properties.client_id
      ? String(properties.client_id)
      : distinctId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 36) || 'anonymous';

    const payload = {
      client_id: clientId,
      user_id: distinctId,
      events: [
        {
          name: event.slice(0, 40).replace(/[^a-zA-Z0-9_]/g, '_'),
          params: {
            ...properties,
            engagement_time_msec: 100,
          },
        },
      ],
    };

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        this.logger.warn(
          `GA4 Measurement Protocol error: HTTP ${response.status}`,
        );
      }
    } catch (error) {
      this.logger.warn(
        `Failed to send GA4 Measurement Protocol event ${event}: ${
          error instanceof Error ? error.message : 'Unknown error'
        }`,
      );
    }
  }
}
