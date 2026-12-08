#!/usr/bin/env node
// guard-verify-shell — 플러그인의 검증 에이전트(multi-agent-workflow:verify)가 셸에서 읽기 전용 git 만 쓰게 한다.
//
// 검증은 코드를 고치지 않고, 빌드·테스트·코드 실행도 하지 않는다(agents/verify.md). 지시문만으로는
// 테스트를 돌려 버리는 일이 있었다(2026-12-07 서버 E2E: npm test 실행). 그래서 코드로 막는다.
// 프로젝트에 같은 일을 하는 hook 이 있어도 함께 돌며, 더 좁은 쪽이 이긴다.
//
// 허용: git status · git diff · git ls-files · git grep (git -C <경로> 형태 포함). 명령 여러 개는 && ; 로 잇는 것만.
// 차단: 그 밖의 모든 명령, 파이프·리디렉션·명령 치환, 쓰기·명령 실행이 되는 git 옵션.
// 다른 에이전트·메인 세션의 명령은 보지 않는다.
'use strict';

const AGENTS = new Set(['multi-agent-workflow:verify']);
const ALLOWED_SUB = new Set(['status', 'diff', 'ls-files', 'grep']);
// --output: 파일을 덮어쓴다 / --ext-diff·--textconv: 외부 프로그램 실행 / -O·--open-files-in-pager: 찾은 파일을 프로그램으로 연다
// git 은 긴 옵션의 앞부분만 써도 받는다(--open= → --open-files-in-pager=). 그래서 이 이름들의 앞부분이면 막는다.
const BAD_NAMES = ['output', 'ext-diff', 'textconv', 'open-files-in-pager', 'exec', 'exec-path', 'upload-pack', 'receive-pack'];
const SAFE_EXACT = new Set(['text']);   // 위험한 이름의 앞부분이지만 그 자체로 있는 안전한 옵션(git diff --text)
// git grep 에서 다음 낱말을 값으로 가져가는 옵션(그 값은 옵션으로 해석되지 않으므로 검사에서 건너뛴다)
const GREP_VALUE_SHORT = 'efABCm';
const GREP_VALUE_LONG = new Set(['--max-depth', '--threads', '--max-count', '--context', '--after-context', '--before-context', '--file']);

function badLong(t) {
    const name = t.slice(2).split('=')[0];
    if (!name || SAFE_EXACT.has(name)) return false;
    return BAD_NAMES.some((b) => b.startsWith(name));
}

// 셸처럼 따옴표를 고려해 명령을 [낱말 목록] 의 목록으로 나눈다. && ; 줄바꿈(따옴표 밖)이 명령 경계다.
// 셸이 낱말을 바꿔 놓을 수 있는 것은 모두 막는다: 작은따옴표 밖의 $(확장)·백틱, 줄 이어 쓰기(\+줄바꿈),
// 따옴표 밖의 글롭·중괄호(* ? [ { }), 따옴표 밖의 | < > &(&& 는 경계). 그래야 hook 이 본 낱말 = git 이 받는 낱말이다.
// 막을 것이 있으면 문자열(이유)을, 아니면 명령 목록을 돌려준다.
function parse(command) {
    const segs = []; let words = []; let cur = ''; let has = false; let q = null;
    const endWord = () => { if (cur || has) words.push(cur); cur = ''; has = false; };
    const endSeg = () => { endWord(); if (words.length) segs.push(words); words = []; };
    for (let i = 0; i < command.length; i++) {
        const ch = command[i];
        if (q === "'") { if (ch === "'") q = null; else cur += ch; continue; }
        if (ch === '`' || ch === '$') return '셸 확장($·백틱)은 쓰지 않는다. $ 가 든 패턴은 작은따옴표 안에 쓴다';
        if (ch === '\\' && command[i + 1] === '\n') return '줄 이어 쓰기(\\+줄바꿈)는 쓰지 않는다. 명령을 한 줄로 쓴다';
        if (q === '"') { if (ch === '"') q = null; else if (ch === '\\' && i + 1 < command.length) cur += command[++i]; else cur += ch; continue; }
        if (ch === '"' || ch === "'") { q = ch; has = true; continue; }
        if (ch === '&' && command[i + 1] === '&') { endSeg(); i++; continue; }
        if (ch === ';' || ch === '\n') { endSeg(); continue; }
        if (ch === '|' || ch === '<' || ch === '>' || ch === '&') return '파이프·리디렉션·백그라운드 실행은 쓰지 않는다';
        if ('*?[]{}'.includes(ch)) return '따옴표 밖의 글롭·중괄호(* ? [ ] { })는 쓰지 않는다. 패턴·경로는 따옴표 안에 쓴다';
        if (/\s/.test(ch)) { endWord(); continue; }
        if (ch === '\\' && i + 1 < command.length) { cur += command[++i]; continue; }
        cur += ch;
    }
    if (q) return '따옴표가 닫히지 않았다';
    endSeg();
    return segs;
}

