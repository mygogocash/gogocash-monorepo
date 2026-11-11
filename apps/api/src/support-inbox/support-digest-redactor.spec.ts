import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  DIGEST_MESSAGE_MAX_CHARS,
  ictHour,
  redactDigestText,
} from './support-digest-redactor';

/** Every ASCII or Thai digit that is left in a redacted text. */
const digitsIn = (text: string): string => text.replace(/[^0-9๐-๙]/g, '');

/**
 * The first 6-character piece of `sample` that still stands in `output`, with
 * spacing, dashes and case ignored. A masked value leaves none of its pieces.
 */
function leakedPiece(output: string, sample: string): string | null {
  const squash = (value: string): string =>
    value.toLowerCase().replace(/[^\p{L}\p{N}@]/gu, '');
  const out = squash(output);
  const core = squash(sample);
  for (let i = 0; i + 6 <= core.length; i += 1) {
    const piece = core.slice(i, i + 6);
    if (out.includes(piece)) return piece;
  }
  return null;
}

/** A small seeded generator, so a random test fails the same way every run. */
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('redactDigestText (#4919 task 1, design doc §5.3)', () => {
  describe('what it keeps', () => {
    it.each([
      'I did not receive my cashback from Shopee',
      'ยังไม่ได้รับเงินคืนจาก Lazada เลยค่ะ',
      'iOS 18.1 on iPhone 15, app version 1.0.12, opened from the LINE Mini App',
      'Android 15, TikTok Shop order placed on 2026-11-02, GoGoCash 1.0.12',
      'I paid 1,250 baht for 3 items; the shop said 5/11 would be fine',
      'ขอบคุณค่ะ ช่วยตรวจสอบให้หน่อยนะคะ',
      'I transferred to SCB yesterday and to Kasikorn today',
      'I bought it on shopee.co.th yesterday',
      'iOS 18, Android 15, LINE Mini App, 1.0.12, Shopee, Lazada, TikTok Shop, Agoda, Trip.com',
    ])('leaves %p unchanged', (text) => {
      expect(redactDigestText(text)).toBe(text);
    });

    it('collapses whitespace and trims', () => {
      expect(redactDigestText('  a \n\n b\t\tc  ')).toBe('a b c');
    });

    it('removes control characters, so a message cannot forge a log line', () => {
      const out = redactDigestText('x\u0000y\u001bz\u007fw\r\nlevel=error');
      for (const ch of out) {
        const code = ch.charCodeAt(0);
        expect(code >= 32 && code !== 127).toBe(true);
      }
    });

    it.each([undefined, null, 42, {}, [], true, NaN])(
      'returns an empty string for %p, which is not text',
      (value) => {
        expect(redactDigestText(value)).toBe('');
      },
    );
  });

  describe('emails', () => {
    it('masks an email as [email]', () => {
      expect(
        redactDigestText('email me at somchai.jaidee@gmail.com thanks'),
      ).toBe('email me at [email] thanks');
    });

    it.each([
      [
        'glued to Thai',
        'อีเมลsomchai@example.co.th ค่ะ',
        ['somchai', 'example'],
      ],
      [
        'in capitals with a plus tag',
        'Somchai+gogo@Example.COM',
        ['Somchai', 'gogo', 'Example'],
      ],
      [
        'with a full-width at sign',
        'somchai\uFF20gmail.com',
        ['somchai', 'gmail'],
      ],
      ['with a hyphenated domain', 'x@e-f.org', ['e-f']],
    ])('masks an email %s', (_label, text, leaks) => {
      const out = redactDigestText(text);
      expect(out).toContain('[email]');
      for (const leak of leaks) expect(out).not.toContain(leak);
    });

    it('masks every email in one message', () => {
      expect(redactDigestText('a@b.co and c.d@e-f.org')).toBe(
        '[email] and [email]',
      );
    });
  });

  describe('phone numbers', () => {
    it.each([
      ['a Thai mobile', '0812345678'],
      ['dashes', '081-234-5678'],
      ['spaces', '081 234 5678'],
      ['dots', '081.234.5678'],
      ['a country code with a plus', '+66 81 234 5678'],
      ['a country code with no separators', '+66812345678'],
      ['a country code with no plus', '66812345678'],
      ['brackets around the prefix', '(081) 234-5678'],
      ['a Bangkok landline', '02-123-4567'],
      ['Thai numerals', '๐๘๑-๒๓๔-๕๖๗๘'],
      ['a Vietnamese number', '+84 912 345 678'],
      ['a Singapore number', '+65 9123 4567'],
    ])('masks %s as [phone]', (_label, number) => {
      expect(redactDigestText(`โทรกลับที่ ${number} ได้เลยค่ะ`)).toBe(
        'โทรกลับที่ [phone] ได้เลยค่ะ',
      );
    });

    it.each([
      ['glued to Thai on both sides', 'เบอร์0812345678ค่ะ'],
      ['glued to a Latin prefix', 'tel0812345678'],
      ['after a label and a colon', 'TEL:0812345678'],
      ['split by a zero-width space', '081\u200B2345678'],
      [
        'split by a zero-width joiner and a no-break space',
        '081\u200D234\u00A05678',
      ],
      [
        'in full-width digits',
        '\uFF10\uFF18\uFF11\uFF12\uFF13\uFF14\uFF15\uFF16\uFF17\uFF18',
      ],
    ])('does not let a phone number hide by being %s', (_label, text) => {
      const out = redactDigestText(text);
      expect(out).toContain('[phone]');
      expect(digitsIn(out)).toBe('');
    });

    it('keeps numbers that are not phone numbers', () => {
      const text =
        'Android 15 and iOS 17.4.1, app 1.0.12, I paid 1,250 baht for 3 items on 2026-11-02 at order page 2';
      expect(redactDigestText(text)).toBe(text);
    });
  });

  describe('national ID numbers', () => {
    it.each([
      '1-1037-00123-45-6',
      '1 1037 00123 45 6',
      '1103700123456',
      '๑๑๐๓๗๐๐๑๒๓๔๕๖',
    ])('masks %s as [id]', (id) => {
      expect(redactDigestText(`เลขบัตรประชาชน ${id} ค่ะ`)).toBe(
        'เลขบัตรประชาชน [id] ค่ะ',
      );
    });
  });

  describe('bank details and PromptPay', () => {
    it.each([
      'SCB 123-4-56789-0',
      'กสิกร 123-4-56789-0',
      'KBank 1234567890',
      'ธนาคารกรุงเทพ 123-4-56789-0',
      'PromptPay 0812345678',
      'พร้อมเพย์ 1103700123456',
    ])('replaces %p, the bank and its digits together, with [bank]', (text) => {
      expect(redactDigestText(text)).toBe('[bank]');
    });

    it.each([
      ['เลขบัญชี 123-456789-0', 'เลขบัญชี [bank]'],
      ['บัญชี 123 4 56789 0', 'บัญชี [bank]'],
      ['account no. 123-4-56789-0', 'account no. [bank]'],
      ['โอนเข้า 123-4-56789-0 นะคะ', 'โอนเข้า [bank] นะคะ'],
      ['012-3-45678-9', '[bank]'],
      ['card 4111 1111 1111 1111', 'card [bank]'],
      ['1234567890', '[bank]'],
    ])('masks the account digits in %p', (text, expected) => {
      expect(redactDigestText(text)).toBe(expected);
    });
  });

  describe('identifiers', () => {
    it.each([
      ['a LINE user id', 'U4af4980629a1b2c3d4e5f60718293a4b'],
      ['a LINE user id in capitals', 'U4AF4980629A1B2C3D4E5F60718293A4B'],
      ['a Mongo ObjectId', '66f1a2b3c4d5e6f7a8b9c0d1'],
      ['a Mongo ObjectId in capitals', '66F1A2B3C4D5E6F7A8B9C0D1'],
      [
        'a UUID, such as an advertising id',
        '38400000-8cf0-11bd-b23e-10b96e40000d',
      ],
      ['an IPv4 address', '203.0.113.42'],
      ['an IPv6 address', '2001:0db8:85a3:0000:0000:8a2e:0370:7334'],
      ['a compressed IPv6 address', '2001:db8::1'],
      ['a MAC address', 'aa:bb:cc:dd:ee:ff'],
    ])('masks %s as [id]', (_label, value) => {
      expect(redactDigestText(`my id is ${value} please check`)).toBe(
        'my id is [id] please check',
      );
    });

    it.each([
      ['userId:66f1a2b3c4d5e6f7a8b9c0d1', 'userId:[id]'],
      ['ไอดีU4af4980629a1b2c3d4e5f60718293a4bค่ะ', 'ไอดี[id]ค่ะ'],
      ['lineIdU4af4980629a1b2c3d4e5f60718293a4b', 'lineId[id]'],
    ])('masks an id glued to other text in %p', (text, expected) => {
      expect(redactDigestText(text)).toBe(expected);
    });

    it.each([
      ['IMEI 356938035643809', 'IMEI [id]'],
      ['serial: C02XG0FDH7JY', 'serial: [id]'],
      ['S/N RF8N12ABC3D', 'S/N [id]'],
      ['device id abc123xyz789', 'device id [id]'],
      ['IDFA: 38400000-8cf0-11bd-b23e-10b96e40000d', 'IDFA: [id]'],
    ])('masks the device identifier in %p', (text, expected) => {
      expect(redactDigestText(text)).toBe(expected);
    });

    it('does not mistake a version number for an IP address', () => {
      const text = 'iOS 17.4.1 and app 1.0.12 and build 2.15';
      expect(redactDigestText(text)).toBe(text);
    });
  });

  describe('order, transaction and click numbers', () => {
    it.each([
      ['a Shopee-style order number', '2411087TABCDE'],
      ['a prefixed order number with a hash', '#SHP1234567890'],
      ['a prefixed order number', 'SHP1234567890'],
      ['an 18-digit TikTok Shop number', '576461234567890123'],
      ['a 16-digit Lazada number', '1234567890123456'],
      ['a tracking number', 'SPXTH012345678901'],
      ['a hyphenated reference', 'ORD-2411087-ABC'],
    ])('masks %s as [order]', (_label, value) => {
      expect(redactDigestText(`my number is ${value} thanks`)).toBe(
        'my number is [order] thanks',
      );
    });

    it.each([
      ['order no. 241108ABC123XYZ', 'order no. [order]'],
      ['Order ID: ORD-2411087-ABC', 'Order ID: [order]'],
      ['คำสั่งซื้อ 241108ABC123XYZ', 'คำสั่งซื้อ [order]'],
      ['หมายเลขคำสั่งซื้อ: 576461234567890123', 'หมายเลขคำสั่งซื้อ: [order]'],
      ['เลขออเดอร์ A12345', 'เลขออเดอร์ [order]'],
      ['invoice INV-2026-000123', 'invoice [order]'],
      ['order 88123', 'order [order]'],
      ['click_id=abc123def456', 'click_id=[order]'],
      ['transaction id: TX99887766', 'transaction id: [order]'],
    ])('masks the number after a label in %p', (text, expected) => {
      expect(redactDigestText(text)).toBe(expected);
    });

    it('does not mask a word after "order" that holds no digit', () => {
      const text =
        'my order status is delivered but the order number is missing';
      expect(redactDigestText(text)).toBe(text);
    });
  });

  describe('names and nicknames', () => {
    it.each([
      [
        'my name is Somchai Jaidee and I need help',
        'my name is [name] and I need help',
      ],
      [
        'My Name Is somchai jaidee, please check',
        'My Name Is [name], please check',
      ],
      ['Name: Somchai', 'Name: [name]'],
      ['full name Somchai Jaidee', 'full name [name]'],
      ['my nickname is Fon', 'my nickname is [name]'],
      ['Mr. Somchai Jaidee called me', '[name] called me'],
      ['Khun Somchai said it is fine', '[name] said it is fine'],
      ['ชื่อ สมชาย ใจดี ค่ะ', 'ชื่อ [name] ค่ะ'],
      ['ฉันชื่อสมชายค่ะ', 'ฉันชื่อ[name]ค่ะ'],
      ['ชื่อเล่น ปลา ค่ะ', 'ชื่อเล่น [name] ค่ะ'],
      ['นายสมชาย ใจดี โทรมา', '[name] โทรมา'],
      ['ผมชื่อ Somchai ครับ', 'ผมชื่อ [name] ครับ'],
    ])('masks the name in %p', (text, expected) => {
      expect(redactDigestText(text)).toBe(expected);
    });

    it.each([
      'ขอบคุณค่ะ',
      'ชื่อร้านคือ Shopee ค่ะ',
      'ชื่อเสียงของร้านไม่ดี',
      'นายหน้าแจ้งว่าได้รับแล้ว',
      'my name is [name]',
      'Miss delivery of the item',
    ])('does not mask the ordinary words in %p', (text) => {
      expect(redactDigestText(text)).toBe(text);
    });
  });

  describe('addresses', () => {
    it.each([
      [
        'ship to 99/9 Soi Sukhumvit 21, Khlong Toei, Bangkok 10110 please',
        'ship to [address] please',
      ],
      [
        'ส่งที่ บ้านเลขที่ 99/9 ซอยสุขุมวิท 21 แขวงคลองเตย กรุงเทพ 10110 ค่ะ',
        'ส่งที่ [address] ค่ะ',
      ],
      ['ส่งที่ ซอยสุขุมวิท 21 ค่ะ', 'ส่งที่ [address] ค่ะ'],
      [
        'I live at 123/45 Sukhumvit Road near the mall',
        'I live at [address] near the mall',
      ],
      ['รหัสไปรษณีย์ 10110', '[address]'],
    ])('masks the address in %p', (text, expected) => {
      expect(redactDigestText(text)).toBe(expected);
    });

    it('does not read a day and month as a house number', () => {
      const text = 'I ordered on 5/11 and again on 10/11';
      expect(redactDigestText(text)).toBe(text);
    });
  });

  describe('links and attachments', () => {
    it.each([
      [
        'a shop link with a click id',
        'see https://shopee.co.th/order/123456?click_id=abc ok',
        'see [link] ok',
      ],
      ['a www link', 'go to www.example.com/path?x=1 now', 'go to [link] now'],
      [
        'a link with no scheme but a path',
        'open line.me/ti/p/@somchai please',
        'open [link] please',
      ],
      ['an app link scheme', 'tap line://nv/chat now', 'tap [link] now'],
      [
        'an image link',
        'slip https://storage.googleapis.com/gogocash-support/slips/abc123.jpg ok',
        'slip [image] ok',
      ],
      [
        'a CDN image link',
        'photo https://obs.line-scdn.net/0hAbCdEf/image.png ok',
        'photo [image] ok',
      ],
      [
        'a data URI',
        'img data:image/png;base64,iVBORw0KGgoAAAANSUhEUg== done',
        'img [image] done',
      ],
    ])('reduces %s to a marker', (_label, text, expected) => {
      expect(redactDigestText(text)).toBe(expected);
    });
  });

  describe('timestamps', () => {
    it.each([
      ['a UTC instant', '2026-11-02T07:32:15Z', '2026-11-02T14:00:00+07:00'],
      [
        'an instant with fractions',
        '2026-11-02T07:32:15.123Z',
        '2026-11-02T14:00:00+07:00',
      ],
      [
        'an instant already in ICT',
        '2026-11-02T14:32:15+07:00',
        '2026-11-02T14:00:00+07:00',
      ],
      [
        'an offset with no colon',
        '2026-11-02T14:32:15+0700',
        '2026-11-02T14:00:00+07:00',
      ],
      [
        'a date and time with no zone, read as ICT',
        '2026-11-02 14:32:15',
        '2026-11-02T14:00:00+07:00',
      ],
      [
        'an instant that crosses midnight in ICT',
        '2026-11-02T18:30:00Z',
        '2026-11-03T01:00:00+07:00',
      ],
    ])('rounds %s to the hour in ICT', (_label, input, expected) => {
      expect(redactDigestText(`paid at ${input} ok`)).toBe(
        `paid at ${expected} ok`,
      );
    });

    it.each([
      [
        'a clock time with seconds',
        'I paid at 14:32:15 today',
        'I paid at 14:00 today',
      ],
      ['a clock time', 'I paid at 14:32 today', 'I paid at 14:00 today'],
      ['a Thai clock time', 'เวลา 14.32 น. ค่ะ', 'เวลา 14:00 น. ค่ะ'],
      ['a morning time', 'at 9:05 sharp', 'at 09:00 sharp'],
    ])('rounds %s to the hour', (_label, input, expected) => {
      expect(redactDigestText(input)).toBe(expected);
    });

    it('keeps a date that has no time', () => {
      expect(redactDigestText('bought on 2026-11-02 and 2 Nov')).toBe(
        'bought on 2026-11-02 and 2 Nov',
      );
    });
  });

  describe('known personal values', () => {
    const known = [
      'Somchai Jaidee',
      'สมชาย ใจดี',
      'nong fon',
      'somchai.j@gmail.com',
      '0812345678',
    ];

    it('removes a known name whole and word by word, in any case', () => {
      expect(
        redactDigestText('Hi, SOMCHAI here. jaidee is my surname', { known }),
      ).toBe('Hi, [name] here. [name] is my surname');
    });

    it('removes a known Thai name that has no spaces around it', () => {
      const out = redactDigestText('ฉันคือสมชายนะคะ ใจดีค่ะ', { known });
      expect(out).not.toContain('สมชาย');
      expect(out).not.toContain('ใจดี');
      expect(out).toContain('[name]');
    });

    it('removes a known Latin name glued to Thai text', () => {
      expect(
        redactDigestText('คุณSomchaiคะ', { known: ['Somchai Jaidee'] }),
      ).toBe('คุณ[name]คะ');
    });

    it('matches a name typed with combining marks as well as precomposed', () => {
      const typed = 'toi la Nguyễn Văn An'.normalize('NFD');
      expect(redactDigestText(typed, { known: ['Nguyễn Văn An'] })).toBe(
        'toi la [name]',
      );
      const precomposed = 'toi la Nguyễn Văn An'.normalize('NFC');
      expect(
        redactDigestText(precomposed, {
          known: ['Nguyễn Văn An'.normalize('NFD')],
        }),
      ).toBe('toi la [name]');
    });

    it('does not cut into a longer word', () => {
      expect(
        redactDigestText('Pat paid the patient at the path', {
          known: ['Pat'],
        }),
      ).toBe('[name] paid the patient at the path');
    });

    it('ignores a value that is too short, empty or not text', () => {
      expect(
        redactDigestText('an Li of 12', {
          known: ['an', 'Li', '', '  ', null, undefined],
        }),
      ).toBe('an Li of 12');
    });

    it('removes a known id whole and does not turn its parts into words', () => {
      expect(
        redactDigestText(
          'my id in-app-user-77, the app is slow for this user',
          {
            known: ['in-app-user-77'],
          },
        ),
      ).toBe('my id [name], the app is slow for this user');
    });

    it('uses [phone] for a known phone number and [id] for any other number', () => {
      expect(
        redactDigestText('call 0 8 1 234 5678 or 1234567', {
          known: ['081-234-5678', '1234567'],
        }),
      ).toBe('call [phone] or [id]');
    });

    it('removes a known number however it is spaced', () => {
      expect(
        redactDigestText('call 123 4567 now', { known: ['1234567'] }),
      ).toBe('call [id] now');
    });

    it('removes a known email in any case', () => {
      expect(redactDigestText('mail SOMCHAI.J@GMAIL.COM', { known })).toBe(
        'mail [email]',
      );
    });

    it('stays fast with a long list of known values', () => {
      const many = Array.from({ length: 500 }, (_, i) => `name${i}xyz`);
      const started = Date.now();
      redactDigestText('hello name3xyz', { known: many });
      expect(Date.now() - started).toBeLessThan(1000);
    });
  });

  describe('length', () => {
    it('cuts after redaction, so an email at the cut leaves no part behind', () => {
      const email = 'somchai.jaidee@example.com';
      // A cut at 600 characters, taken before redaction, would land inside it.
      const text = `${'x'.repeat(DIGEST_MESSAGE_MAX_CHARS - 10)} ${email} tail`;
      const out = redactDigestText(text);
      expect(out).not.toMatch(/somchai|jaidee|example|@/);
      expect(out.length).toBeLessThanOrEqual(DIGEST_MESSAGE_MAX_CHARS + 1);
    });

    it('marks a cut with an ellipsis and never ends inside a marker', () => {
      const out = redactDigestText(
        `${'word '.repeat(200)}0812345678 and more words`,
        { maxLength: 40 },
      );
      expect(out.endsWith('…')).toBe(true);
      expect(out.length).toBeLessThanOrEqual(41);
      expect(out).not.toMatch(/\[[a-z]*…$/);
    });

    it('keeps a short text whole', () => {
      expect(redactDigestText('short text', { maxLength: 40 })).toBe(
        'short text',
      );
    });

    it('drops the text at an input cut, so no half token is left', () => {
      // One link that fills the first 7,990 characters shrinks to a marker, so
      // the half email that the 8,000-character cut leaves would be the only
      // text in the digest row if the end were kept.
      const out = redactDigestText(
        `https://x.co/${'a'.repeat(7977)} somchai@example.com`,
      );
      expect(out).not.toContain('somchai');
      expect(out.endsWith('…')).toBe(true);
    });

    it('never returns more than the longest allowed text', () => {
      const out = redactDigestText('word '.repeat(5000), { maxLength: 99999 });
      expect(out.length).toBeLessThanOrEqual(2001);
    });
  });

  describe('government ids, handles and local numbers', () => {
    it.each([
      ['passport AA1234567 expired', 'passport [id] expired'],
      ['พาสปอร์ต P1234567 ค่ะ', 'พาสปอร์ต [id] ค่ะ'],
      ['ใบขับขี่ 12345678 ค่ะ', 'ใบขับขี่ [id] ค่ะ'],
      ['Line ID ของผมคือ somchai.99 ครับ', 'Line ID ของผมคือ [id] ครับ'],
      ['my line id is @somchai99 thanks', 'my line id is [id] thanks'],
      ['add me @somchai99 or @gogocash', 'add me [id] or [id]'],
      ['call +66 (0)81 234 5678 now', 'call [phone] now'],
      ['acct 123.4.56789.0 ok', 'acct [bank] ok'],
      ['local 234-5678 only', 'local [phone] only'],
    ])('masks %p', (text, expected) => {
      expect(redactDigestText(text)).toBe(expected);
    });

    it.each(['passport expired', 'line id please', 'price @ 5 baht and a@b'])(
      'keeps %p',
      (text) => {
        expect(redactDigestText(text)).toBe(text);
      },
    );

    it('says one name once when a known name and a cue both mark it', () => {
      expect(
        redactDigestText('ชื่อบัญชี นายสมชาย ใจดี', { known: ['สมชาย ใจดี'] }),
      ).toBe('ชื่อบัญชี [name]');
    });
  });

  describe('values that touch other text', () => {
    // Each of these slipped through while the rules were written.
    it.each([
      [
        'a MAC address glued to a word',
        'a"aa:bb:cc:dd:ee:ffMr.',
        'aa:bb:cc:dd:ee:ff',
      ],
      [
        'a MAC address after a label',
        'MAC:aa:bb:cc:dd:ee:ff9',
        'aa:bb:cc:dd:ee:ff',
      ],
      [
        'a phone number after an at sign and a dot',
        'see @.081-234-5678',
        '081-234-5678',
      ],
      [
        'a separated number beside a word',
        '9.081.234.5678order',
        '9.081.234.5678',
      ],
      [
        'a name cue before an order number',
        'my name is aSPXTH012345678901เบอร์',
        'SPXTH012345678901',
      ],
      [
        'an IPv6 address with letters glued to its front',
        'dead2001:db8::1',
        '2001:db8::1',
      ],
      [
        'an IPv6 address with a digit glued to its end',
        '2001:0db8:85a3:0000:0000:8a2e:0370:73340',
        '2001:0db8:85a3:0000:0000:8a2e:0370:7334',
      ],
      [
        'an email whose domain a scheme would read',
        'Somchai+gogo@Example.COMhttp://x.co/a',
        'Somchai+gogo@Example.COM',
      ],
      [
        'a link after a colon',
        'link:shopee.co.th/o/123456',
        'shopee.co.th/o/123456',
      ],
      [
        'a link after a dash',
        'see -www.shopee.co.th/o/123456?c=1',
        'shopee.co.th/o/123456',
      ],
    ])('removes %s', (_label, text, value) => {
      expect(leakedPiece(redactDigestText(text), value)).toBeNull();
    });

    // Each of these is only caught by its own rule: the digit-run rules do not
    // see them, so deleting the rule would leave the value in the digest.
    it.each([
      [
        'a UUID with no digit in it',
        'abcdefab-cdef-abcd-efab-cdefabcdefab',
        '[id]',
      ],
      ['a short IPv4 address', '10.0.0.1', '[id]'],
    ])('masks %s', (_label, value, mask) => {
      expect(redactDigestText(`my id is ${value} please check`)).toBe(
        `my id is ${mask} please check`,
      );
    });

    it.each([
      ['ธนาคาร 12345678 ค่ะ', '[bank] ค่ะ'],
      ['เลขบัญชี 12345678', 'เลขบัญชี [bank]'],
      ['account 12345678 ok', 'account [bank] ok'],
    ])('masks the digits of a bank account in %p', (text, expected) => {
      expect(redactDigestText(text)).toBe(expected);
    });

    it('masks a short code that carries a known order prefix', () => {
      expect(redactDigestText('my number is ORD-12345 thanks')).toBe(
        'my number is [order] thanks',
      );
    });

    it.each([
      '081\u2013234\u20135678',
      '081\u2014234\u20145678',
      '081\u2011234\u20115678',
    ])('reads a phone number written with the dash %p', (number) => {
      expect(redactDigestText(`call ${number} now`)).toBe('call [phone] now');
    });

    it('masks a www host that has no path, but keeps a plain brand domain', () => {
      expect(redactDigestText('visit www.somchai-shop.com now')).toBe(
        'visit [link] now',
      );
      expect(redactDigestText('visit shopee.co.th now')).toBe(
        'visit shopee.co.th now',
      );
    });

    it('masks the query string left behind when a link was never one', () => {
      expect(redactDigestText('ticket?click_id=abc123&aff_sub=xyz here')).toBe(
        'ticket[link] here',
      );
    });

    it('keeps an amount with decimals, however long', () => {
      expect(redactDigestText('I was charged 1234567.89 baht')).toBe(
        'I was charged 1234567.89 baht',
      );
    });

    it("cuts a name that runs on in Thai text at a name's length, not at the end of the sentence", () => {
      const out = redactDigestText(
        'ผมชื่อกิตติศักดิ์ขอสอบถามเรื่องเงินคืนครับ',
      );
      expect(out).not.toContain('กิตติศักดิ์');
      expect(out).toContain('สอบถามเรื่องเงินคืนครับ');
    });

    it('does not let input forge the placeholder a rounded time hides behind', () => {
      expect(redactDigestText('a \uE0000\uE001 b 14:32')).toBe('a 0 b 14:00');
    });

    it('does not read two phone numbers beside a slash as a house number', () => {
      expect(redactDigestText('081-234-5678/089-876-5432')).toBe(
        '[phone]/[phone]',
      );
      expect(redactDigestText('0812345678/0898765432')).toBe('[phone]/[phone]');
    });

    it('masks a list of numbers split by spaces, however many', () => {
      const out = redactDigestText(
        'ติดต่อ 081-234-5678 089-876-5432 02-123-4567 ค่ะ',
      );
      expect(digitsIn(out)).toBe('');
    });

    it('settles in one more run when a mask changes what a pattern sees', () => {
      const once = redactDigestText('x 203.0.113.42www.ID y');
      expect(redactDigestText(once)).toBe(once);
    });
  });

  describe('a whole message', () => {
    it('masks a Thai message that holds every kind of personal data', () => {
      const input =
        'สวัสดีค่ะ ชื่อ สมชาย ใจดี โทร 081-234-5678 อีเมล somchai.jaidee@gmail.com โอนเข้า SCB 123-4-56789-0 ออเดอร์ 2411087TABCDE เมื่อ 2026-11-02T07:32:15Z ยังไม่ได้ cashback จาก Shopee ใช้ iOS 18 แอป 1.0.12';
      expect(redactDigestText(input)).toBe(
        'สวัสดีค่ะ ชื่อ [name] โทร [phone] อีเมล [email] โอนเข้า [bank] ออเดอร์ [order] เมื่อ 2026-11-02T14:00:00+07:00 ยังไม่ได้ cashback จาก Shopee ใช้ iOS 18 แอป 1.0.12',
      );
    });

    it('masks an English message that holds every kind of personal data', () => {
      const input =
        'Hi, my name is Somchai Jaidee. Call 081 234 5678 or email somchai.jaidee@gmail.com. Paid to KBank 1234567890, order no. 2411087TABCDE at 2026-11-02 14:32:15, iOS 18 app 1.0.12 on Shopee.';
      expect(redactDigestText(input)).toBe(
        'Hi, my name is [name]. Call [phone] or email [email]. Paid to [bank], order no. [order] at 2026-11-02T14:00:00+07:00, iOS 18 app 1.0.12 on Shopee.',
      );
    });

    it('is safe to run twice', () => {
      const messages = [
        'ชื่อ สมชาย ใจดี โทร 081-234-5678 SCB 123-4-56789-0',
        'my name is Somchai Jaidee, 2026-11-02T07:32:15Z, order no. 2411087TABCDE',
        'see https://shopee.co.th/o/1?c=2 and 203.0.113.42 and U4af4980629a1b2c3d4e5f60718293a4b',
        'ส่งที่ บ้านเลขที่ 99/9 ซอยสุขุมวิท 21 กรุงเทพ 10110 เวลา 14.32 น.',
      ];
      for (const message of messages) {
        const once = redactDigestText(message);
        expect(redactDigestText(once)).toBe(once);
      }
    });
  });

  describe('no personal value survives, whatever it is next to', () => {
    const samples = [
      '0812345678',
      '081-234-5678',
      '(081) 234-5678',
      '+66 81 234 5678',
      '+66812345678',
      '02-123-4567',
      '๐๘๑-๒๓๔-๕๖๗๘',
      '1-1037-00123-45-6',
      '1103700123456',
      '123-4-56789-0',
      '012-3-45678-9',
      '1234567890',
      '4111 1111 1111 1111',
      'somchai.jaidee@gmail.com',
      'Somchai+gogo@Example.COM',
      'U4af4980629a1b2c3d4e5f60718293a4b',
      '66f1a2b3c4d5e6f7a8b9c0d1',
      '38400000-8cf0-11bd-b23e-10b96e40000d',
      '2411087TABCDE',
      '#SHP1234567890',
      '576461234567890123',
      '1234567890123456',
      'SPXTH012345678901',
      '203.0.113.42',
      '2001:0db8:85a3:0000:0000:8a2e:0370:7334',
      'aa:bb:cc:dd:ee:ff',
    ];
    const contexts: Array<[string, (value: string) => string]> = [
      ['alone', (v) => v],
      ['between spaced Thai words', (v) => `ผมโทรไปแล้วนะ ${v} ค่ะ`],
      ['glued to Thai on both sides', (v) => `ติดต่อ${v}ได้เลย`],
      ['after a Latin label and before a dot', (v) => `contact:${v}.`],
      ['in quotes', (v) => `"${v}"`],
      ['in brackets', (v) => `(${v})`],
      ['in angle brackets', (v) => `<${v}>`],
      ['before a new line', (v) => `${v}\nthanks`],
      ['between tabs', (v) => `see\t${v}\t!`],
      ['after a zero-width space', (v) => `\u200B${v}\u200B`],
    ];

    for (const [where, wrap] of contexts) {
      it(`removes every sample ${where}`, () => {
        for (const sample of samples) {
          const out = redactDigestText(wrap(sample));
          expect([sample, leakedPiece(out, sample)]).toEqual([sample, null]);
        }
      });
    }

    it('removes every sample among random words, marks and glue', () => {
      const random = seededRandom(20261110);
      const pick = <T>(list: readonly T[]): T =>
        list[Math.floor(random() * list.length)] as T;
      const left = [
        '',
        ' ',
        'ก',
        'ค่ะ',
        'ติดต่อ',
        'เบอร์',
        'tel',
        'ID',
        ':',
        '.',
        ',',
        ';',
        '-',
        '_',
        '(',
        '[',
        '"',
        "'",
        '<',
        '#',
        '@',
        '+',
        '\u200B',
        '\n',
      ];
      const right = [
        '',
        ' ',
        'ก',
        'ค่ะ',
        ':',
        '.',
        ',',
        ';',
        '-',
        '_',
        ')',
        ']',
        '"',
        "'",
        '>',
        'x',
        'Z',
        'T',
        'a',
        'f',
        '\u200B',
        '/',
        'order',
        'ม',
        'ไป',
        '\n',
      ];
      const between = [' ', '\n', ' / ', ', ', ' และ ', ' or '];
      for (let run = 0; run < 6000; run += 1) {
        const planted: string[] = [];
        let text = '';
        for (
          let part = 0, parts = 1 + Math.floor(random() * 3);
          part < parts;
          part += 1
        ) {
          const sample = pick(samples);
          planted.push(sample);
          text +=
            (part > 0 ? pick(between) : '') + pick(left) + sample + pick(right);
        }
        const out = redactDigestText(text, { known: ['Somchai Jaidee'] });
        for (const sample of planted) {
          expect([text, sample, leakedPiece(out, sample)]).toEqual([
            text,
            sample,
            null,
          ]);
        }
      }
    });
  });

  describe('stable on its own output', () => {
    it('gives the same text when run again, for any mix of tokens', () => {
      const random = seededRandom(7);
      const pieces = [
        '0',
        '1',
        '2',
        '5',
        '8',
        '9',
        '-',
        ' ',
        '.',
        '+',
        '(',
        ')',
        '/',
        ':',
        '@',
        'a',
        'b',
        'e',
        'f',
        'A',
        'U',
        'x',
        'S',
        'P',
        '#',
        '_',
        'ก',
        'า',
        'ม',
        'ื',
        '่',
        'อ',
        'ค',
        'ะ',
        'น',
        '\n',
        'http://',
        'www.',
        '.com',
        '[email]',
        '[id]',
        'my name is ',
        'ชื่อ ',
        'order ',
        'tel ',
        'บ้านเลขที่ ',
        'soi ',
        '2026-11-02T07:32:15Z',
        'T',
        'Z',
        '14:32',
        '14.32 น.',
        'SCB ',
        'พร้อมเพย์ ',
        'Mr. ',
        'นาย',
        'ค่ะ',
        ' and ',
        ',',
        '"',
        '\u200B',
        '๐๑๒',
        '\uFF10\uFF11\uFF12',
        '66f1a2b3c4d5e6f7a8b9c0d1',
        'U4af4980629a1b2c3d4e5f60718293a4b',
        '203.0.113.42',
        '2001:db8::1',
        'passport ',
        'line id ',
        'ID ',
      ];
      for (let run = 0; run < 6000; run += 1) {
        let text = '';
        for (
          let k = 0, length = 1 + Math.floor(random() * 45);
          k < length;
          k += 1
        ) {
          text += pieces[Math.floor(random() * pieces.length)];
        }
        const once = redactDigestText(text, { known: ['Somchai Jaidee'] });
        expect([
          text,
          redactDigestText(once, { known: ['Somchai Jaidee'] }),
        ]).toEqual([text, once]);
        expect(once.length).toBeLessThanOrEqual(DIGEST_MESSAGE_MAX_CHARS + 1);
      }
    });
  });

  describe('hostile input', () => {
    it.each([
      ['digits', '0'.repeat(200_000)],
      ['digit and dash pairs', '1-'.repeat(100_000)],
      ['at signs', 'a@'.repeat(100_000)],
      ['letter and dot pairs', 'a.'.repeat(100_000)],
      ['url schemes', 'http://'.repeat(50_000)],
      ['hex letters', 'a'.repeat(200_000)],
      ['spaces', `${' '.repeat(200_000)}x`],
      ['Thai letters', 'ก'.repeat(200_000)],
      ['order labels', 'order '.repeat(50_000)],
      ['name cues', 'my name is '.repeat(30_000)],
      ['colons', ':'.repeat(200_000)],
    ])('finishes quickly on %s', (_label, input) => {
      const started = Date.now();
      redactDigestText(input);
      expect(Date.now() - started).toBeLessThan(1500);
    });
  });

  describe('read-only by construction', () => {
    it('has no import that can write, send or reach the network', () => {
      const source = readFileSync(
        join(__dirname, 'support-digest-redactor.ts'),
        'utf8',
      );
      for (const forbidden of [
        'support-provider-client',
        'support-inbox.service',
        'process.env',
        'fetch(',
        'axios',
        '@nestjs/mongoose',
        "from 'mongoose'",
      ]) {
        expect(source).not.toContain(forbidden);
      }
    });
  });
});

describe('ictHour', () => {
  it.each([
    [
      'a UTC date',
      new Date('2026-11-02T07:32:15.123Z'),
      '2026-11-02T14:00:00+07:00',
    ],
    [
      'a date at the end of an hour',
      new Date('2026-11-02T06:59:59.999Z'),
      '2026-11-02T13:00:00+07:00',
    ],
    [
      'a date at the start of an hour',
      new Date('2026-11-02T07:00:00.000Z'),
      '2026-11-02T14:00:00+07:00',
    ],
    [
      'a date that crosses midnight in ICT',
      new Date('2026-11-02T18:30:00Z'),
      '2026-11-03T01:00:00+07:00',
    ],
    [
      'a date that crosses the year in ICT',
      new Date('2026-12-31T17:00:00Z'),
      '2027-01-01T00:00:00+07:00',
    ],
    ['an ISO string', '2026-11-02T07:32:15Z', '2026-11-02T14:00:00+07:00'],
    [
      'an ISO string with an offset',
      '2026-11-02T14:32:15+07:00',
      '2026-11-02T14:00:00+07:00',
    ],
    [
      'epoch milliseconds',
      Date.UTC(2026, 10, 2, 7, 32, 15),
      '2026-11-02T14:00:00+07:00',
    ],
  ])('rounds %s down to the hour in ICT', (_label, input, expected) => {
    expect(ictHour(input)).toBe(expected);
  });

  it.each([
    undefined,
    null,
    '',
    'not a date',
    new Date('invalid'),
    NaN,
    Infinity,
    {},
    [],
  ])('returns null for %p', (value) => {
    expect(ictHour(value)).toBeNull();
  });
});
