// guard-agent-shell.js 판정 테스트. 명령은 실행되지 않고 hook 의 허용/차단 판정만 본다.
// 실행: node --test tests/guard-agent-shell.test.js
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const {spawnSync} = require("node:child_process");

const HOOK = path.join(__dirname, "..", "hooks", "guard-agent-shell.js");

function decide(command, agentType) {
    const input = {session_id: "test", tool_name: "Bash", tool_input: {command}};
    if (agentType) input.agent_type = agentType;
    const r = spawnSync("node", [HOOK], {input: JSON.stringify(input), encoding: "utf8", env: {...process.env, HOME: process.env.HOME}});
    return r.stdout.includes('"deny"') ? "deny" : "allow";
}

const ALLOWED = [
    "git status",
    "git log --oneline -5",
    "git -C /tmp/repo diff --stat",
    "git show HEAD:README.md",
    "git branch",
    "git branch -a",
    "git branch --contains abc123",
    "git remote -v",
    "git remote get-url origin",
    "git status && git log -1",
    "git grep -n applyCoupon -- src",
    "git ls-files --others --exclude-standard",
    "curl -sI http://localhost:8000/api/auth/health",
];

const DENIED = [
    "git status && touch /tmp/x",
    "git status ; touch /tmp/x",
    "git log | sh",
    "git log $(touch /tmp/x)",
    "git log `touch /tmp/x`",
    "git -c core.pager=less log",
    "git status & touch /tmp/x",
    "git status <(touch /tmp/x)",
    "git log > /tmp/x",
    "git log --output=/tmp/x",
    "git diff --output /tmp/x",
    "git diff --ext-diff",
    "git fetch --upload-pack='touch /tmp/x' /tmp/repo",
    "git branch -D main",
    "git branch new-branch",
    "git branch -a -D main",
    "git remote set-url origin https://example.invalid/x.git",
    "git remote add evil https://example.invalid/x.git",
    "git push origin main",
    "git checkout main",
    "git grep -Oless foo",
    "git grep -nO foo",
    "git grep --open-files-in-pager=sh foo",
    "curl -d x=1 http://localhost:8000/",
    "touch /tmp/x",
];

for (const agent of ["Plan"]) {
    for (const c of ALLOWED) test(`${agent} 허용: ${c}`, () => assert.strictEqual(decide(c, agent), "allow"));
    for (const c of DENIED) test(`${agent} 차단: ${c}`, () => assert.strictEqual(decide(c, agent), "deny"));
}

test("verify 에이전트는 status·diff 와 찾기(ls-files·grep)만", () => {
    for (const agent of ["verify", "multi-agent-workflow:verify"]) {
        assert.strictEqual(decide("git diff", agent), "allow");
        assert.strictEqual(decide("git grep -n pointsFor", agent), "allow");
        assert.strictEqual(decide("git ls-files --others --exclude-standard", agent), "allow");
        assert.strictEqual(decide("git grep -Osh x", agent), "deny");
        assert.strictEqual(decide("git log", agent), "deny");
        assert.strictEqual(decide("grep -rn x .", agent), "deny");
    }
});

test("지운 에이전트 이름(plan·act·verify-*)은 더 이상 셸을 못 쓴다", () => {
    for (const agent of ["plan", "act", "verify-impl", "verify-plan", "verify-contract", "Explore"]) {
        assert.strictEqual(decide("git status", agent), "deny");
    }
});

test("목록에 없는 서브에이전트는 셸 전면 차단", () => {
    assert.strictEqual(decide("git status", "general-purpose"), "deny");
});

test("메인은 제한 없음", () => {
    assert.strictEqual(decide("git status & touch /tmp/x"), "allow");
});
