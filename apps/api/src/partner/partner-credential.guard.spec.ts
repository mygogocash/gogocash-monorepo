import {
  ExecutionContext,
  ForbiddenException,
  ServiceUnavailableException,
} from '@nestjs/common';

import { PartnerCredentialGuard } from './partner-credential.guard';
import type { PartnerCredentialService } from './partner-credential.service';

/**
 * Build an ExecutionContext stub whose HTTP request carries the given
 * headers. The guard only reads `switchToHttp().getRequest().headers`, so
 * the stub can be minimal.
 */
function makeContext(headers: Record<string, string>): ExecutionContext {
  const request: Record<string, unknown> = { headers };
  return {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => ({}),
      getNext: () => ({}),
    }),
    getHandler: () => undefined,
    getClass: () => undefined,
  } as unknown as ExecutionContext;
}

function makeService(
  verify: PartnerCredentialService['verify'],
): PartnerCredentialService {
  return { verify } as unknown as PartnerCredentialService;
}

describe('PartnerCredentialGuard', () => {
  it('throws 403 when both headers are missing', async () => {
    // 403 is deliberate: 401 would tell an anonymous scanner "yes, we have
    // a credential-based API here, keep trying credentials" — the guard's
    // whole point is that every miss looks identical to the outside.
    const guard = new PartnerCredentialGuard(
      makeService(jest.fn().mockResolvedValue(null)),
    );
    await expect(guard.canActivate(makeContext({}))).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('throws 403 when credential id header is present but secret is not', async () => {
    // Split-header case: an integration that lands one header but drops the
    // other must not slip through with an undefined secret.
    const guard = new PartnerCredentialGuard(
      makeService(jest.fn().mockResolvedValue(null)),
    );
    await expect(
      guard.canActivate(
        makeContext({ 'x-partner-credential-id': 'pk_abc' }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('throws 403 when the credential is unknown or the secret is wrong', async () => {
    const verify = jest.fn().mockResolvedValue(null);
    const guard = new PartnerCredentialGuard(makeService(verify));
    await expect(
      guard.canActivate(
        makeContext({
          'x-partner-credential-id': 'pk_abc',
          authorization: 'Bearer sk_wrong',
        }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(verify).toHaveBeenCalledWith('pk_abc', 'sk_wrong');
  });

  it('accepts Authorization: Bearer <secret> on the happy path', async () => {
    const verify = jest.fn().mockResolvedValue({
      partner_key: 'minipay',
      credential_id: 'pk_abc',
      env: 'sandbox',
    });
    const guard = new PartnerCredentialGuard(makeService(verify));
    const context = makeContext({
      'x-partner-credential-id': 'pk_abc',
      authorization: 'Bearer sk_right',
    });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    const request = (context.switchToHttp().getRequest() as {
      partner?: unknown;
    });
    expect(request.partner).toEqual({
      partner_key: 'minipay',
      credential_id: 'pk_abc',
      env: 'sandbox',
    });
  });

  it('accepts X-Partner-Secret as a fallback header', async () => {
    // Some partner runtimes cannot set a custom Authorization header
    // (older SDKs, some serverless runtimes). Keep the fallback path
    // exercised so a well-meaning refactor doesn't quietly drop it.
    const verify = jest.fn().mockResolvedValue({
      partner_key: 'minipay',
      credential_id: 'pk_abc',
      env: 'live',
    });
    const guard = new PartnerCredentialGuard(makeService(verify));
    await expect(
      guard.canActivate(
        makeContext({
          'x-partner-credential-id': 'pk_abc',
          'x-partner-secret': 'sk_right',
        }),
      ),
    ).resolves.toBe(true);
    expect(verify).toHaveBeenCalledWith('pk_abc', 'sk_right');
  });

  it('throws 503 when the credential lookup itself throws (DB down)', async () => {
    // The most important test in the file: a Mongo flap MUST NOT look
    // like "wrong credential" to the partner. If it did, an operator
    // would page in the middle of the night and rotate a perfectly good
    // key out of production, chasing a phantom auth failure.
    const verify = jest
      .fn()
      .mockRejectedValue(new Error('Mongo connection reset'));
    const guard = new PartnerCredentialGuard(makeService(verify));
    await expect(
      guard.canActivate(
        makeContext({
          'x-partner-credential-id': 'pk_abc',
          authorization: 'Bearer sk_right',
        }),
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('ignores a non-Bearer Authorization scheme and falls back to X-Partner-Secret', async () => {
    // A partner sending `Authorization: Basic ...` for some other API on
    // the same host must not be treated as a valid partner secret — the
    // Base64 blob would parse as garbage. The guard falls back to
    // X-Partner-Secret; if that isn't set either, it's a 403.
    const verify = jest.fn().mockResolvedValue(null);
    const guard = new PartnerCredentialGuard(makeService(verify));
    await expect(
      guard.canActivate(
        makeContext({
          'x-partner-credential-id': 'pk_abc',
          authorization: 'Basic dXNlcjpwYXNz',
        }),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    // Because no secret survives extraction, verify is never called.
    expect(verify).not.toHaveBeenCalled();
  });
});
