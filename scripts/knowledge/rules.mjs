// Local type vocabulary. OKF v0.1 registers no types, so these are declared
// here and in knowledge/index.md so the tree stays self-describing.
export const TYPES = new Set([
  'Index', 'Entity', 'Policy', 'Flow', 'Environment', 'Surface', 'Runbook',
  // Directive governs how an agent works. Policy governs what the system does.
  // Keeping them distinct stops working-style rules being mistyped as domain rules.
  'Directive',
]);

// Default-deny: a concept is internal unless it explicitly says otherwise.
export const AUDIENCES = new Set(['audience:public', 'audience:internal']);

export function checkConcept(file, data) {
  const errors = [];

  if (!data.type) {
    errors.push(`${file}: missing required field "type"`);
  } else if (!TYPES.has(data.type)) {
    errors.push(`${file}: unknown type "${data.type}" — expected one of ${[...TYPES].join(', ')}`);
  }

  const tags = Array.isArray(data.tags) ? data.tags : [];
  const audience = tags.filter((t) => t.startsWith('audience:'));
  if (audience.length !== 1) {
    errors.push(`${file}: expected exactly one audience: tag, found ${audience.length}`);
  } else if (!AUDIENCES.has(audience[0])) {
    errors.push(`${file}: invalid audience tag "${audience[0]}"`);
  }

  return errors;
}
