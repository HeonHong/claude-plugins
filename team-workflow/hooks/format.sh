#!/bin/bash
# PostToolUse hook: 방금 수정된 파일 하나를 IntelliJ 포매터로 정리한다. (선택 기능)
# stdin 으로 들어오는 JSON 에서 tool_input.file_path 를 읽어 대상 파일을 정한다.
#
# 이 hook 은 **opt-in** 이다. 아래 두 가지가 모두 갖춰졌을 때만 실제로 포매팅한다.
#   1) 환경변수 `$intelli` 가 IntelliJ IDEA 의 bin 디렉터리(format.bat 이 있는 곳)를 가리킨다
#   2) 포매팅 스타일 파일이 존재한다 (기본값 아래 FORMAT_STYLE, 환경변수로 덮어쓸 수 있음)
# 둘 중 하나라도 없으면 조용히 통과한다. (설정이 없는 환경에서 에러를 내지 않기 위함)
#
# 주의: IntelliJ format.bat 은 같은 system 디렉터리를 쓰는 IDE 가 실행 중이면 락 충돌로 실패한다.
#       그래서 포매터 전용 config/system 디렉토리를 따로 줘서(IDEA_PROPERTIES) 열려 있는 IDE 와 분리한다.

. "$(dirname "$0")/lib/log.sh"

input=$(cat)
HARNESS_SESSION=$(printf "%s" "$input" | jq -r ".session_id // \"unknown\"" 2>/dev/null)
tool=$(printf "%s" "$input" | jq -r ".tool_name // \"\"" 2>/dev/null)
path=$(printf "%s" "$input" | jq -r ".tool_input.file_path // empty" 2>/dev/null)
started=$(hnow)
[ -z "$path" ] && { hlog format PostToolUse "$tool" noop; exit 0; }

# 포매팅 스타일 파일 (환경변수 FORMAT_STYLE 로 덮어쓸 수 있음)
FORMAT_STYLE="${FORMAT_STYLE:-C:/Users/ghdgj/IdeaProjects/formatting.xml}"

# 포매터가 구성돼 있지 않으면(경로·스타일 파일 없음) 조용히 통과 — 설정 없는 환경 보호
if [ -z "${intelli:-}" ] || [ ! -f "$intelli/format.bat" ] || [ ! -f "$FORMAT_STYLE" ]; then
  hlog format PostToolUse "$tool" noop 0 "$(jq -nc '{reason:"포매터 미구성(opt-in)"}' 2>/dev/null)"
  exit 0
fi

# Next.js(TS/React) + Spring Boot(Java) 에서 흔히 포매팅하는 파일 유형만 대상으로 한다.
# 하네스 문서(*.md)는 손으로 관리하므로 대상에서 제외한다.
case "$path" in
  *.js|*.jsx|*.ts|*.tsx|*.mjs|*.cjs) ;;
  *.css|*.scss|*.sass|*.less|*.html|*.htm) ;;
  *.java|*.kt|*.kts|*.groovy|*.gradle) ;;
  *.sql) ;;
  *.json|*.json5|*.yaml|*.yml|*.xml|*.properties) ;;
  *) hlog format PostToolUse "$tool" noop 0 "$(jq -nc --arg f "$path" '{file:$f,reason:"대상 확장자 아님"}' 2>/dev/null)"; exit 0 ;;
esac

# 포매터 전용 디렉토리 (실행 중인 IDE 와 분리하기 위함). 최초 1회만 생성.
FMTDIR="$HOME/.claude-format-idea"
PROPS="$FMTDIR/idea.properties"
if [ ! -f "$PROPS" ]; then
  mkdir -p "$FMTDIR/config/plugins" "$FMTDIR/system/log"
  cat > "$PROPS" <<EOF
idea.config.path=$FMTDIR/config
idea.system.path=$FMTDIR/system
idea.plugins.path=$FMTDIR/config/plugins
idea.log.path=$FMTDIR/system/log
EOF
fi

# IntelliJ format.bat 으로 단일 파일 포매팅. 실패해도 편집을 막지 않도록 무시.
IDEA_PROPERTIES=$(cygpath -w "$PROPS" 2>/dev/null || printf '%s' "$PROPS") \
  "$intelli/format.bat" -s "$FORMAT_STYLE" "$path" >/dev/null 2>&1 || true

hlog format PostToolUse "$tool" ran $(( $(hnow) - started )) "$(jq -nc --arg f "$path" '{file:$f}' 2>/dev/null)"

exit 0
