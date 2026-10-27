import { csvCell } from 'src/common/csv-cell';

describe('csvCell (#3960)', () => {
  it('renders null and undefined as empty, and numbers and booleans as text', () => {
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
    expect(csvCell(12.5)).toBe('12.5');
    expect(csvCell(false)).toBe('false');
  });

  it.each([
    ['=1+1', "'=1+1"],
    ['+1+1', "'+1+1"],
    ['@SUM(1)', "'@SUM(1)"],
    ['\tcmd', "'\tcmd"],
  ])(
    'prefixes the would-be formula %j with a single quote',
    (input, expected) => {
      expect(csvCell(input)).toBe(expected);
    },
  );

  it('quotes a CR-led formula, because the carriage return needs quoting', () => {
    expect(csvCell('\r=1')).toBe('"\'\r=1"');
  });

  it.each([
    ['-3.25', '-3.25'],
    ['+1', '+1'],
  ])('keeps the plain signed number %s as it is', (input, expected) => {
    expect(csvCell(input)).toBe(expected);
  });

  it('quotes a comma, and doubles embedded quotes, per RFC 4180', () => {
    expect(csvCell('Shop, Inc')).toBe('"Shop, Inc"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
  });
});
