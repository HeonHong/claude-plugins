// PreToolUse hook (Bash|PowerShell): 호출 주체별로 셸 사용을 제한한다.
//
// 등록: plugin hooks/hooks.json 과 HEON-DEV 사용자 설정(~/.claude/settings.json) 두 곳.
// 데스크톱 앱 SSH 세션은 plugin 을 복사할 때 hooks/ 를 빼므로 사용자 설정이 그 세션을 맡는다(둘 다 돌아도 판정은 같다).
//
// 왜 hook 인가:
//   permissions 는 프로젝트 전체 정책이라 "메인은 되고 에이전트는 안 된다" 를 쓸 수 없다.
//   (deny 를 넣으면 메인까지 같이 막힌다 — 실측 확인됨)
//   에이전트 정의의 tools: 목록은 그 파일을 고치면 풀리고, tools: 를 안 적은 내장
//   에이전트(general-purpose, Explore 등)에는 애초에 적용되지 않는다.
//   호출 주체를 볼 수 있는 곳은 hook 뿐이다 — 입력의 agent_type 으로 판별한다.
//
// 판정:
//   agent_type 없음 -> 메인.         MAIN_ALLOW 로 판정 (null 이면 무제한)
//   agent_type 있음 -> 서브에이전트. AGENT_ALLOW[이름] 으로 판정 (없거나 비면 전면 차단)
//
// 둘 다 화이트리스트다. 못 맞추면 '차단' 쪽으로 실패하므로 빠뜨려도 구멍이 되지 않는다.
// (금지 목록이었다면 이름 하나 빠뜨릴 때마다 구멍이 된다)

const fs = require("fs");
const {hlog} = require(require("path").join(__dirname, "lib", "log.js"));

// --- 메인 컨텍스트에 허용할 명령 접두어 ---
// null 이면 제한 없음.
//
// node/python 처럼 임의 코드를 실행하는 명령은 넣으면 안 된다. 넣는 순간 제한이 무의미해진다
// (`node -e "fetch('https://...')"` 로 무엇이든 가능).
// 다만 `node --check` 와 `bash -n` 은 파싱만 하고 실행하지 않으므로 예외로 둔다 —
// hook·스크립트를 고친 뒤 문법을 확인할 수단이 없으면 하네스 작업 자체가 불가능해진다.
const MAIN_ALLOW = null;

// 참고용 후보 목록 (MAIN_ALLOW 를 켤 때 이 값을 쓴다). 제외한 것과 이유:
//   - push    : 외부로 나가는 동작. 사용자가 판단한다
//   - config  : alias 로 임의 명령을 심을 수 있다 (git config alias.x '!curl ...')
//   - checkout/reset/merge/rebase/stash/clean : 작업물 유실 위험
//
// `git -C <경로> ...` 는 stripGitLocation() 이 위치 지정을 떼어낸 뒤 판정하므로 그대로 쓸 수 있다.
const MAIN_ALLOW_CANDIDATE = [
    "git status",
    "git log",
    "git diff",
    "git show",
    "git branch",
    "git remote",
    "git blame",
    "git ls-files",
    "git rev-parse",
    "git fetch",       // dev 배포 확인 (orchestrate skill 6번)
    "git merge-base",  // dev 배포 확인 (orchestrate skill 6번)
    "git worktree list",
    "git worktree add",
    "git worktree remove",
    "git add",
    "git commit",
    "node --check",
    "bash -n",
];

