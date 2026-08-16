import { TelemetryShutdownService } from './telemetry-shutdown.service';
import { shutdownPostHogLogging } from './logging';
import { shutdownPostHogTracing } from './tracing';

jest.mock('./tracing', () => ({
  shutdownPostHogTracing: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('./logging', () => ({
  shutdownPostHogLogging: jest.fn().mockResolvedValue(undefined),
}));

const mockedTracing = shutdownPostHogTracing as jest.Mock;
const mockedLogging = shutdownPostHogLogging as jest.Mock;

describe('TelemetryShutdownService', () => {
  beforeEach(() => {
    mockedTracing.mockClear().mockResolvedValue(undefined);
    mockedLogging.mockClear().mockResolvedValue(undefined);
  });

  it('shuts both exporters down on application shutdown', async () => {
    await new TelemetryShutdownService().onApplicationShutdown();
    expect(mockedTracing).toHaveBeenCalledTimes(1);
    expect(mockedLogging).toHaveBeenCalledTimes(1);
  });

  it('a tracing shutdown failure never throws and never blocks the logging shutdown', async () => {
    mockedTracing.mockRejectedValueOnce(new Error('exporter gone'));
    await expect(
      new TelemetryShutdownService().onApplicationShutdown(),
    ).resolves.toBeUndefined();
    expect(mockedLogging).toHaveBeenCalledTimes(1);
  });

  it('a logging shutdown failure never throws', async () => {
    mockedLogging.mockRejectedValueOnce(new Error('exporter gone'));
    await expect(
      new TelemetryShutdownService().onApplicationShutdown(),
    ).resolves.toBeUndefined();
  });
});
