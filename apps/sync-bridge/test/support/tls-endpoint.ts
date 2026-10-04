// Loopback endpoints for the lock session's transport failures (#3020): a
// port nothing listens on (ECONNREFUSED), and a stand-in Postgres server that
// accepts the SSLRequest and then presents a self-signed certificate, which
// sslmode=verify-full rejects (DEPTH_ZERO_SELF_SIGNED_CERT). Also a test CA
// and a loopback server certificate it signed, for the HTTPS stub of the
// dead-man drill (#3018, ./https-stub.ts), which the bridge trusts through
// NODE_EXTRA_CA_CERTS. Nothing leaves 127.0.0.1, and no key or certificate is
// stored in the repository: all are made in memory for each endpoint.

import { generateKeyPairSync, sign, X509Certificate, type KeyObject } from "node:crypto";
import { createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { createSecureContext, TLSSocket } from "node:tls";

/** One DER element: tag, definite length, body. */
function der(tag: number, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  const n = body.length;
  const length = n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : [0x82, n >> 8, n & 0xff];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
}

const sequence = (...parts: Buffer[]) => der(0x30, ...parts);
const oid = (...bytes: number[]) => der(0x06, Buffer.from(bytes));
const TRUE = der(0x01, Buffer.from([0xff]));
/** ecdsa-with-SHA256, 1.2.840.10045.4.3.2; ECDSA identifiers carry no parameters. */
const ECDSA_SHA256 = sequence(oid(0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02));
/** CN=<cn> (commonName is 2.5.4.3). */
const nameOf = (cn: string) => sequence(der(0x31, sequence(oid(0x55, 0x04, 0x03), der(0x0c, Buffer.from(cn)))));
const NAME = nameOf("sync-bridge-test");
/** 2025-01-01 to 2035-01-01, as UTCTime. */
const VALIDITY = sequence(der(0x17, Buffer.from("250101000000Z")), der(0x17, Buffer.from("350101000000Z")));

/** The v3 extensions the loopback certificates carry. */
const BASIC_CONSTRAINTS = oid(0x55, 0x1d, 0x13);
const KEY_USAGE = oid(0x55, 0x1d, 0x0f);
const EXT_KEY_USAGE = oid(0x55, 0x1d, 0x25);
const SUBJECT_ALT_NAME = oid(0x55, 0x1d, 0x11);
/** id-kp-serverAuth, 1.3.6.1.5.5.7.3.1. */
const SERVER_AUTH = oid(0x2b, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x01);

/** One extension: its OID, critical when marked, and its value's DER inside an OCTET STRING. */
const extension = (id: Buffer, critical: boolean, value: Buffer) => sequence(id, ...(critical ? [TRUE] : []), der(0x04, value));

/** An X.509 v3 certificate for `publicKey`, signed by `signer`, as PEM. */
function certificate(parts: {
  readonly serial: number;
  readonly issuer: Buffer;
  readonly subject: Buffer;
  readonly publicKey: KeyObject;
  readonly signer: KeyObject;
  readonly extensions?: readonly Buffer[];
}): string {
  const tbs = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, Buffer.from([parts.serial])),
    ECDSA_SHA256,
    parts.issuer,
    VALIDITY,
    parts.subject,
    parts.publicKey.export({ type: "spki", format: "der" }),
    ...(parts.extensions === undefined ? [] : [der(0xa3, sequence(...parts.extensions))]),
  );
  const signature = sign("sha256", tbs, parts.signer);
  return new X509Certificate(sequence(tbs, ECDSA_SHA256, der(0x03, Buffer.from([0]), signature))).toString();
}

const p256 = () => generateKeyPairSync("ec", { namedCurve: "P-256" });
const pem = (key: KeyObject) => key.export({ type: "pkcs8", format: "pem" }).toString();

/** A P-256 key and a self-signed X.509 v3 certificate for it, both PEM. */
function selfSigned(): { key: string; cert: string } {
  const { privateKey, publicKey } = p256();
  return { key: pem(privateKey), cert: certificate({ serial: 1, issuer: NAME, subject: NAME, publicKey, signer: privateKey }) };
}

export interface LoopbackCertificates {
  /** The test CA's certificate, PEM: the one thing a client must trust (NODE_EXTRA_CA_CERTS). */
  readonly ca: string;
  /** The server's P-256 key, PEM. */
  readonly key: string;
  /** The server's certificate for IP 127.0.0.1 and DNS localhost, signed by the CA, PEM. */
  readonly cert: string;
}

/**
 * A test CA (CA:true, keyCertSign) and a server certificate it signed for
 * 127.0.0.1 and localhost (serverAuth). The CA's key is never exported, so
 * nothing else is ever issued under it.
 */
export function loopbackCertificates(): LoopbackCertificates {
  const ca = p256();
  const server = p256();
  const caName = nameOf("sync-bridge-test-ca");
  return {
    ca: certificate({
      serial: 1,
      issuer: caName,
      subject: caName,
      publicKey: ca.publicKey,
      signer: ca.privateKey,
      extensions: [
        extension(BASIC_CONSTRAINTS, true, sequence(TRUE)),
        // keyCertSign and cRLSign: bits 5 and 6, one unused bit.
        extension(KEY_USAGE, true, der(0x03, Buffer.from([0x01, 0x06]))),
      ],
    }),
    key: pem(server.privateKey),
    cert: certificate({
      serial: 2,
      issuer: caName,
      subject: nameOf("localhost"),
      publicKey: server.publicKey,
      signer: ca.privateKey,
      extensions: [
        extension(BASIC_CONSTRAINTS, true, sequence()),
        // digitalSignature: bit 0, seven unused bits.
        extension(KEY_USAGE, true, der(0x03, Buffer.from([0x07, 0x80]))),
        extension(EXT_KEY_USAGE, false, sequence(SERVER_AUTH)),
        // iPAddress [7] 127.0.0.1 and dNSName [2] localhost.
        extension(SUBJECT_ALT_NAME, false, sequence(der(0x87, Buffer.from([127, 0, 0, 1])), der(0x82, Buffer.from("localhost")))),
      ],
    }),
  };
}

/** The SSLRequest code (1234 << 16 | 5679), after its own length of 8. */
const SSL_REQUEST = 80_877_103;

export interface Endpoint {
  readonly port: number;
  close(): Promise<void>;
}

async function listen(server: Server, sockets: Set<Socket>): Promise<Endpoint> {
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    port,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** A loopback port that was free a moment ago: a connection to it is refused. */
export async function refusedPort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

/**
 * A stand-in Postgres server that answers the SSLRequest with 'S' and then
 * completes no handshake a verifying client accepts: its certificate is
 * self-signed. `connections` counts the TCP connections it accepted.
 */
export async function selfSignedPgEndpoint(): Promise<Endpoint & { readonly connections: () => number }> {
  const context = createSecureContext(selfSigned());
  const sockets = new Set<Socket>();
  let connections = 0;
  const server = createServer((socket) => {
    connections += 1;
    socket.on("error", () => socket.destroy());
    socket.once("data", (chunk: Buffer) => {
      if (chunk.length < 8 || chunk.readInt32BE(0) !== 8 || chunk.readInt32BE(4) !== SSL_REQUEST) {
        socket.destroy();
        return;
      }
      socket.write("S");
      const tls = new TLSSocket(socket, { isServer: true, secureContext: context });
      tls.on("error", () => tls.destroy());
    });
  });
  const endpoint = await listen(server, sockets);
  return { ...endpoint, connections: () => connections };
}
