#!/usr/bin/env bash
# 打包：把 extension/ 打成 Chrome 版和 Firefox 版
# 用法：./build.sh  →  dist/chrome  dist/firefox  dist/*.zip  dist/*.xpi
set -euo pipefail

cd "$(dirname "$0")"
ROOT="$(pwd)"
SRC="${ROOT}/extension"
DIST="${ROOT}/dist"
VER="$(tr -d '[:space:]' < VERSION)"

if ! [[ "${VER}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "VERSION 文件内容不合法：'${VER}'（应形如 1.1.0）" >&2
  exit 1
fi

# 版本一致性校验：VERSION 是唯一来源
node - "${VER}" <<'NODE'
const fs = require('fs');
const want = process.argv[2];
let bad = false;
for (const p of ['extension/manifest.json', 'extension/manifest.firefox.json']) {
  const v = JSON.parse(fs.readFileSync(p, 'utf8')).version;
  if (v !== want) {
    console.error(`版本不一致：${p} 是 ${v}，VERSION 是 ${want}（先跑 ./bump.sh ${want}）`);
    bad = true;
  }
}
if (bad) process.exit(1);
console.log(`版本校验通过：${want}`);
NODE

# 只清理解压目录与旧包，保留 dist/signed（签名产物重建代价高：同一版本 AMO 只能签一次）
rm -rf "${DIST}/chrome" "${DIST}/firefox"
rm -f "${DIST}"/bilibili-minimal-*.zip "${DIST}"/bilibili-minimal-firefox-*.xpi "${DIST}"/安装说明.txt
mkdir -p "${DIST}/chrome" "${DIST}/firefox"

EXCLUDE=(--exclude "manifest.firefox.json")

# Chrome：用 extension/manifest.json
rsync -a "${EXCLUDE[@]}" "${SRC}/" "${DIST}/chrome/"

# Firefox：用 manifest.firefox.json 覆盖 manifest.json
rsync -a "${EXCLUDE[@]}" "${SRC}/" "${DIST}/firefox/"
cp "${SRC}/manifest.firefox.json" "${DIST}/firefox/manifest.json"

# 校验两份 manifest 都是合法 JSON
node -e "JSON.parse(require('fs').readFileSync('${DIST}/chrome/manifest.json','utf8'))" && echo "chrome manifest ok"
node -e "JSON.parse(require('fs').readFileSync('${DIST}/firefox/manifest.json','utf8'))" && echo "firefox manifest ok"

# 打包（文件名带版本）
( cd "${DIST}/chrome" && zip -qr "${DIST}/bilibili-minimal-chrome-${VER}.zip" . -x ".*" )
( cd "${DIST}/firefox" && zip -qr "${DIST}/bilibili-minimal-firefox-${VER}.xpi" . -x ".*" )

echo
echo "产物（v${VER}）："
ls -lh "${DIST}"/bilibili-minimal-* | awk '{print "  " $9, $5}'
echo "解压目录：dist/chrome（Chrome/Edge 加载已解压）· dist/firefox（Firefox 临时加载/签名用）"

cat > "${DIST}/安装说明.txt" <<TXT
【Chrome / Edge】v${VER}
1. 打开 chrome://extensions/（Edge 为 edge://extensions/），开启右上角「开发者模式」
2. 点「加载已解压的扩展程序」，选择当前目录下的 chrome/ 文件夹
3. 打开 https://www.bilibili.com/ 看到极简首页即成功

【Firefox】注意：直接双击 .xpi 会提示「此附加组件无法安装，因为它未通过验证」，
那是 Firefox 的签名策略 —— Release/ESR 版只接受已签名的扩展，改 about:config 也没用。三条路：

  路线 A（最快，重启失效）
    about:debugging#/runtime/this-firefox → 「临时载入附加组件」
    → 选择 firefox/manifest.json（也可以直接选 bilibili-minimal-firefox-${VER}.xpi）

  路线 B（想要常驻，仍是普通 Firefox）
    跑 ./sign.sh 走 AMO 自动签名（需免费 AMO 账号的 API key），
    拿到 dist/signed/bilibili-minimal-firefox-signed.xpi 后双击即可安装，重启不丢

  路线 C（用 Nightly / Developer Edition）
    安装后在 about:config 把 xpinstall.signatures.required 设为 false，再双击 xpi
    （Release/ESR 上这个开关无效）

  另外：Firefox 的 AI 请求不受 host 权限免 CORS 保护，接口需返回 CORS 头；
  在设置页填完接口地址后要点一次「授权该域名」。

【外观】首页右上角「跟随系统 / 浅色 / 深色」按钮循环切换，也可在设置页「外观」里选。

【限制】Firefox 140+（含 140 ESR）；Chrome / Edge 102+。
TXT
echo "已生成 dist/安装说明.txt"