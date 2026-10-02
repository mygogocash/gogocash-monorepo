import { spawnSync } from 'node:child_process';
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign,
  type KeyObject,
} from 'node:crypto';
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';

import { getBase58Decoder } from '@solana/kit';
import {
  SMALL_ORDER_PUBLIC_KEYS_HEX,
  V0_PLACEHOLDER_PROGRAM_ID,
  decodeStrictBase58,
  encodeBase58,
  isStrictBase58,
  renderConsentMessage,
  renderConsentMessageText,
  verifyConsentSignature,
  type ConsentMessageInput,
} from '@gogocash/solana-cashback';

/**
 * The API runs the exact code the public program repo tests (#2984, plan A0).
 * This spec loads the vendored SDK through the workspace package, the same way
 * the rail will, and replays the frozen contract v0 vectors against it:
 * the section 4.6 worked example byte for byte, and the section 4.7 verifier
 * with its positive and negative cases. A re-vendor that changes any of these
 * bytes fails here before it can reach settlement code.
 *
 * Section 4.7 also requires the negatives to run in the API image, because
 * production Node/OpenSSL may differ from the CI host's. That copy of them is
 * apps/api/scripts/solana-consent-vectors.mjs: images.yml runs it inside the
 * exact API candidate digest before any lane tag moves, and the last case
 * below runs the same script here so a broken script fails a pull request.
 */

const API_ROOT = resolve(__dirname, '../../..');

/** Contract section 4.6: test key n has seed sha256("gogocash contract v0 test key <n>"). */
function testKey(n: number): { privateKey: KeyObject; publicKey: Uint8Array } {
  const seed = createHash('sha256')
    .update(`gogocash contract v0 test key ${n}`)
    .digest();
  // PKCS#8 DER prefix for a raw 32-byte Ed25519 seed (RFC 8410).
  const pkcs8 = Buffer.concat([
    Buffer.from('302e020100300506032b657004220420', 'hex'),
    seed,
  ]);
  const privateKey = createPrivateKey({
    key: pkcs8,
    format: 'der',
    type: 'pkcs8',
  });
  const spki = createPublicKey(privateKey).export({
    format: 'der',
    type: 'spki',
  });
  return { privateKey, publicKey: Uint8Array.from(spki.subarray(-32)) };
}

const TEST_KEY_1 = testKey(1);
const TEST_KEY_2 = testKey(2);

/** Contract section 4.6 inputs (fixture `consent_devnet_thb_with_fee`). */
const WORKED_EXAMPLE: ConsentMessageInput = {
  cluster: 'devnet',
  recipient: 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4',
  amountAtomic: 3972030n,
  deductedMinor: 15000n,
  feeMinor: 1500n,
  nonce: '75443685f715416cc93848184b356559',
  issuedAtMs: Date.parse('2026-10-02T03:04:05.678Z'),
  withdrawalId: 'cddbbad6db231771bc0060be',
  payoutIdHex:
    'c6a87a9e170995438a78874587cb95773a9fa752c5b1633c9e7ae23928c88021',
  programId: 'HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje',
};

/** Contract section 4.6 rendered message: 16 lines, LF only, no trailing newline. */
const WORKED_EXAMPLE_TEXT = [
  'app-staging.gogocash.co wants you to sign in with your Solana account:',
  'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4',
  '',
  'Withdraw 3.972030 USDC to this wallet on Solana devnet (test network, no real value). GoGoCash deducts THB 150.00 from your cashback balance, including a THB 15.00 fee. Sign only if you started this withdrawal in the GoGoCash app.',
  '',
  'URI: https://app-staging.gogocash.co',
  'Version: 1',
  'Chain ID: solana:devnet',
  'Nonce: 75443685f715416cc93848184b356559',
  'Issued At: 2026-10-02T03:04:05.678Z',
  'Expiration Time: 2026-10-02T03:09:05.678Z',
  'Request ID: cddbbad6db231771bc0060be',
  'Resources:',
  '- gogocash:payout:c6a87a9e170995438a78874587cb95773a9fa752c5b1633c9e7ae23928c88021',
  '- gogocash:amount:3972030',
  '- solana:devnet:HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje',
].join('\n');

