import { NotFoundException, UnauthorizedException } from '@nestjs/common';

import { AdminSessionController } from './admin-session.controller';
import {
  ADMIN_MCP_ACCESS_AUDIENCE_FLAG,
  ADMIN_MCP_ACCESS_ISSUER_FLAG,
  ADMIN_MCP_ACCESS_JWKS_URL_FLAG,
  ADMIN_MCP_SESSION_FLAG,
  ADMIN_MCP_SESSION_GENERATION_FLAG,
  ADMIN_MCP_WRITES_FLAG,
  adminMcpAccessJwtConfig,
  adminMcpSessionGeneration,
  isAdminMcpSessionEnabled,
  isAdminMcpWritesEnabled,
} from './admin-mcp-session';
import { ADMIN_ACCESS_TTL } from './admin-session.service';

describe('isAdminMcpSessionEnabled', () => {
  it('enables only on the exact string "true" plus a generation', () => {
    expect(
      isAdminMcpSessionEnabled({
        [ADMIN_MCP_SESSION_FLAG]: 'true',
        [ADMIN_MCP_SESSION_GENERATION_FLAG]: 'preview-2026-09-09.1',
      }),
    ).toBe(true);
  });

  it('requires a bounded signed deployment generation', () => {
    expect(isAdminMcpSessionEnabled({ [ADMIN_MCP_SESSION_FLAG]: 'true' })).toBe(
      false,
    );
    expect(
      adminMcpSessionGeneration({
        [ADMIN_MCP_SESSION_GENERATION_FLAG]: ' bad generation ',
      }),
    ).toBeNull();
  });

  it('fails closed on anything else', () => {
    for (const value of [
      'TRUE',
      'True',
      '1',
      'yes',
      'on',
      '',
      ' true',
      'true ',
    ]) {
      expect(
        isAdminMcpSessionEnabled({ [ADMIN_MCP_SESSION_FLAG]: value }),
      ).toBe(false);
    }
    expect(isAdminMcpSessionEnabled({})).toBe(false);
  });
});

describe('isAdminMcpWritesEnabled', () => {
  it('enables only on the exact string "true"', () => {
    expect(isAdminMcpWritesEnabled({ [ADMIN_MCP_WRITES_FLAG]: 'true' })).toBe(
      true,
    );
    expect(isAdminMcpWritesEnabled({ [ADMIN_MCP_WRITES_FLAG]: '1' })).toBe(
      false,
    );
    expect(isAdminMcpWritesEnabled({})).toBe(false);
  });
});

describe('adminMcpAccessJwtConfig', () => {
  it('requires https JWKS plus issuer and audience', () => {
    expect(
      adminMcpAccessJwtConfig({
        [ADMIN_MCP_ACCESS_JWKS_URL_FLAG]:
          'https://example.cloudflareaccess.com/cdn-cgi/access/certs',
        [ADMIN_MCP_ACCESS_ISSUER_FLAG]: 'https://example.cloudflareaccess.com',
        [ADMIN_MCP_ACCESS_AUDIENCE_FLAG]: 'audience-id',
      }),
    ).toEqual({
      jwksUrl: 'https://example.cloudflareaccess.com/cdn-cgi/access/certs',
      issuer: 'https://example.cloudflareaccess.com',
      audience: 'audience-id',
    });
  });

  it('rejects http JWKS URLs', () => {
    expect(
      adminMcpAccessJwtConfig({
        [ADMIN_MCP_ACCESS_JWKS_URL_FLAG]: 'http://evil.example/jwks',
        [ADMIN_MCP_ACCESS_ISSUER_FLAG]: 'https://example.cloudflareaccess.com',
        [ADMIN_MCP_ACCESS_AUDIENCE_FLAG]: 'audience-id',
      }),
    ).toBeNull();
  });
});

