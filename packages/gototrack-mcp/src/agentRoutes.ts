// Single source of truth for the /agent/v1 surface. The knowledge validator
// cross-checks every OKF `resource:` against this list, so a renamed route
// fails the gate instead of silently orphaning a concept.
//
// Mirrors the @Controller('agent/v1/gototrack') handlers in
// apps/api/src/gototrack/gototrack-agent.controller.ts. Keep both in step.
export const AGENT_ROUTES = [
  '/agent/v1/gototrack/merchants/search',
  '/agent/v1/gototrack/match-merchant',
  '/agent/v1/gototrack/activate-cashback',
  '/agent/v1/gototrack/timeline',
] as const;

const PREFIX = '/agent/v1/';

export function isAgentRoute(url: string): boolean {
  let pathname: string;
  try {
    pathname = new URL(url).pathname;
  } catch {
    return false;
  }
  if (!pathname.startsWith(PREFIX)) return false;
  return (AGENT_ROUTES as readonly string[]).includes(pathname);
}
