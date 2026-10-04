// Loopback endpoints for the lock session's transport failures (#3020): a
// port nothing listens on (ECONNREFUSED), and a stand-in Postgres server that
// accepts the SSLRequest and then presents a self-signed certificate, which
// sslmode=verify-full rejects (DEPTH_ZERO_SELF_SIGNED_CERT). Nothing leaves
// 127.0.0.1, and no key or certificate is stored in the repository: both are
// made in memory for each endpoint.

import { generateKeyPairSync, sign, X509Certificate } from "node:crypto";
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
/** ecdsa-with-SHA256, 1.2.840.10045.4.3.2; ECDSA identifiers carry no parameters. */
const ECDSA_SHA256 = sequence(der(0x06, Buffer.from([0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02])));
/** CN=sync-bridge-test (commonName is 2.5.4.3). */
const NAME = sequence(
  der(0x31, sequence(der(0x06, Buffer.from([0x55, 0x04, 0x03])), der(0x0c, Buffer.from("sync-bridge-test")))),
);
/** 2025-01-01 to 2035-01-01, as UTCTime. */
const VALIDITY = sequence(der(0x17, Buffer.from("250101000000Z")), der(0x17, Buffer.from("350101000000Z")));

/** A P-256 key and a self-signed X.509 v3 certificate for it, both PEM. */
function selfSigned(): { key: string; cert: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const tbs = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, Buffer.from([1])),
    ECDSA_SHA256,
    NAME,
    VALIDITY,
    NAME,
    publicKey.export({ type: "spki", format: "der" }),
  );
  const signature = sign("sha256", tbs, privateKey);
  const certificate = sequence(tbs, ECDSA_SHA256, der(0x03, Buffer.from([0]), signature));
  return {
    key: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    cert: new X509Certificate(certificate).toString(),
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