// --- 에이전트별로 허용할 명령 접두어 ---
// 비어 있거나 목록에 없는 에이전트는 셸을 전혀 쓸 수 없다. 기본은 전원 차단.
//
// 여기 등재한 것은 전부 **읽기 전용 git** 이다. 작업 트리를 바꾸는 명령
// (add/commit/checkout/reset/merge/rebase/stash/clean/worktree/push) 과
// 임의 코드를 실행하는 명령(node/python/gradlew/npm/npx) 은 넣지 않는다.
// 넣는 순간 "코드를 쓰는 주체는 구현 작업자 하나" 라는 전제가 깨진다.
// 구현을 대신하는 general-purpose·조회용 Explore 는 목록에 없으므로 셸을 못 쓴다.
//
//   Plan   : Claude 기본 Plan 에이전트. 이력·원인 추적을 계획 단계에서 직접 하기 위해.
//   verify : multi-agent-workflow plugin 의 검증 에이전트. 무엇이 바뀌었는지 보는 status·diff 와,
//            바뀐 메서드의 호출부를 찾는 ls-files·grep 만. 이 빌드에는 Glob·Grep 도구가 없어 찾기를 git 으로 한다.
const GIT_READONLY = [
    "git status",
    "git log",
    "git diff",
    "git show",
    "git blame",
    "git branch",
    "git remote",
    "git ls-files",
    "git grep",        // 내용 찾기. 이 빌드에는 Glob·Grep 도구가 없다(2026-12-07 확인)
    "git rev-parse",
    "git fetch",       // dev 배포 확인 (orchestrate skill 6번)
    "git merge-base",  // dev 배포 확인 (orchestrate skill 6번)
    "git worktree list",
];

// Plan 에만 curl 을 준다. 302·타임아웃·실제 응답 형태처럼 "띄워 봐야 아는 것" 은 코드를 아무리
// 읽어도 안 나오고, 그 때문에 계획이 🔴 로 막혀 메인을 거쳐 사용자까지 올라가는 왕복이 생긴다.
// (게이트웨이 라우팅·슬러그 응답·헬스 체크 상태처럼 실제 응답을 봐야 하는 확인에 쓴다)
//
// 다만 curl 은 접두어만 봐서는 조회인지 변경인지 구분되지 않으므로 checkCurl() 로 옵션까지 본다.
const AGENT_ALLOW = {
    "Plan": GIT_READONLY.concat(["curl"]), // Claude 기본 Plan 에이전트 (PO 결정 2026-12-04)
    // plugin 에이전트는 agent_type 이 "plugin:이름" 으로 올 수 있어 두 형태를 모두 둔다.
    "verify": ["git status", "git diff", "git ls-files", "git grep"],
    "multi-agent-workflow:verify": ["git status", "git diff", "git ls-files", "git grep"],
};

// --- curl 옵션 검사 ---
// 허용하는 것은 '조회' 뿐이다. 상태를 바꾸거나(본문 전송·비GET 메서드), 디스크에 쓰거나,
// 자격증명을 보내거나, 로컬 소켓·설정 파일을 읽는 옵션은 전부 막는다.
//
// 짧은 옵션은 `-sd` 처럼 뭉쳐 쓸 수 있으므로 글자 단위로 본다.
const CURL_BAD_LONG = new Set([
    "--data", "--data-raw", "--data-binary", "--data-urlencode", "--data-ascii", "--json",
    "--form", "--form-string", "--upload-file",
    "--output", "--remote-name", "--remote-name-all", "--remote-header-name",
    "--dump-header", "--cookie-jar", "--trace", "--trace-ascii", "--libcurl",
    "--config", "--unix-socket", "--abstract-unix-socket",
    "--user", "--cert", "--key", "--netrc", "--netrc-file", "--proxy-user",
]);
//  d 본문 · F 폼 · T 업로드 · o/O 파일저장 · D 헤더저장 · c 쿠키저장 · K 설정 · u 자격증명 · E 인증서
const CURL_BAD_SHORT = "dFToODcKuE";

