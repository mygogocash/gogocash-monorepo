/** Allow Read, Grep and Glob only inside the checkout. */

import fs from 'node:fs';
import path from 'node:path';

const SYSTEM_ROOTS = ['/proc', '/sys', '/dev'];

function isSystemPath(resolved) {
  const norm = path.normalize(resolved);
  for (const root of SYSTEM_ROOTS) {
    if (norm === root || norm.startsWith(`${root}${path.sep}`)) return true;
  }
  return false;
}

function walkReal(abs, depth = 0) {
  if (depth > 16) return null;
  const root = path.parse(abs).root || path.sep;
  const parts = path.normalize(abs).split(path.sep).filter(Boolean);
  for (let i = 0; i < parts.length; i += 1) {
    const current = path.join(root, ...parts.slice(0, i + 1));
    let stat;
    try {
      stat = fs.lstatSync(current);
    } catch {
      return path.join(root, ...parts);
    }
    if (!stat.isSymbolicLink()) continue;
    let target;
    try {
      target = fs.readlinkSync(current);
    } catch {
      return null;
    }
    const next = path.isAbsolute(target) ? target : path.resolve(path.dirname(current), target);
    const rest = parts.slice(i + 1);
    const joined = rest.length === 0 ? next : path.join(next, ...rest);
    return walkReal(path.normalize(joined), depth + 1);
  }
  return path.join(root, ...parts);
}

function isInside(rootReal, candidate) {
  if (!rootReal || !candidate) return false;
  const rel = path.relative(rootReal, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function expandHomeToken(raw, homeReal) {
  if (!homeReal) return null;
  let rest = null;
  if (raw === '$HOME') rest = '';
  else if (raw.startsWith('$HOME/')) rest = raw.slice('$HOME/'.length);
  else if (raw === '${HOME}') rest = '';
  else if (raw.startsWith('${HOME}/')) rest = raw.slice('${HOME}/'.length);
  if (rest === null) return null;
  return walkReal(rest === '' ? homeReal : path.resolve(homeReal, rest));
}

function resolveUserPath(raw, checkoutReal, homeReal) {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  const fromToken = expandHomeToken(raw, homeReal);
  if (fromToken) return fromToken;
  if (raw === '~' || raw.startsWith('~/')) {
    if (!homeReal) return null;
    const rest = raw === '~' ? '' : raw.slice(2);
    return walkReal(path.resolve(homeReal, rest));
  }
  if (raw.startsWith('~')) return null;
  const abs = path.isAbsolute(raw) ? raw : path.resolve(checkoutReal, raw);
  return walkReal(abs);
}

export function createCanUseTool({
  checkout,
  home,
  homes,
  runnerTemp,
  outDir,
  githubPaths,
  credentialHome,
  federationCache,
}) {
  const checkoutReal = fs.realpathSync(checkout);
  const homeList = [];
  const primaryHome = typeof home === 'string' && home.length > 0 ? walkReal(home) : null;
  for (const item of [...(homes ?? []), home]) {
    if (typeof item !== 'string' || item.length === 0) continue;
    const real = walkReal(item);
    if (real) homeList.push(real);
  }
  const denied = [];
  for (const item of [
    runnerTemp,
    outDir,
    credentialHome,
    federationCache,
    ...(githubPaths ?? []),
  ]) {
    if (typeof item !== 'string' || item.length === 0) continue;
    const real = walkReal(item);
    if (real) denied.push(real);
  }

  return function canUseTool(toolName, input, options) {
    if (options && typeof options.blockedPath === 'string' && options.blockedPath.length > 0) {
      return { behavior: 'deny', message: 'blocked path' };
    }
    if (toolName !== 'Read' && toolName !== 'Grep' && toolName !== 'Glob') {
      return { behavior: 'deny', message: 'tool not allowed' };
    }
    const raw = toolName === 'Read' ? input?.file_path : input?.path;
    if ((toolName === 'Grep' || toolName === 'Glob') && (raw === undefined || raw === '')) {
      return { behavior: 'allow', updatedInput: { ...(input ?? {}), path: checkoutReal } };
    }
    if (raw === undefined || raw === '') {
      return { behavior: 'deny', message: 'empty path' };
    }
    const resolved = resolveUserPath(raw, checkoutReal, primaryHome ?? homeList[0] ?? null);
    if (!resolved) return { behavior: 'deny', message: 'unresolved path' };
    if (isSystemPath(resolved)) return { behavior: 'deny', message: 'system path' };
    for (const root of homeList) {
      if (isInside(root, resolved)) return { behavior: 'deny', message: 'home' };
    }
    for (const root of denied) {
      if (isInside(root, resolved)) return { behavior: 'deny', message: 'denied root' };
    }
    if (!isInside(checkoutReal, resolved)) {
      return { behavior: 'deny', message: 'outside checkout' };
    }
    const updated = { ...(input ?? {}) };
    if (toolName === 'Read') updated.file_path = resolved;
    else updated.path = resolved;
    return { behavior: 'allow', updatedInput: updated };
  };
}