function refusal(command) {
    const segments = parse(command);
    if (typeof segments === 'string') return segments;
    if (segments.length === 0) return '빈 명령';
    for (const tokens of segments) {
        if (tokens[0] !== 'git') return `읽기 전용 git 만 쓴다: ${tokens[0]}`;
        let i = 1;
        while (tokens[i] === '-C' || tokens[i] === '--no-pager') i += tokens[i] === '-C' ? 2 : 1;
        if (i > tokens.length) return 'git -C 뒤에 경로가 없다';
        if ((tokens[i] || '').startsWith('-')) return `git 전역 옵션은 쓰지 않는다(-C·--no-pager 만): ${tokens[i]}`;
        const sub = tokens[i] || '';
        if (!ALLOWED_SUB.has(sub)) return `git ${sub} 는 쓰지 않는다(status·diff·ls-files·grep 만)`;
        const rest = tokens.slice(i + 1);
        for (let k = 0; k < rest.length; k++) {
            const t = rest[k];
            if (t === '--') break;                       // 이 뒤는 경로(옵션으로 해석되지 않는다)
            if (!t.startsWith('-') || t === '-') continue;
            if (t.startsWith('--')) {
                if (badLong(t)) return `쓰기·명령 실행이 되는 옵션: ${t}`;
                if (sub === 'grep' && GREP_VALUE_LONG.has(t)) k++;
                continue;
            }
            if (sub !== 'grep') continue;
            for (let j = 1; j < t.length; j++) {
                if (t[j] === 'O') return `쓰기·명령 실행이 되는 옵션: ${t}`;
                if (GREP_VALUE_SHORT.includes(t[j])) { if (j === t.length - 1) k++; break; }   // 값이 붙어 있거나 다음 낱말이 값
            }
        }
    }
    return null;
}

function main(raw) {
    let data;
    try { data = JSON.parse(raw); } catch { return; }
    if (!data || data.tool_name !== 'Bash' || !AGENTS.has(String(data.agent_type))) return;
    const command = String((data.tool_input || {}).command || '');
    const why = refusal(command);
    if (!why) return;
    process.stdout.write(JSON.stringify({
        hookSpecificOutput: {
            hookEventName: 'PreToolUse',
            permissionDecision: 'deny',
            permissionDecisionReason:
                `검증 에이전트는 셸에서 읽기 전용 git(status·diff·ls-files·grep)만 쓴다 — ${why}. ` +
                '파일 내용은 Read 로 읽는다. 찾을 문자열이 - 로 시작하면 -e 로 주거나 -- 뒤에 쓴다(예: git grep -n -e \'--output\'). 여러 이름은 -e 를 여러 번 쓴다. 빌드·테스트·코드 실행이 필요하면 재현 입력과 기대 결과를 적어 메인에게 넘긴다.',
        },
    }));
}

if (require.main === module) {
    let buf = '';
    process.stdin.on('data', (c) => { buf += c; });
    process.stdin.on('end', () => main(buf));
}

module.exports = { refusal };