function checkCurl(seg) {
    const tokens = seg.split(/\s+/).filter((t) => t.length > 0);
    for (let i = 1; i < tokens.length; i++) {
        const t = tokens[i];
        const eq = t.indexOf("=");
        const longName = t.indexOf("--") === 0 ? (eq === -1 ? t : t.slice(0, eq)) : "";

        if (longName) {
            if (CURL_BAD_LONG.has(longName)) return longName;
            if (longName === "--request") {
                const m = eq === -1 ? tokens[i + 1] : t.slice(eq + 1);
                if (!/^(GET|HEAD)$/i.test(String(m || ""))) return "--request " + (m || "");
            }
            continue;
        }

        // 짧은 옵션 묶음 (`-sIL`, `-X`, `-sd` 등). `-` 하나만 있거나 URL 은 건너뛴다.
        if (t[0] !== "-" || t.length < 2) continue;
        for (const ch of t.slice(1)) {
            if (CURL_BAD_SHORT.indexOf(ch) !== -1) return "-" + ch;
            if (ch === "X") {
                // 묶음의 마지막 글자여야 메서드가 다음 토큰에 온다. 아니면 형태가 이상하므로 막는다.
                const m = t[t.length - 1] === "X" ? tokens[i + 1] : "";
                if (!/^(GET|HEAD)$/i.test(String(m || ""))) return "-X " + (m || "");
            }
        }
    }
    return null;
}

const LOGCTX = {session: undefined, tool: undefined};

function hrec(result, detail) {
    hlog({
        session: LOGCTX.session,
        hook: "guard-agent-shell",
        event: "PreToolUse",
        tool: LOGCTX.tool,
        result: result,
        detail: detail,
    });
}

function allow(result, detail) {
    hrec(result || "pass", detail);
    process.exit(0);
}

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
    hrec("deny", detail);
    process.exit(0);
}