describe('AdminSessionController.mcpExchange', () => {
  const originalFlag = process.env[ADMIN_MCP_SESSION_FLAG];
  const originalGeneration = process.env[ADMIN_MCP_SESSION_GENERATION_FLAG];

  beforeEach(() => {
    process.env[ADMIN_MCP_SESSION_GENERATION_FLAG] = 'test-mcp-generation-1';
  });

  afterEach(() => {
    if (originalFlag === undefined) delete process.env[ADMIN_MCP_SESSION_FLAG];
    else process.env[ADMIN_MCP_SESSION_FLAG] = originalFlag;
    if (originalGeneration === undefined)
      delete process.env[ADMIN_MCP_SESSION_GENERATION_FLAG];
    else process.env[ADMIN_MCP_SESSION_GENERATION_FLAG] = originalGeneration;
  });

  function makeController({
    issueMcpAccessToken = jest.fn(),
    findByEmail = jest.fn(),
    verifyAccessJwt = jest.fn(),
  }: {
    issueMcpAccessToken?: jest.Mock;
    findByEmail?: jest.Mock;
    verifyAccessJwt?: jest.Mock;
  } = {}) {
    const sessions = {
      issueMcpAccessToken,
    } as unknown as ConstructorParameters<typeof AdminSessionController>[0];
    const userAdmins = {
      findByEmail,
    } as unknown as ConstructorParameters<typeof AdminSessionController>[1];
    const controller = new AdminSessionController(sessions, userAdmins);
    controller.verifyAccessJwt = verifyAccessJwt;
    return {
      controller,
      issueMcpAccessToken,
      findByEmail,
      verifyAccessJwt,
    };
  }

  it('404s when disabled, without verifying the Access JWT', async () => {
    delete process.env[ADMIN_MCP_SESSION_FLAG];
    const { controller, verifyAccessJwt, issueMcpAccessToken } =
      makeController();

    await expect(
      controller.mcpExchange({ accessToken: 'anything' }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(verifyAccessJwt).not.toHaveBeenCalled();
    expect(issueMcpAccessToken).not.toHaveBeenCalled();
  });

  it('returns a 15-minute access token for a known admin email', async () => {
    process.env[ADMIN_MCP_SESSION_FLAG] = 'true';
    const verifyAccessJwt = jest
      .fn()
      .mockResolvedValue({ email: 'ops@gogocash.co' });
    const findByEmail = jest.fn().mockResolvedValue({
      _id: '507f1f77bcf86cd799439011',
      email: 'ops@gogocash.co',
      username: 'ops',
      role: 'admin',
      session_version: 1,
    });
    const issueMcpAccessToken = jest.fn().mockReturnValue({
      accessToken: 'mcp-access-1',
    });
    const { controller } = makeController({
      verifyAccessJwt,
      findByEmail,
      issueMcpAccessToken,
    });

    await expect(
      controller.mcpExchange({ accessToken: 'access-jwt' }),
    ).resolves.toEqual({
      token: 'mcp-access-1',
      expires_in: ADMIN_ACCESS_TTL,
      writes_enabled: false,
    });
    expect(verifyAccessJwt).toHaveBeenCalledWith('access-jwt');
    expect(findByEmail).toHaveBeenCalledWith('ops@gogocash.co');
    expect(issueMcpAccessToken).toHaveBeenCalledTimes(1);
  });

  it('uses the same generic 401 when the email is not an admin', async () => {
    process.env[ADMIN_MCP_SESSION_FLAG] = 'true';
    const verifyAccessJwt = jest
      .fn()
      .mockResolvedValue({ email: 'stranger@example.com' });
    const findByEmail = jest.fn().mockResolvedValue(null);
    const { controller, issueMcpAccessToken } = makeController({
      verifyAccessJwt,
      findByEmail,
    });

    await expect(
      controller.mcpExchange({ accessToken: 'access-jwt' }),
    ).rejects.toBeInstanceOf(UnauthorizedException);
    expect(issueMcpAccessToken).not.toHaveBeenCalled();
  });
});
