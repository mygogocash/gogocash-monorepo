import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

/**
 * #2988 — contract v0 §7.9 sweep: no existing query that writes `status` on
 * `withdraws` can match a Solana row (`method: 'solana_usdc'`,
 * `withdraw_mode: 'solana_claim'`). Only `withdraw/solana/` may write the
 * status of a Solana row.
 *
 * Every update call on the withdraw model outside `withdraw/solana/` whose
 * update document names `status` is listed below with the guard that keeps a
 * Solana row out of it, and the guard is checked against the call's own
 * filter text (or, where the filter is a variable, the explicit refusal that
 * runs before it). A new status writer, or one that loses its guard, fails
 * here until it is reviewed against the Solana row shape (§6.7: `address`,
 * `tx_hash` are "", no `parent_withdraw_id`, no `chain_record_state`, no
 * `authorization_*`).
 */

const API_ROOT = resolve(__dirname, '../../..');
const SCAN_ROOTS = [join(API_ROOT, 'src'), join(API_ROOT, 'scripts')];
const SOLANA_DIR = 'src/withdraw/solana/';

const UPDATE_CALL =
  /\b(withdrawModel|withdraws|withdrawCollection)\b\s*(?:\.\s*collection\s*)?\.\s*(updateOne|updateMany|findOneAndUpdate|findByIdAndUpdate|replaceOne|bulkWrite)\s*\(/g;

function listSources(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...listSources(full));
    } else if (
      /\.(ts|mjs|cjs|js)$/.test(entry) &&
      !entry.endsWith('.spec.ts')
    ) {
      out.push(full);
    }
  }
  return out;
}

/** The call's top-level arguments, by bracket depth. */
function callArguments(source: string, openParen: number): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = '';
  for (let i = openParen; i < source.length; i += 1) {
    const char = source[i];
    if ('([{'.includes(char)) {
      depth += 1;
      if (depth === 1) continue;
    } else if (')]}'.includes(char)) {
      depth -= 1;
      if (depth === 0) {
        out.push(current);
        break;
      }
    } else if (char === ',' && depth === 1) {
      out.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  return out;
}

/**
 * The statement that defines `const <name> =` closest before `before`, up to
 * its terminating `;` at bracket depth 0. Empty when there is none.
 */
function definitionOf(source: string, name: string, before: number): string {
  const start = source.lastIndexOf(`const ${name} =`, before);
  if (start < 0) return '';
  let depth = 0;
  for (let i = start; i < before; i += 1) {
    const char = source[i];
    if ('([{'.includes(char)) depth += 1;
    else if (')]}'.includes(char)) depth -= 1;
    else if (char === ';' && depth === 0) return source.slice(start, i);
  }
  return source.slice(start, before);
}

const IDENTIFIER = /^\s*([A-Za-z_$][\w$]*)\s*$/;

interface StatusWriter {
  readonly file: string;
  readonly op: string;
  readonly filter: string;
  readonly source: string;
}

function statusWriters(): StatusWriter[] {
  const writers: StatusWriter[] = [];
  for (const path of SCAN_ROOTS.flatMap(listSources)) {
    const file = relative(API_ROOT, path);
    if (file.startsWith(SOLANA_DIR)) continue;
    const source = readFileSync(path, 'utf8');
    UPDATE_CALL.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = UPDATE_CALL.exec(source))) {
      const op = match[2];
      const args = callArguments(source, match.index + match[0].length - 1);
      const rawUpdate = op === 'bulkWrite' ? (args[0] ?? '') : (args[1] ?? '');
      // An update held in a variable is read from its definition.
      const variable = IDENTIFIER.exec(rawUpdate)?.[1];
      const update = variable
        ? definitionOf(source, variable, match.index)
        : rawUpdate;
      if (variable && !update) {
        // Unresolvable: treat as a writer so it must be reviewed.
        writers.push({ file, op, filter: args[0] ?? '', source });
        continue;
      }
      if (
        op === 'bulkWrite' ||
        op === 'replaceOne' ||
        /\bstatus\b/.test(update)
      ) {
        writers.push({ file, op, filter: args[0] ?? '', source });
      }
    }
  }
  return writers;
}

