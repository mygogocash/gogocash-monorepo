#!/usr/bin/env node
/**
 * Contract v0 section 4.7 verifier vectors, run against the vendored SDK
 * (@gogocash/solana-cashback, #2984) by plain `node`, with no flags.
 *
 * Section 4.7 requires the negative fixtures to run in the API image's CI,
 * because production Node/OpenSSL may differ from a laptop's. images.yml runs
 * this file inside the exact API candidate digest it just scanned, with no
 * network, before any lane tag moves:
 *   docker run --rm --network none --entrypoint node <api image>@<digest> \
 *     /app/apps/api/scripts/solana-consent-vectors.mjs   (WORKDIR is /app/apps/api)
 * The api suite also runs it on the CI host (solana-cashback-package.spec.ts),
 * so a broken script fails a pull request before it can block a promotion.
 *
 * Every vector comes from the contract text, not from the SDK: the section 4.6
 * worked example and its signature, test keys with seed
 * sha256("gogocash contract v0 test key <n>"), and the 8 small-order
 * encodings of section 4.7 written out below.
 *
 * Exit codes: 0 every vector passed, 1 a vector failed or the SDK did not load.
 */
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';

const PREFIX = 'solana-consent-vectors:';

/** Contract section 4.6 inputs (fixture `consent_devnet_thb_with_fee`). */
const WORKED_EXAMPLE = Object.freeze({
  cluster: 'devnet',
  recipient: 'HupSGTuM8ra7TEsYhF4M2NuDt3iEPQVJv3WGnrtDg9D4',
  amountAtomic: 3972030n,
  deductedMinor: 15000n,
  feeMinor: 1500n,
  nonce: '75443685f715416cc93848184b356559',
  issuedAtMs: Date.parse('2026-10-02T03:04:05.678Z'),
  withdrawalId: 'cddbbad6db231771bc0060be',
  payoutIdHex: 'c6a87a9e170995438a78874587cb95773a9fa752c5b1633c9e7ae23928c88021',
  programId: 'HWNF2cvXybfAjLbw2pydi7sNFmTfYBjpEWNtY3BJfCje',
});
const WORKED_EXAMPLE_BYTES = 756;
const WORKED_EXAMPLE_SHA256 = 'bfe513dd2f04a2b297170eaf366ef06710189d1a778e94230634979a4db7ac36';
const WORKED_EXAMPLE_SIGNATURE_HEX =
  'd3956b1a12bf7219756157f7e32aea85bd2af06eeb825488bee7e3fed442872ec05bc374d28a46cbea4728a9884e39677e82bd7151159e8af16b116313ee430c';

/** Contract section 4.7 step 2, verbatim. */
const SMALL_ORDER_PUBLIC_KEYS_HEX = Object.freeze([
  '0100000000000000000000000000000000000000000000000000000000000000',
  'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff7f',
  '0000000000000000000000000000000000000000000000000000000000000000',
  '0000000000000000000000000000000000000000000000000000000000000080',
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05',
  '26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc85',
  'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a',
  'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa',
]);

/** p = 2^255 - 19 and L = 2^252 + 27742317777372353535851937790883648493 (section 4.7 steps 3 to 5). */
const FIELD_P = (1n << 255n) - 19n;
const GROUP_L = (1n << 252n) + 27742317777372353535851937790883648493n;

/** Test key n: seed sha256("gogocash contract v0 test key <n>"), PKCS#8 per RFC 8410. */
function testKey(n) {
  const seed = createHash('sha256').update(`gogocash contract v0 test key ${n}`).digest();
  const privateKey = createPrivateKey({
    key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]),
    format: 'der',
    type: 'pkcs8',
  });
  const spki = createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
  return { privateKey, publicKey: Uint8Array.from(spki.subarray(-32)) };
}

function toLittleEndian32(value) {
  const out = new Uint8Array(32);
  let rest = value;
  for (let i = 0; i < 32; i += 1) {
    out[i] = Number(rest & 0xffn);
    rest >>= 8n;
  }
  return out;
}

function fromLittleEndian(bytes) {
  let value = 0n;
  for (let i = bytes.length - 1; i >= 0; i -= 1) value = (value << 8n) | BigInt(bytes[i]);
  return value;
}

const hex = (bytes) => Buffer.from(bytes).toString('hex');
const latin1 = (text) => Uint8Array.from(Buffer.from(text, 'latin1'));

/**
 * The vectors as [name, expected, actual()] rows. `actual` runs lazily so one
 * throwing vector is reported as a failure instead of aborting the run.
 */