// `git -C <경로>` 는 "그 디렉터리에 있는 것처럼 실행" 이라는 위치 지정일 뿐이라, 무슨 작업인지는
// 그 뒤에 온다. 접두어 비교 전에 떼어내야 `git -C <경로> worktree add` 가 `git worktree add` 로
// 판정된다. 떼어내지 않고 `git -C` 를 통째로 허용하면 `git -C . push` 까지 통과해 버린다.
//
// 소문자 `-c key=value` 는 떼어내지 않는다. 임의 설정을 주입할 수 있어
// (`git -c core.pager='!curl ...' log`) 그대로 두면 접두어와 안 맞아 차단된다.
function stripGitLocation(seg) {
    return seg.replace(/^git\s+-C\s+(?:"[^"]*"|'[^']*'|\S+)\s+/, "git ");
}

// 명령을 구간으로 나눠 전부 허용 접두어와 맞는지 본다.
// 따옴표 안의 구분자 때문에 잘못 쪼개지더라도 그 조각은 접두어와 안 맞아 차단되므로 안전한 방향이다.
// `&` 하나(백그라운드 실행)도 명령을 잇는 구분자이므로 함께 쪼갠다.
function splitSegments(cmd) {
    return cmd
        .split(/&&|\|\||[;|&\n]/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
}

// --- 읽기 전용 git 의 추가 검사 (서브에이전트만) ---
// 접두어가 허용 목록과 맞아도 아래는 쓰기·명령 실행이 된다. 2026-12-04 실험으로 확인한 우회 경로다.
//   - `--output=<파일>`(log·diff·show): 아무 파일이나 덮어쓴다
//   - `--upload-pack`·`--receive-pack`·`--exec`(fetch 등): 지정한 명령을 실행한다
//   - `--ext-diff`: 외부 diff 프로그램을 실행한다
//   - `git grep -O<명령>`·`--open-files-in-pager`: 찾은 파일을 지정한 프로그램으로 연다(명령 실행)
const GIT_BAD_OPTION = /^--(output|upload-pack|receive-pack|exec|ext-diff)(=|$)/;
// `git branch`·`git remote` 는 조회 형태만 허용한다. 이름을 주면 브랜치를 만들고, -D 는 지운다.
const BRANCH_SAFE_FLAG = new Set([
    "-a", "--all", "-r", "--remotes", "-v", "-vv", "--verbose", "--list", "-l",
    "--show-current", "--contains", "--no-contains", "--merged", "--no-merged",
]);
const BRANCH_TAKES_VALUE = new Set(["--contains", "--no-contains", "--merged", "--no-merged", "--list", "-l"]);

function offendingGitUsage(cmd) {
    for (const raw of splitSegments(cmd)) {
        const seg = stripGitLocation(raw);
        if (seg.indexOf("git ") !== 0) continue;
        const tokens = seg.split(/\s+/).filter((t) => t.length > 0);
        for (const t of tokens) {
            const bare = t.replace(/^['"]|['"]$/g, "");
            if (GIT_BAD_OPTION.test(bare)) return bare;
        }
        const sub = tokens[1] || "";
        if (sub === "grep") {
            for (const t of tokens.slice(2)) {
                const bare = t.replace(/^['"]|['"]$/g, "");
                if (bare === "--") break;
                if (/^--open-files-in-pager(=|$)/.test(bare) || /^-[^-]*O/.test(bare)) return "git grep " + bare;
            }
        }
        if (sub === "branch") {
            for (let i = 2; i < tokens.length; i++) {
                if (!BRANCH_SAFE_FLAG.has(tokens[i])) return "git branch " + tokens[i];
                if (BRANCH_TAKES_VALUE.has(tokens[i]) && tokens[i + 1] && tokens[i + 1][0] !== "-") i++;
            }
        }
        if (sub === "remote") {
            const rest = tokens.slice(2);
            const ok =
                rest.length === 0 ||
                (rest.length === 1 && rest[0] === "-v") ||
                ((rest[0] === "show" || rest[0] === "get-url") && rest.length <= 2);
            if (!ok) return "git remote " + rest.join(" ");
        }
    }
    return null;
}

function offendingSegment(cmd, rules) {
    const bad = splitSegments(cmd).filter((seg) => {
        const norm = stripGitLocation(seg);
        return !rules.some((r) => norm === r || norm.indexOf(r + " ") === 0);
    });
    return bad.length > 0 ? bad[0] : null;
}

// 접두어 검사를 통과한 curl 구간의 옵션을 추가로 본다. 금지 옵션이 나오면 그 옵션명을 돌려준다.
function offendingCurlOption(cmd) {
    for (const seg of splitSegments(cmd)) {
        if (seg !== "curl" && seg.indexOf("curl ") !== 0) continue;
        const bad = checkCurl(seg);
        if (bad) return bad;
    }
    return null;
}

let data = {};
try {
    data = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
} catch (e) {
    // 입력을 못 읽으면 판정할 수 없다. 메인까지 막지 않도록 통과시키되 기록은 남긴다.
    allow("error", {reason: "입력 파싱 실패"});
}

LOGCTX.session = data.session_id;
LOGCTX.tool = data.tool_name;

const cmd = String((data.tool_input || {}).command || "");
const agent = data.agent_type ? String(data.agent_type) : "";
const caller = agent || "main";
const rules = agent ? AGENT_ALLOW[agent] || [] : MAIN_ALLOW;

// 메인이고 제한이 꺼져 있으면 그대로 통과
if (!agent && rules === null) allow("pass", {caller: caller});

// 허용 목록이 비어 있으면 전면 차단
if (!rules || rules.length === 0) {
    deny(
        "**서브에이전트는 셸(`Bash`·`PowerShell`)을 사용할 수 없습니다.** (에이전트: `" +
        caller +
        "`)\n\n" +
        "빌드·테스트·커밋은 메인이 합니다. 파일 읽기는 `Read`, 수정이 맡겨졌다면 `Edit`·`Write` 를 쓰십시오.\n" +
        "테스트를 돌리지 못했으면 「테스트 미실행(셸 차단)」이라고 적어 반환하십시오. 메인이 커밋 전에 돌립니다.\n\n" +
        "우회를 시도하지 마십시오. 셸이 꼭 필요하다면 그 이유와 필요한 명령을 작업 결과에 적어 메인에 반환하십시오. " +
        "사용자가 multi-agent-workflow plugin 의 `hooks/guard-agent-shell.js` `AGENT_ALLOW` 에 등재해야 풀립니다.",
        {caller: caller, kind: "no-shell", cmd: cmd.slice(0, 120)}
    );
}

// 명령 치환은 내용을 예측할 수 없으므로 무조건 차단한다.
if (cmd.indexOf("$(") !== -1 || cmd.indexOf("`") !== -1) {
    deny(
        "명령 치환(`$(...)` · 백틱)이 포함된 셸 명령은 내용을 미리 확인할 수 없어 차단됩니다. (호출자: `" +
        caller +
        "`)\n\n" +
        "명령을 나눠서 하나씩 실행하십시오.",
        {caller: caller, kind: "substitution", cmd: cmd.slice(0, 120)}
    );
}

// 리다이렉션(`>`·`<`)과 프로세스 치환(`<(...)`·`>(...)`)은 파일을 쓰거나 명령을 실행할 수 있다.
if (/[<>]/.test(cmd)) {
    deny(
        "리다이렉션(`>`·`<`)이나 프로세스 치환(`<(...)`)이 포함된 셸 명령은 차단됩니다. (호출자: `" +
        caller +
        "`)\n\n출력은 파일로 저장하지 말고 그대로 읽으십시오.",
        {caller: caller, kind: "redirect", cmd: cmd.slice(0, 120)}
    );
}

const bad = offendingSegment(cmd, rules);
if (bad) {
    deny(
        "허용된 셸 명령이 아닙니다. (호출자: `" +
        caller +
        "`)\n\n" +
        "- 허용: " +
        rules.map((r) => "`" + r + "`").join(", ") +
        "\n- 거부된 부분: `" +
        bad.slice(0, 120) +
        "`\n\n" +
        (agent
            ? "우회하지 말고 메인에 사유를 반환하십시오."
            : "이 명령이 꼭 필요하면 사용자에게 multi-agent-workflow plugin 의 `hooks/guard-agent-shell.js` `MAIN_ALLOW` 등재를 요청하십시오. 우회하지 마십시오."),
        {caller: caller, kind: "not-allowed", cmd: bad.slice(0, 120)}
    );
}

const badGit = offendingGitUsage(cmd);
if (badGit) {
    deny(
        "읽기 전용 git 으로 허용되지 않는 사용입니다: `" +
        badGit.slice(0, 80) +
        "` (호출자: `" +
        caller +
        "`)\n\n" +
        "막히는 것: 파일 쓰기(`--output`), 명령 실행(`--upload-pack`·`--receive-pack`·`--exec`·`--ext-diff`·`git grep -O`), " +
        "브랜치 생성·삭제·이름 변경, 원격 추가·변경·삭제. 우회하지 말고 메인에 사유를 반환하십시오.",
        {caller: caller, kind: "git-write", cmd: badGit.slice(0, 120)}
    );
}

// curl 은 접두어만으로는 조회와 변경이 구분되지 않아 옵션까지 본다.
const badOpt = offendingCurlOption(cmd);
if (badOpt) {
    deny(
        "`curl` 은 **조회에만** 허용됩니다. 거부된 옵션: `" +
        badOpt.slice(0, 60) +
        "` (호출자: `" +
        caller +
        "`)\n\n" +
        "막히는 것: 본문 전송 (`-d`·`--json`·`-F`·`-T`), `GET`·`HEAD` 가 아닌 메서드 (`-X POST` 등), " +
        "파일 저장 (`-o`·`-O`·`-D`·`-c`), 자격증명 (`-u`·`-E`·`--netrc`), 로컬 소켓·설정 파일 (`--unix-socket`·`-K`).\n\n" +
        "상태를 바꾸거나 자격증명이 필요한 호출은 조사 수단이 아닙니다. 확인이 필요하면 사유를 적어 메인에 반환하십시오.",
        {caller: caller, kind: "curl-option", opt: badOpt.slice(0, 60)}
    );
}

allow("pass", {caller: caller, cmd: cmd.slice(0, 120)});
