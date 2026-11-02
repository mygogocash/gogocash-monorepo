"""Fixture tests for card-check.py (no network): pr_claims, and the FREE or TAKEN decision of
check() and main() with gh_json replaced by GraphQL-shaped fixtures.
usage: python3 test_card_check.py [card-check.py]"""
import contextlib
import importlib.util
import io
import os
import sys

path = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'card-check.py')
ENV_KEYS = ('CARD_CLAIM_LABEL', 'CARD_REPO', 'CARD_PROJECT', 'CARD_GH_USER', 'CARD_OWN_PRS')


def load(**env):
    """A fresh copy of card-check.py, imported with exactly these CARD_* variables set."""
    saved = {k: os.environ.pop(k, None) for k in ENV_KEYS}
    os.environ.update(env)
    try:
        spec = importlib.util.spec_from_file_location('card_check', path)
        m = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(m)
        return m
    finally:
        for k in ENV_KEYS:
            os.environ.pop(k, None)
            if saved[k] is not None:
                os.environ[k] = saved[k]


cc = load()
R = 'mygogocash/gogocash-monorepo'
bad = 0
total = 0


def result(ok, name, detail=''):
    global bad, total
    total += 1
    bad += not ok
    print('%s  %s%s' % ('PASS' if ok else 'FAIL', name, (' -> ' + detail) if detail else ''))


cases = [
    # (card, pr, expected truthy?, name)
    (4365, {'title': 'x', 'body': 'Part of #4365', 'headRefName': 'a'}, True, 'Part of #N'),
    (4365, {'title': 'x', 'body': 'part of: #4365.', 'headRefName': 'a'}, True, 'part of: #N, any case'),
    (4365, {'title': 'x', 'body': 'Part of https://github.com/%s/issues/4365' % R, 'headRefName': 'a'}, True, 'Part of /issues/N'),
    (4365, {'title': 'x', 'body': 'Closes #4365', 'headRefName': 'a'}, True, 'Closes #N'),
    (4365, {'title': 'x', 'body': 'fixes https://github.com/%s/issues/4365' % R, 'headRefName': 'a'}, True, 'fixes /issues/N'),
    (4365, {'title': 'feat(x): y (#4365)', 'body': '', 'headRefName': 'a'}, True, '(#N) in title'),
    (4365, {'title': 'x', 'body': '', 'headRefName': 'cursor/4365-brand-gaps'}, True, 'cursor/N- branch'),
    (4365, {'title': 'x', 'body': '', 'headRefName': 'feat/admin-brand-gaps-4365'}, True, 'pipeline -N branch'),
    (4365, {'title': 'x', 'body': '$ python3 card-check.py 4365\nFREE  #4365 [Ready]', 'headRefName': 'a'}, False, 'proof output quoting #N'),
    (11, {'title': 'x', 'body': 'last: 2026-11-01T02:38:51Z', 'headRefName': 'a'}, False, 'date -11 is not card 11'),
    (4365, {'title': 'x', 'body': 'Part of #43650', 'headRefName': 'a'}, False, 'Part of a longer number'),
    (4365, {'title': 'x', 'body': 'see https://github.com/%s/issues/4365' % R, 'headRefName': 'a'}, False, 'bare /issues/N link'),
    (4365, {'title': 'x', 'body': 'Related: #4365', 'headRefName': 'a'}, False, 'Related mention'),
    (4365, {'title': 'x', 'body': '', 'headRefName': 'feat/x-43650'}, False, 'branch -N0'),
    (4365, {'title': 'x', 'body': '', 'headRefName': 'cursor/14365-x'}, False, 'branch 1N-'),
    (4365, {'title': 'x', 'body': None, 'headRefName': None}, False, 'nulls'),
]
for n, pr, want, name in cases:
    got = cc.pr_claims(n, pr)
    result(bool(got) == want, name, str(got))


# --- check() and main(): the FREE or TAKEN decision and the exit code (round 3 M2, L7, L8)
OURS = 'claimed:claude-test'


def issue(state='OPEN', status='Ready', labels=(), assignees=(), items=None):
    if items is None:
        items = [(17, status)]
    return {'data': {'repository': {'issue': {
        'state': state,
        'labels': {'nodes': [{'name': l} for l in labels]},
        'assignees': {'nodes': [{'login': a} for a in assignees]},
        'projectItems': {'nodes': [{'project': {'number': p}, 'fieldValueByName': {'name': s} if s else None}
                                   for p, s in items]},
        'comments': {'nodes': [{'author': {'login': 'someone'}, 'createdAt': '2026-11-02T00:00:00Z', 'body': 'spec\nhere'}]},
    }}}}


def run(issues, prs=(), fail=False, argv=None, **env):
    """Run main() on a fresh module whose gh_json answers from fixtures. Returns (exit, stdout, gh calls)."""
    m = load(**env)
    calls = []

    def fake_gh_json(*args):
        calls.append(args)
        if fail:
            raise RuntimeError('gh %s failed: HTTP 502' % args[0])
        if args[0] == 'api':
            n = int([a for a in args if a.startswith('n=')][0][2:])
            return issues[n]
        if args[:2] == ('pr', 'list'):
            return list(prs)
        raise AssertionError('unexpected gh call %r' % (args,))

    m.gh_json = fake_gh_json
    out = io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
        code = m.main(argv if argv is not None else [str(n) for n in sorted(issues)])
    return code, out.getvalue(), calls


