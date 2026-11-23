/** Nine ordered eligibility clauses. A clause returns false only when it rejects. */

export const FILE_CAP = 100;

const PROTECTED_DIRS = [
  '.depot',
  '.github',
  '.claude',
  'scripts/ci',
  'scripts/ci-reviewer',
  'scripts/agent-hooks',
];

function normalizePath(input) {
  if (typeof input !== 'string') return '';
  let value = input.replaceAll('\\', '/');
  while (value.startsWith('./')) value = value.slice(2);
  return value;
}

export function isProtectedPath(input) {
  const value = normalizePath(input);
  for (const root of PROTECTED_DIRS) {
    if (value === root || value.startsWith(`${root}/`)) return true;
  }
  if (value.startsWith('scripts/') && !value.slice('scripts/'.length).includes('/')) {
    const base = value.slice('scripts/'.length);
    if (/^risk-tier\./.test(base)) return true;
  }
  return false;
}

function tierEmpty(input) {
  return input.tier === undefined || input.tier === null || input.tier === '';
}

function hiddenMissing(input) {
  const hidden = input.hidden;
  if (hidden == null || hidden.status === 2) return true;
  if (hidden.stdout == null) return true;
  return String(hidden.stdout).trim() === '';
}

const ELIGIBILITY_CLAUSES = [
  {
    id: 'tier-parsed',
    reason: 'eligibility unknown',
    check(input) {
      return !tierEmpty(input);
    },
  },
  {
    id: 'hidden-parseable',
    reason: 'eligibility unknown',
    check(input) {
      return !hiddenMissing(input);
    },
  },
  {
    id: 'hidden-clean',
    reason: 'hidden code',
    check(input) {
      if (hiddenMissing(input)) return true;
      const hidden = input.hidden;
      const stdout = String(hidden.stdout);
      if (hidden.status === 0) return stdout.includes('clean.');
      if (hidden.status === 1) return String(hidden.stdout).trim() === '';
      return false;
    },
  },
  {
    id: 'tier-low-or-medium',
    reason: 'tier',
    check(input) {
      if (tierEmpty(input)) return true;
      return input.tier === 'low' || input.tier === 'medium';
    },
  },
  {
    id: 'founder-locked-json',
    reason: 'founder locked',
    check(input) {
      if (tierEmpty(input)) return true;
      return input.founderLocked === false;
    },
  },
  {
    id: 'founder-lock-readable',
    reason: 'eligibility unknown',
    check(input) {
      const founder = input.founderLock;
      if (founder == null || founder.status === 2) return false;
      return true;
    },
  },
  {
    id: 'founder-lock-ok',
    reason: 'founder-lock',
    check(input) {
      const founder = input.founderLock;
      if (founder == null || founder.status === 2) return true;
      if (founder.status === 1) return false;
      if (founder.status === 0) {
        return String(founder.stdout ?? '').includes('founder-lock: ok');
      }
      return false;
    },
  },
  {
    id: 'file-cap',
    reason: 'file cap',
    check(input) {
      if (!Array.isArray(input.paths)) return false;
      return input.paths.length <= FILE_CAP;
    },
  },
  {
    id: 'protected-path',
    reason: 'protected path',
    check(input) {
      if (!Array.isArray(input.paths)) return true;
      return !input.paths.some((item) => isProtectedPath(item));
    },
  },
];

export function decideEligibility(input, clauses = ELIGIBILITY_CLAUSES) {
  const safe = input ?? {};
  for (const clause of clauses) {
    if (clause.check(safe) === false) {
      return { eligible: false, reason: clause.reason, clause: clause.id };
    }
  }
  return { eligible: true, reason: null, clause: null };
}
