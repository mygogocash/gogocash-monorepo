import { evaluatePartnerIngestStatus } from './partner-status-gate';

describe('evaluatePartnerIngestStatus > given PartnerApp.status', () => {
  it('given suspended > then blocks sandbox and live credentials', () => {
    expect(evaluatePartnerIngestStatus('suspended', 'sandbox').allowed).toBe(
      false,
    );
    expect(evaluatePartnerIngestStatus('suspended', 'live').allowed).toBe(
      false,
    );
  });

  it('given draft > then blocks sandbox and live credentials', () => {
    expect(evaluatePartnerIngestStatus('draft', 'sandbox').allowed).toBe(false);
    expect(evaluatePartnerIngestStatus('draft', 'live').allowed).toBe(false);
  });

  it('given sandbox status + live credential > then blocks (status/env mismatch)', () => {
    const result = evaluatePartnerIngestStatus('sandbox', 'live');
    expect(result.allowed).toBe(false);
    if (result.allowed === false) {
      expect(result.message).toMatch(/sandbox status/i);
    }
  });

  it('given sandbox status + sandbox credential > then allows dry-run ingest', () => {
    expect(evaluatePartnerIngestStatus('sandbox', 'sandbox').allowed).toBe(
      true,
    );
  });

  it('given live status > then allows sandbox and live credentials', () => {
    expect(evaluatePartnerIngestStatus('live', 'sandbox').allowed).toBe(true);
    expect(evaluatePartnerIngestStatus('live', 'live').allowed).toBe(true);
  });

  it('given missing status > then fails closed', () => {
    expect(evaluatePartnerIngestStatus(undefined, 'live').allowed).toBe(false);
    expect(evaluatePartnerIngestStatus(null, 'sandbox').allowed).toBe(false);
  });
});
