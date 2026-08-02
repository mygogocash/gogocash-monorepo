import { sanitiseLogUrl } from './sanitise-log-url';

describe('sanitiseLogUrl', () => {
  it('given a url with no query > returns it unchanged', () => {
    expect(sanitiseLogUrl('/involve/postback')).toBe('/involve/postback');
  });

  it('given a postback token > redacts the value but keeps the name', () => {
    expect(sanitiseLogUrl('/involve/postback?token=s3cr3t')).toBe(
      '/involve/postback?token=[redacted]',
    );
  });

  it('given several params > redacts every value', () => {
    expect(
      sanitiseLogUrl('/involve/postback?token=s3cr3t&conversion_id=99'),
    ).toBe('/involve/postback?token=[redacted]&conversion_id=[redacted]');
  });

  it('given a valueless param > still redacts it', () => {
    expect(sanitiseLogUrl('/x?token')).toBe('/x?token=[redacted]');
  });

  it('given an empty query > drops the dangling separator', () => {
    expect(sanitiseLogUrl('/x?')).toBe('/x');
  });

  it('never returns a string containing the original secret', () => {
    expect(sanitiseLogUrl('/involve/postback?token=s3cr3t')).not.toContain(
      's3cr3t',
    );
  });
});