function consentVectors(sdk) {
  const key1 = testKey(1);
  const key2 = testKey(2);
  const message = sdk.renderConsentMessage(WORKED_EXAMPLE);
  const signature = Uint8Array.from(Buffer.from(WORKED_EXAMPLE_SIGNATURE_HEX, 'hex'));
  const verify = (publicKey, bytes, sig) => sdk.verifyConsentSignature(publicKey, bytes, sig);
  const withSignatureBytes = (offset, bytes) => {
    const copy = Uint8Array.from(signature);
    copy.set(bytes, offset);
    return copy;
  };
  const nonCanonical = toLittleEndian32(FIELD_P + 1n);
  const tampered = latin1(
    Buffer.from(message).toString('latin1').replace('- gogocash:amount:3972030', '- gogocash:amount:3972031'),
  );
  const otherNonce = sdk.renderConsentMessage({ ...WORKED_EXAMPLE, nonce: '0'.repeat(32) });

  return [
    ['4.6 worked example renders the contract bytes', `${WORKED_EXAMPLE_BYTES} ${WORKED_EXAMPLE_SHA256}`, () =>
      `${message.length} ${createHash('sha256').update(message).digest('hex')}`],
    ['4.6 test key 1 signs the worked example to the contract signature', WORKED_EXAMPLE_SIGNATURE_HEX, () =>
      hex(sign(null, message, key1.privateKey))],
    ['4.7 the SDK lists exactly the 8 small-order encodings', SMALL_ORDER_PUBLIC_KEYS_HEX.join(','), () =>
      [...sdk.SMALL_ORDER_PUBLIC_KEYS_HEX].join(',')],
    ['positive: the worked example verifies', 'ok', () => verify(key1.publicKey, message, signature)],
    ...SMALL_ORDER_PUBLIC_KEYS_HEX.map((key) => [
      `small-order public key ${key}`,
      'A_small_order',
      () => verify(Uint8Array.from(Buffer.from(key, 'hex')), message, signature),
    ]),
    ['non-canonical A (y = p + 1)', 'A_non_canonical', () => verify(nonCanonical, message, signature)],
    ['non-canonical R (y = p + 1)', 'R_non_canonical', () =>
      verify(key1.publicKey, message, withSignatureBytes(0, nonCanonical))],
    ['S + L malleated', 'S_not_reduced', () =>
      verify(key1.publicKey, message, withSignatureBytes(32, toLittleEndian32(fromLittleEndian(signature.subarray(32)) + GROUP_L)))],
    ['wrong message (the same consent with another nonce)', 'signature_invalid', () =>
      verify(key1.publicKey, otherNonce, signature)],
    ['tampered SIWS (amount resource 3972030 -> 3972031)', 'signature_invalid', () =>
      verify(key1.publicKey, tampered, signature)],
    ['wrong key (test key 2)', 'signature_invalid', () => verify(key2.publicKey, message, signature)],
    ['wrong signer (signed by test key 2)', 'signature_invalid', () =>
      verify(key1.publicKey, message, Uint8Array.from(sign(null, message, key2.privateKey)))],
  ];
}

async function main() {
  let sdk;
  try {
    sdk = await import('@gogocash/solana-cashback');
  } catch (error) {
    process.stderr.write(`${PREFIX} cannot load @gogocash/solana-cashback: ${error.message}\n`);
    return 1;
  }
  let rows;
  try {
    rows = consentVectors(sdk);
  } catch (error) {
    process.stderr.write(`${PREFIX} cannot build the vectors: ${error.message}\n`);
    return 1;
  }
  let failed = 0;
  for (const [name, expected, actual] of rows) {
    let got;
    try {
      got = actual();
    } catch (error) {
      got = `threw ${error.message}`;
    }
    if (got === expected) {
      process.stdout.write(`${PREFIX} ok   ${name}\n`);
    } else {
      failed += 1;
      process.stderr.write(`${PREFIX} FAIL ${name}: expected ${expected}, got ${got}\n`);
    }
  }
  const runtime = `node ${process.version}, openssl ${process.versions.openssl}`;
  if (failed > 0) {
    process.stderr.write(`${PREFIX} ${failed} of ${rows.length} vectors failed (${runtime}).\n`);
    return 1;
  }
  process.stdout.write(`${PREFIX} all ${rows.length} vectors passed (${runtime}).\n`);
  return 0;
}

process.exitCode = await main();
