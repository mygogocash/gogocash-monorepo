// The first step of an admin request in Nest: express.json and
// express.urlencoded (extended), 256 KiB each, run before any guard
// (apps/api/src/common/register-api-body-parsers.ts:46-50, main.ts:64).
//
// No op this Worker serves in W1 S2 takes a body, and the gateway forwards no
// body with a GET or HEAD (infra/cloudflare/gateway/gateway.mjs hasBody), so
// this step reads none. The exact port lands with the first write op (W1 S3):
// body-parser 2.3.0's order (type match, charset, Content-Encoding, the
// 256 KiB limit by Content-Length then by bytes read, the strict JSON parse,
// qs for urlencoded), its 400, 413 and 415 refusals, and their answers
// without cors's headers. Until then a request that may carry a body is
// refused here, before any guard or query: never half-read.

export class BodyNotPortedError extends Error {
  /** Value-free by construction (field names and codes), so the 500 log line may carry it. */
  readonly logDetail: string;
  constructor(method: string) {
    super(`admin-api: request bodies are not ported yet (W1 S3); refused a ${method}`);
    this.name = "BodyNotPortedError";
    this.logDetail = this.message;
  }
}

/** Nest's req.body for this request: undefined for GET and HEAD; anything else is refused (a 500) until S3. */
export async function readNestBody(request: Request): Promise<undefined> {
  if (request.method === "GET" || request.method === "HEAD") return undefined;
  throw new BodyNotPortedError(request.method);
}
