// guard-verify-shell 테스트. 명령은 실행하지 않고 hook 의 판정만 본다.
// 실행: node --test multi-agent-workflow/tests/guard-verify-shell.test.js
const baseTest = require('node:test');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const HOOK = path.resolve(__dirname, '..', 'hooks', 'guard-verify-shell.js');
// 데스크톱 앱이 SSH 원격 호스트로 복사한 플러그인 사본에는 hooks/ 가 빠질 수 있다. 그때는 건너뛴다.
const SKIP = fs.existsSync(HOOK) ? false : 'hooks/ 가 없는 사본(데스크톱 원격 동기화가 hook 을 빼는 경우)';
const test = (name, fn) => baseTest(name, { skip: SKIP }, fn);

function decide(command, agentType = 'multi-agent-workflow:verify') {
    const input = { session_id: 't', tool_name: 'Bash', tool_input: { command } };
    if (agentType) input.agent_type = agentType;
    const r = spawnSync('node', [HOOK], { input: JSON.stringify(input), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.includes('"deny"') ? 'deny' : 'allow';
}

const ALLOWED = [
    "git grep -n 'foo$'",
    'git grep -n -e a --or -e b',
    "git grep -n -e '--output'",
    "git grep -n -e '-O2'",
    'git grep -n -F -- --output',
    'git diff --text',
    'git diff --no-ext-diff --stat',
    "git diff -- 'src/*.js'",
    'git grep -n -w -e saveFarm -e updateFarm -- src',
    'git grep -n -A 3 -e x',
    'git diff --name-only HEAD~1',
    'git status',
    'git status --short',
    'git -C "/tmp/a b/wt" diff',
    'git diff --stat HEAD',
    'git ls-files --others --exclude-standard',
    'git grep -n -w subtotal',
    'git -C /tmp/wt grep -n -e a -e b -- src',
    'git -C /tmp/wt status --short; git -C /tmp/wt diff',
    'git status && git diff',
    'git grep -n -E "sum|price\\.mjs|cartTotal"',   // 실제 사례: 따옴표 안의 | 는 정규식이다
    "git grep -n 'a;b' -- src",
];

const DENIED = [
    "git diff $'--output=/tmp/x'",
    'git diff $"--output=/tmp/x"',
    "git grep $'-Osh' x",
    'git diff ${U:---output=/tmp/x}',
    'git diff $IFS--output=/tmp/x',
    'git diff {--output=/tmp/x,}',
    'git diff \\\n--output=/tmp/x',
    'git diff "\\\n--output=/tmp/x"',
    "git grep -e -- -O'touch /tmp/pwn'",
    'git grep "--open=touch /tmp/pwn" -e x',
    'git grep --op=sh -e x',
    'git grep --open-files=sh -e x',
    'git diff --outp=/tmp/x',
    'git diff --textc',
    'git diff --ext',
    'git grep -n x -- src/*.js',
    'git -C',
    '/usr/bin/git status',
    'command git status',
    'env git status',
    'GIT_PAGER=sh git diff',
    'git -p diff',
    'git --git-dir=/x status',
    'npm test',                                  // 실제 사례(2026-12-07): 검증이 테스트를 돌렸다
    'npm test --prefix /tmp/wt',
    'node --test',
    'cat src/a.js',
    'ls -la',
    'grep -rn x .',
    'find . -name "*.js"',
    'git log --oneline',
    'git show HEAD',
    'git checkout main',
    'git diff | head -20',
    'git show --stat HEAD | head -20',
    'git diff > /tmp/x',
    'git status && npm test',
    'git status; rm -rf x',
    'git diff $(touch /tmp/x)',
    'git diff --output=/tmp/x',
    'git diff --ext-diff',
    'git grep -Osh x',
    'git grep -nO x',
    'git grep --open-files-in-pager=sh x',
    'git -c core.pager=sh diff',
    'git --exec-path=/tmp diff',
    'git grep -n "$(touch /tmp/x)"',
    'git grep -n "`touch /tmp/x`"',
    'git status & npm test',
    'git grep -n "unclosed',
];

for (const c of ALLOWED) test(`허용: ${c}`, () => assert.equal(decide(c), 'allow'));
for (const c of DENIED) test(`차단: ${c}`, () => assert.equal(decide(c), 'deny'));

test('다른 에이전트·메인 세션의 명령은 보지 않는다', () => {
    assert.equal(decide('npm test', null), 'allow');
    assert.equal(decide('npm test', 'Plan'), 'allow');
    assert.equal(decide('npm test', 'general-purpose'), 'allow');
});

test('Bash 가 아닌 도구·깨진 입력은 그냥 통과', () => {
    const r = spawnSync('node', [HOOK], { input: JSON.stringify({ tool_name: 'Read', agent_type: 'multi-agent-workflow:verify', tool_input: {} }), encoding: 'utf8' });
    assert.equal(r.stdout, '');
    const b = spawnSync('node', [HOOK], { input: '{깨짐', encoding: 'utf8' });
    assert.equal(b.status, 0); assert.equal(b.stdout, '');
});
