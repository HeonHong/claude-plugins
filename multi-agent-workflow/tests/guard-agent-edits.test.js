// guard-agent-edits.js 판정 테스트. 파일은 고치지 않고 hook 의 허용/차단 판정만 본다.
// 실행: node --test tests/guard-agent-edits.test.js
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const os = require("node:os");
const fs = require("node:fs");
const {spawnSync} = require("node:child_process");

const HOOK = path.join(__dirname, "..", "hooks", "guard-agent-edits.js");
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "guard-edits-"));

function decide(filePath, agentType, tool = "Edit") {
    const input = {session_id: "test", tool_name: tool, tool_input: {file_path: filePath}};
    if (agentType) input.agent_type = agentType;
    const r = spawnSync("node", [HOOK], {input: JSON.stringify(input), encoding: "utf8", env: {...process.env, HOME}});
    return r.stdout.includes('"deny"') ? "deny" : "allow";
}

const CASES = [
    ["/repo/.claude/settings.json", "general-purpose", "deny"],
    ["/repo/.claude/hooks/guard-agent-shell.js", "Plan", "deny"],
    ["C:\\repo\\.claude\\agents\\x.md", "general-purpose", "deny"],
    ["/repo/.claude/worktrees/x/.claude/settings.json", "general-purpose", "deny"],
    ["/repo/.claude/worktrees/x/web/src/page.jsx", "general-purpose", "allow"],
    ["/repo/web/src/page.jsx", "general-purpose", "allow"],
    ["/repo/.claude/settings.json", "", "allow"],   // 메인
];

for (const [p, agent, want] of CASES) {
    test(`${agent || "main"} ${p} → ${want}`, () => assert.strictEqual(decide(p, agent), want));
}

test("Write·NotebookEdit 도 같은 판정", () => {
    assert.strictEqual(decide("/repo/.claude/rules/a.md", "general-purpose", "Write"), "deny");
    assert.strictEqual(decide("/repo/.claude/rules/a.md", "general-purpose", "NotebookEdit"), "deny");
});
