"""Fixture tests for card-check.py's pr_claims (no network). usage: python3 test_card_check.py [card-check.py]"""
import importlib.util
import os
import sys

path = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'card-check.py')
spec = importlib.util.spec_from_file_location('card_check', path)
cc = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cc)

R = 'mygogocash/gogocash-monorepo'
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
bad = 0
for n, pr, want, name in cases:
    got = cc.pr_claims(n, pr)
    ok = bool(got) == want
    bad += not ok
    print('%s  %s -> %s' % ('PASS' if ok else 'FAIL', name, got))
print('card-check tests: %d passed, %d failed' % (len(cases) - bad, bad))
sys.exit(1 if bad else 0)