/**
 * The reviewed writers, in file order, each with the guard that excludes a
 * Solana row. `in: 'filter'` must match the call's filter argument; `in:
 * 'file'` is an explicit refusal before the write, for a variable filter.
 */
const REVIEWED: Array<{
  file: string;
  op: string;
  guard: RegExp;
  in: 'filter' | 'file';
  why: string;
}> = [
  {
    file: 'src/admin/admin.service.ts',
    op: 'findOneAndUpdate',
    guard: /existing\.method !== 'bank_transfer'/,
    in: 'file',
    why: 'updateRequestWithdraw refuses every method but bank_transfer, in the same transaction, before this CAS',
  },
  {
    file: 'src/admin/admin.service.ts',
    op: 'updateMany',
    guard: /liveCompanionMongoFilter\(/,
    in: 'filter',
    why: 'companion rows carry parent_withdraw_id; a Solana row never does',
  },
  {
    file: 'src/withdraw/withdraw.service.ts',
    op: 'updateMany',
    guard: /liveCompanionMongoFilter\(/,
    in: 'filter',
    why: 'companion rows carry parent_withdraw_id; a Solana row never does',
  },
  {
    file: 'src/withdraw/withdraw.service.ts',
    op: 'findOneAndUpdate',
    guard: /chain_record_state:\s*\{\s*\$in:/,
    in: 'filter',
    why: 'the EVM chain-record rollback; a Solana row has no chain_record_state',
  },
  {
    file: 'src/withdraw/withdraw.service.ts',
    op: 'updateMany',
    guard: /parent_withdraw_id:\s*record\._id/,
    in: 'filter',
    why: 'companions of an EVM row; a Solana row has no parent_withdraw_id',
  },
  {
    file: 'src/withdraw/withdraw.service.ts',
    op: 'findOneAndUpdate',
    guard: /withdraw_mode:\s*'manual'/,
    in: 'filter',
    why: "markWithdrawPaid: manual rows only (a Solana row is 'solana_claim'), after assertNotSolanaWithdrawRow",
  },
  {
    file: 'src/withdraw/withdraw.service.ts',
    op: 'findOneAndUpdate',
    guard: /tx_hash:\s*payoutTxHash/,
    in: 'filter',
    why: 'approveWithdrawRequest: a canonical EVM hash; a Solana row stores "" (§6.7), after assertNotSolanaWithdrawRow',
  },
  {
    file: 'src/withdraw/withdraw.service.ts',
    op: 'findOneAndUpdate',
    guard: /method:\s*'bank_transfer'/,
    in: 'filter',
    why: 'correctPayoutDetails: bank-transfer rows only',
  },
];

describe('Solana legacy status-writer sweep (contract v0 §7.9)', () => {
  const writers = statusWriters();

  it('finds exactly the reviewed status writers outside withdraw/solana/', () => {
    expect(writers.map(({ file, op }) => ({ file, op }))).toEqual(
      REVIEWED.map(({ file, op }) => ({ file, op })),
    );
  });

  it.each(REVIEWED.map((entry, index) => [index, entry.why, entry] as const))(
    'writer %i keeps its guard: %s',
    (index, _why, entry) => {
      const writer = writers[index];
      const haystack = entry.in === 'filter' ? writer.filter : writer.source;
      expect(haystack).toMatch(entry.guard);
    },
  );

  it('the explicit refusals run in the two admin settlement paths', () => {
    const source = readFileSync(
      join(API_ROOT, 'src/withdraw/withdraw.service.ts'),
      'utf8',
    );
    for (const method of ['markWithdrawPaid', 'approveWithdrawRequest']) {
      const start = source.indexOf(`  async ${method}(`);
      const firstWrite = source.indexOf('runSerializedWithdraw(', start);
      const refusal = source.indexOf(
        'assertNotSolanaWithdrawRow(before)',
        start,
      );
      expect(start).toBeGreaterThan(-1);
      expect(refusal).toBeGreaterThan(start);
      expect(refusal).toBeLessThan(firstWrite);
    }
  });
});
