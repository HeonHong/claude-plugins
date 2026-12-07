#!/usr/bin/env node
// guard-verify-shell — 플러그인의 검증 에이전트(team-workflow:verify)가 셸에서 읽기 전용 git 만 쓰게 한다.
//
// 검증은 코드를 고치지 않고, 빌드·테스트·코드 실행도 하지 않는다(agents/verify.md). 지시문만으로는
// 테스트를 돌려 버리는 일이 있었다(2026-12-07 서버 E2E: npm test 실행). 그래서 코드로 막는다.
// 프로젝트에 같은 일을 하는 hook 이 있어도 함께 돌며, 더 좁은 쪽이 이긴다.
//
// 허용: git status · git diff · git ls-files · git grep (git -C <경로> 형태 포함). 명령 여러 개는 && ; 로 잇는 것만.
// 차단: 그 밖의 모든 명령, 파이프·리디렉션·명령 치환, 쓰기·명령 실행이 되는 git 옵션.
// 다른 에이전트·메인 세션의 명령은 보지 않는다.
'use strict';

const AGENTS = new Set(['team-workflow:verify']);
const ALLOWED_SUB = new Set(['status', 'diff', 'ls-files', 'grep']);
// --output: 파일을 덮어쓴다 / --ext-diff·--textconv: 외부 프로그램 실행 / -O·--open-files-in-pager: 찾은 파일을 프로그램으로 연다
const BAD_LONG = /^--(output|ext-diff|textconv|open-files-in-pager|exec|upload-pack|receive-pack)(=|$)/;

// 셸처럼 따옴표를 고려해 명령을 [낱말 목록] 의 목록으로 나눈다. && ; 줄바꿈(따옴표 밖)이 명령 경계다.
// 따옴표 밖의 | < > & 는 막는다(&& 는 경계). 명령 치환은 작은따옴표 밖이면 어디서든 실행되므로 막는다.
// 막을 것이 있으면 문자열(이유)을, 아니면 명령 목록을 돌려준다.
function parse(command) {
    const segs = []; let words = []; let cur = ''; let has = false; let q = null;
    const endWord = () => { if (cur || has) words.push(cur); cur = ''; has = false; };
    const endSeg = () => { endWord(); if (words.length) segs.push(words); words = []; };
    for (let i = 0; i < command.length; i++) {
        const ch = command[i];
        if (q === "'") { if (ch === "'") q = null; else cur += ch; continue; }
        if (ch === '`' || (ch === '$' && command[i + 1] === '(')) return '명령 치환은 쓰지 않는다';
        if (q === '"') { if (ch === '"') q = null; else if (ch === '\\' && i + 1 < command.length) cur += command[++i]; else cur += ch; continue; }
        if (ch === '"' || ch === "'") { q = ch; has = true; continue; }
        if (ch === '&' && command[i + 1] === '&') { endSeg(); i++; continue; }
        if (ch === ';' || ch === '\n') { endSeg(); continue; }
        if (ch === '|' || ch === '<' || ch === '>' || ch === '&') return '파이프·리디렉션·백그라운드 실행은 쓰지 않는다';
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
        if (tokens[i] === '-c' || (tokens[i] || '').startsWith('--')) return `git 전역 옵션은 쓰지 않는다: ${tokens[i]}`;
        const sub = tokens[i] || '';
        if (!ALLOWED_SUB.has(sub)) return `git ${sub} 는 쓰지 않는다(status·diff·ls-files·grep 만)`;
        for (const t of tokens.slice(i + 1)) {
            if (t === '--') break;
            if (BAD_LONG.test(t)) return `쓰기·명령 실행이 되는 옵션: ${t}`;
            if (sub === 'grep' && /^-[^-]*O/.test(t)) return `쓰기·명령 실행이 되는 옵션: ${t}`;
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
                '파일 내용은 Read 로 읽는다. 빌드·테스트·코드 실행이 필요하면 재현 입력과 기대 결과를 적어 메인에게 넘긴다.',
        },
    }));
}

if (require.main === module) {
    let buf = '';
    process.stdin.on('data', (c) => { buf += c; });
    process.stdin.on('end', () => main(buf));
}

module.exports = { refusal };
