#!/bin/bash
# 把项目 skills/ 部署到 OpenClaw 工作区（技能监视器不跟随符号链接，需真实拷贝）
set -euo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)/skills"
DST="$HOME/.openclaw/workspace/skills"
mkdir -p "$DST"
for d in "$SRC"/*/; do
  name="$(basename "$d")"
  rm -rf "$DST/$name"
  cp -R "$d" "$DST/$name"
  echo "✓ 部署技能: $name"
done
echo "完成。验证: openclaw skills list --agent office-agent"