const WORKED_EXAMPLE_SHA256 =
  'bfe513dd2f04a2b297170eaf366ef06710189d1a778e94230634979a4db7ac36';
const WORKED_EXAMPLE_SIGNATURE_HEX =
  'd3956b1a12bf7219756157f7e32aea85bd2af06eeb825488bee7e3fed442872ec05bc374d28a46cbea4728a9884e39677e82bd7151159e8af16b116313ee430c';
const WORKED_EXAMPLE_SIGNATURE_B58 =
  '5EMWeLtCM3Bofpf5DHDq3fKbgWPk2C4SZYFq6vCkPd4kYXWJWeePWvJyvJ3yfrC1tSEGMNcPDiRdUHD4RVYfg5Ru';

/** L = 2^252 + 27742317777372353535851937790883648493 (contract section 4.7 step 5). */
const GROUP_L = (1n << 252n) + 27742317777372353535851937790883648493n;

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function ascii(text: string): Uint8Array {
  return Uint8Array.from(Buffer.from(text, 'latin1'));
}

function littleEndian(bytes: Uint8Array): bigint {
  let value = 0n;
  for (let i = bytes.length - 1; i >= 0; i -= 1) {
    value = (value << 8n) | BigInt(bytes[i]);
  }
  return value;
}

function toLittleEndian32(value: bigint): Uint8Array {
  const out = new Uint8Array(32);
  let rest = value;
  for (let i = 0; i < 32; i += 1) {
    out[i] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  return out;
}

const MESSAGE = ascii(WORKED_EXAMPLE_TEXT);
const SIGNATURE = Uint8Array.from(
  Buffer.from(WORKED_EXAMPLE_SIGNATURE_HEX, 'hex'),
);

describe('@gogocash/solana-cashback (vendored public SDK, contract v0)', () => {
  describe('section 4.6 worked example, consent_devnet_thb_with_fee', () => {
    it('derives test key 1 to the contract public key', () => {
      expect(encodeBase58(TEST_KEY_1.publicKey)).toBe(WORKED_EXAMPLE.recipient);
    });

    it('renders the consent text byte for byte', () => {
      expect(renderConsentMessageText(WORKED_EXAMPLE)).toBe(
        WORKED_EXAMPLE_TEXT,
      );
    });

    it('renders 756 bytes with the contract sha256', () => {
      const bytes = renderConsentMessage(WORKED_EXAMPLE);
      expect(Buffer.from(bytes).equals(Buffer.from(MESSAGE))).toBe(true);
      expect(bytes.length).toBe(756);
      expect(sha256Hex(bytes)).toBe(WORKED_EXAMPLE_SHA256);
      expect(bytes.includes(0x0d)).toBe(false);
      expect(bytes[bytes.length - 1]).not.toBe(0x0a);
    });

    it('reproduces the deterministic Ed25519 signature of test key 1', () => {
      const signature = sign(
        null,
        renderConsentMessage(WORKED_EXAMPLE),
        TEST_KEY_1.privateKey,
      );
      expect(signature.toString('hex')).toBe(WORKED_EXAMPLE_SIGNATURE_HEX);
      expect(encodeBase58(Uint8Array.from(signature))).toBe(
        WORKED_EXAMPLE_SIGNATURE_B58,
      );
      // Independent encoder: the SDK base58 must agree with @solana/kit's.
      expect(getBase58Decoder().decode(signature)).toBe(
        WORKED_EXAMPLE_SIGNATURE_B58,
      );
    });

    it('uses the v0 placeholder program id (SCHED-8)', () => {
      expect(V0_PLACEHOLDER_PROGRAM_ID).toBe(WORKED_EXAMPLE.programId);
    });
  });

  describe('section 4.7 verifyConsentSignature', () => {
    it('accepts the worked example', () => {
      expect(
        verifyConsentSignature(TEST_KEY_1.publicKey, MESSAGE, SIGNATURE),
      ).toBe('ok');
    });

    it('accepts the signature decoded from its strict base58 form', () => {
      const signature = decodeStrictBase58(WORKED_EXAMPLE_SIGNATURE_B58, 64);
      const publicKey = decodeStrictBase58(WORKED_EXAMPLE.recipient, 32);
      expect(verifyConsentSignature(publicKey, MESSAGE, signature)).toBe('ok');
    });

    it.each([
      [
        'amount resource 3972030 -> 3972031',
        WORKED_EXAMPLE_TEXT.replace(
          '- gogocash:amount:3972030',
          '- gogocash:amount:3972031',
        ),
      ],
      ['one trailing LF appended', `${WORKED_EXAMPLE_TEXT}\n`],
      ['LF replaced by CRLF', WORKED_EXAMPLE_TEXT.split('\n').join('\r\n')],
    ])('rejects the tampered message (%s) as signature_invalid', (_, text) => {
      expect(text).not.toBe(WORKED_EXAMPLE_TEXT);
      expect(
        verifyConsentSignature(TEST_KEY_1.publicKey, ascii(text), SIGNATURE),
      ).toBe('signature_invalid');
    });

    it('rejects the right signature under the wrong key', () => {
      expect(
        verifyConsentSignature(TEST_KEY_2.publicKey, MESSAGE, SIGNATURE),
      ).toBe('signature_invalid');
    });

    it('rejects a valid signature by another signer (wrong signer)', () => {
      const other = Uint8Array.from(sign(null, MESSAGE, TEST_KEY_2.privateKey));
      expect(verifyConsentSignature(TEST_KEY_1.publicKey, MESSAGE, other)).toBe(
        'signature_invalid',
      );
      expect(verifyConsentSignature(TEST_KEY_2.publicKey, MESSAGE, other)).toBe(
        'ok',
      );
    });

    it('lists exactly the 8 small-order encodings of section 4.7', () => {
      expect([...SMALL_ORDER_PUBLIC_KEYS_HEX]).toEqual([
        '0100000000000000000000000000000000000000000000000000000000000000',
        'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
        '0000000000000000000000000000000000000000000000000000000000000000',
        '0000000000000000000000000000000000000000000000000000000000000080',
        '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05',
        '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85',
        'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a',
        'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa',
      ]);
    });

    it.each([...SMALL_ORDER_PUBLIC_KEYS_HEX])(
      'rejects small-order public key %s as A_small_order',
      (hex) => {
        const key = Uint8Array.from(Buffer.from(hex, 'hex'));
        expect(verifyConsentSignature(key, MESSAGE, SIGNATURE)).toBe(
          'A_small_order',
        );
      },
    );

    it('rejects the all-zero address 11111111111111111111111111111111 as a signer', () => {
      const key = decodeStrictBase58('11111111111111111111111111111111', 32);
      expect(verifyConsentSignature(key, MESSAGE, SIGNATURE)).toBe(
        'A_small_order',
      );
    });

    it('rejects a non-canonical public key (y >= p) as A_non_canonical', () => {
      // y = p + 1 (2^255 - 18): non-canonical, and not one of the 8 small-order encodings.
      const key = toLittleEndian32((1n << 255n) - 18n);
      expect(Buffer.from(key).toString('hex')).toBe(
        'eeffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
      );
      expect(verifyConsentSignature(key, MESSAGE, SIGNATURE)).toBe(
        'A_non_canonical',
      );
    });

    it('rejects a non-canonical R as R_non_canonical', () => {
      const signature = Uint8Array.from(SIGNATURE);
      signature.set(toLittleEndian32((1n << 255n) - 18n), 0);
      expect(
        verifyConsentSignature(TEST_KEY_1.publicKey, MESSAGE, signature),
      ).toBe('R_non_canonical');
    });

    it('rejects the S + L malleated signature as S_not_reduced', () => {
      const s = littleEndian(SIGNATURE.subarray(32, 64));
      expect(s < GROUP_L).toBe(true);
      const signature = Uint8Array.from(SIGNATURE);
      signature.set(toLittleEndian32(s + GROUP_L), 32);
      expect(
        verifyConsentSignature(TEST_KEY_1.publicKey, MESSAGE, signature),
      ).toBe('S_not_reduced');
    });

    it.each([
      ['31-byte public key', TEST_KEY_1.publicKey.subarray(0, 31), SIGNATURE],
      [
        '33-byte public key',
        Uint8Array.of(...TEST_KEY_1.publicKey, 0),
        SIGNATURE,
      ],
      ['63-byte signature', TEST_KEY_1.publicKey, SIGNATURE.subarray(0, 63)],
      [
        '65-byte signature',
        TEST_KEY_1.publicKey,
        Uint8Array.of(...SIGNATURE, 0),
      ],
    ])('rejects a %s as bad_length', (_, publicKey, signature) => {
      expect(verifyConsentSignature(publicKey, MESSAGE, signature)).toBe(
        'bad_length',
      );
    });

    it('rejects a message over the 1024-byte cap as bad_length', () => {
      const oversized = new Uint8Array(1025).fill(0x41);
      const signature = Uint8Array.from(
        sign(null, oversized, TEST_KEY_1.privateKey),
      );
      expect(
        verifyConsentSignature(TEST_KEY_1.publicKey, oversized, signature),
      ).toBe('bad_length');
    });
  });

  describe('section 4.7 vectors script (the copy images.yml runs in the API image)', () => {
    it('passes every vector with plain node and no flags', () => {
      const env = { ...process.env };
      delete env.NODE_OPTIONS;
      const result = spawnSync(
        process.execPath,
        [join(API_ROOT, 'scripts', 'solana-consent-vectors.mjs')],
        { cwd: API_ROOT, env, encoding: 'utf8', timeout: 60_000 },
      );
      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
      // 4 positives and pins, 8 small-order keys, and the 7 other negatives.
      expect(result.stdout).toMatch(/all 19 vectors passed \(node v/);
      for (const name of [
        'non-canonical A',
        'non-canonical R',
        'S + L malleated',
        'wrong message',
        'tampered SIWS',
        'wrong key',
        'wrong signer',
      ]) {
        expect(result.stdout).toContain(`ok   ${name}`);
      }
    });
  });

  describe('section 5.4 strict base58 self-check', () => {
    it('passes test key 1 and its signature', () => {
      expect(isStrictBase58(WORKED_EXAMPLE.recipient, 32)).toBe(true);
      expect(isStrictBase58(WORKED_EXAMPLE_SIGNATURE_B58, 64)).toBe(true);
    });

    it.each([
      ['a 31-byte value', encodeBase58(TEST_KEY_1.publicKey.subarray(0, 31))],
      ['a value with 0', `0${WORKED_EXAMPLE.recipient.slice(1)}`],
      ['the lower-cased address', WORKED_EXAMPLE.recipient.toLowerCase()],
      ['an extra leading 1', `1${WORKED_EXAMPLE.recipient}`],
    ])('fails %s', (_, value) => {
      expect(isStrictBase58(value, 32)).toBe(false);
    });
  });

  describe('Node 26 loader (no build step, no flags)', () => {
    it('resolves the package to workspace source outside node_modules', () => {
      const entry = realpathSync(
        require.resolve('@gogocash/solana-cashback', { paths: [API_ROOT] }),
      );
      expect(entry).toBe(
        realpathSync(
          join(
            API_ROOT,
            '..',
            '..',
            'packages',
            'solana-cashback',
            'src',
            'index.ts',
          ),
        ),
      );
      expect(entry.split(sep)).not.toContain('node_modules');
    });

    it('imports the package from apps/api with plain node', () => {
      const env = { ...process.env };
      delete env.NODE_OPTIONS;
      const result = spawnSync(
        process.execPath,
        [
          '-e',
          "import('@gogocash/solana-cashback').then((m) => console.log(Object.keys(m).length))",
        ],
        { cwd: API_ROOT, env, encoding: 'utf8', timeout: 60_000 },
      );
      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
      expect(Number(result.stdout.trim())).toBeGreaterThan(0);
    });
  });

  describe('section 4.7 rule: no lenient Ed25519 verify', () => {
    // @noble/curves' verify accepts non-canonical encodings unless it is
    // given { zip215: false }. Section 4.7 requires node:crypto, so nothing in
    // the API or the vendored SDK may import a noble Ed25519 module at all
    // (an import ban also catches aliased and destructured calls), and any
    // literal verify call on ed25519 must pass zip215: false inside its own
    // argument list. The patterns are assembled so this file does not match
    // itself.
    const noble = ['@noble', ''].join('/');
    const nobleEd25519 = new RegExp(
      `(?:from\\s*|import\\s*\\(\\s*|require\\s*\\(\\s*)['"]${noble}(?:ed25519|curves(?:/[^'"]*)?/ed25519)(?:\\.js)?['"]`,
    );
    const call = new RegExp(
      `\\b${['ed25519', 'verify'].join('\\s*\\.\\s*')}\\s*\\(`,
      'g',
    );

    /** The text between a call's opening parenthesis and its matching close. */
    function argumentList(text: string, open: number): string {
      let depth = 0;
      for (let i = open; i < text.length; i += 1) {
        if (text[i] === '(') depth += 1;
        if (text[i] === ')') {
          depth -= 1;
          if (depth === 0) return text.slice(open + 1, i);
        }
      }
      return text.slice(open + 1);
    }

    function bareCalls(text: string): number {
      let count = 0;
      for (const match of text.matchAll(call)) {
        const open = match.index + match[0].length - 1;
        if (!/zip215\s*:\s*false/.test(argumentList(text, open))) count += 1;
      }
      return count;
    }

    function sourceFiles(dir: string): string[] {
      return readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter(
          (entry) => entry.isFile() && /\.(?:[cm]?[jt]s|tsx)$/.test(entry.name),
        )
        .map((entry) => join(entry.parentPath, entry.name))
        .filter((path) => !path.split(sep).includes('node_modules'));
    }

    const roots = [
      join(API_ROOT, 'src'),
      join(API_ROOT, 'scripts'),
      join(API_ROOT, '..', '..', 'packages', 'solana-cashback', 'src'),
    ];

    it('finds no noble Ed25519 import in the API or the vendored SDK', () => {
      const importers = roots
        .flatMap(sourceFiles)
        .filter((file) => nobleEd25519.test(readFileSync(file, 'utf8')));
      expect(importers).toEqual([]);
    });

    it('finds no bare ed25519.verify call in the API or the vendored SDK', () => {
      const bare = roots
        .flatMap(sourceFiles)
        .filter((file) => bareCalls(readFileSync(file, 'utf8')) > 0);
      expect(bare).toEqual([]);
    });

    it('catches the shapes a 600-character window missed, and only those', () => {
      const v = ['ed25519', 'verify'].join('.');
      const lib = `${noble}curves/ed25519`;
      expect(
        bareCalls(`${v}(a, b, c); ${v}(d, e, f, { zip215: false });`),
      ).toBe(1);
      expect(bareCalls(`${v}(sig, hash(msg), pk, { zip215: false })`)).toBe(0);
      expect(nobleEd25519.test(`import { ed25519 as ed } from '${lib}';`)).toBe(
        true,
      );
      expect(nobleEd25519.test(`const { verify } = require("${lib}.js")`)).toBe(
        true,
      );
      expect(nobleEd25519.test(`await import('${noble}ed25519')`)).toBe(true);
      expect(
        nobleEd25519.test(`import { sha256 } from '${noble}hashes/sha2'`),
      ).toBe(false);
    });
  });
});
