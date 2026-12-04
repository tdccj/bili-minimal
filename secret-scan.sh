#!/usr/bin/env bash
# 密钥扫描：提交前 / 审计时检查 token、私钥、cookie、凭据
#
# 用法：
#   ./secret-scan.sh            扫描暂存区（git commit 时自动跑这个）
#   ./secret-scan.sh --all      扫描 HEAD 里的全部文件（审计用）
#   ./secret-scan.sh --install  安装 git hook（core.hooksPath=githooks）
#
# 命中时退出码为 1，只打印「文件:行号」与脱敏后的片段，不把密钥原文再打印一遍。
# 确认是误报的行，加注释 secret-scan:allow 即可跳过。
set -uo pipefail
cd "$(dirname "$0")"

MODE="${1:---staged}"

case "$MODE" in
  -h|--help)
    sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'
    exit 0
    ;;
  --install)
    chmod +x secret-scan.sh githooks/pre-commit
    git config core.hooksPath githooks
    echo "已安装：core.hooksPath=$(git config --get core.hooksPath)（git commit 时自动扫描暂存区）"
    exit 0
    ;;
  --staged|--all) ;;
  *)
    echo "用法：$0 [--staged|--all|--install]" >&2
    exit 2
    ;;
esac

if ! git rev-parse --git-dir >/dev/null 2>&1; then
  echo "不在 git 仓库里，跳过" >&2
  exit 0
fi

# 规则：名字;正则;是否容许占位符（1 = 该规则常见 xxx / <placeholder> 形态，跳过）
RULES=(
  'private-key;-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----;0'
  'github-token;gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{60,};0'
  'openai-anthropic-key;sk-(proj-|ant-)?[A-Za-z0-9_-]{32,};0'
  'aws-access-key;AKIA[0-9A-Z]{16};0'
  'google-api-key;AIza[0-9A-Za-z_-]{35};0'
  'slack-token;xox[baprs]-[A-Za-z0-9-]{10,};0'
  'jwt;eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,};0'
  'bili-cookie;(SESSDATA|bili_jct|DedeUserID)=[A-Za-z0-9%_+,.-]{12,};0'
  'amo-credential;AMO_API_(KEY|SECRET)[[:space:]]*=[[:space:]]*["'"'"']?[A-Za-z0-9:+/=_-]{16,};1'
  'credential-assignment;(api[_-]?key|secret|passwd|password|access[_-]?token|auth[_-]?token)["'"'"']?[[:space:]]*[:=][[:space:]]*["'"'"'][^"'"'"']{20,}["'"'"'];1'
)

# 占位符 / 示例：只对标记为 1 的规则生效，避免误伤文档里的示例
# （12345678 是 README / sign.sh 里的示例 AMO key 里那段数字）
PLACEHOLDER='(x{6,}|X{6,}|\.\.\.|placeholder|example|dummy|fake|redact|your[_-]|12345678)'

mask() {
  sed -E 's#[A-Za-z0-9_+/=.-]{20,}#<已隐去>#g'
}

# 扫描并返回命中数；明细全部走 stderr，stdout 只留给调用方取数
scan() {
  local rev="$1"
  local found=0

  for rule in "${RULES[@]}"; do
    local name re allow_placeholder out rc
    IFS=';' read -r name re allow_placeholder <<<"$rule"

    if [ "$rev" = "--cached" ]; then
      out=$(git grep --cached -InE -e "$re" 2>/dev/null)
    else
      out=$(git grep -InE -e "$re" "$rev" -- . 2>/dev/null)
    fi
    rc=$?
    if [ "$rc" -eq 2 ]; then
      echo "扫描出错（规则 $name）" >&2
      return 255
    fi
    [ -z "$out" ] && continue

    out=$(printf '%s\n' "$out" | grep -vE 'secret-scan:allow')
    if [ "$allow_placeholder" = "1" ]; then
      out=$(printf '%s\n' "$out" | grep -viE "$PLACEHOLDER")
    fi
    [ -z "$out" ] && continue

    local n
    n=$(printf '%s\n' "$out" | wc -l | tr -d ' ')
    {
      echo
      echo "✗ 命中规则：$name"
      printf '%s\n' "$out" | head -20 | mask | sed 's/^/    /'
      [ "$n" -gt 20 ] && echo "    … 还有 $((n - 20)) 处"
    } >&2
    found=$((found + n))
  done

  # 文件名兜底：天然该放密钥的文件不该进仓库
  local names bad
  if [ "$rev" = "--cached" ]; then
    names=$(git diff --cached --name-only --diff-filter=ACMR 2>/dev/null)
  else
    names=$(git ls-tree -r --name-only "$rev" 2>/dev/null)
  fi
  if [ -n "$names" ]; then
    bad=$(printf '%s\n' "$names" | grep -Ei '(^|/)\.env($|\.)|\.(pem|key|p12|pfx|keystore|jks)$|(^|/)id_(rsa|ed25519)$|(^|/)\.netrc$|amo\.env$')
    if [ -n "$bad" ]; then
      local m
      m=$(printf '%s\n' "$bad" | wc -l | tr -d ' ')
      {
        echo
        echo "✗ 这些文件不该入库："
        printf '%s\n' "$bad" | sed 's/^/    /'
      } >&2
      found=$((found + m))
    fi
  fi

  printf '%s' "$found"
}

if [ "$MODE" = "--all" ]; then
  if ! git rev-parse --verify -q HEAD >/dev/null; then
    echo "还没有提交，--all 无内容可扫" >&2
    exit 0
  fi
  target="HEAD"
  total=$(git ls-tree -r --name-only HEAD | wc -l | tr -d ' ')
  rev="HEAD"
else
  target="暂存区"
  total=$(git diff --cached --name-only --diff-filter=ACMR | wc -l | tr -d ' ')
  if [ "$total" = "0" ]; then
    echo "暂存区为空，跳过"
    exit 0
  fi
  rev="--cached"
fi

count=$(scan "$rev")
rc=$?

if [ "$rc" -eq 255 ]; then
  echo "扫描过程出错，已按失败处理" >&2
  exit 2
fi

if [ "${count:-0}" -gt 0 ]; then
  echo
  echo "✗ $target 里发现 $count 处疑似密钥，已阻止。" >&2
  echo "  · 误报：在该行加注释 secret-scan:allow" >&2
  echo "  · 真要提交：git commit --no-verify（不推荐）" >&2
  exit 1
fi

echo "✓ $target 未发现密钥（扫描 $total 个文件）"
exit 0
