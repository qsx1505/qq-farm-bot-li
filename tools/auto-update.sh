#!/bin/bash
# 上游自动同步：fetch → merge → 编译 → 部署 → 推送自家 fork
# 任何一步失败：回滚并记录状态（runtime/auto-update-status.json），绝不带病部署。
export PATH=/usr/local/bin:/usr/local/node20/bin:$PATH
REPO=/www/wwwroot/qq-farm-bot-li-main
LOG="$REPO/runtime/auto-update.log"
STATUS="$REPO/runtime/auto-update-status.json"
FORK_REMOTE="origin"   # 已配置为 git@github.com:qsx1505/qq-farm-bot-li.git

# 单实例锁
exec 9>/tmp/auto-update.lock
flock -n 9 || exit 0

cd "$REPO" || exit 1

log() { echo "[$(date '+%F %T')] $*" >> "$LOG"; }
set_status() {
  python3 - "$1" "$2" <<'PY'
import json, os, sys, time
p = "/www/wwwroot/qq-farm-bot-li-main/runtime/auto-update-status.json"
try:
    d = json.load(open(p)) if os.path.exists(p) else {}
except Exception:
    d = {}
d.update({"status": sys.argv[1], "message": sys.argv[2], "at": time.strftime("%F %T")})
json.dump(d, open(p, "w"), ensure_ascii=False, indent=2)
PY
}
rollback_merge() { git merge --abort 2>/dev/null || git reset --hard ORIG_HEAD 2>/dev/null; }

# 日志超 1MB 截断
if [ -f "$LOG" ] && [ "$(stat -c%s "$LOG")" -gt 1048576 ]; then
  tail -300 "$LOG" > "$LOG.tmp" && mv "$LOG.tmp" "$LOG"
fi

log "===== 检查上游 ====="

# 0) 自愈：清掉会卡死 merge 的陈旧状态（历史上 rebase 中断 / merge 回滚残留）
# (a) .git/rebase-apply / rebase-merge：人工 rebase 中断留下的，会让 git merge 连冲突态都进不去
for d in .git/rebase-apply .git/rebase-merge; do
  if [ -d "$d" ] && ! pgrep -f "git.*rebase" >/dev/null 2>&1; then
    mv "$d" "/tmp/stale-$(basename "$d")-$(date +%m%d-%H%M%S)" 2>/dev/null && log "清理陈旧 rebase 状态：$d"
  fi
done
# (b) 与上游内容逐字节相同的 untracked 文件：上次 merge 被 abort 后的残留，
#     会让下次 merge 直接报「untracked working tree files would be overwritten」
CLEANED=0
while IFS= read -r f; do
  [ -z "$f" ] && continue
  if git cat-file -e "upstream/main:$f" 2>/dev/null && git show "upstream/main:$f" 2>/dev/null | cmp -s - "$f"; then
    rm -f -- "$f" && CLEANED=$((CLEANED+1))
  fi
done <<EOF
$(git ls-files -o --exclude-standard 2>/dev/null)
EOF
[ "$CLEANED" -gt 0 ] && log "清理 merge 残留 untracked $CLEANED 个（内容与上游一致）"
find . -type d -empty -not -path "./.git/*" -delete 2>/dev/null

# 1) fetch
# 加 + 强制更新：上游若 force-push 重写历史，普通 fetch 会 non-fast-forward 永久失败
if ! timeout 180 git fetch upstream +refs/heads/main:refs/remotes/upstream/main >>"$LOG" 2>&1; then
  log "fetch 失败"
  set_status "fetch_fail" "拉取上游失败（gh-proxy 网络问题），下次自动重试"
  exit 1
fi

AHEAD=$(git rev-list --count HEAD..upstream/main 2>/dev/null)
if [ "$AHEAD" -eq 0 ]; then
  log "上游无新提交"
  # 兜底：上游无更新时，本地若有未推送的提交（如手工修复），也同步到自家仓库，
  # 保证「自家仓库永远跟上本地」，不依赖下一次上游更新才顺带推送。
  timeout 120 git fetch origin >>"$LOG" 2>&1
  LOCAL_AHEAD=$(git rev-list --count origin/main..HEAD 2>/dev/null)
  if [ "${LOCAL_AHEAD:-0}" -gt 0 ]; then
    if timeout 600 git push origin main >>"$LOG" 2>&1; then
      log "兜底推送成功：$LOCAL_AHEAD 个本地提交已同步自家仓库"
      set_status "ok" "上游无新提交；$LOCAL_AHEAD 个本地提交已推送自家"
    else
      log "兜底推送失败（下次自动重试）"
      set_status "ok" "上游无新提交；本地推送失败，下次重试"
    fi
    exit 0
  fi
  set_status "ok" "上游无新提交（当前 $(git rev-parse --short upstream/main)），本地与自家仓库一致"
  exit 0
