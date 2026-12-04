#!/usr/bin/env bash
# 清理 dist/signed：只保留「每个大版本（主.次）的最后一个构建」+「最近两次构建」
# 同时清掉 web-ext 生成的随机前缀副本（交付物是好记名字的那份）
# 用法：./prune-dist.sh [--dry]
set -euo pipefail
cd "$(dirname "$0")"

python3 - "$@" <<'PY'
import os, re, sys

SIGNED = 'dist/signed'
NAME = re.compile(r'^bilibili-minimal-firefox-signed-(\d+)\.(\d+)\.(\d+)\.xpi$')
RAND = re.compile(r'^[0-9a-f]+-\d+\.\d+\.\d+\.xpi$')
dry = '--dry' in sys.argv

if not os.path.isdir(SIGNED):
    print('没有 dist/signed，跳过')
    sys.exit(0)

files = sorted(os.listdir(SIGNED))
vers = sorted((tuple(int(x) for x in NAME.match(f).groups()), f) for f in files if NAME.match(f))

if not vers:
    print('dist/signed 里没有签名包，跳过')
    sys.exit(0)

# 每个大版本（主.次）的最后一个 patch
best = {}
for v, f in vers:
    best[(v[0], v[1])] = v
keep = set(best.values())
# 再加最近两次构建
keep |= {v for v, _ in vers[-2:]}

removed = []
for v, f in vers:
    if v in keep:
        continue
    removed.append(f)
    if not dry:
        os.remove(os.path.join(SIGNED, f))

for f in files:
    if not RAND.match(f):
        continue
    removed.append(f)
    if not dry:
        p = os.path.join(SIGNED, f)
        if os.path.exists(p):
            os.remove(p)

kept = sorted(f for v, f in vers if v in keep)
print(('将保留：' if dry else '保留：') + ', '.join(kept))
print(('将删除：' if dry else '删除：') + f'{len(removed)} 个')
if removed and dry:
    for f in removed:
        print('  -', f)
PY
