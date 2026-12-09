import { generateKeyPairSync } from 'node:crypto';
import * as http from 'node:http';
import { UnauthorizedException } from '@nestjs/common';
import * as jwt from 'jsonwebtoken';

import { createAccessJwtVerifier, emailFromAccessPayload } from './access-jwt';
import { adminWebAccessJwtConfig } from './admin-web-access';

describe('emailFromAccessPayload', () => {
  it('accepts a lowercase email claim', () => {
    expect(emailFromAccessPayload({ email: 'ops@gogocash.co' })).toBe(
      'ops@gogocash.co',
    );
  });

  it('trims and lowercases', () => {
    expect(emailFromAccessPayload({ email: '  Ops@GoGoCash.CO ' })).toBe(
      'ops@gogocash.co',
    );
  });

  it('rejects missing or malformed emails', () => {
    expect(emailFromAccessPayload(null)).toBeNull();
    expect(emailFromAccessPayload({})).toBeNull();
    expect(emailFromAccessPayload({ email: 'not-an-email' })).toBeNull();
    expect(emailFromAccessPayload({ email: 'a@b' })).toBeNull();
    expect(emailFromAccessPayload({ email: 1 })).toBeNull();
  });

  it('rejects Cloudflare Access service tokens carrying common_name', () => {
    expect(
      emailFromAccessPayload({
        common_name: '0b17f151af17440e9ae2194eb68a8843.access',
        email: 'ops@gogocash.co',
      }),
    ).toBeNull();
    expect(
      emailFromAccessPayload({
        common_name: 'service-token',
      }),
    ).toBeNull();
  });
});

describe('adminWebAccessJwtConfig', () => {
  const AUD_A = 'a'.repeat(64);
  const AUD_B = 'b'.repeat(64);

  it('accepts https *.cloudflareaccess.com and comma-separated 64-hex AUD tags', () => {
    expect(
      adminWebAccessJwtConfig({
        CF_ACCESS_TEAM_DOMAIN: 'https://gogocash.cloudflareaccess.com',
        CF_ACCESS_AUD: `${AUD_A}, ${AUD_B.toUpperCase()}`,
      }),
    ).toEqual({
      jwksUrl: 'https://gogocash.cloudflareaccess.com/cdn-cgi/access/certs',
      issuer: 'https://gogocash.cloudflareaccess.com',
      audiences: [AUD_A, AUD_B],
    });
  });

  it('fails closed when missing or malformed', () => {
    expect(adminWebAccessJwtConfig({})).toBeNull();
    expect(
      adminWebAccessJwtConfig({
        CF_ACCESS_TEAM_DOMAIN: 'https://evil.example.com',
        CF_ACCESS_AUD: AUD_A,
      }),
    ).toBeNull();
    expect(
      adminWebAccessJwtConfig({
        CF_ACCESS_TEAM_DOMAIN: 'https://gogocash.cloudflareaccess.com',
        CF_ACCESS_AUD: 'not-64-hex',
      }),
    ).toBeNull();
  });
});

describe('createAccessJwtVerifier', () => {
  const AUD_1 = 'c'.repeat(64);
  const AUD_2 = 'd'.repeat(64);
  const ISSUER = 'https://gogocash.cloudflareaccess.com';

  let server: http.Server;
  let jwksUrl: string;
  let privateKeyPem: string;
  let otherPrivateKeyPem: string;

  beforeAll(async () => {
    const primary = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    const secondary = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    privateKeyPem = primary.privateKey;
    otherPrivateKeyPem = secondary.privateKey;

    const jwk = await crypto.subtle.exportKey(
      'jwk',
      await crypto.subtle.importKey(
        'spki',
        Buffer.from(
          primary.publicKey.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''),
          'base64',
        ),
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        true,
        ['verify'],
      ),
    );

    server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          keys: [{ ...jwk, kid: 'k1', alg: 'RS256', use: 'sig' }],
        }),
      );
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Expected TCP port');
    }
    jwksUrl = `http://127.0.0.1:${addr.port}/certs`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  });

  it('verifies a human Access JWT across single or multi AUD and rejects service tokens or forged keys', async () => {
    const verify = createAccessJwtVerifier({
      jwksUrl,
      issuer: ISSUER,
      audience: [AUD_1, AUD_2],
    });

    const valid = jwt.sign(
      { email: 'Fronk.Kunanon@gogocash.co' },
      privateKeyPem,
      {
        algorithm: 'RS256',
        keyid: 'k1',
        issuer: ISSUER,
        audience: AUD_2,
        expiresIn: '5m',
      },
    );
    await expect(verify(valid)).resolves.toEqual({
      email: 'fronk.kunanon@gogocash.co',
    });

    const serviceToken = jwt.sign(
      { common_name: 'ci-token.access', email: 'fronk.kunanon@gogocash.co' },
      privateKeyPem,
      {
        algorithm: 'RS256',
        keyid: 'k1',
        issuer: ISSUER,
        audience: AUD_1,
        expiresIn: '5m',
      },
    );
    await expect(verify(serviceToken)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    const wrongIssuer = jwt.sign(
      { email: 'fronk.kunanon@gogocash.co' },
      privateKeyPem,
      {
        algorithm: 'RS256',
        keyid: 'k1',
        issuer: 'https://other.cloudflareaccess.com',
        audience: AUD_1,
        expiresIn: '5m',
      },
    );
    await expect(verify(wrongIssuer)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    const wrongAud = jwt.sign(
      { email: 'fronk.kunanon@gogocash.co' },
      privateKeyPem,
      {
        algorithm: 'RS256',
        keyid: 'k1',
        issuer: ISSUER,
        audience: 'e'.repeat(64),
        expiresIn: '5m',
      },
    );
    await expect(verify(wrongAud)).rejects.toBeInstanceOf(
      UnauthorizedException,
    );

    const forged = jwt.sign(
      { email: 'fronk.kunanon@gogocash.co' },
      otherPrivateKeyPem,
      {
        algorithm: 'RS256',
        keyid: 'k1',
        issuer: ISSUER,
        audience: AUD_1,
        expiresIn: '5m',
      },
    );
    await expect(verify(forged)).rejects.toBeInstanceOf(UnauthorizedException);
  });
});
