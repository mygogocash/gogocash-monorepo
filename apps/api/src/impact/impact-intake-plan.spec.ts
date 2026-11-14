import {
  IMPACT_FALLBACK_CURRENCY,
  planImpactIntake,
  seedImpactOffersFromCsv,
  seedPathFor,
  type ImpactIntakeRow,
} from './impact-offer-seed';

/*
 * Intake from any Impact "My Brands" export. The columns are read by header
 * name (the 6 Sep file read them by position), a missing required column stops
 * the run with a clear message, and each programme takes its own currency from
 * the file when the file has one. USD is only a stated fallback, and every row
 * that used it is marked.
 */

const HEADER =
  'Advertiser URL,Advertiser Category,Program ID,Program Name,Contract Status,Tracking Link,Allows Deep Linking,Payout';
const POPAI =
  'https://www.popai.pro,Website Hosting,50251,PopAi AI Sheets,Active,https://sheetspopaipro.sjv.io/c/6999675/3834578/50251,true,35%';
const METRO =
  'https://www.metrox.app,Apps,48310,METRO X,Active,https://515llc.sjv.io/c/6999675/3779534/48310,true,iOS App: 30%';
// Not an Impact host and without this account's click path. (This account's
// click path on a brand vanity host is valid by design, so a host swap alone
// would not make a row untrusted.)
const UNTRUSTED = POPAI.replace(
  'https://sheetspopaipro.sjv.io/c/6999675/3834578/50251',
  'https://evil.example/click',
);

const csvOf = (...lines: string[]): string => lines.join('\n');

/** One word per row: `candidate`, or `<skipped|refused>:<reason>`. */
const verdicts = (rows: ImpactIntakeRow[]): string[] =>
  rows.map(({ decision }) =>
    decision.kind === 'candidate'
      ? 'candidate'
      : `${decision.kind}:${decision.reason}`,
  );

/** The currency and where it came from, for each row that would be written. */
const currencies = (rows: ImpactIntakeRow[]) =>
  rows.flatMap(({ decision }) =>
    decision.kind === 'candidate'
      ? [[decision.offer.currency, decision.currencySource]]
      : [],
  );

describe('header-based read', () => {
  it('reads each column by its header name, whatever the order', () => {
    const reordered = csvOf(
      'Payout,Program Name,Tracking Link,Program ID,Contract Status,Advertiser Category,Advertiser URL,Allows Deep Linking',
      '35%,PopAi AI Sheets,https://sheetspopaipro.sjv.io/c/6999675/3834578/50251,50251,Active,Website Hosting,https://www.popai.pro,true',
    );
    expect(seedImpactOffersFromCsv(reordered).offers).toHaveLength(1);
    expect(seedImpactOffersFromCsv(reordered)).toEqual(
      seedImpactOffersFromCsv(csvOf(HEADER, POPAI)),
    );
  });

  it('ignores header case and padding, a byte order mark, CRLF line ends and extra columns', () => {
    const bom = String.fromCharCode(0xfeff);
    const messy = [
      `${bom} program id , PROGRAM   NAME,Contract Status,Tracking Link,Payout,Advertiser URL,Advertiser Category,Allows Deep Linking,Notes`,
      '50251,PopAi AI Sheets,Active,https://sheetspopaipro.sjv.io/c/6999675/3834578/50251,35%,https://www.popai.pro,Website Hosting,true,anything',
    ].join('\r\n');
    expect(seedImpactOffersFromCsv(messy)).toEqual(
      seedImpactOffersFromCsv(csvOf(HEADER, POPAI)),
    );
  });

  it('trims every cell, the last one included, so a padded Active still counts as Active', () => {
    const padded =
      '  https://www.popai.pro , Website Hosting , 50251 , PopAi AI Sheets , Active , https://sheetspopaipro.sjv.io/c/6999675/3834578/50251 , true , 35%  ';
    expect(seedImpactOffersFromCsv(csvOf(HEADER, padded))).toEqual(
      seedImpactOffersFromCsv(csvOf(HEADER, POPAI)),
    );
  });

  it('fails clearly on a missing required column, naming it and the columns found', () => {
    const noCategory = csvOf(
      'Advertiser URL,Program ID,Program Name,Contract Status,Tracking Link,Allows Deep Linking,Payout',
      'https://www.popai.pro,50251,PopAi AI Sheets,Active,https://sheetspopaipro.sjv.io/c/6999675/3834578/50251,true,35%',
    );
    expect(() => planImpactIntake(noCategory)).toThrow(
      new Error(
        'Impact export is missing required column(s): "Advertiser Category". Columns found: "Advertiser URL", "Program ID", "Program Name", "Contract Status", "Tracking Link", "Allows Deep Linking", "Payout".',
      ),
    );
  });

  it('refuses a file where a required column appears twice, rather than pick one', () => {
    expect(() =>
      planImpactIntake(csvOf(`${HEADER},payout`, `${POPAI},40%`)),
    ).toThrow(
      new Error('Impact export has more than one "Payout" column. Keep one.'),
    );
  });

  it('refuses a file with no header row', () => {
    expect(() => planImpactIntake('')).toThrow(
      new Error('The export has no header row.'),
    );
  });

  it('refuses a row whose cell count is not the header count instead of shifting its columns', () => {
    const { rows } = planImpactIntake(
      csvOf(
        HEADER,
        `${POPAI},stray cell`,
        'https://www.metrox.app,Apps,48310,METRO X,Active',
        METRO,
      ),
    );
    expect(rows.map((r) => [r.row, r.programId])).toEqual([
      [2, '50251'],
      [3, '48310'],
      [4, '48310'],
    ]);
    expect(verdicts(rows)).toEqual([
      'refused:malformed_row',
      'refused:malformed_row',
      'candidate',
    ]);
  });

  it('counts rows as a spreadsheet does: blank lines and multi-line cells keep the numbering', () => {
    const multiLine =
      'https://www.metrox.app,Apps,48310,METRO X,Active,https://515llc.sjv.io/c/6999675/3779534/48310,true,"Online Sale: 30%\nSign-Up: $0.10"';
    const { rows } = planImpactIntake(
      csvOf(HEADER, '', multiLine, '  ', POPAI),
    );
    expect(rows.map((r) => [r.row, r.programId])).toEqual([
      [3, '48310'],
      [5, '50251'],
    ]);
  });
});

