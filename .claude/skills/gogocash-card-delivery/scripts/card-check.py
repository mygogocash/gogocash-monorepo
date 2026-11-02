#!/usr/bin/env python3
"""card-check.py <card>...  Live status check before a card starts. Read only.

Prints one line per card: FREE or TAKEN, the board Status, and why it is taken
(state, board status, another session's claimed:* label, assignees, open PRs
that claim the card), followed by the latest comment.

An open PR claims card N when its title or body says "Part of #N", "(#N)", or a
closing keyword ("Closes #N", "Fixes #N", "Resolves #N"), with #N or an
/issues/N link; or when its branch starts with "N-" after a slash (cursor/N-...)
or ends with "-N" (this pipeline's branches). A passing mention does not count.

Exit code: 0 when every card is FREE, 1 when any card is TAKEN, 2 on an error.

A multi-part card keeps this session's earlier PRs open while the next part
starts. List them in CARD_OWN_PRS: they are shown as "own PRs" and do not make
the card TAKEN. A PR that is not listed still does.

Environment:
  CARD_CLAIM_LABEL    this session's claim, e.g. claimed:claude-<session>.
                      Unset means every claimed:* label counts as someone else's.
  CARD_REPO           owner/name, default mygogocash/gogocash-monorepo
  CARD_PROJECT        project number, default 17
  CARD_GH_USER        gh account whose token is used, default KunanonJ
  CARD_OWN_PRS        this session's open PRs on the card, e.g. 5313,5315

JSON is parsed here with the json module. Do not pipe gh output through zsh
`echo` into jq: zsh's echo expands backslash escapes and corrupts JSON bodies.
"""
import json
import os
import re
import subprocess
import sys

REPO = os.environ.get('CARD_REPO', 'mygogocash/gogocash-monorepo')
OWNER, NAME = REPO.split('/', 1)
PROJECT = int(os.environ.get('CARD_PROJECT', '17'))
GH_USER = os.environ.get('CARD_GH_USER', 'KunanonJ')
OURS = os.environ.get('CARD_CLAIM_LABEL', '')
OWN_PRS_RAW = os.environ.get('CARD_OWN_PRS', '')


def own_prs():
    """The PR numbers in CARD_OWN_PRS (commas or spaces between them); ValueError otherwise."""
    parts = [p for p in re.split(r'[\s,]+', OWN_PRS_RAW) if p]
    if not all(p.isdigit() for p in parts):
        raise ValueError('CARD_OWN_PRS must be PR numbers separated by commas, got %r' % OWN_PRS_RAW)
    return {int(p) for p in parts}


QUERY ='''query($owner:String!, $name:String!, $n:Int!) {
  repository(owner:$owner, name:$name) {
    issue(number:$n) {
      state
      labels(first:50) { nodes { name } }
      assignees(first:10) { nodes { login } }
      projectItems(first:20) { nodes {
        project { number }
        fieldValueByName(name:"Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
      } }
      comments(last:1) { nodes { author { login } createdAt body } }
    }
  }
}'''


def pr_claims(n, pr, repo=REPO):
    """Return why open PR `pr` (number, title, body, headRefName) claims card n, or None."""
    ref = r'(?:#%d|https://github\.com/%s/issues/%d)(?!\d)' % (n, re.escape(repo), n)
    text = '%s\n%s' % (pr.get('title') or '', pr.get('body') or '')
    if re.search(r'\bpart of:?\s*' + ref, text, re.I):
        return 'Part of'
    if re.search(r'\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s*' + ref, text, re.I):
        return 'closing keyword'
    if re.search(r'\(#%d\)' % n, pr.get('title') or ''):
        return '(#%d) in title' % n
    branch = pr.get('headRefName') or ''
    if re.search(r'(?:^|/)%d-' % n, branch) or re.search(r'-%d$' % n, branch):
        return 'branch'
    return None


_ENV = None
_OPEN_PRS = None


def gh_json(*args):
    global _ENV
    if _ENV is None:
        _ENV = dict(os.environ)
        tok = subprocess.run(['gh', 'auth', 'token', '--user', GH_USER],
                             capture_output=True, text=True)
        if tok.returncode == 0 and tok.stdout.strip():
            _ENV['GH_TOKEN'] = tok.stdout.strip()
    r = subprocess.run(['gh', *args], capture_output=True, text=True, env=_ENV)
    if r.returncode != 0:
        raise RuntimeError('gh %s failed: %s' % (args[0], r.stderr.strip()[:300]))
    return json.loads(r.stdout or 'null')


def open_prs():
    global _OPEN_PRS
    if _OPEN_PRS is None:
        _OPEN_PRS = gh_json('pr', 'list', '--repo', REPO, '--state', 'open', '--limit', '500',
                            '--json', 'number,headRefName,body,title') or []
    return _OPEN_PRS


def check(n):
    data = gh_json('api', 'graphql', '-f', 'query=' + QUERY,
                   '-F', 'owner=' + OWNER, '-F', 'name=' + NAME, '-F', 'n=%d' % n)
    repo = ((data or {}).get('data') or {}).get('repository') or {}
    issue = repo.get('issue')
    if not issue:
        raise RuntimeError('issue #%d not found in %s' % (n, REPO))
    status = next(((p.get('fieldValueByName') or {}).get('name')
                   for p in issue['projectItems']['nodes']
                   if (p.get('project') or {}).get('number') == PROJECT), None)
    labels = [l['name'] for l in issue['labels']['nodes']]
    ours = bool(OURS) and OURS in labels
    claims = [l for l in labels if l.startswith('claimed:') and l != OURS]
    assignees = [a['login'] for a in issue['assignees']['nodes']]
    own = own_prs()
    citing = [p['number'] for p in open_prs() if pr_claims(n, p)]
    prs = ['#%d' % p for p in citing if p not in own]
    mine = ['#%d' % p for p in citing if p in own]

    c = (issue['comments']['nodes'] or [{}])[0]
    last = '%s %s: %s' % (c.get('createdAt', ''), (c.get('author') or {}).get('login', ''),
                          re.sub(r'\s+', ' ', c.get('body') or '')[:70])
    why = []
    if issue['state'] != 'OPEN':
        why.append('state=' + issue['state'])
    if status not in ('Ready', 'Backlog') and not ours:
        why.append('status=%s' % status)
    if claims:
        why.append('claims=' + ','.join(claims))
    if assignees:
        why.append('assignees=' + ','.join(assignees))
    if prs:
        why.append('open PRs=' + ','.join(prs))
    print('%s #%d [%s]%s %s%s | last: %s' % ('FREE ' if not why else 'TAKEN', n, status,
                                             ' (ours)' if ours else '', ' '.join(why),
                                             ' own PRs=' + ','.join(mine) if mine else '', last))
    return not why


def main(argv):
    if not argv or not all(a.isdigit() for a in argv):
        print('usage: card-check.py <card-number>...', file=sys.stderr)
        return 2
    try:
        own_prs()
    except ValueError as e:
        print('ERROR %s' % e)
        return 2
    if not OURS:
        print('note: CARD_CLAIM_LABEL is unset, so every claimed:* label counts as taken',
              file=sys.stderr)
    free, failed = True, False
    for a in argv:
        try:
            free = check(int(a)) and free
        except (RuntimeError, ValueError, KeyError, TypeError) as e:
            print('ERROR #%s %s' % (a, e))
            failed = True
    return 2 if failed else (0 if free else 1)


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
