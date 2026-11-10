/**
 * Named mutants for one key assertion (#5307 C4).
 *
 * A mutant is a function the test writes. It patches a module export or a
 * model function the way admin tests already do (`vi.spyOn` on the module
 * namespace, or `vi.doMock` plus `vi.resetModules` and a fresh import) and
 * returns the restore. The runner applies one mutant at a time. The assertion
 * has to pass with no mutant. A mutant the assertion still passes is reported
 * in `survived`.
 */
import { expect, vi } from "vitest";

export type Mutant = {
  /** Shown when this mutant survives. */
  name: string;
  /**
   * Install the patch. Return the restore. Leave it out only when the patch
   * restores itself.
   */
  apply: () =>
    | void
    | (() => void | Promise<void>)
    | Promise<void | (() => void | Promise<void>)>;
};

export type MutationReport = {
  killed: string[];
  survived: string[];
};

async function restoreOf(apply: Mutant["apply"]): Promise<() => Promise<void>> {
  const restore = await apply();
  if (typeof restore !== "function") {
    return async () => {};
  }
  return async () => {
    await restore();
  };
}

/**
 * A spy or stubbed env must not outlive its mutant, even when `apply` or its
 * restore throws partway. A `vi.doMock` mutant still undoes its own mock.
 */
function resetPatches() {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
}

/**
 * The assertion runs once with the real code, then once under each mutant.
 * A throw from the assertion kills that mutant. A throw from `apply` fails
 * the run: a mutant that did not install proves nothing.
 */
export async function runMutants(input: {
  mutants: readonly Mutant[];
  assert: () => void | Promise<void>;
}): Promise<MutationReport> {
  const seen = new Set<string>();
  for (const mutant of input.mutants) {
    if (seen.has(mutant.name)) {
      throw new Error(`duplicate mutant name ${mutant.name}`);
    }
    seen.add(mutant.name);
  }

  try {
    await input.assert();
  } catch (error) {
    throw new Error(
      "the key assertion failed before any mutant, so a kill would prove nothing",
      { cause: error },
    );
  }

  const killed: string[] = [];
  const survived: string[] = [];
  for (const mutant of input.mutants) {
    let restore: () => Promise<void>;
    try {
      restore = await restoreOf(mutant.apply);
    } catch (error) {
      resetPatches();
      throw new Error(`mutant ${mutant.name} failed to apply`, {
        cause: error,
      });
    }
    try {
      await input.assert();
      survived.push(mutant.name);
    } catch {
      killed.push(mutant.name);
    } finally {
      try {
        await restore();
      } finally {
        resetPatches();
      }
    }
  }
  return { killed, survived };
}

/** Fails the test when any mutant is still in `survived`. */
export async function expectMutantsKilled(input: {
  mutants: readonly Mutant[];
  assert: () => void | Promise<void>;
}): Promise<void> {
  const report = await runMutants(input);
  expect(
    report.survived,
    `surviving mutants: ${report.survived.join(", ")}`,
  ).toEqual([]);
}
