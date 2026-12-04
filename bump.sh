#!/usr/bin/env bash
# 升版本号：同步 VERSION + 两份 manifest，并提醒写 CHANGELOG
# 用法：./bump.sh 1.1.0
set -euo pipefail
cd "$(dirname "$0")"

NEW="${1:-}"
if ! [[ "${NEW}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "用法：./bump.sh <主>.<次>.<修订>   例如 ./bump.sh 1.2.0"
  echo "当前版本：$(cat VERSION 2>/dev/null || echo '(未设置)')"
  exit 1
fi

echo "${NEW}" > VERSION
python3 - "${NEW}" <<'PY'
import json, sys
ver = sys.argv[1]
for path in ('extension/manifest.json', 'extension/manifest.firefox.json'):
    with open(path, encoding='utf-8') as f:
        m = json.load(f)
    m['version'] = ver
    with open(path, 'w', encoding='utf-8') as f:
        json.dump(m, f, ensure_ascii=False, indent=2)
        f.write('\n')
    print(f'  {path} → {ver}')
PY

echo
echo "版本已是 ${NEW}。别忘了："
echo "  1. 在 CHANGELOG.md 顶部加一节（新增 / 变更 / 修复）"
echo "  2. ./build.sh 打包校验"
echo "  3. Firefox 想常驻就 ./sign.sh 重新签名（同版本只能签一次）"
