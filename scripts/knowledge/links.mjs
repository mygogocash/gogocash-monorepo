// Relative markdown links only. OKF concepts cross-reference by path, so a
// broken relative link is a broken concept graph — external URLs are not our
// problem and anchors resolve within a single file.
const LINK = /\[[^\]]*\]\(([^)]+)\)/g;

export function findRelativeLinks(body) {
  const out = [];
  for (const match of body.matchAll(LINK)) {
    const target = match[1].trim();
    if (target.startsWith('http://') || target.startsWith('https://')) continue;
    if (target.startsWith('#')) continue;
    out.push(target);
  }
  return out;
}
