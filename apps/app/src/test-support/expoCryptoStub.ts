/**
 * Test-harness stub: expo-crypto pulls expo-modules-core, which Node cannot
 * load. Production code uses expo-crypto because Hermes exposes no `crypto`
 * global; this stub returns a valid v4-shaped id so id-minting stays testable.
 */
let counter = 0;

export function randomUUID(): string {
  counter += 1;
  const suffix = counter.toString(16).padStart(12, "0");
  return `00000000-0000-4000-8000-${suffix}`;
}

export default { randomUUID };
