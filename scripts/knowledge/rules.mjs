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

// Mirrors packages/gototrack-mcp/src/agentRoutes.ts. Task 7's test asserts the
// two lists stay identical, so a drift here fails the MCP suite.
export const AGENT_ROUTES = [
  '/agent/v1/gototrack/merchants/search',
  '/agent/v1/gototrack/match-merchant',
  '/agent/v1/gototrack/activate-cashback',
  '/agent/v1/gototrack/timeline',
];

export function checkResource(file, data) {
  if (!data.resource) return [];
  let pathname;
  try {
    pathname = new URL(data.resource).pathname;
  } catch {
    return [`${file}: resource is not a valid URL — "${data.resource}"`];
  }
  if (!pathname.startsWith('/agent/v1/')) return [];
  return AGENT_ROUTES.includes(pathname)
    ? []
    : [`${file}: resource points at unknown agent route "${pathname}"`];
}

// A public concept may not ship an unanswered founder decision. Phase 3 exposes
// audience:public concepts to third-party agents, and a TODO in that surface is
// a gap presented as guidance. Internal concepts may carry them freely.
export function checkPublicTodos(file, data, body) {
  const tags = Array.isArray(data.tags) ? data.tags : [];
  if (!tags.includes('audience:public')) return [];
  return body.includes('TODO(founder)')
    ? [`${file}: public concept still contains an unanswered TODO(founder)`]
    : [];
}
