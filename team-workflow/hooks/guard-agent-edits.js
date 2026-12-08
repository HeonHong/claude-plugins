// PreToolUse hook (Edit|Write): 서브에이전트의 하네스 파일 수정을 차단한다.
//
// 등록: plugin hooks/hooks.json 과 HEON-DEV 사용자 설정(~/.claude/settings.json) 두 곳(guard-agent-shell.js 머리말 참고).
//
// 규칙: 서브에이전트는 `.claude/` 아래 하네스 파일(규칙·hook·스킬·에이전트 정의)을 고칠 수 없다.
//
// 왜 필요한가:
//   구현을 대신하는 general-purpose 같은 서브에이전트는 Edit·Write 를 가지므로, 막지 않으면 에이전트 정의의
//   tools: 에 Bash 를 추가하거나 guard-agent-shell.js 를 무력화해 스스로 권한을 넓힐 수 있다.
//   (Codex·agy 작업자는 Claude 도구를 쓰지 않아 이 hook 을 거치지 않는다. 메인이 커밋 전 diff 로 확인한다)
//   하네스는 메인만 고치면 되므로 서브에이전트에서 막아도 잃는 것이 없다.
//   호출 주체는 입력의 agent_type 으로 판별한다 (없으면 메인 → 통과).
//
// boeun 원본(block-api-edits.js)에는 공통 API 자산 경로(boeun_wdi_web/src/api) 보호 규칙도
// 있었으나, saas 에는 그 경로가 없어 제외했다. 동결해야 할 코드 자산이 생기면 PROTECTED_PATHS 에
// 상대 경로 조각을 추가한다(호출 주체 무관으로 막힌다).

const fs = require("fs");
const {hlog} = require(require("path").join(__dirname, "lib", "log.js"));

// 호출 주체와 무관하게 자동 수정을 막을 경로 조각(정규화된 '/' 기준 부분 일치). 현재는 비어 있다.
const PROTECTED_PATHS = [];

const HARNESS = ".claude/";

let raw = "";
try {
    raw = fs.readFileSync(0, "utf8");
} catch (e) {
    // stdin 을 읽지 못하면 차단하지 않고 통과
    process.exit(0);
}

let data = {};
try {
    data = JSON.parse(raw || "{}");
} catch (e) {
    process.exit(0);
}

const ti = data.tool_input || {};
// 도구별로 경로 필드가 다를 수 있어 모두 확인 (Windows 역슬래시는 정규화)
const candidate = ti.file_path || ti.notebook_path || ti.path || "";
const normalized = String(candidate).replace(/\\/g, "/");
const agent = data.agent_type ? String(data.agent_type) : "";

function deny(reason, detail) {
    process.stdout.write(
        JSON.stringify({
            hookSpecificOutput: {
                hookEventName: "PreToolUse",
                permissionDecision: "deny",
                permissionDecisionReason: reason,
            },
        })
    );
    hlog({
        session: data.session_id,
        hook: "guard-agent-edits",
        event: "PreToolUse",
        tool: data.tool_name,
        result: "deny",
        detail: detail,
    });
    process.exit(0);
}

// --- 규칙 1: 보호 경로 (호출 주체 무관) ---
for (const frag of PROTECTED_PATHS) {
    if (frag && normalized.includes(frag)) {
        deny(
            "`" + frag + "` 경로는 보호 자산이라 자동 수정이 금지되어 있습니다. 변경이 필요하면 담당자 검토를 거치세요.",
            {path: normalized, protected: frag, caller: agent || "main"}
        );
    }
}

// --- 규칙 2: 하네스 파일 (서브에이전트만) ---
// `.claude/` 아래를 대상으로 하되 `.claude/worktrees/` 안의 코드는 제외한다.
// 워크트리는 작업 대상이지 하네스가 아니다. 단 워크트리 안의 `.claude/` 사본은 다시 차단해야
// 하므로, 마지막 `.claude/` 를 기준으로 그 뒤가 `worktrees/` 로 시작하는지로 판별한다.
//   .claude/worktrees/x/web/src/page.tsx        -> 뒤가 "worktrees/..."  -> 허용
//   .claude/worktrees/x/.claude/settings.json   -> 뒤가 "settings.json" -> 차단
function harnessRemainder(p) {
    const i = p.lastIndexOf("/" + HARNESS);
    if (i !== -1) return p.slice(i + 1 + HARNESS.length);
    if (p.indexOf(HARNESS) === 0) return p.slice(HARNESS.length);
    return null;
}

const remainder = harnessRemainder(normalized);

if (agent && remainder !== null && remainder.indexOf("worktrees/") !== 0) {
    deny(
        "**서브에이전트는 `.claude/` 아래 하네스 파일을 수정할 수 없습니다.** (에이전트: `" +
        agent +
        "`)\n\n" +
        "규칙·hook·스킬·에이전트 정의 변경은 메인 컨텍스트에서만 합니다. " +
        "이 경계가 없으면 에이전트가 자기 권한 설정을 스스로 넓힐 수 있습니다.\n\n" +
        "우회하지 마십시오. 하네스 변경이 필요하다고 판단되면 그 이유를 작업 결과에 적어 메인에 반환하십시오.",
        {path: normalized, protected: HARNESS, caller: agent}
    );
}

// 통과한 경우도 남긴다 (hook 실행 여부 확인용)
hlog({
    session: data.session_id,
    hook: "guard-agent-edits",
    event: "PreToolUse",
    tool: data.tool_name,
    result: "noop",
    detail: {path: normalized, caller: agent || "main"},
});

process.exit(0);
