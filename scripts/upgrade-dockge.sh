#!/usr/bin/env bash
set -euo pipefail

# 适用于 Ubuntu / Dockge 部署的 cipc-labequip 栈（默认 /opt/stacks/cipc-labequip）
# 从公开 GitHub 仓库下载指定稳定标签，自动备份 SQLite、原子替换 ./runtime、重启容器并做健康检查。
# 绝不修改 .env、compose.yaml、nginx.conf.template 或 /var/lib/cipc-labequip-dockge/data 中的业务数据库。

VERSION="${1:-v1.5.0}"
[[ "$VERSION" =~ ^v?(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || {
  echo "用法：sudo bash scripts/upgrade-dockge.sh v1.5.0" >&2
  exit 2
}
TAG="${VERSION#v}"
TAG="v${TAG}"
EXPECTED_VERSION="${TAG#v}"

REPO="${UPDATE_REPOSITORY:-fluterain/CIPC-LabEquip-Hub-Public}"
[[ "$REPO" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]] || {
  echo "UPDATE_REPOSITORY 格式无效：$REPO" >&2
  exit 2
}

STACK_DIR="${DOCKGE_STACK_DIR:-/opt/stacks/cipc-labequip}"
API_HEALTH_URL="${DOCKGE_API_HEALTH_URL:-http://127.0.0.1:4000/api/health}"
WEB_HEALTH_URL="${DOCKGE_WEB_HEALTH_URL:-http://127.0.0.1:5255/healthz}"

if [[ ! -f "${STACK_DIR}/compose.yaml" ]]; then
  echo "未找到 ${STACK_DIR}/compose.yaml，请用 DOCKGE_STACK_DIR 指定实际 Dockge 栈目录。" >&2
  exit 1
fi
if [[ ! -d "${STACK_DIR}/runtime" ]]; then
  echo "未找到 ${STACK_DIR}/runtime，请确认该目录是按 Dockge 部署包安装的栈。" >&2
  exit 1
fi

WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/cipc-dockge-upgrade-XXXXXX")"
cleanup() { rm -rf "$WORK_DIR"; }
trap cleanup EXIT

TARBALL="${WORK_DIR}/release.tar.gz"
DOWNLOAD_URL="https://github.com/${REPO}/archive/refs/tags/${TAG}.tar.gz"
echo "[1/6] 正在从 GitHub 下载 ${REPO} ${TAG}..."
curl -fL --retry 3 --connect-timeout 15 "$DOWNLOAD_URL" -o "$TARBALL"

tar -xzf "$TARBALL" -C "$WORK_DIR"
SRC_DIR="$(find "$WORK_DIR" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
if [[ -z "$SRC_DIR" || ! -f "${SRC_DIR}/package.json" ]]; then
  echo "下载的压缩包缺少 package.json，升级中止。" >&2
  exit 1
fi

ACTUAL_VERSION="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["version"])' "${SRC_DIR}/package.json")"
if [[ "$ACTUAL_VERSION" != "$EXPECTED_VERSION" ]]; then
  echo "版本校验失败：压缩包版本为 ${ACTUAL_VERSION}，期望 ${EXPECTED_VERSION}。" >&2
  exit 1
fi
echo "[2/6] 版本校验通过：v${ACTUAL_VERSION}"

# 组装干净的 runtime 目录（与 package-dockge.py 保持一致）
STAGE_RUNTIME="${STACK_DIR}/.runtime-next-${EXPECTED_VERSION}-$$"
rm -rf "$STAGE_RUNTIME"
mkdir -p "${STAGE_RUNTIME}/apps/api/lib" "${STAGE_RUNTIME}/apps/web" "${STAGE_RUNTIME}/scripts"
cp "${SRC_DIR}/package.json" "${STAGE_RUNTIME}/package.json"
cp "${SRC_DIR}/apps/api/server.mjs" "${STAGE_RUNTIME}/apps/api/server.mjs"
cp "${SRC_DIR}"/apps/api/lib/*.mjs "${STAGE_RUNTIME}/apps/api/lib/"
for web_file in index.html app.js styles.css favicon.svg tutorial.html tutorial.js tutorial-api.js; do
  cp "${SRC_DIR}/apps/web/${web_file}" "${STAGE_RUNTIME}/apps/web/${web_file}"
done
for script_name in bootstrap-admin backup-db restore-drill operations-check import-attendance-roster; do
  if [[ -f "${SRC_DIR}/scripts/${script_name}.mjs" ]]; then
    cp "${SRC_DIR}/scripts/${script_name}.mjs" "${STAGE_RUNTIME}/scripts/${script_name}.mjs"
  fi
done
chmod -R a+rX "$STAGE_RUNTIME"

echo "[3/6] 正在备份现有运行数据库..."
cd "$STACK_DIR"
if docker compose ps --status running --services | grep -qx "api"; then
  docker compose exec -T api sh -ec 'umask 077; exec node scripts/backup-db.mjs'
else
  echo "警告：api 容器当前未运行，请确认您已手工备份 /var/lib/cipc-labequip-dockge/data/production.sqlite。" >&2
fi

PREV_RUNTIME="${STACK_DIR}/runtime.prev-$(date -u +%Y%m%dT%H%M%SZ)"
echo "[4/6] 正在切换 runtime 目录（保留旧版回滚点：${PREV_RUNTIME}）..."
docker compose stop web api
mv "${STACK_DIR}/runtime" "$PREV_RUNTIME"
mv "$STAGE_RUNTIME" "${STACK_DIR}/runtime"

rollback() {
  echo "[回滚] 健康检查未通过，正在切回旧版本 ${PREV_RUNTIME}..." >&2
  docker compose stop web api >/dev/null 2>&1 || true
  if [[ -d "$PREV_RUNTIME" ]]; then
    rm -rf "${STACK_DIR}/runtime.failed-${EXPECTED_VERSION}-$$"
    [[ -d "${STACK_DIR}/runtime" ]] && mv "${STACK_DIR}/runtime" "${STACK_DIR}/runtime.failed-${EXPECTED_VERSION}-$$"
    mv "$PREV_RUNTIME" "${STACK_DIR}/runtime"
  fi
  docker compose up -d --force-recreate api web >/dev/null 2>&1 || true
}

echo "[5/6] 正在重建并启动 api / web 容器..."
if ! docker compose up -d --force-recreate api web; then
  rollback
  exit 1
fi

echo "[6/6] 正在执行健康检查（API & Web）..."
healthy=0
for _ in $(seq 1 25); do
  if curl -fsS "$API_HEALTH_URL" | grep -q '"status":"ok"' && curl -fsS "$WEB_HEALTH_URL" >/dev/null 2>&1; then
    healthy=1
    break
  fi
  sleep 1
done

if [[ "$healthy" -ne 1 ]]; then
  rollback
  echo "升级失败：健康检查超时，已自动回滚到升级前代码。请检查 docker compose logs api。" >&2
  exit 1
fi

echo "✅ 升级完成！当前运行版本：v${EXPECTED_VERSION}"
echo "   - 数据库备份目录：/var/lib/cipc-labequip-dockge/backups"
echo "   - 代码回滚目录：${PREV_RUNTIME}"
echo "   - 验证命令：curl -fsS ${API_HEALTH_URL}"
