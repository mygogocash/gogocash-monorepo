#!/usr/bin/env python3
"""card-check.py <card>...  Live status check before a card starts. Read only.

Prints one line per card: FREE or TAKEN, the board Status, and why it is taken
(state, board status, another session's claimed:* label, assignees, open PRs
naming the card), followed by the latest comment.

Exit code: 0 when every card is FREE, 1 when any card is TAKEN, 2 on an error.

Environment:
  CARD_CLAIM_LABEL    this session's claim, e.g. claimed:claude-<session>.
                      Unset means every claimed:* label counts as someone else's.
  CARD_REPO           owner/name, default mygogocash/gogocash-monorepo
  CARD_PROJECT        project number, default 17
  CARD_GH_USER        gh account whose token is used, default KunanonJ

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

QUERY = '''query($owner:String!, $name:String!, $n:Int!) {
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


def gh_env():
    env = dict(os.environ)
    tok = subprocess.run(['gh', 'auth', 'token', '--user', GH_USER],
                         capture_output=True, text=True)
    if tok.returncode == 0 and tok.stdout.strip():
        env['GH_TOKEN'] = tok.stdout.strip()
    return env


ENV = gh_env()


def gh_json(*args):
    r = subprocess.run(['gh', *args], capture_output=True, text=True, env=ENV)
    if r.returncode != 0:
        raise RuntimeError('gh %s failed: %s' % (args[0], r.stderr.strip()[:300]))
    return json.loads(r.stdout or 'null')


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

    prs = gh_json('pr', 'list', '--repo', REPO, '--state', 'open', '--limit', '50',
                  '--search', '%d in:body,title' % n,
                  '--json', 'number,headRefName,body,title') or []
    whole = re.compile(r'(#|-)%d(?!\d)' % n)
    prs = ['#%d' % p['number'] for p in prs
           if whole.search('%s %s %s' % (p.get('body') or '', p.get('title') or '',
                                         p.get('headRefName') or ''))]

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
    print('%s #%d [%s]%s %s | last: %s' % ('FREE ' if not why else 'TAKEN', n, status,
                                           ' (ours)' if ours else '', ' '.join(why), last))
    return not why


def main(argv):
    if not argv or not all(a.isdigit() for a in argv):
        print('usage: card-check.py <card-number>...', file=sys.stderr)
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
