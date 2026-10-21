import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { ExecutionContext, UnauthorizedException } from '@nestjs/common';

import {
  GOLINK_PREVIEW_REQUIRE_SIGNIN_ENV,
  GoLinkPreviewSignInGuard,
  isGoLinkPreviewSignInRequired,
} from './golink-preview-sign-in.guard';

/*
 * #2587 — the gate only decides WHETHER the member guards run; the member
 * guards themselves decide the answer. HTTP behaviour against the real guards
 * is in golink-preview-sign-in.http.spec.ts.
 */

describe('isGoLinkPreviewSignInRequired', () => {
  it('reads GOLINK_PREVIEW_REQUIRE_SIGNIN', () => {
    expect(GOLINK_PREVIEW_REQUIRE_SIGNIN_ENV).toBe(
      'GOLINK_PREVIEW_REQUIRE_SIGNIN',
    );
  });

  it('is on only for the literal 1 (fail-closed to the public route)', () => {
    expect(
      isGoLinkPreviewSignInRequired({ GOLINK_PREVIEW_REQUIRE_SIGNIN: '1' }),
    ).toBe(true);
    for (const value of [undefined, '', '0', 'true', 'TRUE', ' 1', '01']) {
      expect(
        isGoLinkPreviewSignInRequired({ GOLINK_PREVIEW_REQUIRE_SIGNIN: value }),
      ).toBe(false);
    }
  });
});

describe('GoLinkPreviewSignInGuard', () => {
  const saved = process.env[GOLINK_PREVIEW_REQUIRE_SIGNIN_ENV];
  const context = {} as ExecutionContext;
  const calls: string[] = [];
  const firebaseAuth = {
    canActivate: jest.fn(async () => {
      calls.push('auth');
      return true;
    }),
  };
  const termsAcceptance = {
    canActivate: jest.fn(async () => {
      calls.push('terms');
      return true;
    }),
  };
  const guard = new GoLinkPreviewSignInGuard(
    firebaseAuth as never,
    termsAcceptance as never,
  );

  beforeEach(() => {
    calls.length = 0;
    firebaseAuth.canActivate.mockClear();
    termsAcceptance.canActivate.mockClear();
  });

  afterAll(() => {
    if (saved === undefined)
      delete process.env[GOLINK_PREVIEW_REQUIRE_SIGNIN_ENV];
    else process.env[GOLINK_PREVIEW_REQUIRE_SIGNIN_ENV] = saved;
  });

  it('flag off: allows without running either member guard', async () => {
    delete process.env[GOLINK_PREVIEW_REQUIRE_SIGNIN_ENV];

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(calls).toEqual([]);
  });

  it('flag on: runs Firebase auth, then Terms, on the same context', async () => {
    process.env[GOLINK_PREVIEW_REQUIRE_SIGNIN_ENV] = '1';

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(calls).toEqual(['auth', 'terms']);
    expect(firebaseAuth.canActivate).toHaveBeenCalledWith(context);
    expect(termsAcceptance.canActivate).toHaveBeenCalledWith(context);
  });

  it('flag on: a refused sign-in propagates and Terms never runs', async () => {
    process.env[GOLINK_PREVIEW_REQUIRE_SIGNIN_ENV] = '1';
    firebaseAuth.canActivate.mockRejectedValueOnce(
      new UnauthorizedException('Missing token'),
    );

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );
    expect(termsAcceptance.canActivate).not.toHaveBeenCalled();
  });

  it('flag on: a Terms refusal is the answer', async () => {
    process.env[GOLINK_PREVIEW_REQUIRE_SIGNIN_ENV] = '1';
    termsAcceptance.canActivate.mockResolvedValueOnce(false);

    await expect(guard.canActivate(context)).resolves.toBe(false);
  });
});

describe('GOLINK_PREVIEW_REQUIRE_SIGNIN environment templates', () => {
  const API_ROOT = resolve(__dirname, '../..');
  const REPO_ROOT = resolve(API_ROOT, '../..');

  it('apps/api/.env.example documents it blank (default off)', () => {
    const text = readFileSync(join(API_ROOT, '.env.example'), 'utf8');
    expect(text).toMatch(/^GOLINK_PREVIEW_REQUIRE_SIGNIN=$/m);
  });

  it('docs/railway-env-matrix.md shows it for gogocash-api, commented out', () => {
    const text = readFileSync(
      join(REPO_ROOT, 'docs/railway-env-matrix.md'),
      'utf8',
    );
    expect(text).toContain(
      "# railway variables --set 'GOLINK_PREVIEW_REQUIRE_SIGNIN=1' --service gogocash-api",
    );
  });
});
