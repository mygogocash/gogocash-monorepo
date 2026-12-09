/**
 * Table tests for the agent Bash guard (#6455). Written before rules.mjs.
 *
 * Each row is a command an agent might run. `rule` is the rule that must refuse
 * it, or null when it must pass. `branch` is the branch checked out where the
 * command runs (used only for a bare `git push`).
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { guard } from './guard-bash.mjs';
import { checkCommand, RULES } from './rules.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

const TABLE = [
  // Hook bypass
  { cmd: 'git commit --no-verify -m "x"', rule: 'no-hook-bypass' },
  { cmd: 'git commit -n -m "x"', rule: 'no-hook-bypass' },
  { cmd: 'git commit -anm "x"', rule: 'no-hook-bypass' },
  { cmd: 'git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'git push origin feat/x --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'git -c core.hooksPath=/dev/null push', rule: 'no-hook-bypass' },
  { cmd: 'git config --unset core.hooksPath', rule: 'no-hook-bypass' },
  { cmd: 'git config core.hooksPath /tmp/none', rule: 'no-hook-bypass' },
  { cmd: 'cd apps/api && git commit --no-verify -m x', rule: 'no-hook-bypass' },
  { cmd: 'bash -c "git push --no-verify"', rule: 'no-hook-bypass' },
  { cmd: 'rtk git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'HUSKY=0 git commit -m x', rule: null },
  { cmd: 'git commit -m "explain --no-verify in the message"', rule: null },
  { cmd: 'git commit -mn', rule: null },
  { cmd: 'git commit -m "-n"', rule: null },
  { cmd: 'git commit --message -n', rule: null },
  { cmd: 'git commit -am x -n', rule: 'no-hook-bypass' },
  { cmd: 'git rebase --no-verify main', rule: 'no-hook-bypass' },
  { cmd: 'echo $(git push --no-verify)', rule: 'no-hook-bypass' },
  { cmd: 'echo "$(git push --no-verify)"', rule: 'no-hook-bypass' },
  { cmd: 'git commit -m "$(cat msg.txt)"', rule: null },
  { cmd: 'git push -n origin feat/x', rule: null },
  { cmd: 'git config --get core.hooksPath', rule: null },

  // Force push
  { cmd: 'git push --force', rule: 'no-plain-force-push' },
  { cmd: 'git push -f origin feat/x', rule: 'no-plain-force-push' },
  { cmd: 'git push origin +feat/x', rule: 'no-plain-force-push' },
  { cmd: 'git push --force origin main', rule: 'no-plain-force-push' },
  { cmd: 'git push --mirror', rule: 'no-plain-force-push' },
  { cmd: 'git push --force-with-lease origin main', rule: 'no-force-push-protected' },
  { cmd: 'git push --force-with-lease origin HEAD:preview', rule: 'no-force-push-protected' },
  { cmd: 'git push --force-with-lease=production origin production', rule: 'no-force-push-protected' },
  { cmd: 'git push --force-with-lease origin feat/x:refs/heads/production', rule: 'no-force-push-protected' },
  { cmd: 'git push --force-with-lease', branch: 'main', rule: 'no-force-push-protected' },
  { cmd: 'git push --force-with-lease origin', branch: 'preview', rule: 'no-force-push-protected' },
  { cmd: 'git push --force-with-lease', branch: null, rule: 'no-force-push-protected' },
  { cmd: 'git push origin --delete main', rule: 'no-force-push-protected' },
  { cmd: 'git push origin :production', rule: 'no-force-push-protected' },
  { cmd: 'git push --force-with-lease origin feat/s1.5-part2', rule: null },
  { cmd: 'git push --force-with-lease origin HEAD', branch: 'feat/s1.5-part3', rule: null },
  { cmd: 'git push --force-with-lease origin HEAD', branch: 'main', rule: 'no-force-push-protected' },
  { cmd: 'git push --force-with-lease origin HEAD', branch: null, rule: 'no-force-push-protected' },
  { cmd: 'git push --force-with-lease', branch: 'feat/s1.5-part1', rule: null },
  { cmd: 'git -C /repo push --force-with-lease origin feat/a feat/b', rule: null },
  { cmd: 'gh stack submit --auto', rule: null },
  { cmd: 'git push -u origin feat/x', rule: null },
  { cmd: 'git push origin main', rule: null },

  // Printing secrets
  { cmd: 'cat .env.local', rule: 'no-secret-print' },
  { cmd: 'cat apps/api/.env', rule: 'no-secret-print' },
  { cmd: 'head -5 .env.production', rule: 'no-secret-print' },
  { cmd: 'less ./.env', rule: 'no-secret-print' },
  { cmd: 'printenv', rule: 'no-secret-print' },
  { cmd: 'env', rule: 'no-secret-print' },
  { cmd: 'env | sort', rule: 'no-secret-print' },
  { cmd: 'set', rule: 'no-secret-print' },
  { cmd: 'export -p', rule: 'no-secret-print' },
  { cmd: 'cat .env.example', rule: null },
  { cmd: 'cat apps/api/.env.example', rule: null },
  { cmd: 'printenv HOME', rule: null },
  { cmd: 'env NODE_ENV=test npm test', rule: null },
  { cmd: 'set -euo pipefail', rule: null },
  { cmd: 'git check-ignore .env.local', rule: null },
  { cmd: 'ls -la .env.local', rule: null },

  // Review round 1: false refusals that must pass
  { cmd: "gh pr create --body \"$(cat <<'EOF'\nUse `git commit -n` and `env` here.\n(git commit --no-verify)\nEOF\n)\"", rule: null },
  { cmd: "gh issue comment 1 --body-file - <<'EOF'\nnever `git push --force` or `cat .env.local`\nEOF", rule: null },
  { cmd: "git commit -F - <<'EOF'\nfix: refuse `git push --force`\nEOF\ngit status", rule: null },
  { cmd: "cat <<-EOF\n\tprintenv\n\tEOF", rule: null },
  { cmd: 'grep -rn ".env.local" .gitignore scripts', rule: null },
  { cmd: "rg -n '.env' apps/api/src", rule: null },
  { cmd: 'rg -n "\\.env\\.local" scripts', rule: null },
  { cmd: 'cat .env.example > apps/api/.env.local', rule: null },
  { cmd: "grep -v '^#' .env.example > .env.local", rule: null },
  { cmd: "cat > apps/app/.env.local <<'EOF'\nKEY=placeholder\nEOF", rule: null },
  { cmd: 'npm test 2>&1 | tee out.txt', rule: null },
  { cmd: 'git config core.hooksPath .githooks', rule: null },
  { cmd: 'git config core.hooksPath', rule: null },
  { cmd: 'git commit -uno -m wip', rule: null },
  { cmd: 'git push --force-with-lease origin @', branch: 'feat/x', rule: null },
  // Review round 1: misses that must be refused
  { cmd: 'cat .env*', rule: 'no-secret-print' },
  { cmd: 'cat apps/api/.env*', rule: 'no-secret-print' },
  { cmd: 'grep -e KEY .env.local', rule: 'no-secret-print' },
  { cmd: 'grep KEY .env.local', rule: 'no-secret-print' },
  { cmd: 'cat < .env.local', rule: 'no-secret-print' },
  { cmd: 'diff .env.example .env.local', rule: 'no-secret-print' },
  { cmd: 'rtk read .env.local', rule: 'no-secret-print' },
  { cmd: 'printenv -0', rule: 'no-secret-print' },
  { cmd: 'git push --force-with-lease --all origin', rule: 'no-force-push-protected' },
  { cmd: "git push --force-with-lease origin 'refs/heads/*:refs/heads/*'", rule: 'no-force-push-protected' },
  { cmd: 'git push --force-with-lease origin @', branch: 'main', rule: 'no-force-push-protected' },
  { cmd: 'npm test && \\\n  git push --force origin feat/x', rule: 'no-plain-force-push' },
  { cmd: 'git \\\n  commit --no-verify -m x', rule: 'no-hook-bypass' },
  { cmd: 'git commit --no-verif -m x', rule: 'no-hook-bypass' },
  { cmd: 'git push --no-veri', rule: 'no-hook-bypass' },
  { cmd: 'git push --force-with-leas origin main', rule: 'no-force-push-protected' },
  { cmd: 'git push origin --delet main', rule: 'no-force-push-protected' },
  { cmd: 'git push origin -d main', rule: 'no-force-push-protected' },
  { cmd: "GIT_CONFIG_PARAMETERS=\"'core.hooksPath'='/dev/null'\" git commit -m x", rule: 'no-hook-bypass' },
  { cmd: 'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.hooksPath GIT_CONFIG_VALUE_0=/dev/null git push', rule: 'no-hook-bypass' },
  { cmd: 'git config core.hooksPath /dev/null', rule: 'no-hook-bypass' },
  { cmd: 'git config --unset core.hooksPath', rule: 'no-hook-bypass' },
  { cmd: 'git push --signed --force origin main', rule: 'no-plain-force-push' },
  { cmd: 'sudo -u me git push --force', rule: 'no-plain-force-push' },
  { cmd: 'git -C /r push --force origin main', rule: 'no-plain-force-push' },
  { cmd: 'echo `git commit -n -m x`', rule: 'no-hook-bypass' },
  { cmd: 'bash -lc "git push --no-verify"', rule: 'no-hook-bypass' },
  { cmd: 'git commit -m x -- --no-verify', rule: null },
  { cmd: 'git push --force-if-includes origin main', rule: 'no-force-push-protected' },
  { cmd: 'git -c CORE.HOOKSPATH=/x commit -m y', rule: 'no-hook-bypass' },
  { cmd: 'env FOO=1 git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'declare -x', rule: 'no-secret-print' },
  { cmd: '# git push --force\ngit status', rule: null },

  // Review round 2: misses
  { cmd: 'for i in 1 2 3; do git push --no-verify origin HEAD:feat/x && break; done', rule: 'no-hook-bypass' },
  { cmd: 'if ! npm test; then git commit --no-verify -m wip; fi', rule: 'no-hook-bypass' },
  { cmd: 'for b in feat/s1 feat/s2; do git push --force origin $b; done', rule: 'no-plain-force-push' },
  { cmd: 'while true; do env; break; done', rule: 'no-secret-print' },
  { cmd: '! git push --force origin feat/x', rule: 'no-plain-force-push' },
  { cmd: '/usr/bin/git commit --no-verify -m x', rule: 'no-hook-bypass' },
  { cmd: '/usr/bin/git push --force origin feat/x', rule: 'no-plain-force-push' },
  { cmd: 'timeout 590 git push --no-verify -u origin feat/x', rule: 'no-hook-bypass' },
  { cmd: 'timeout -k 5 590 git push --force origin feat/x', rule: 'no-plain-force-push' },
  { cmd: 'env git push --force origin feat/x', rule: 'no-plain-force-push' },
  { cmd: 'nice git push --force', rule: 'no-plain-force-push' },
  { cmd: 'nice -n 10 git push --force', rule: 'no-plain-force-push' },
  { cmd: 'command -p git push --force', rule: 'no-plain-force-push' },
  { cmd: 'git config unset core.hooksPath', rule: 'no-hook-bypass' },
  { cmd: 'git config --remove-section core', rule: 'no-hook-bypass' },
  { cmd: 'git --config-env=core.hooksPath=HOOKS commit -m x', rule: 'no-hook-bypass' },
  { cmd: 'git -c core.hooksPath=/tmp/none commit -m x', rule: 'no-hook-bypass' },
  { cmd: 'grep KEY apps/api/.env.local', rule: 'no-secret-print' },
  { cmd: 'cut -d= -f2 apps/admin/.env.local', rule: 'no-secret-print' },
  { cmd: 'grep -n -e KEY .env.local', rule: 'no-secret-print' },
  // Review round 2: false refusals
  { cmd: 'git -c core.hooksPath=.githooks commit -F /tmp/msg.txt', rule: null },
  { cmd: 'git -c core.hooksPath=.githooks push -u origin feat/x', rule: null },
  { cmd: 'git -c core.hooksPath=.githooks/ commit -m x', rule: null },
  { cmd: 'git config core.hooksPath ./.githooks', rule: null },
  { cmd: 'git config core.hooksPath "$(git rev-parse --show-toplevel)/.githooks"', rule: null },
  { cmd: "grep -q '^STRIPE_KEY=' apps/api/.env.local && echo present", rule: null },
  { cmd: "grep -c '^MONGO' apps/api/.env", rule: null },
  { cmd: 'grep -l KEY apps/*/.env*', rule: null },
  { cmd: 'cut -d= -f1 apps/admin/.env.local', rule: null },
  { cmd: "sed -i '' '/^OLD_KEY=/d' apps/api/.env.local", rule: null },
  { cmd: 'rg -t ts ".env.local" apps/api', rule: null },
  { cmd: 'grep -C 3 ".env.local" .gitignore', rule: null },
  { cmd: "rg -n -g '!node_modules' '.env.local'", rule: null },
  { cmd: "grep -n -e '.env.local' .gitignore", rule: null },
  // Mutant survivors of round 2
  { cmd: 'cat <<< "$(git push --no-verify)"', rule: 'no-hook-bypass' },
  { cmd: 'cat <<< .env.local', rule: null },
  { cmd: 'cat 2>&1 .env.local', rule: 'no-secret-print' },
  { cmd: "cat <<-EOF\n\tgit push --force\n\tEOF\ngit push --force origin feat/x", rule: 'no-plain-force-push' },

  // Review round 3
  { cmd: 'env -u GH_TOKEN git push --no-verify -u origin feat/x', rule: 'no-hook-bypass' },
  { cmd: 'env -u GH_TOKEN git push --force-with-lease origin main', rule: 'no-force-push-protected' },
  { cmd: 'env -u GH_TOKEN git push -u origin feat/x', rule: null },
  { cmd: "env -S 'git push --no-verify'", rule: 'no-hook-bypass' },
  { cmd: "env | grep -c '^MONGO'", rule: null },
  { cmd: "env | cut -d= -f1 | grep MONGO", rule: null },
  { cmd: 'cat apps/admin/.env.local | cut -d= -f1', rule: null },
  { cmd: "grep -E '^MONGO' apps/api/.env | sed 's/=.*/=<set>/'", rule: null },
  { cmd: "TOKEN=$(grep -E '^EXPO_PUBLIC_MOCK_SESSION_TOKEN=' apps/app/.env.local | cut -d= -f2-)", rule: null },
  { cmd: "grep -oE '^[A-Z_]+=' apps/admin/.env.local", rule: null },
  { cmd: "printenv | awk -F= '{print $1}'", rule: null },
  { cmd: 'env | wc -l', rule: null },
  { cmd: 'env | sort | head', rule: 'no-secret-print' },
  { cmd: 'cat .env.local | grep KEY', rule: 'no-secret-print' },
  { cmd: 'echo "$(cat .env.local)"', rule: 'no-secret-print' },
  { cmd: 'cut -d= -f 2 apps/api/.env', rule: 'no-secret-print' },
  { cmd: "cut -d '=' -f 2 apps/api/.env", rule: 'no-secret-print' },
  { cmd: 'cut -d= -f1 --complement apps/api/.env', rule: 'no-secret-print' },
  { cmd: "cut -d ' ' -f1 apps/api/.env", rule: 'no-secret-print' },
  { cmd: 'cut -d= -f 1 apps/api/.env', rule: null },
  { cmd: 'rg -L MONGO apps/api/.env', rule: 'no-secret-print' },
  { cmd: 'sed --in-place=.bak /OLD/d apps/api/.env.local', rule: null },
  { cmd: 'sed -n 1,5p apps/api/.env', rule: 'no-secret-print' },
  { cmd: 'time -p git push --force', rule: 'no-plain-force-push' },
  { cmd: '/usr/bin/time -p git commit --no-verify -m x', rule: 'no-hook-bypass' },
  { cmd: 'xargs -n1 git push --force origin', rule: 'no-plain-force-push' },
  { cmd: 'nohup git push --force origin feat/x &', rule: 'no-plain-force-push' },
  { cmd: 'PRE_PUSH_PRINT_BASE=1 git push -u origin feat/x', rule: 'no-hook-bypass' },
  { cmd: 'git -c core.hooksPath=.githooks-off commit -m x', rule: 'no-hook-bypass' },
  { cmd: 'git push --force-with-lease origin 2>&1 | tail -3', branch: 'main', rule: 'no-force-push-protected' },

  // Review round 4
  { cmd: 'env | grep -i -E "^(https?|all|no)_proxy=" | sed \'s/=.*@/=***@/\'', rule: 'no-secret-print' },
  { cmd: "env | sed 's/=.*/&/'", rule: 'no-secret-print' },
  { cmd: "env | sed -e p -e 's/=.*//'", rule: 'no-secret-print' },
  { cmd: "env | sed 's/=.*//'", rule: null },
  { cmd: "sed -E 's/=.*/=<set>/' apps/admin/.env.local", rule: null },
  { cmd: 'env | grep MONGO | tee /dev/stderr | wc -l', rule: 'no-secret-print' },
  { cmd: 'env | tee out.txt | wc -l', rule: 'no-secret-print' },
  { cmd: 'X=$(git push --no-verify origin feat/x)', rule: 'no-hook-bypass' },
  { cmd: 'echo X=$(env)', rule: 'no-secret-print' },
  { cmd: 'env | sed -n p', rule: 'no-secret-print' },
  { cmd: "env | awk '{print $1}'", rule: 'no-secret-print' },
  { cmd: "grep -o 'MONGO_URI=.*' apps/api/.env", rule: 'no-secret-print' },
  { cmd: 'xargs -n 1 git push --force origin', rule: 'no-plain-force-push' },

  // Review round 5
  { cmd: 'env | grep MONGO >&2 | wc -l', rule: 'no-secret-print' },
  { cmd: 'env | cat >/dev/stderr | wc -l', rule: 'no-secret-print' },
  { cmd: 'env >&2 | wc -l', rule: 'no-secret-print' },
  { cmd: 'X=$(env >&2)', rule: 'no-secret-print' },
  { cmd: 'env | grep -c X 2>&1', rule: null },
  { cmd: "env | sed 's/=.*//;n;s/^/- /'", rule: 'no-secret-print' },
  { cmd: "env | sed -ep -e 's/=.*//'", rule: 'no-secret-print' },
  { cmd: "sed --expression=p 's/=.*//' apps/api/.env", rule: 'no-secret-print' },
  { cmd: "sed -e 's/=.*//' -f x.sed apps/api/.env", rule: 'no-secret-print' },
  { cmd: 'sed -i "" \'s/=.*/&/w /dev/stdout\' apps/api/.env', rule: 'no-secret-print' },
  { cmd: "env | sed -e 's/=.*//' -e n", rule: 'no-secret-print' },
  { cmd: "env | sed 's/=.*/\\0/'", rule: 'no-secret-print' },
  { cmd: "env | sed 's/=.*//;n'", rule: 'no-secret-print' },
  { cmd: "env | sed -e 's/=.*//'", rule: null },
  { cmd: "env | sed 's|=.*||'", rule: null },

  // Part 2 review
  { cmd: 'X=$(env | tee /dev/stderr)', rule: 'no-secret-print' },
  { cmd: 'X=$(env | grep MONGO >&2)', rule: 'no-secret-print' },
  { cmd: 'X=$(grep MONGO apps/api/.env | tee /dev/stderr)', rule: 'no-secret-print' },
  { cmd: 'X=$(env | grep -c X)', rule: null },
  { cmd: 'env | grep -c FOO >&2', rule: null },
  { cmd: 'cat apps/api/.env | cut -d= -f1 >&2', rule: null },
  { cmd: 'env | wc -l > /dev/stderr', rule: null },
  { cmd: 'env >& /dev/stderr', rule: 'no-secret-print' },
  { cmd: 'printenv >&/dev/stdout', rule: 'no-secret-print' },
  { cmd: 'env | cat > /dev/fd/2 | wc -l', rule: 'no-secret-print' },

  // Part 2 review, round 2: `>& file` keeps the words after the target
  { cmd: 'git push >& /dev/null --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'git commit >& log.txt -n -m x', rule: 'no-hook-bypass' },
  { cmd: 'git push >& out.log --force origin main', rule: 'no-plain-force-push' },
  { cmd: 'git push origin >& out.log --delete main', rule: 'no-force-push-protected' },
  { cmd: 'X=$(env >& /dev/stderr)', rule: 'no-secret-print' },
  { cmd: 'X=$(cat apps/api/.env >& /dev/stderr)', rule: 'no-secret-print' },
  { cmd: 'X=$(env > /proc/self/fd/2)', rule: 'no-secret-print' },
  { cmd: 'X=$(env > /dev/fd/01)', rule: 'no-secret-print' },
  { cmd: 'npm test >& test.log', rule: null },
  { cmd: 'git push >& push.log -u origin feat/x', rule: null },
  { cmd: 'X=$(env | grep -c X >& /dev/stderr)', rule: null },

  // Part 2 review, round 3: `<&` and `>& 2` / `>&02`
  { cmd: 'git push <&- --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'git commit <&0 -n -m x', rule: 'no-hook-bypass' },
  { cmd: 'git push 0<&- --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'git push <&- --force origin feat/x', rule: 'no-plain-force-push' },
  { cmd: 'git push origin <&- --delete main', rule: 'no-force-push-protected' },
  { cmd: 'X=$(cat .env <&- >&2)', rule: 'no-secret-print' },
  { cmd: 'X=$(env >& 2)', rule: 'no-secret-print' },
  { cmd: 'X=$(env >&02)', rule: 'no-secret-print' },
  { cmd: 'git push >&/dev/null --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'X=$(env | dd of=/proc/self/fd/2)', rule: 'no-secret-print' },
  { cmd: 'X=$(env >& /dev/null)', rule: null },
  { cmd: 'X=$(env > 2)', rule: null },
  { cmd: 'read -r line <&3', rule: null },
  { cmd: 'git push <&- -u origin feat/x', rule: null },

  // Part 2 review, round 4: plain input redirects (`<file`, `0<file`, `<>file`)
  { cmd: 'cat <.env', rule: 'no-secret-print' },
  { cmd: 'head -5 <.env.local', rule: 'no-secret-print' },
  { cmd: 'sort 0<.env', rule: 'no-secret-print' },
  { cmd: 'cat <>.env', rule: 'no-secret-print' },
  { cmd: 'cat 0<> .env', rule: 'no-secret-print' },
  { cmd: 'X=$(cat <.env >&2)', rule: 'no-secret-print' },
  { cmd: 'git push --force-with-lease origin </dev/null', branch: 'main', rule: 'no-force-push-protected' },
  { cmd: 'git push --force-with-lease origin <>/dev/null', branch: 'main', rule: 'no-force-push-protected' },
  { cmd: 'git push --force-with-lease origin 0<&-', branch: 'main', rule: 'no-force-push-protected' },
  { cmd: 'git push --force-with-lease origin <&$fd', branch: 'main', rule: 'no-force-push-protected' },
  { cmd: 'wc -l <.env', rule: null },
  { cmd: 'grep -c KEY <.env', rule: null },
  { cmd: 'npm test </dev/null', rule: null },
  { cmd: 'jq . < package.json', rule: null },
  { cmd: 'git commit -F - <msg.txt', rule: null },
  { cmd: 'X=$(env >& log > 2)', rule: null },
  { cmd: 'diff <(sort a.txt) <(sort b.txt)', rule: null },

  // Part 2 review, round 5: the full redirection grammar (sweep of 487 cases)
  { cmd: "echo \"$(<.env)\"", rule: 'no-secret-print' },
  { cmd: "echo $(< .env)", rule: 'no-secret-print' },
  { cmd: "X=$(<.env)", rule: null },
  { cmd: "X=\"$(< apps/api/.env)\"", rule: null },
  { cmd: "< .env", rule: 'no-secret-print' },
  { cmd: "<.env.local", rule: 'no-secret-print' },
  { cmd: "< package.json", rule: null },
  { cmd: "gh pr create --body \"$(cat <<EOF\nvars: $(printenv | grep RAILWAY)\nEOF\n)\"", rule: 'no-secret-print' },
  { cmd: "cat <<EOF\n$(env)\nEOF", rule: 'no-secret-print' },
  { cmd: "git commit -F - <<EOF\n$(git push --no-verify)\nEOF", rule: 'no-hook-bypass' },
  { cmd: "cat <<EOF\n`cat .env`\nEOF", rule: 'no-secret-print' },
  { cmd: "cat <<'EOF'\n$(env)\nEOF", rule: null },
  { cmd: "cat <<\\EOF\n$(env)\nEOF", rule: null },
  { cmd: "X=$(cat <<EOF\n$(env)\nEOF\n)", rule: null },
  { cmd: "git commit -F - <<EOF\nfix: x\n\n$(git log --oneline -3)\nEOF", rule: null },
  { cmd: "cat > notes.md <<EOF\nHEAD $(git rev-parse HEAD) at $(date -u +%FT%TZ)\nEOF", rule: null },
  { cmd: "cat <<EOF\nprice \\$(not run) and $((1 + 2))\nEOF", rule: null },
  { cmd: "gh pr create --title t --body \"$(cat <<'EOF'\n## Summary\nuses --no-verify in prose\nEOF\n)\"", rule: null },
  { cmd: "cat <<A <<B\nx\nA\n$(git push --no-verify)\nB", rule: 'no-hook-bypass' },
  { cmd: "exec {fd}<.env", rule: null },
  { cmd: "exec 3<.env", rule: null },
  { cmd: "echo hi >! out.txt", rule: null },
  { cmd: "npm test &>| test.log", rule: null },
  { cmd: "git push >! --no-verify", rule: 'no-hook-bypass' },
  { cmd: "git push --force-with-lease origin >! f", branch: 'main', rule: 'no-force-push-protected' },
  { cmd: "X=$(cat .env >! /dev/stderr)", rule: 'no-secret-print' },
  { cmd: "git push >&| f --no-verify", rule: 'no-hook-bypass' },
  { cmd: "git commit >&|f -n -m x", rule: 'no-hook-bypass' },
  { cmd: "git push {fd}>f --no-verify", rule: 'no-hook-bypass' },
  { cmd: "git commit {fd}<&0 -n -m x", rule: 'no-hook-bypass' },
  { cmd: "git push --force-with-lease origin 0<<<x", branch: 'main', rule: 'no-force-push-protected' },
  { cmd: "git push --force-with-lease origin 0<<EOF\nx\nEOF", branch: 'main', rule: 'no-force-push-protected' },
  { cmd: "git push --force-with-lease origin 0</dev/null", branch: 'main', rule: 'no-force-push-protected' },

  // Part 2 review, round 6: ${VAR}, braces and process substitution keep the command whole
  { cmd: "git push ${REMOTE} --no-verify", rule: 'no-hook-bypass' },
  { cmd: "git commit -m x ${EXTRA} -n", rule: 'no-hook-bypass' },
  { cmd: "cat ${DIR}/.env", rule: 'no-secret-print' },
  { cmd: "git push ${R:-origin} --force feat/x", rule: 'no-plain-force-push' },
  { cmd: "cat apps/api/{.env,.env.local}", rule: 'no-secret-print' },
  { cmd: "git push {--no-verify,}", rule: 'no-hook-bypass' },
  { cmd: "{git push --no-verify}", rule: 'no-hook-bypass' },
  { cmd: "true && {git commit -n -m x}", rule: 'no-hook-bypass' },
  { cmd: "X=$(cat .env ${F} >&2)", rule: 'no-secret-print' },
  { cmd: "find . -name \"*.ts\" -exec grep -l x {} \\;", rule: null },
  { cmd: "cp .env{,.bak}", rule: null },
  { cmd: "echo ${#X}", rule: null },
  { cmd: "git commit -m '{a,--no-verify}'", rule: null },
  { cmd: "{ echo a}b; }", rule: null },
  { cmd: "cat <<EOF\nx \\$(git push --no-verify) y\nEOF", rule: null },
  { cmd: "cat <<EOF\nunterminated $(git push --no-verify)", rule: 'no-hook-bypass' },
  { cmd: "X=$(cat .env {fd}>/dev/stderr)", rule: null },
  { cmd: "X=$(cat .env {fd}>&2)", rule: null },
  { cmd: "cat {fd}<.env", rule: null },
  { cmd: "git push <(true) --no-verify", rule: 'no-hook-bypass' },
  { cmd: "git commit >(cat) -n -m x", rule: 'no-hook-bypass' },
  { cmd: "git push =(true) --no-verify", rule: 'no-hook-bypass' },
  { cmd: "cat <(true) .env", rule: 'no-secret-print' },
  { cmd: "diff <(sort a.txt) .env", rule: 'no-secret-print' },
  { cmd: "grep KEY <(true) .env", rule: 'no-secret-print' },
  { cmd: "X=$(cat .env <(true) >&2)", rule: 'no-secret-print' },
  { cmd: "X=$(cat .env {fd}> >(cat) >&2)", rule: 'no-secret-print' },
  { cmd: "diff <(cat .env) x", rule: 'no-secret-print' },
  { cmd: "cat <(printenv)", rule: 'no-secret-print' },
  { cmd: "X=$(diff <(cat .env) .env.example)", rule: null },
  { cmd: "tee >(wc -l) < notes.txt", rule: null },
  { cmd: "npm test 2> >(grep -v warn >&2)", rule: null },
  { cmd: "arr=(a b c); echo \"${arr[@]}\"", rule: null },
  { cmd: "sed -n 1,5p x | diff <(git show HEAD:x | sed -n 1,5p) -", rule: null },
  { cmd: "git push --force-with-lease origin <(true) main", rule: 'no-force-push-protected' },
  { cmd: "X=$(echo \"$(env)\" >&2)", rule: 'no-secret-print' },
  { cmd: "X=$(cat <<< \"$(env)\" >&2)", rule: 'no-secret-print' },
  { cmd: "X=$(cat <<EOF >&2\n$(env)\nEOF\n)", rule: 'no-secret-print' },
  { cmd: "X=$(cat >&2 <<EOF\n$(cat .env)\nEOF\n)", rule: 'no-secret-print' },
  { cmd: "X=$(cat <<EOF | tee /dev/stderr\n$(env)\nEOF\n)", rule: 'no-secret-print' },
  { cmd: "X=$(tee /dev/stderr <<< \"$(env)\")", rule: 'no-secret-print' },
  { cmd: "X=$(echo \"$(env)\")", rule: null },
  { cmd: "X=$(echo \"$(env | wc -l)\" >&2)", rule: null },
  { cmd: "echo \"branch: $(git branch --show-current)\" >&2", rule: null },
  { cmd: "X=$(printf '%s' \"$(grep -c . .env)\" >&2)", rule: null },

  // Part 2 review, round 7: backticks in double quotes, ${...} defaults, zsh glob qualifiers
  { cmd: "X=${Y:-$(git push --no-verify)}", rule: 'no-hook-bypass' },
  { cmd: "echo ${X:-$(env)}", rule: 'no-secret-print' },
  { cmd: "echo ${X:-`cat .env`}", rule: 'no-secret-print' },
  { cmd: "X=${Y:-$(cat .env)}", rule: null },
  { cmd: "echo \"${X:-$(env)}\"", rule: 'no-secret-print' },
  { cmd: "echo ${X:-$(git rev-parse HEAD)}", rule: null },
  { cmd: "echo ${#X} ${X%%=*} ${X//a/b}", rule: null },
  { cmd: "git push origin(N) --no-verify", rule: 'no-hook-bypass' },
  { cmd: "git push origin *(.) --no-verify", rule: 'no-hook-bypass' },
  { cmd: "cat *(.) .env", rule: 'no-secret-print' },
  { cmd: "cat .env(N)", rule: 'no-secret-print' },
  { cmd: "cat apps/api/.env.local(.)", rule: 'no-secret-print' },
  { cmd: "arr=($(git push --no-verify))", rule: 'no-hook-bypass' },
  { cmd: "arr=(a b); echo $(cat .env)", rule: 'no-secret-print' },
  { cmd: "ls *(/) | head", rule: null },
  { cmd: "f() { git push --no-verify; }; f", rule: 'no-hook-bypass' },
  { cmd: "f(){ git push --no-verify; }", rule: 'no-hook-bypass' },
  { cmd: "(cd x && git push --no-verify)", rule: 'no-hook-bypass' },
  { cmd: "true&&(git push --no-verify)", rule: 'no-hook-bypass' },
  { cmd: "echo hi;(git commit -n -m x)", rule: 'no-hook-bypass' },
  { cmd: "case $x in a) git push --no-verify;; esac", rule: 'no-hook-bypass' },
  { cmd: "case $x in (a) git push --no-verify;; esac", rule: 'no-hook-bypass' },
  { cmd: "if true; then git push --no-verify; fi", rule: 'no-hook-bypass' },
  { cmd: "for i in 1; do git push --no-verify; done", rule: 'no-hook-bypass' },
  { cmd: "[[ -n x ]] && git push --no-verify", rule: 'no-hook-bypass' },
  { cmd: "(( 1 )) && git push --no-verify", rule: 'no-hook-bypass' },
  { cmd: "echo $((1+2)); git push --no-verify", rule: 'no-hook-bypass' },
  { cmd: "echo a#b; git push --no-verify", rule: 'no-hook-bypass' },
  { cmd: "git push origin main #--no-verify", rule: null },
  { cmd: "echo x \\; git push --no-verify", rule: null },
  { cmd: "find . -name x -exec echo {} \\; -print", rule: null },
  { cmd: "echo \"x `cat .env` y\"", rule: 'no-secret-print' },
  { cmd: "git commit -m \"see `git push --no-verify`\"", rule: 'no-hook-bypass' },
  { cmd: "X=\"`env`\"", rule: null },
  { cmd: "echo \"`env`\"", rule: 'no-secret-print' },
  { cmd: "git commit -m \"fix: use \\`foo\\` here\"", rule: null },
  { cmd: "git commit -m \"docs: the `.env` file and `cat .env.example`\"", rule: null },
  { cmd: "{ git push x{a,b} --no-verify; }", rule: 'no-hook-bypass' },
  { cmd: "{ true; }; git push origin} --no-verify", rule: 'no-hook-bypass' },

  // Part 2 review, round 8: groups after reserved words, quoted braces inside ${...}
  { cmd: "function f { git push --no-verify; }; f", rule: 'no-hook-bypass' },
  { cmd: "if true; then { git push --no-verify; } fi", rule: 'no-hook-bypass' },
  { cmd: "while true; do { git commit -n -m x; } done", rule: 'no-hook-bypass' },
  { cmd: "if true; then {git push --no-verify}; fi", rule: 'no-hook-bypass' },
  { cmd: "! { git push --no-verify; }", rule: 'no-hook-bypass' },
  { cmd: "time { git push --no-verify; }", rule: 'no-hook-bypass' },
  { cmd: "coproc { git push --no-verify; }", rule: 'no-hook-bypass' },
  { cmd: "repeat 2 { git push --no-verify }", rule: 'no-hook-bypass' },
  { cmd: "for i in 1; do { cat .env; }; done", rule: 'no-secret-print' },
  { cmd: "echo ${X:-\"a}b\"}; git push --no-verify", rule: 'no-hook-bypass' },
  { cmd: "echo ${X:-'}'}; git push --no-verify", rule: 'no-hook-bypass' },
  { cmd: "echo ${CONFIG:-\"{}\"}", rule: null },
  { cmd: "echo {a,b} x", rule: null },
  { cmd: "{ true; } always { git push --no-verify; }", rule: 'no-hook-bypass' },
  { cmd: "time -p { git push --no-verify; }", rule: 'no-hook-bypass' },
  { cmd: "git push { --no-verify }", rule: 'no-hook-bypass' },
  { cmd: "G=(git -c core.hooksPath=/dev/null); \"${G[@]}\" commit -m x", rule: 'no-hook-bypass' },

  // #6503: surviving mutant & parser edge-case regression cases (C2, C10, D8, D9, D10, fail-safe secret-print)
  { cmd: 'echo "`echo \\`date\\`; git push --no-verify`"', rule: 'no-hook-bypass' },
  { cmd: 'echo "`echo \\`hi\\` && npm test`"', rule: null },
  { cmd: 'echo ${X:-\\$(cat .env)}', rule: null },
  { cmd: 'cat <<EOF\n\\$(cat .env)\nEOF', rule: null },
  { cmd: 'X=${Y:-a\\}b$(cat .env)}', rule: null },
  { cmd: 'X=${Y:-"a\\"}b$(cat .env)"}', rule: null },
  { cmd: 'FOO=1 { git push --no-verify; }', rule: 'no-hook-bypass' },
  { cmd: 'FOO=1 { npm test; }', rule: null },
  { cmd: 'arr=($(cat .env))', rule: 'no-secret-print' },
  { cmd: '{ read -r a; } < .env', rule: 'no-secret-print' },

  // #6503: wrapper programs that run the rest of the line as a command
  { cmd: 'coproc git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'caffeinate git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'caffeinate -dimsu git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'caffeinate -i -t 3600 git push --force origin feat/x', rule: 'no-plain-force-push' },
  { cmd: 'caffeinate -it 3600 git commit -n -m x', rule: 'no-hook-bypass' },
  { cmd: 'caffeinate -w 123 cat .env', rule: 'no-secret-print' },
  { cmd: 'stdbuf -oL git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'stdbuf -o 0 -e 0 git commit -n -m x', rule: 'no-hook-bypass' },
  { cmd: 'stdbuf --output=L git push --force-with-lease origin main', rule: 'no-force-push-protected' },
  { cmd: 'flock /tmp/push.lock git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'flock -w 10 /tmp/push.lock git push --force origin feat/x', rule: 'no-plain-force-push' },
  { cmd: "flock -n /tmp/push.lock -c 'git push --no-verify'", rule: 'no-hook-bypass' },
  { cmd: 'unbuffer git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'unbuffer -p git commit -n -m x', rule: 'no-hook-bypass' },
  { cmd: 'gtimeout 590 git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'gtimeout -k 5 590 git push --force origin feat/x', rule: 'no-plain-force-push' },
  { cmd: 'script -q /dev/null git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'script -q /dev/null printenv', rule: 'no-secret-print' },
  { cmd: "script -qc 'git push --no-verify' /dev/null", rule: 'no-hook-bypass' },
  { cmd: 'env | stdbuf -oL grep -c MONGO', rule: null },
  { cmd: 'caffeinate -dimsu npm test', rule: null },
  { cmd: 'caffeinate -i npm run test:delivery-scripts && git push -u origin feat/x', rule: null },
  { cmd: 'caffeinate -t 60', rule: null },
  { cmd: 'coproc npm test', rule: null },
  { cmd: 'stdbuf -oL npm test | tee test.log', rule: null },
  { cmd: 'flock /tmp/push.lock git push -u origin feat/x', rule: null },
  { cmd: "flock /tmp/push.lock -c 'npm test'", rule: null },
  { cmd: 'unbuffer npm test 2>&1 | tee test.log', rule: null },
  { cmd: 'gtimeout 600 npm test', rule: null },
  { cmd: 'script -q /dev/null npm test', rule: null },
  { cmd: 'script -q session.log', rule: null },
  { cmd: 'git commit -m "caffeinate git push --no-verify"', rule: null },

  // #6503 review: `script` runs its command on a terminal that echoes the input
  // back, so a stage under it never drops values; grouped and long options
  { cmd: 'cat .env | script -q /dev/null wc -l', rule: 'no-secret-print' },
  { cmd: 'cat .env | script -q /dev/null grep -c KEY', rule: 'no-secret-print' },
  { cmd: 'cat .env | script -q /dev/null cut -d= -f1', rule: 'no-secret-print' },
  { cmd: 'env | script -q /dev/null grep -c MONGO', rule: 'no-secret-print' },
  { cmd: 'cat .env | caffeinate -i script -q /dev/null wc -l', rule: 'no-secret-print' },
  { cmd: 'script -q /dev/null grep -c KEY <.env', rule: 'no-secret-print' },
  { cmd: 'script -q /dev/null wc -l < .env', rule: 'no-secret-print' },
  { cmd: 'flock -xw 10 /tmp/push.lock git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'flock -nw 5 /tmp/push.lock git push --force origin feat/x', rule: 'no-plain-force-push' },
  { cmd: 'flock -nE 3 /tmp/push.lock git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'flock --wait 5 /tmp/push.lock git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'script -qt 0 /dev/null git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'gtimeout -vk 5 10 git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'timeout -vk 5 10 git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'timeout -vs KILL 10 git push --force origin feat/x', rule: 'no-plain-force-push' },
  { cmd: 'stdbuf --output L git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'stdbuf --input 0 git commit -n -m x', rule: 'no-hook-bypass' },
  { cmd: 'stdbuf --error 0 git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: "script -c'git push --no-verify' /dev/null", rule: 'no-hook-bypass' },
  { cmd: "script --command='git push --no-verify' /dev/null", rule: 'no-hook-bypass' },
  { cmd: 'gstdbuf -oL git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'caffeinate -- git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'script -q -t 0 /dev/null git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'flock --timeout 10 /tmp/push.lock git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'flock -E 3 /tmp/push.lock git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: "script --command 'git push --no-verify' /dev/null", rule: 'no-hook-bypass' },
  { cmd: "flock /tmp/push.lock --command 'git push --no-verify'", rule: 'no-hook-bypass' },
  { cmd: 'cat .env | unbuffer -p grep -c KEY', rule: null },
  { cmd: 'cat .env | caffeinate -i wc -l', rule: null },
  { cmd: 'timeout -vk 5 10 npm test', rule: null },
  { cmd: 'script -qt 0 /dev/null npm test', rule: null },
  { cmd: 'flock -xw 10 /tmp/push.lock npm test', rule: null },

  // #6503 follow-up: an attached signal is not a flag group; util-linux script forms
  { cmd: 'timeout -sbus 10 git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'timeout -ssys 10 git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'gtimeout -sbus 10 git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'timeout -fpk 5 10 git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'script -qt0 /dev/null git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'gtimeout --signal KILL 10 git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'script --quiet /dev/null git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'script -q /dev/null -c "git push --no-verify"', rule: 'no-hook-bypass' },
  { cmd: 'script --log-out f -c "git push --no-verify"', rule: 'no-hook-bypass' },
  { cmd: 'script --log-out f.log log -- git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: "script -t -c 'git push --no-verify' log", rule: 'no-hook-bypass' },
  { cmd: 'script -q log -- git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'script -- /dev/null git push --no-verify', rule: 'no-hook-bypass' },
  { cmd: 'timeout -sKILL 10 npm test', rule: null },
  { cmd: 'script -t 0 /dev/null npm test', rule: null },
  { cmd: 'script -q /dev/null -c "npm test"', rule: null },
  { cmd: "script --log-out f.log -c 'npm test'", rule: null },

  // Ordinary work
  { cmd: 'git status', rule: null },
  { cmd: 'npm test', rule: null },
  { cmd: 'npm run test:delivery-scripts && git push -u origin feat/x', rule: null },
  { cmd: 'echo "--no-verify" > notes.txt', rule: null },
  { cmd: '', rule: null },
];

for (const row of TABLE) {
  test(`${row.rule ?? 'passes'}: ${row.cmd || '(empty)'}${row.branch !== undefined ? ` on ${row.branch}` : ''}`, () => {
    const result = checkCommand(row.cmd, { branch: row.branch === undefined ? 'feat/x' : row.branch });
    assert.equal(result ? result.rule : null, row.rule);
    if (result) {
      assert.ok(RULES[result.rule], `unknown rule ${result.rule}`);
      assert.equal(typeof result.reason, 'string');
      assert.ok(!result.reason.includes('\n'), 'a reason is one line');
    }
  });
}

function runGuard(command, extra = {}) {
  return spawnSync(process.execPath, [path.join(here, 'guard-bash.mjs')], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: here, ...extra }),
    encoding: 'utf8',
  });
}

test('the guard refuses with exit 2 and exactly one line naming the rule', () => {
  const run = runGuard('git push --no-verify');
  assert.equal(run.status, 2);
  assert.equal(run.stdout, '');
  const lines = run.stderr.trimEnd().split('\n');
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^Refused by the agent guard \(no-hook-bypass\): .+/);
});

test('the guard passes an allowed command silently with exit 0', () => {
  const run = runGuard('git status');
  assert.equal(run.status, 0);
  assert.equal(run.stdout, '');
  assert.equal(run.stderr, '');
});

test('the guard ignores tools other than Bash and malformed input', () => {
  assert.equal(runGuard('git push --no-verify', { tool_name: 'Read' }).status, 0);
  const bad = spawnSync(process.execPath, [path.join(here, 'guard-bash.mjs')], { input: 'not json', encoding: 'utf8' });
  assert.equal(bad.status, 0);
});

test('every rule has a one-line reason', () => {
  for (const [name, reason] of Object.entries(RULES)) {
    assert.match(name, /^[a-z-]+$/);
    assert.ok(reason.length > 10 && !reason.includes('\n'), name);
  }
});

test('guard(): a bare lease push asks for the branch where it runs', () => {
  const input = (command) => JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: '/repo' });
  const seen = [];
  const onMain = guard(input('git push --force-with-lease'), { branchOf: (cwd) => (seen.push(cwd), 'main') });
  assert.equal(onMain.code, 2);
  assert.deepEqual(seen, ['/repo']);
  assert.equal(guard(input('git push --force-with-lease'), { branchOf: () => 'feat/x' }).code, 0);
  // No git call for a command that is not a lease push.
  let called = false;
  assert.equal(guard(input('git status'), { branchOf: () => ((called = true), 'main') }).code, 0);
  assert.equal(called, false);
});

test('the guard works when its path goes through a symlink', async () => {
  const { mkdtempSync, symlinkSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(path.join(tmpdir(), 'guard-link-'));
  try {
    const link = path.join(dir, 'agent-hooks');
    symlinkSync(here, link);
    const run = spawnSync(process.execPath, [path.join(link, 'guard-bash.mjs')], {
      input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push --no-verify' }, cwd: here }),
      encoding: 'utf8',
    });
    assert.equal(run.status, 2);
    assert.match(run.stderr, /no-hook-bypass/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a command the parser cannot handle passes silently', () => {
  const deep = `${'$('.repeat(30000)}git push --no-verify${')'.repeat(30000)}`;
  const out = guard(JSON.stringify({ tool_name: 'Bash', tool_input: { command: deep }, cwd: '/r' }), { branchOf: () => 'feat/x' });
  assert.ok(out.code === 0 || out.code === 2);
  assert.ok(out.code === 0 ? out.stderr === '' : /agent guard/.test(out.stderr));
});