describe('what a row becomes', () => {
  it('skips a contract that is not Active and refuses an Active row that fails a safety check', () => {
    const { rows } = planImpactIntake(
      csvOf(
        HEADER,
        POPAI.replace(',Active,', ',Pending,'),
        UNTRUSTED,
        POPAI.replace('50251,PopAi AI Sheets', 'abc,PopAi AI Sheets'),
        POPAI.replace('PopAi AI Sheets', ' '),
        METRO,
      ),
    );
    expect(verdicts(rows)).toEqual([
      'skipped:not_active',
      'refused:untrusted_tracking_host',
      'refused:invalid_program_id',
      'refused:missing_name',
      'candidate',
    ]);
  });

  it('keeps the first of two Active rows for one Program ID and skips the later one', () => {
    const { rows } = planImpactIntake(csvOf(HEADER, POPAI, METRO, POPAI));
    expect(verdicts(rows)).toEqual([
      'candidate',
      'candidate',
      'skipped:duplicate_program_id',
    ]);
  });

  it('does not let a refused row block a later valid row with the same Program ID', () => {
    const { rows } = planImpactIntake(csvOf(HEADER, UNTRUSTED, POPAI));
    expect(verdicts(rows)).toEqual([
      'refused:untrusted_tracking_host',
      'candidate',
    ]);
  });
});

describe('currency per programme', () => {
  const WITH_CURRENCY = `${HEADER},Currency`;

  it('takes each programme currency from the file in upper case, and falls back to USD on a blank cell', () => {
    const plan = planImpactIntake(
      csvOf(
        WITH_CURRENCY,
        `${POPAI},THB`,
        `${METRO.replace('48310', '1')},eur`,
        `${METRO},`,
      ),
    );
    expect(IMPACT_FALLBACK_CURRENCY).toBe('USD');
    expect(plan.currencyColumn).toBe('Currency');
    expect(currencies(plan.rows)).toEqual([
      ['THB', 'file'],
      ['EUR', 'file'],
      ['USD', 'fallback'],
    ]);
  });

  it('falls back to USD on every row when the file has no currency column, and says there is none', () => {
    const plan = planImpactIntake(csvOf(HEADER, POPAI, METRO));
    expect(plan.currencyColumn).toBeNull();
    expect(currencies(plan.rows)).toEqual([
      ['USD', 'fallback'],
      ['USD', 'fallback'],
    ]);
  });

  it.each(['US Dollar', '$', 'US', 'USDX', 'U5D', 'Thai Baht (THB)'])(
    'refuses %j as a currency instead of writing USD for a programme that said otherwise',
    (cell) => {
      const { rows } = planImpactIntake(
        csvOf(WITH_CURRENCY, `${POPAI},"${cell}"`),
      );
      expect(verdicts(rows)).toEqual(['refused:invalid_currency']);
    },
  );

  it('reads a Currency column that comes first, and one named in another case', () => {
    const first = planImpactIntake(csvOf(`Currency,${HEADER}`, `THB,${POPAI}`));
    expect(first.currencyColumn).toBe('Currency');
    expect(currencies(first.rows)).toEqual([['THB', 'file']]);
    const lower = planImpactIntake(csvOf(`${HEADER},currency`, `${POPAI},SGD`));
    expect(lower.currencyColumn).toBe('currency');
    expect(currencies(lower.rows)).toEqual([['SGD', 'file']]);
  });

  it('refuses a file with two Currency columns, rather than guess which is right', () => {
    expect(() =>
      planImpactIntake(csvOf(`${WITH_CURRENCY},currency`, `${POPAI},THB,USD`)),
    ).toThrow(
      new Error('Impact export has more than one "Currency" column. Keep one.'),
    );
  });
});

describe('seedPathFor', () => {
  it('puts the seed JSON next to the export, named after it, never on the committed 6 Sep seed', () => {
    expect(seedPathFor('/data/in/impact-my-brands-2026-11-14.csv')).toBe(
      '/data/in/impact-my-brands-2026-11-14.seed.json',
    );
    expect(seedPathFor('/data/in/export')).toBe('/data/in/export.seed.json');
  });
});