fi
log "上游新提交 $AHEAD 个：$(git log --oneline HEAD..upstream/main | tr '\n' ' ' | cut -c1-200)"

# 2) merge（任何冲突 → abort + 报告，等人工）
if ! timeout 120 git -c user.name="auto-update" -c user.email="auto@local" merge upstream/main --no-edit >>"$LOG" 2>&1; then
  # merge 连冲突态都没进入（如被 untracked 拦住）→ 直接给出真实原因
  if [ ! -f .git/MERGE_HEAD ] && [ "$(git ls-files -u | wc -l)" -eq 0 ]; then
    MERGE_ERR=$(tail -30 "$LOG" | grep -m1 -E "error:|fatal:" | cut -c1-160)
    rollback_merge
    log "merge 未能开始：${MERGE_ERR:-未知原因}"
    set_status "conflict" "merge 未能开始，已回滚：${MERGE_ERR:-未知原因}"
    exit 1
  fi
  # 冲突分两类：dist 构建产物自动解决；源码冲突才回滚等人工。
  # rename/rename、rename/delete 会同时产生多个 unmerged 路径，
  # 必须用 git ls-files -u 取完整冲突集并多轮处理直到清零。
  for round in 1 2 3; do
    UNMERGED=$(git ls-files -u | awk '{print $4}' | sort -u)
    [ -z "$UNMERGED" ] && break
    for f in $UNMERGED; do
      case "$f" in
        web/dist/*|core/dist/*)
          if git cat-file -e "upstream/main:$f" 2>/dev/null; then
            if git show "upstream/main:$f" > "$f" 2>/dev/null; then
              git add -- "$f" 2>/dev/null
            else
              rm -f "$f"
              git update-index --force-remove -- "$f" 2>/dev/null
            fi
          else
            rm -f "$f"
            git update-index --force-remove -- "$f" 2>/dev/null || git rm -f --cached --quiet -- "$f" 2>/dev/null
          fi
          ;;
      esac
    done
    log "  dist 冲突处理第 $round 轮，剩余 $(git ls-files -u | wc -l)"
  done
  SRC_LEFT=$(git ls-files -u | awk '{print $4}' | sort -u | grep -vcE "^(web|core)/dist/" || true)
  SRC_LEFT=${SRC_LEFT:-0}
  if [ "$SRC_LEFT" -gt 0 ]; then
    SRC_LIST=$(git ls-files -u | awk '{print $4}' | sort -u | grep -vE "^(web|core)/dist/" | head -5 | tr "\n" " ")
    rollback_merge
    log "merge 源码冲突 $SRC_LEFT 个（$SRC_LIST），已回滚，等人工处理"
    set_status "conflict" "上游改动与本地定制冲突（源码 $SRC_LEFT：$SRC_LIST），已回滚待人工合并"
    exit 1
  fi
  if [ "$(git ls-files -u | wc -l)" -gt 0 ]; then
    rollback_merge
    log "dist 冲突未能全部解决，已回滚"
    set_status "conflict" "dist 冲突处理失败（rename 类），已回滚待人工"
    exit 1
  fi
  if ! git -c user.name="auto-update" -c user.email="auto@local" commit --no-edit >>"$LOG" 2>&1; then
    rollback_merge
    log "merge commit 失败，已回滚"
    set_status "conflict" "merge 提交阶段失败，已回滚待人工检查"
    exit 1
  fi
  log "merge 完成（dist 冲突已自动解决）"
else
  log "merge 完成（无冲突）"
fi

# 3) core 编译
TSC_OUT=$(cd "$REPO/core" && npx tsc -p tsconfig.json --incremental false 2>&1)
TSC_RC=$?
if [ $TSC_RC -ne 0 ]; then
  rollback_merge
  log "core 编译失败(rc=$TSC_RC)，已回滚"
  set_status "build_fail" "core TypeScript 编译失败，已回滚：$(echo "$TSC_OUT" | grep -m1 -E 'error TS' | cut -c1-160)"
  exit 1
fi
log "core 编译通过"

# 4) web 构建
if ! (cd "$REPO/web" && NODE_OPTIONS=--max-old-space-size=1536 pnpm run build) >>"$LOG" 2>&1; then
  rollback_merge
  log "web 构建失败，已回滚"
  set_status "build_fail" "web 构建失败，已回滚（详见 auto-update.log）"
  exit 1
fi
log "web 构建通过"

# 5) 提交构建产物
git add -A >/dev/null 2>&1
if ! git diff --cached --quiet 2>/dev/null; then
  git -c user.name="auto-update" -c user.email="auto@local" commit -q -m "chore: 自动同步上游 $(git rev-parse --short upstream/main) 后重新构建" >>"$LOG" 2>&1
fi

# 6) 部署：web release 切指针
TS=$(date +%Y%m%d%H%M%S)
H=$(git rev-parse --short HEAD)
NEWID="web-${TS}-local-${H}"
NEWROOT="$REPO/releases/web/$NEWID"
mkdir -p "$NEWROOT"
cp -a web/dist/. "$NEWROOT/" >/dev/null 2>&1
chown -R www:www "$NEWROOT" 2>/dev/null
python3 - <<PY
import json, os, time
p = "$REPO/runtime/active-web.json"
old = json.load(open(p)) if os.path.exists(p) else {}
prev = old.get("webRoot")
fb = [r for r in (old.get("fallbackRoots") or []) if r != "$NEWROOT"]
if prev and prev != "$NEWROOT":
    fb = [prev] + fb
data = {"releaseId": "$NEWID", "webRoot": "$NEWROOT", "fallbackRoots": fb[:5], "updatedAt": int(time.time()*1000)}
json.dump(data, open(p, "w"), ensure_ascii=False, indent=2)
PY
log "web release: $NEWID"

# 7) rsync 后端 + 软重启（先备份 dist 以便失败恢复）
R="$REPO/releases/backend/backend-20261207193112-0cc4a49-307a"
rm -rf "$R/dist.bak-auto" 2>/dev/null
cp -a "$R/dist" "$R/dist.bak-auto" 2>/dev/null
rsync -a --delete core/dist/ "$R/dist/" >>"$LOG" 2>&1
rsync -a core/src/ "$R/src/" >>"$LOG" 2>&1
chown -R www:www "$R" 2>/dev/null

cd "$REPO" && node tools/service-control.mjs stop backend >>"$LOG" 2>&1
sleep 3
if ! (cd "$REPO" && node tools/service-control.mjs start) >>"$LOG" 2>&1; then
  # 启动失败：恢复 dist 重试一次
  log "backend 启动失败，恢复 dist 重试"
  rm -rf "$R/dist" && mv "$R/dist.bak-auto" "$R/dist"
  chown -R www:www "$R" 2>/dev/null
  (cd "$REPO" && node tools/service-control.mjs start) >>"$LOG" 2>&1
  set_status "deploy_fail" "backend 启动失败，已恢复旧 dist 并重启回滚"
  exit 1
fi

READY=0
for i in $(seq 1 45); do
  code=$(curl -s -o /dev/null -w "%{http_code}" --max-time 3 http://127.0.0.1:3007/api/capture-login/cert 2>/dev/null)
  [ "$code" = "200" ] && { READY=1; break; }
  sleep 1
done
if [ "$READY" != "1" ]; then
  set_status "deploy_fail" "backend 就绪探测超时，需人工检查"
  exit 1
fi
rm -rf "$R/dist.bak-auto" 2>/dev/null
log "backend 已重启就绪"

# 8) 推送自家 fork（失败不影响部署，仅记录）
PUSH_MSG="push 未执行"
if timeout 600 git push "$FORK_REMOTE" main >>"$LOG" 2>&1; then
  PUSH_MSG="已推送 fork"
  log "push fork 成功"
else
  PUSH_MSG="push fork 失败（部署已完成，下次自动更新时补推）"
  log "push fork 失败"
fi

# 9) 最终状态
USERS_OK=$(curl -s --max-time 8 http://127.0.0.1:3007/api/capture-login/cert -o /dev/null -w "%{http_code}" 2>/dev/null)
set_status "ok" "已同步上游 $(git rev-parse --short upstream/main) 并部署（$NEWID），$PUSH_MSG"
chown -R www:www "$NEWROOT" "$R/dist" "$R/src" "$REPO/web/dist" "$REPO/core/dist" 2>/dev/null
log "===== 完成：$NEWID | $PUSH_MSG ====="
exit 0
