#!/bin/sh
# Linux에서 Windows 실행 파일에 코드 서명 (osslsigncode 필요)
# 사용: scripts/sign-linux.sh <서명할 exe> [PFX 경로]
# PFX(비밀키)는 저장소에 넣지 않습니다. 기본 위치: signing/IndieTerm-codesign.pfx
set -e
EXE="$1"
PFX="${2:-${INDIETERM_PFX:-signing/IndieTerm-codesign.pfx}}"
[ -f "$EXE" ] || { echo "no exe: $EXE"; exit 1; }
[ -f "$PFX" ] || { echo "no pfx: $PFX (서명 건너뜀)"; exit 2; }
TS="${INDIETERM_TS:-http://timestamp.digicert.com}"
OUT="$EXE.signed"
if ! osslsigncode sign -pkcs12 "$PFX" -pass "${INDIETERM_PFX_PASS:-}" -n IndieTerm -h sha256 -t "$TS" -in "$EXE" -out "$OUT" 2>/dev/null; then
  echo "timestamp server not reachable, signing without timestamp"
  osslsigncode sign -pkcs12 "$PFX" -pass "${INDIETERM_PFX_PASS:-}" -n IndieTerm -h sha256 -in "$EXE" -out "$OUT"
fi
mv "$OUT" "$EXE"
echo "signed: $EXE"
