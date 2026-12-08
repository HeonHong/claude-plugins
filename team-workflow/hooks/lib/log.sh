#!/bin/bash
# 하네스 공용 로거 (bash hook 용). 사용: source "$(dirname "$0")/lib/log.sh"
#
# 모든 hook 이 같은 스키마로 한 줄씩 append 한다. 한 줄 = 한 사건.
#   {ts, session, hook, event, tool, result, ms, detail}
#
# result 값 (집계를 위해 고정)
#   pass      판단해서 통과시킴 (실제로 일을 함)
#   deny      도구 호출을 막음 (PreToolUse)
#   block     턴 종료를 막음 (Stop)
#   skip-ttl  최근 성공 기록이 있어 재확인을 생략
#   noop      실행됐으나 판단할 대상이 없었음
#   ran       판단하지 않는 hook 이 자기 일을 수행함
#   error     hook 내부 오류
#
# 로깅 실패가 hook 본 기능을 막지 않도록 모든 경로에서 조용히 성공 처리한다.

HARNESS_LOG_DIR="$HOME/.claude-harness"
HARNESS_LOG="$HARNESS_LOG_DIR/events.jsonl"
HARNESS_LOG_MAX=20971520   # 20MB 넘으면 파일을 잘라 보관

hlog() {
    # hlog <hook> <event> <tool> <result> [ms] [detail_json]
    mkdir -p "$HARNESS_LOG_DIR" 2>/dev/null || return 0
    command -v jq >/dev/null 2>&1 || return 0

    if [ -f "$HARNESS_LOG" ]; then
        sz=$(stat -c%s "$HARNESS_LOG" 2>/dev/null || echo 0)
        if [ "$sz" -gt "$HARNESS_LOG_MAX" ] 2>/dev/null; then
            mv "$HARNESS_LOG" "$HARNESS_LOG_DIR/events-$(date +%Y%m%d%H%M%S).jsonl" 2>/dev/null || true
        fi
    fi

    jq -nc \
        --arg ts "$(date -Is)" \
        --arg session "${HARNESS_SESSION:-unknown}" \
        --arg hook "$1" \
        --arg event "$2" \
        --arg tool "$3" \
        --arg result "$4" \
        --argjson ms "${5:-0}" \
        --argjson detail "${6:-null}" \
        '{ts:$ts,session:$session,hook:$hook,event:$event,tool:$tool,result:$result,ms:$ms,detail:$detail}' \
        >> "$HARNESS_LOG" 2>/dev/null || true

    return 0
}

# 현재 시각(ms). 경과시간 측정용.
hnow() { date +%s%3N 2>/dev/null || echo 0; }
