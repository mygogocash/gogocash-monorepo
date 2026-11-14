/**
 * #4157: READ-ONLY census of the rows held as `activation_receipt_unresolved`
 * (src/involve/legacy-quarantine-census.ts). It writes nothing and prints
 * counts only: no tag, phone digit or id. Queries use the shared read-only
 * facade (a projected `find` and a 120 s limit per query).
 *
 * The facade asks for `secondaryPreferred`, which does not keep the load off
 * the primary: on a single-node database, or when no secondary is up, every
 * read goes to the primary. The Railway Mongo runbook
 * (docs/railway-mongo-replica-set.md) describes single-node replica sets,
 * which have no secondary, so expect every read there: one cursor over every
 * held row and, for each 1000 tags, an indexed lookup on `usermycashbacks`
 * and, when an account matched, one on `users`. The load is bounded, so the
 * real safeguards are the run conditions below: the gate machine, and away
 * from the 03:30 ICT re-read.
 *
 * The target must be typed back: without `--confirm-target` it prints the one
 * to use and connects to nothing. It never reads .env, so set MONGO_URI in the
 * command. Run it away from the 03:30 ICT re-read:
 *   MONGO_URI='<read-only uri naming its database>' \
 *     node -r ./scripts/register-swc-runtime.cjs scripts/census-legacy-quarantine.ts \
 *     --confirm-target=<hosts>/<database>
 */
import { runLegacyQuarantineCensus } from '../src/involve/legacy-quarantine-census';
import {
  ReadOnlyAuditUsageError,
  describeMongoTarget,
  runReadOnlyAuditCli,
} from './read-only-audit-cli';

const FLAG = '--confirm-target=';
const USAGE = `Usage: node -r ./scripts/register-swc-runtime.cjs scripts/census-legacy-quarantine.ts ${FLAG}<hosts>/<database>
Read-only census for #4157; never writes. Needs MONGO_URI (a read-only user).`;

if (require.main === module) {
  const argv = process.argv.slice(2);
  const confirmed = argv
    .find((arg) => arg.startsWith(FLAG))
    ?.slice(FLAG.length)
    .trim();
  void runReadOnlyAuditCli({
    name: 'census-legacy-quarantine',
    // The shared parser refuses --confirm-target as a write-looking flag, so
    // it is read here and kept out of what the parser sees.
    argv: argv.filter((arg) => !arg.startsWith(FLAG)),
    usage: USAGE,
    validate: () => {
      const target = describeMongoTarget(process.env.MONGO_URI ?? '');
      if (!target?.database) {
        throw new ReadOnlyAuditUsageError(
          'MONGO_URI must be a mongodb URI that names its database.',
        );
      }
      const expected = `${target.hosts.join(',')}/${target.database}`;
      if (confirmed !== expected) {
        throw new ReadOnlyAuditUsageError(`Run with ${FLAG}${expected}.`);
      }
    },
    run: async (db) =>
      JSON.stringify(await runLegacyQuarantineCensus(db), null, 2),
  });
}