def expect(name, got, want_code, *needles):
    code, out, _ = got
    missing = [s for s in needles if not (s[1:] not in out if s.startswith('!') else s in out)]
    result(code == want_code and not missing, name, 'exit %s, want %s; %s' % (code, want_code, out.strip() or '(no output)')
           if (code != want_code or missing) else '')


PR_CITES = {'number': 5313, 'title': 'docs(skills): part B (#4365)', 'body': 'Part of #4365', 'headRefName': 'docs/part-b-4365'}
PR_OTHER = {'number': 5400, 'title': 'feat: part C', 'body': 'Part of #4365', 'headRefName': 'feat/c'}
PR_UNRELATED = {'number': 5401, 'title': 'feat: other (#4366)', 'body': 'Part of #4366', 'headRefName': 'feat/d-4366'}

expect('Ready, no claim -> FREE, exit 0', run({4365: issue()}), 0, 'FREE  #4365 [Ready]')
expect('Backlog, no claim -> FREE', run({4365: issue(status='Backlog')}), 0, 'FREE  #4365 [Backlog]')
expect('our claim and In progress -> FREE (ours)',
       run({4365: issue(status='In progress', labels=[OURS, 'admin'])}, CARD_CLAIM_LABEL=OURS), 0, 'FREE  #4365 [In progress] (ours)')
expect('another claimed:* label -> TAKEN, exit 1',
       run({4365: issue(labels=['claimed:cursor-e278'])}, CARD_CLAIM_LABEL=OURS), 1, 'TAKEN #4365', 'claims=claimed:cursor-e278')
expect('our claim plus another -> TAKEN',
       run({4365: issue(status='In progress', labels=[OURS, 'claimed:cursor-e278'])}, CARD_CLAIM_LABEL=OURS), 1,
       'TAKEN #4365', 'claims=claimed:cursor-e278', '!claims=claimed:claude-test')
expect('an assignee -> TAKEN', run({4365: issue(assignees=['ladykirsah'])}, CARD_CLAIM_LABEL=OURS), 1, 'TAKEN #4365', 'assignees=ladykirsah')
expect('CLOSED -> TAKEN even with our claim',
       run({4365: issue(state='CLOSED', status='In progress', labels=[OURS])}, CARD_CLAIM_LABEL=OURS), 1, 'TAKEN #4365', 'state=CLOSED')
expect('In progress without our claim -> TAKEN',
       run({4365: issue(status='In progress')}, CARD_CLAIM_LABEL=OURS), 1, 'TAKEN #4365', 'status=In progress')
expect('In review, no claim -> TAKEN', run({4365: issue(status='In review')}), 1, 'status=In review')
expect('not on the board -> TAKEN', run({4365: issue(items=[])}), 1, 'status=None')
expect('CARD_CLAIM_LABEL unset -> our label counts as foreign',
       run({4365: issue(status='Ready', labels=[OURS])}), 1, 'TAKEN #4365', 'claims=claimed:claude-test', '!(ours)')
expect('an open PR citing the card -> TAKEN',
       run({4365: issue()}, prs=[PR_CITES, PR_UNRELATED]), 1, 'TAKEN #4365', 'open PRs=#5313', '!#5401')
expect('gh error -> exit 2', run({4365: issue()}, fail=True), 2, 'ERROR #4365')
expect('one FREE and one TAKEN card -> exit 1',
       run({4365: issue(), 4366: issue(assignees=['x'])}), 1, 'FREE  #4365', 'TAKEN #4366')
expect('one FREE card and one gh error -> exit 2',
       run({4365: issue()}, argv=['4365', '9999']), 2, 'FREE  #4365', 'ERROR #9999')
expect('a non-number argument -> exit 2', run({}, argv=['43a']), 2)
# L7: this session's own sibling PRs on a multi-part card do not make it TAKEN; anyone else's still do.
expect('CARD_OWN_PRS lists the citing PR -> FREE (ours)',
       run({4365: issue(status='In progress', labels=[OURS])}, prs=[PR_CITES], CARD_CLAIM_LABEL=OURS, CARD_OWN_PRS='5313'), 0,
       'FREE  #4365', 'own PRs=#5313')
expect('CARD_OWN_PRS does not cover another PR -> TAKEN',
       run({4365: issue(status='In progress', labels=[OURS])}, prs=[PR_CITES, PR_OTHER], CARD_CLAIM_LABEL=OURS,
           CARD_OWN_PRS='5313, 5315'), 1, 'TAKEN #4365', 'open PRs=#5400', '!open PRs=#5313')
got = run({4365: issue()}, CARD_OWN_PRS='5313;rm')
expect('CARD_OWN_PRS that is not numbers -> exit 2', got, 2, 'CARD_OWN_PRS')
result(got[2] == [], '  ...and no gh call is made', repr(got[2]))
# L8: CARD_REPO and CARD_PROJECT decide which repo and board are read.
code, out, calls = run({4365: issue(items=[(17, 'In progress'), (18, 'Ready')])}, CARD_REPO='acme/widgets', CARD_PROJECT='18')
api = [c for c in calls if c[0] == 'api'][0]
lst = [c for c in calls if c[0] == 'pr'][0]
result(code == 0 and 'FREE  #4365 [Ready]' in out and 'owner=acme' in api and 'name=widgets' in api
       and lst[lst.index('--repo') + 1] == 'acme/widgets', 'CARD_REPO and CARD_PROJECT are honoured', out.strip())

print('card-check tests: %d passed, %d failed' % (total - bad, bad))
sys.exit(1 if bad else 0)
