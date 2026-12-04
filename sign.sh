#!/usr/bin/env bash
# Firefox 自签名（AMO「未列出 / unlisted」通道）
# 用途：拿到一个「双击就能装」的 .xpi —— Release 版 Firefox 拒绝安装未签名扩展，
#       走 AMO 自动签名后就不再需要开发者模式或关闭签名校验。
#
# 前置：登录 https://addons.mozilla.org/developers/addon/api/key/ 生成 JWT 凭据，然后：
#   export AMO_API_KEY='user:12345678:123'
#   export AMO_API_SECRET='xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
#   ./sign.sh
set -euo pipefail
cd "$(dirname "$0")"

# 没在当前进程环境里时，回退读取 ~/.amo.env（用户在其它终端 export 过也能用）
if [ -z "${AMO_API_KEY:-}" ] || [ -z "${AMO_API_SECRET:-}" ]; then
  if [ -f "${HOME}/.amo.env" ]; then
    set -a
    # shellcheck disable=SC1090
    . "${HOME}/.amo.env"
    set +a
  fi
fi

if [ -z "${AMO_API_KEY:-}" ] || [ -z "${AMO_API_SECRET:-}" ]; then
  cat <<'EOF'
缺少 AMO API 凭据（免费，两分钟）：

  1. 打开 https://addons.mozilla.org/developers/addon/api/key/ 并登录
  2. 点「生成新凭据」，记下 JWT issuer（AMO_API_KEY）和 JWT secret（AMO_API_SECRET）
  3. 在本终端执行：
       export AMO_API_KEY='user:xxxxxxx:xxx'
       export AMO_API_SECRET='xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx'
  4. 重新运行 ./sign.sh

不想注册 AMO 也有别的办法，见 README「一、安装」里的三条路线。
EOF
  exit 1
fi

./build.sh

mkdir -p dist/signed
VER=$(python3 -c "import json;print(json.load(open('dist/firefox/manifest.json'))['version'])" 2>/dev/null || echo '?')

echo
echo "提交 AMO 自动签名（unlisted，不会公开上架）…"
SIGN_LOG=$(mktemp)
set +e
npx --yes web-ext@latest sign \
  --channel=unlisted \
  --api-key "${AMO_API_KEY}" \
  --api-secret "${AMO_API_SECRET}" \
  --source-dir dist/firefox \
  --artifacts-dir dist/signed \
  --no-input 2>&1 | tee "${SIGN_LOG}"
STATUS=${PIPESTATUS[0]}
set -e

if [ "${STATUS}" -ne 0 ]; then
  echo
  if grep -qi 'already exists' "${SIGN_LOG}"; then
    cat <<EOF
v${VER} 这个版本号在 AMO 已被占用。区分两种情况：

  一、上次提交其实成功了，只是本地没拿到产物（网络中断 / 进程被杀）
     → node fetch-signed.js          # 按 VERSION 从 AMO 取回签名包并校 sha256

  二、那次提交成功之后你又改了代码
     → ./bump.sh <新版本> && ./sign.sh
     （同样的版本号只能签一次；fetch-signed.js 拿到的是当初提交的那份代码，不含后续改动）
EOF
  else
    echo "签名失败，完整日志：${SIGN_LOG}"
  fi
  exit "${STATUS}"
fi
rm -f "${SIGN_LOG}"

# 把随机前缀的产物复制成好记的名字（带版本号）
SIGNED=$(ls -t dist/signed/*.xpi 2>/dev/null | head -1)
if [ -n "${SIGNED}" ]; then
  cp "${SIGNED}" "dist/signed/bilibili-minimal-firefox-signed-${VER}.xpi"
fi

echo
echo "签名产物："
ls -lh dist/signed | sed 's/^/  /'
echo
echo "  双击安装：dist/signed/bilibili-minimal-firefox-signed-${VER}.xpi（版本 ${VER}，AMO unlisted 私有签名）"
echo "  再签新版本前先改 extension/manifest.json 与 manifest.firefox.json 里的 version，"
echo "  否则 AMO 会报 'Version ${VER} already exists'。"

# 清理历史签名包：每个大版本留最后一个 + 最近两次（规则见 prune-dist.sh）
echo
./prune-dist.sh || true