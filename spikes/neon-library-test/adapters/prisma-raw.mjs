/**
 * Prisma Client 7 on a `pg` pool, through `@prisma/adapter-pg` (#6341, added
 * 16 Nov 2026). Statements go in as raw SQL with parameters, like the other
 * candidates. The generated client is only used for its raw API and its
 * `$transaction`; the model-based variant is in `../prisma-native.test.mjs`.
 */
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../prisma/generated/client.ts";

const LEVEL = {
  "read committed": "ReadCommitted",
  "repeatable read": "RepeatableRead",
  serializable: "Serializable",
};

/**
 * The SQLSTATE of a Prisma error, wherever it sits. Prisma has no single
 * place: a statement that fails is a PrismaClientKnownRequestError (P2010 for
 * raw SQL, P2002 for a unique violation of a model query) with the SQLSTATE
 * in `meta.driverAdapterError.cause.originalCode`; a failure of COMMIT is a
 * bare DriverAdapterError with it on `cause.originalCode`.
 */
export function sqlstateOf(error) {
  return (
    error?.cause?.originalCode ??
    error?.meta?.driverAdapterError?.cause?.originalCode
  );
}

export function codePathOf(error) {
  if (error?.cause?.originalCode) return "error.cause.originalCode";
  if (error?.meta?.driverAdapterError?.cause?.originalCode) {
    return "error.meta.driverAdapterError.cause.originalCode";
  }
  return "none";
}

export function create(pool) {
  const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
  const runOn =
    (executor) =>
    async (text, params = []) =>
      executor.$queryRawUnsafe(text, ...params);
  return {
    name: "prisma_raw",
    run: runOn(prisma),
    tx: (level, work) =>
      prisma.$transaction((trx) => work({ run: runOn(trx) }), {
        isolationLevel: LEVEL[level],
      }),
    errorCode: sqlstateOf,
    codePath: codePathOf,
  };
}
