import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, resolve } from 'path';

/**
 * Source-pin sweep: controllers must not throw a bare `Error`.
 *
 * SanitisedExceptionFilter maps every non-HttpException to a 500, so a bare
 * `throw new Error(...)` in a controller turns a caller mistake (not found,
 * bad input, conflict, forbidden) into a server fault that pages on-call.
 * Throw the matching Nest exception (NotFoundException, BadRequestException,
 * ConflictException, ForbiddenException, ...) with a user-safe message.
 *
 * The allowlist below holds the only deliberate exceptions. Each is a genuine
 * invariant or not a server-side throw at all; a new entry needs the same bar.
 */
const SRC = resolve(__dirname, '..');
const BARE_ERROR = /\bthrow\s+new\s+Error\s*\(/g;

const ALLOWED_BARE_ERRORS: Record<string, { count: number; why: string }> = {
  'partner/partner-ingest.controller.ts': {
    count: 1,
    why: 'Guard-chain misconfiguration invariant: PartnerCredentialGuard must attach req.partner.',
  },
  'pdpa/pdpa.controller.ts': {
    count: 1,
    why: 'Guard-chain invariant: FirebaseAuthGuard must attach req.user.sub.',
  },
  'telegram-bot/telegram-auth.controller.ts': {
    count: 1,
    why: 'Browser-side script inside a served HTML template, not a server throw.',
  },
};

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return walk(full);
    return [full];
  });
}

describe('controller bare Error sweep', () => {
  const controllers = walk(SRC).filter((file) =>
    file.endsWith('.controller.ts'),
  );

  it('finds the controllers it sweeps', () => {
    expect(controllers.length).toBeGreaterThan(20);
  });

  it('no controller throws a bare Error outside the reviewed allowlist', () => {
    const offenders: string[] = [];
    for (const file of controllers) {
      const rel = relative(SRC, file).split('\\').join('/');
      const count = (readFileSync(file, 'utf8').match(BARE_ERROR) ?? []).length;
      const allowed = ALLOWED_BARE_ERRORS[rel]?.count ?? 0;
      if (count > allowed) {
        offenders.push(
          `${rel}: ${count} bare Error throw(s), allowed ${allowed}`,
        );
      }
    }
    expect(offenders).toEqual([]);
  });

  it('keeps every allowlist entry live so stale exemptions are removed', () => {
    const stale = Object.entries(ALLOWED_BARE_ERRORS)
      .filter(([rel, { count }]) => {
        const source = readFileSync(join(SRC, rel), 'utf8');
        return (source.match(BARE_ERROR) ?? []).length < count;
      })
      .map(([rel]) => rel);
    expect(stale).toEqual([]);
  });
});
