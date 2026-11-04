import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { QueryRedactingSpanProcessor } from './tracing-query-redaction';

/**
 * Runs through the real SDK rather than a hand-built span, so an SDK upgrade
 * that stops calling the hooks (or freezes attributes earlier) fails here.
 */
describe('QueryRedactingSpanProcessor', () => {
  const POSTBACK_SECRET = 'dummy-postback-secret-0001';
  const VERIFY_TOKEN = 'dummy-verify-0001';

  let exporter: InMemorySpanExporter;
  let provider: BasicTracerProvider;

  beforeEach(() => {
    exporter = new InMemorySpanExporter();
    provider = new BasicTracerProvider({
      spanProcessors: [
        new QueryRedactingSpanProcessor(),
        new SimpleSpanProcessor(exporter),
      ],
    });
  });

  afterEach(async () => {
    await provider.shutdown();
  });

  const exportedAttributes = () => {
    const spans = exporter.getFinishedSpans();
    expect(spans).toHaveLength(1);
    return spans[0].attributes;
  };

  it('given the http SERVER span of a postback > then url.query exports names with no values', () => {
    provider
      .getTracer('test')
      .startSpan('GET', {
        attributes: {
          'url.path': '/accesstrade/postback',
          'url.query': `token=${POSTBACK_SECRET}&conversion_id=1`,
        },
      })
      .end();

    const attributes = exportedAttributes();
    expect(attributes['url.query']).toBe(
      'token=[redacted]&conversion_id=[redacted]',
    );
    expect(attributes['url.path']).toBe('/accesstrade/postback');
    expect(JSON.stringify(attributes)).not.toContain(POSTBACK_SECRET);
  });

  it('given the nestjs-core request_context span > then url.full keeps the path and drops every value', () => {
    provider
      .getTracer('test')
      .startSpan('SupportWebhookController.verify', {
        attributes: {
          'http.route': '/webhooks/facebook-messenger',
          'url.full': `/webhooks/facebook-messenger?hub.mode=subscribe&hub.verify_token=${VERIFY_TOKEN}&hub.challenge=1`,
        },
      })
      .end();

    const attributes = exportedAttributes();
    expect(attributes['url.full']).toBe(
      '/webhooks/facebook-messenger?hub.mode=[redacted]&hub.verify_token=[redacted]&hub.challenge=[redacted]',
    );
    expect(attributes['http.route']).toBe('/webhooks/facebook-messenger');
    expect(JSON.stringify(attributes)).not.toContain(VERIFY_TOKEN);
  });

  it('given an outgoing client span > then an absolute url.full and a ?-prefixed url.query are redacted too', () => {
    provider
      .getTracer('test')
      .startSpan('GET', {
        attributes: {
          'url.full': 'https://partner.example/api/offers?api_key=k-1&page=2',
          'url.query': '?api_key=k-1&page=2',
        },
      })
      .end();

    const attributes = exportedAttributes();
    expect(attributes['url.full']).toBe(
      'https://partner.example/api/offers?api_key=[redacted]&page=[redacted]',
    );
    expect(attributes['url.query']).toBe('?api_key=[redacted]&page=[redacted]');
  });

  it('given a URL attribute set after the span started > then it is still redacted before export', () => {
    const span = provider.getTracer('test').startSpan('GET');
    span.setAttribute(
      'http.target',
      `/involve/postback?token=${POSTBACK_SECRET}`,
    );
    span.setAttribute(
      'http.url',
      `https://api.example/involve/postback?token=${POSTBACK_SECRET}`,
    );
    span.end();

    const attributes = exportedAttributes();
    expect(attributes['http.target']).toBe(
      '/involve/postback?token=[redacted]',
    );
    expect(attributes['http.url']).toBe(
      'https://api.example/involve/postback?token=[redacted]',
    );
    expect(JSON.stringify(attributes)).not.toContain(POSTBACK_SECRET);
  });

  it('given URL attributes with no query and unrelated attributes > then they export unchanged', () => {
    provider
      .getTracer('test')
      .startSpan('GET', {
        attributes: {
          'url.full': '/point/quest-leaderboard/abc',
          'http.request.method': 'GET',
          'http.response.status_code': 200,
        },
      })
      .end();

    expect(exportedAttributes()).toEqual({
      'url.full': '/point/quest-leaderboard/abc',
      'http.request.method': 'GET',
      'http.response.status_code': 200,
    });
  });
});
