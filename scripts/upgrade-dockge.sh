#!/usr/bin/env bash
set -euo pipefail

# 适用于 Ubuntu 22.04 / Dockge 部署的 cipc-labequip 栈（默认 /opt/stacks/cipc-labequip）
# 从公开 GitHub 仓库下载指定稳定标签，执行并发锁保护、SQLite 一致性备份与独立校验、
# 阶段化目录切换、API/Web 与运行版本核验，以及带真实验证的故障回滚。
# 绝不修改 .env、compose.yaml、nginx.conf.template，也绝不自动覆盖业务数据库。

usage() {
  cat <<'EOF'
用法：
  sudo bash scripts/upgrade-dockge.sh <版本号，例如 v1.6.1> [选项]

选项：
  --allow-stopped-api   仅当确认 api 容器本就处于停止状态且需离线备份升级时显式指定
  -h, --help            显示此帮助信息

常用环境变量：
  DOCKGE_STACK_DIR             Dockge 栈目录（默认 /opt/stacks/cipc-labequip）
  UPDATE_REPOSITORY            GitHub 仓库（默认 fluterain/CIPC-LabEquip-Hub-Public）
  DOCKGE_API_HEALTH_URL        API 健康地址（默认 http://127.0.0.1:4000/api/health）
  DOCKGE_WEB_HEALTH_URL        Web 健康地址（默认 http://127.0.0.1:5255/healthz）
  DOCKGE_WEB_INDEX_URL         Web 首页地址（默认由 WEB_HEALTH_URL 推导）
  DOCKGE_BACKUP_HOST_DIR       宿主机备份目录提示路径（默认 /var/lib/cipc-labequip-dockge/backups）
  DOCKGE_DATA_HOST_FILE        宿主机数据库提示路径（默认 /var/lib/cipc-labequip-dockge/data/production.sqlite）
  DOCKGE_HEALTH_TIMEOUT        单次启动健康检查总时限秒数（默认 45）
  DOCKGE_CURL_CONNECT_TIMEOUT  健康检查连接超时秒数（默认 3）
  DOCKGE_CURL_MAX_TIME         健康检查单次请求超时秒数（默认 5）
  DOCKGE_RELEASE_TARBALL       本地发布压缩包路径（离线升级或本地测试时可选）
  DOCKGE_RELEASE_SHA256        可选：预期发布压缩包 SHA-256 摘要（64 位十六进制），校验不通过则中止升级
EOF
}

VERSION=""
ALLOW_STOPPED_API=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    -h|--help)
      usage
      exit 0
      ;;
    --allow-stopped-api)
      ALLOW_STOPPED_API=1
      shift
      ;;
    -*)
      echo "未知选项：$1" >&2
      usage >&2
      exit 2
      ;;
    *)
      if [[ -z "$VERSION" ]]; then
        VERSION="$1"
        shift
      else
        echo "多余的位置参数：$1" >&2
        usage >&2
        exit 2
      fi
      ;;
  esac
done

if [[ -z "$VERSION" ]] || [[ ! "$VERSION" =~ ^v?(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]; then
  echo "请指定有效的正式版本号，例如：sudo bash scripts/upgrade-dockge.sh v1.6.1" >&2
  exit 2
fi

EXPECTED_VERSION="${VERSION#v}"
TAG="v${EXPECTED_VERSION}"

REPO="${UPDATE_REPOSITORY:-fluterain/CIPC-LabEquip-Hub-Public}"
if [[ ! "$REPO" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$ ]]; then
  echo "UPDATE_REPOSITORY 格式无效：$REPO" >&2
  exit 2
fi

STACK_DIR="${DOCKGE_STACK_DIR:-/opt/stacks/cipc-labequip}"
API_HEALTH_URL="${DOCKGE_API_HEALTH_URL:-http://127.0.0.1:4000/api/health}"
WEB_HEALTH_URL="${DOCKGE_WEB_HEALTH_URL:-http://127.0.0.1:5255/healthz}"
WEB_INDEX_URL="${DOCKGE_WEB_INDEX_URL:-${WEB_HEALTH_URL%/healthz}}"
WEB_INDEX_URL="${WEB_INDEX_URL%/}/"
BACKUP_HOST_DIR="${DOCKGE_BACKUP_HOST_DIR:-/var/lib/cipc-labequip-dockge/backups}"
DATA_HOST_FILE="${DOCKGE_DATA_HOST_FILE:-/var/lib/cipc-labequip-dockge/data/production.sqlite}"
RELEASE_TARBALL="${DOCKGE_RELEASE_TARBALL:-}"
RELEASE_SHA256="${DOCKGE_RELEASE_SHA256:-}"
if [[ -n "$RELEASE_SHA256" && ! "$RELEASE_SHA256" =~ ^[0-9a-fA-F]{64}$ ]]; then
  echo "DOCKGE_RELEASE_SHA256 格式无效（需为 64 位十六进制 SHA-256）：${RELEASE_SHA256}" >&2
  exit 2
fi

CURL_CONNECT_TIMEOUT="${DOCKGE_CURL_CONNECT_TIMEOUT:-3}"
CURL_MAX_TIME="${DOCKGE_CURL_MAX_TIME:-5}"
HEALTH_TIMEOUT="${DOCKGE_HEALTH_TIMEOUT:-45}"
HEALTH_INTERVAL="${DOCKGE_HEALTH_INTERVAL:-1}"
DOWNLOAD_MAX_TIME="${DOCKGE_DOWNLOAD_MAX_TIME:-120}"

for num_var in CURL_CONNECT_TIMEOUT CURL_MAX_TIME HEALTH_TIMEOUT HEALTH_INTERVAL DOWNLOAD_MAX_TIME; do
  val="${!num_var}"
  if [[ ! "$val" =~ ^[0-9]+$ ]]; then
    echo "环境变量 ${num_var} 必须为非负整数（当前：${val}）" >&2
    exit 2
  fi
done
if [[ "$HEALTH_TIMEOUT" -lt 1 ]]; then
  echo "DOCKGE_HEALTH_TIMEOUT 必须大于等于 1 秒" >&2
  exit 2
fi

for cmd in curl tar python3 docker; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    echo "缺少必要命令：${cmd}，升级前中止。" >&2
    exit 1
  fi
done

if [[ ! -f "${STACK_DIR}/compose.yaml" ]]; then
  echo "【结果：升级前中止】未找到 ${STACK_DIR}/compose.yaml，请用 DOCKGE_STACK_DIR 指定实际 Dockge 栈目录。" >&2
  exit 1
fi

LOCK_DIR="${STACK_DIR}/.upgrade-dockge.lock"
STATE_FILE="${STACK_DIR}/.upgrade-dockge-state"
LOCK_OWNED=0
STATE_OWNED=0
WORK_DIR=""
STAGE_RUNTIME=""
PREV_RUNTIME=""
FAILED_RUNTIME=""
OLD_VERSION=""
BACKUP_CONTAINER_PATH=""
BACKUP_BASENAME=""
STAGE="INIT"
RECOVERY_ACTIVE=0
FINAL_REPORTED=0
NEW_CODE_STARTED=0
API_WAS_RUNNING=0

utc_now() {
  date -u +"%Y-%m-%dT%H:%M:%SZ"
}

random_hex() {
  python3 -c 'import secrets; print(secrets.token_hex(4))'
}

read_pkg_version() {
  local pkg_file="$1"
  python3 - "$pkg_file" <<'PY'
import json, sys
try:
    with open(sys.argv[1], "r", encoding="utf-8") as fh:
        data = json.load(fh)
    version = str(data.get("version", "")).strip()
    if not version:
        sys.exit(1)
    print(version)
except Exception:
    sys.exit(1)
PY
}

extract_index_asset_marker() {
  local index_file="$1"
  python3 - "$index_file" <<'PY'
import re, sys
try:
    text = open(sys.argv[1], "r", encoding="utf-8").read()
except Exception:
    sys.exit(0)
match = re.search(r'app\.js\?v=[A-Za-z0-9._-]+', text)
if match:
    print(match.group(0))
PY
}

write_state() {
  local next_stage="$1"
  local detail="${2:-}"
  STAGE="$next_stage"
  local tmp_state="${STATE_FILE}.tmp.$$"
  python3 - "$tmp_state" "$STAGE" "$OLD_VERSION" "$EXPECTED_VERSION" "$PREV_RUNTIME" "$STAGE_RUNTIME" "$FAILED_RUNTIME" "$BACKUP_CONTAINER_PATH" "$BACKUP_BASENAME" "$NEW_CODE_STARTED" "$detail" <<'PY'
import datetime, json, os, sys
(
    target, stage, old_ver, new_ver, prev_rt, stage_rt,
    failed_rt, backup_c, backup_b, new_started, detail
) = sys.argv[1:12]
payload = {
    "stage": stage,
    "pid": os.getpid(),
    "oldVersion": old_ver,
    "targetVersion": new_ver,
    "prevRuntime": prev_rt,
    "stageRuntime": stage_rt,
    "failedRuntime": failed_rt,
    "backupContainerPath": backup_c,
    "backupFileName": backup_b,
    "newCodeStarted": new_started == "1",
    "detail": detail,
    "updatedAt": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
}
with open(target, "w", encoding="utf-8") as fh:
    json.dump(payload, fh, ensure_ascii=False, indent=2)
    fh.write("\n")
PY
  mv "$tmp_state" "$STATE_FILE"
  STATE_OWNED=1
}

remove_state() {
  if [[ "$STATE_OWNED" -eq 1 ]]; then
    rm -f "$STATE_FILE"
    STATE_OWNED=0
  fi
}

acquire_lock() {
  if mkdir "$LOCK_DIR" 2>/dev/null; then
    LOCK_OWNED=1
    printf 'pid=%s\ntarget=%s\nstarted_at=%s\n' "$$" "$TAG" "$(utc_now)" > "${LOCK_DIR}/owner"
    return 0
  fi

  local owner_info="未知（可能正在初始化锁或上次进程异常中断）"
  if [[ -f "${LOCK_DIR}/owner" ]]; then
    owner_info="$(tr '\n' ' ' < "${LOCK_DIR}/owner" | sed 's/[[:space:]]*$//')"
  fi
  FINAL_REPORTED=1
  echo "【结果：升级前中止】检测到并发升级或未清理的升级锁：${LOCK_DIR}" >&2
  echo "  锁信息：${owner_info}" >&2
  echo "  处理建议：请先确认没有其他 upgrade-dockge.sh 正在执行（ps -ef | grep upgrade-dockge）；" >&2
  echo "    - 若存在 ${STATE_FILE}，请先按老师升级手册「断电/中断现场恢复」停容器、校验并恢复旧版 runtime、使用 docker compose up -d --force-recreate api web 启动并核验健康接口与运行版本后，再清理 ${STATE_FILE} 与 ${LOCK_DIR}；" >&2
  echo "    - 若不存在 ${STATE_FILE}（仅残留锁目录），请先核验 ${STACK_DIR}/runtime/package.json 与健康接口正常后，再清理 ${LOCK_DIR}。" >&2
  exit 75
}

release_lock() {
  if [[ "$LOCK_OWNED" -eq 1 ]]; then
    rm -rf "$LOCK_DIR" 2>/dev/null || true
    LOCK_OWNED=0
  fi
}

cleanup_temp() {
  if [[ -n "$WORK_DIR" && -d "$WORK_DIR" ]]; then
    rm -rf "$WORK_DIR" 2>/dev/null || true
  fi
  if [[ -n "$STAGE_RUNTIME" && -d "$STAGE_RUNTIME" ]]; then
    rm -rf "$STAGE_RUNTIME" 2>/dev/null || true
  fi
}

on_exit() {
  local exit_code=$?
  if [[ "$exit_code" -ne 0 && "$FINAL_REPORTED" -eq 0 && "$RECOVERY_ACTIVE" -eq 0 ]]; then
    recover_on_failure "脚本在阶段 ${STAGE} 意外中断（退出码 ${exit_code}）" || true
  fi
  cleanup_temp
  release_lock
}
trap on_exit EXIT

# 检查是否残留上次未完成/强杀/断电中断的状态文件
check_unclean_state() {
  if [[ -f "$STATE_FILE" ]]; then
    FINAL_REPORTED=1
    echo "【结果：升级前中止】检测到上次升级未正常结束，存在状态记录文件：${STATE_FILE}" >&2
    cat "$STATE_FILE" >&2
    echo "" >&2
    echo "为避免覆盖上一次的恢复点或扩大故障，本次升级已中止。请按以下步骤核对现场：" >&2
    echo "  1. 查看当前容器状态：cd ${STACK_DIR} && sudo docker compose ps -a" >&2
    echo "  2. 检查 ${STACK_DIR}/runtime 与上方 prevRuntime 目录是否完整；" >&2
    echo "  3. 严禁直接覆盖 ${DATA_HOST_FILE}；如需恢复请先按老师升级手册的“断电/中断现场恢复”章节处理；" >&2
    echo "  4. 确认服务和 runtime 目录均恢复正常且无运行中的升级进程后，再清理 ${STATE_FILE}（及可能残留的 ${LOCK_DIR}）并重新执行升级。" >&2
    exit 1
  fi
}

# 读取运行中的服务列表，严格区分“命令执行失败”和“服务未运行”
get_running_services() {
  local out
  if ! out="$(docker compose ps --status running --services 2>&1)"; then
    echo "$out" >&2
    return 1
  fi
  printf '%s\n' "$out"
}

check_health_json() {
  local body="$1"
  local expected_ver="$2"
  python3 - "$body" "$expected_ver" <<'PY'
import json, sys
body, expected = sys.argv[1], sys.argv[2]
try:
    data = json.loads(body)
except Exception:
    sys.exit(1)
if data.get("status") != "ok":
    sys.exit(1)
reported = data.get("version")
if reported is not None and str(reported).strip() and str(reported).strip() != expected:
    sys.exit(1)
PY
}

# 校验运行中的容器、API 存活、Web 存活以及实际运行版本号与静态页面资源版本
verify_stack_health() {
  local expected_ver="$1"
  local host_pkg="${STACK_DIR}/runtime/package.json"
  local expected_asset_marker=""
  if [[ -f "${STACK_DIR}/runtime/apps/web/index.html" ]]; then
    expected_asset_marker="$(extract_index_asset_marker "${STACK_DIR}/runtime/apps/web/index.html")"
  fi

  local deadline=$((SECONDS + HEALTH_TIMEOUT))
  local last_error="尚未完成首次检查"

  while true; do
    local services=""
    if ! services="$(get_running_services 2>/dev/null)"; then
      last_error="docker compose ps 检查运行状态失败"
    elif ! printf '%s\n' "$services" | grep -qx "api"; then
      last_error="api 容器未处于运行状态"
    elif ! printf '%s\n' "$services" | grep -qx "web"; then
      last_error="web 容器未处于运行状态"
    else
      local api_body=""
      if ! api_body="$(curl -fsS --noproxy '127.0.0.1,localhost' --connect-timeout "$CURL_CONNECT_TIMEOUT" --max-time "$CURL_MAX_TIME" "$API_HEALTH_URL" 2>/dev/null)"; then
        last_error="API 健康接口不可达或超时（${API_HEALTH_URL}）"
      elif ! check_health_json "$api_body" "$expected_ver"; then
        last_error="API 健康接口返回异常（期望 status=ok，版本 v${expected_ver}）"
      else
        local web_body=""
        if ! web_body="$(curl -fsS --noproxy '127.0.0.1,localhost' --connect-timeout "$CURL_CONNECT_TIMEOUT" --max-time "$CURL_MAX_TIME" "$WEB_HEALTH_URL" 2>/dev/null)"; then
          last_error="Web 健康接口不可达或超时（${WEB_HEALTH_URL}）"
        elif ! check_health_json "$web_body" "$expected_ver" && [[ "$web_body" != "ok" ]]; then
          last_error="Web 健康接口返回异常（${WEB_HEALTH_URL}）"
        else
          local container_ver=""
          if ! container_ver="$(docker compose exec -T api node -e 'process.stdout.write(String(JSON.parse(require("node:fs").readFileSync("/app/package.json","utf8")).version||""))' 2>/dev/null)"; then
            last_error="无法读取运行中 api 容器内的 /app/package.json 版本号"
          elif [[ "$container_ver" != "$expected_ver" ]]; then
            last_error="api 容器内实际运行版本为 v${container_ver:-空}，与期望版本 v${expected_ver} 不一致"
          else
            local host_ver=""
            host_ver="$(read_pkg_version "$host_pkg" 2>/dev/null || true)"
            if [[ "$host_ver" != "$expected_ver" ]]; then
              last_error="宿主机 runtime/package.json 版本为 v${host_ver:-空}，与期望版本 v${expected_ver} 不一致"
            else
              local index_body=""
              if ! index_body="$(curl -fsS --noproxy '127.0.0.1,localhost' --connect-timeout "$CURL_CONNECT_TIMEOUT" --max-time "$CURL_MAX_TIME" "$WEB_INDEX_URL" 2>/dev/null)"; then
                last_error="Web 首页不可达或超时（${WEB_INDEX_URL}）"
              elif [[ -n "$expected_asset_marker" ]] && ! printf '%s' "$index_body" | grep -qF "$expected_asset_marker"; then
                last_error="Web 首页静态资源版本与目标版本不匹配（期望包含 ${expected_asset_marker}）"
              else
                return 0
              fi
            fi
          fi
        fi
      fi
    fi

    if [[ "$SECONDS" -ge "$deadline" ]]; then
      echo "健康与版本校验超时（总时限 ${HEALTH_TIMEOUT}s）：${last_error}" >&2
      return 1
    fi
    if [[ "$HEALTH_INTERVAL" -gt 0 ]]; then
      sleep "$HEALTH_INTERVAL"
    fi
  done
}

# 列出当前 /backups 目录下已有备份文件名（用于区分本次新生成备份与旧备份）
list_container_backups() {
  local mode="$1" # exec | run
  local script='const fs=require("node:fs"); try { for (const n of fs.readdirSync("/backups").sort()) console.log(n); } catch (e) { if (e.code !== "ENOENT") { console.error(e.message); process.exit(1); } }'
  if [[ "$mode" == "exec" ]]; then
    docker compose exec -T api node -e "$script"
  else
    docker compose run --rm --no-deps --entrypoint node api -e "$script"
  fi
}

# 独立验证本次生成的 SQLite 备份文件存在、非空且通过 PRAGMA integrity_check
verify_container_backup() {
  local mode="$1" # exec | run
  local backup_path="$2"
  local script='
const fs = require("node:fs");
const { DatabaseSync } = require("node:sqlite");
const file = process.argv[1];
if (!file || !fs.existsSync(file)) { console.error("备份文件不存在：" + file); process.exit(1); }
const st = fs.statSync(file);
if (!st.isFile() || st.size <= 0) { console.error("备份文件为空或不是普通文件：" + file); process.exit(1); }
let db;
try {
  db = new DatabaseSync(file, { readOnly: true });
  const row = db.prepare("PRAGMA integrity_check").get();
  if (!row || row.integrity_check !== "ok") {
    console.error("备份完整性校验失败：" + (row ? row.integrity_check : "无返回"));
    process.exit(1);
  }
  console.log("BACKUP_VERIFIED size=" + st.size);
} finally {
  if (db) db.close();
}
'
  if [[ "$mode" == "exec" ]]; then
    docker compose exec -T api node -e "$script" "$backup_path"
  else
    docker compose run --rm --no-deps --entrypoint node api -e "$script" "$backup_path"
  fi
}

print_manual_recovery_guide() {
  local reason="$1"
  local ps_out=""
  ps_out="$(docker compose ps -a 2>&1 || true)"
  local backup_display="本次尚未生成备份"
  if [[ -n "$BACKUP_BASENAME" ]]; then
    backup_display="${BACKUP_HOST_DIR}/${BACKUP_BASENAME}（容器内 ${BACKUP_CONTAINER_PATH}）"
  fi
  cat >&2 <<EOF

====================================================================
【结果：自动恢复失败，需要人工介入】
失败原因：${reason}
最后状态：${STAGE}
状态文件：${STATE_FILE}（已保留，排障完成前请勿删除）
--------------------------------------------------------------------
关键路径核对：
  - 栈目录：         ${STACK_DIR}
  - 当前 runtime：   ${STACK_DIR}/runtime（$( [[ -d "${STACK_DIR}/runtime" ]] && echo "存在" || echo "不存在" )）
  - 旧版代码恢复点： ${PREV_RUNTIME:-未创建}（$( [[ -n "$PREV_RUNTIME" && -d "$PREV_RUNTIME" ]] && echo "存在" || echo "不存在" )）
  - 失败新版目录：   ${FAILED_RUNTIME:-无}（$( [[ -n "$FAILED_RUNTIME" && -d "$FAILED_RUNTIME" ]] && echo "存在" || echo "不存在" )）
  - 本次验证备份：   ${backup_display}
  - 现行生产数据库： ${DATA_HOST_FILE}（本脚本未覆盖现库）
--------------------------------------------------------------------
当前容器状态（docker compose ps -a）：
${ps_out}
--------------------------------------------------------------------
人工恢复步骤（仅恢复代码，不自动覆盖数据库）：
  1. 进入栈目录并停止异常容器：
       cd "${STACK_DIR}" && sudo docker compose stop web api
  2. 分情况恢复旧版代码并启动容器：
     - 情况 A（尚未移动旧版目录或旧版已归位，${STACK_DIR}/runtime 完整且 package.json 版本等于状态文件 oldVersion，${PREV_RUNTIME:-prevRuntime} 不存在）：
       无需移动目录；确认 runtime/package.json 版本与状态文件 oldVersion 一致后：
         python3 -c 'import json,sys; s=json.load(open(sys.argv[1],encoding="utf-8")); p=json.load(open(sys.argv[2],encoding="utf-8")); v,o=p.get("version"),s.get("oldVersion"); assert isinstance(o,str) and o and v==o, f"版本不匹配: {v!r} != {o!r}"; print(f"OK v{v}")' "${STATE_FILE}" "${STACK_DIR}/runtime/package.json"
       若服务原本处于运行状态，直接重建启动旧版容器：
         sudo docker compose up -d --force-recreate api web
       （若原服务器本处于 --allow-stopped-api 停机维护状态且暂不需要对外恢复，只需用 sudo docker compose ps -a 确认 api/web 均已停止，跳过第 3 步健康接口核验直接进入第 5 步清理。）
     - 情况 B（${STACK_DIR}/runtime 缺失或仍为新版，且旧版恢复点 ${PREV_RUNTIME:-（尚未创建，请勿执行目录移动）} 存在）：执行以下失败即停命令块（先严格校验规范化父目录、package.json 版本格式与 oldVersion 一致性，通过后才移动 runtime 并强制重建启动）：
       (
         set -euo pipefail
         STACK_DIR="${STACK_DIR}"
         STATE_FILE="${STATE_FILE}"
         cd "\$STACK_DIR"
         PREV_RUNTIME="\$(python3 - "\$STACK_DIR" "\$STATE_FILE" <<'PY'
import json, os, re, sys
stack = os.path.realpath(sys.argv[1])
state = json.load(open(sys.argv[2], encoding="utf-8"))
raw = str(state.get("prevRuntime") or "").strip()
old_ver = state.get("oldVersion")
if not raw:
    sys.exit("恢复点 prevRuntime 为空")
real_prev = os.path.realpath(raw)
if os.path.dirname(real_prev) != stack or not os.path.basename(real_prev).startswith("runtime.prev-") or not os.path.isdir(real_prev):
    sys.exit(f"恢复点路径不合法或不存在：{raw}")
pkg_path = os.path.join(real_prev, "package.json")
if not os.path.isfile(pkg_path):
    sys.exit(f"恢复点缺少 package.json：{real_prev}")
ver = json.load(open(pkg_path, encoding="utf-8")).get("version")
semver_re = r"(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)(?:-((?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)(?:\\.(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\\+([0-9a-zA-Z-]+(?:\\.[0-9a-zA-Z-]+)*))?"
if not isinstance(old_ver, str) or not re.fullmatch(semver_re, old_ver):
    sys.exit(f"状态文件缺少合法 oldVersion：{old_ver!r}")
if not isinstance(ver, str) or not re.fullmatch(semver_re, ver):
    sys.exit(f"恢复点版本号无效：{ver!r}")
if ver != old_ver:
    sys.exit(f"恢复点版本 {ver} 与状态文件 oldVersion {old_ver} 不一致")
print(real_prev)
PY
)"
         if [[ -d "\${STACK_DIR}/runtime" ]]; then
           sudo mv "\${STACK_DIR}/runtime" "\${STACK_DIR}/runtime.broken-\$(date -u +%Y%m%dT%H%M%SZ)"
         fi
         sudo mv "\$PREV_RUNTIME" "\${STACK_DIR}/runtime"
         sudo docker compose up -d --force-recreate api web
       )
  3. 核对旧版健康状态与实际运行版本：
       curl -fsS "${API_HEALTH_URL}" && curl -fsS "${WEB_HEALTH_URL}"
       sudo docker compose exec -T api node -p "require('/app/package.json').version"
  4. 严禁在未保护现库前直接用旧备份覆盖 ${DATA_HOST_FILE}！
     - 如新版本尚未启动（newCodeStarted=false），现库未受新版影响，只恢复代码即可；
     - 如新版本已启动过且旧版启动后报数据库异常，请先复制保护现库及 -wal/-shm，再联系维护人员评估是否需要从本次备份恢复。
  5. 确认旧版服务与版本号恢复正常且无运行中的 upgrade-dockge.sh 进程后，清理状态文件与可能残留的锁目录：
       sudo rm -f "${STATE_FILE}" && sudo rm -rf "${LOCK_DIR}"
====================================================================
EOF
}

recover_on_failure() {
  local reason="$1"
  if [[ "$RECOVERY_ACTIVE" -eq 1 ]]; then
    return 1
  fi
  RECOVERY_ACTIVE=1
  trap '' INT TERM HUP

  echo "" >&2
  echo "[恢复] 触发失败处理（阶段：${STAGE}）：${reason}" >&2

  # 情况 1：尚未对运行中的服务或目录做任何破坏性修改
  if [[ "$STAGE" == "INIT" || "$STAGE" == "PREFLIGHT" ]]; then
    remove_state
    FINAL_REPORTED=1
    cat >&2 <<EOF
【结果：升级前中止】${reason}
  - 原服务、原代码目录（${STACK_DIR}/runtime）与数据库均未改动。
  - 排除上述原因后可直接重新运行升级命令。
EOF
    return 1
  fi

  # 情况 2：仅停止了 web，原 api 与原 runtime 均未改动（例如备份失败）
  if [[ "$STAGE" == "WEB_STOPPED" ]]; then
    write_state "ROLLBACK_RUNNING" "backup_or_web_stop_failed: ${reason}"
    if [[ "$API_WAS_RUNNING" -eq 1 ]]; then
      echo "[恢复] 原代码目录未改动，正在重新启动原 web 服务并核验 v${OLD_VERSION}..." >&2
      if docker compose up -d --no-deps web >&2 && verify_stack_health "$OLD_VERSION"; then
        remove_state
        FINAL_REPORTED=1
        cat >&2 <<EOF
【结果：升级前中止】${reason}
  - 未移动代码目录，未变更数据库。
  - 原服务（v${OLD_VERSION}）已重新拉起并通过 API/Web 与版本核验。
EOF
        return 1
      fi
      write_state "ROLLBACK_FAILED" "failed_to_restore_web_after: ${reason}"
      FINAL_REPORTED=1
      print_manual_recovery_guide "升级前中止后重新拉起原 web 服务失败（原因为：${reason}）"
      return 1
    else
      echo "[恢复] 原代码目录未改动，正在恢复停机前运行中的 web 容器..." >&2
      if docker compose up -d --no-deps web >&2; then
        remove_state
        FINAL_REPORTED=1
        cat >&2 <<EOF
【结果：升级前中止】${reason}
  - 未移动代码目录，未变更数据库，原容器状态已恢复。
EOF
        return 1
      fi
      write_state "ROLLBACK_FAILED" "failed_to_restore_web_stopped_mode: ${reason}"
      FINAL_REPORTED=1
      print_manual_recovery_guide "升级前中止后恢复 web 容器失败（原因为：${reason}）"
      return 1
    fi
  fi

  # 情况 3：已停止部分或全部容器，或已移动目录，必须按阶段严格回滚并实测旧版可用
  local failed_stage="$STAGE"
  write_state "ROLLBACK_RUNNING" "from=${failed_stage}: ${reason}"
  echo "[恢复] 正在停止容器并切回升级前代码（失败阶段：${failed_stage}，目标恢复版本：v${OLD_VERSION}）..." >&2
  local stop_ok=1
  if ! docker compose stop web api >&2; then
    stop_ok=0
  fi

  local dir_ok=1
  case "$failed_stage" in
    ALL_STOPPED|BACKED_UP|OLD_MOVING)
      if [[ -n "$PREV_RUNTIME" && -d "$PREV_RUNTIME" && ! -d "${STACK_DIR}/runtime" ]]; then
        if ! mv "$PREV_RUNTIME" "${STACK_DIR}/runtime"; then
          dir_ok=0
        fi
      elif [[ ! -d "${STACK_DIR}/runtime" ]]; then
        dir_ok=0
      fi
      ;;
    OLD_MOVED|NEW_MOVED|NEW_STARTING|NEW_STARTED|ROLLBACK_RUNNING)
      if [[ -n "$PREV_RUNTIME" && -d "$PREV_RUNTIME" ]]; then
        if [[ -d "${STACK_DIR}/runtime" ]]; then
          if ! mv "${STACK_DIR}/runtime" "$FAILED_RUNTIME"; then
            dir_ok=0
          fi
        fi
        if [[ "$dir_ok" -eq 1 ]]; then
          if ! mv "$PREV_RUNTIME" "${STACK_DIR}/runtime"; then
            dir_ok=0
          fi
        fi
      elif [[ ! -d "${STACK_DIR}/runtime" ]]; then
        dir_ok=0
      fi
      ;;
  esac

  if [[ "$dir_ok" -ne 1 ]]; then
    write_state "ROLLBACK_FAILED" "directory_restore_failed: ${reason}"
    FINAL_REPORTED=1
    print_manual_recovery_guide "恢复旧版 runtime 目录失败（原升级失败原因：${reason}）"
    return 1
  fi

  if [[ "$ALLOW_STOPPED_API" -eq 1 && "$API_WAS_RUNNING" -eq 0 ]]; then
    # 停机升级模式下，原服务本就处于停止态；必须先独立确认 api 与 web 容器均已停止，再核对旧版 runtime/package.json 还原成功
    if [[ "$stop_ok" -ne 1 ]]; then
      write_state "ROLLBACK_FAILED" "stopped_mode_stop_failed: ${reason}"
      FINAL_REPORTED=1
      print_manual_recovery_guide "停机模式回滚时停止 web/api 容器失败（docker compose stop 返回非零；原升级失败原因：${reason}）"
      return 1
    fi
    local running_after_stop=""
    if ! running_after_stop="$(get_running_services 2>/dev/null)"; then
      write_state "ROLLBACK_FAILED" "stopped_mode_ps_check_failed: ${reason}"
      FINAL_REPORTED=1
      print_manual_recovery_guide "停机模式回滚后无法查询容器运行状态（docker compose ps 失败；原升级失败原因：${reason}）"
      return 1
    fi
    if printf '%s\n' "$running_after_stop" | grep -Eq '^(api|web)$'; then
      write_state "ROLLBACK_FAILED" "stopped_mode_containers_still_running: ${reason}"
      FINAL_REPORTED=1
      print_manual_recovery_guide "停机模式回滚后检测到 api 或 web 容器仍在运行，未能确认服务处于停止状态（原升级失败原因：${reason}）"
      return 1
    fi
    local restored_ver=""
    restored_ver="$(read_pkg_version "${STACK_DIR}/runtime/package.json" 2>/dev/null || true)"
    if [[ "$restored_ver" == "$OLD_VERSION" ]]; then
      remove_state
      FINAL_REPORTED=1
      cat >&2 <<EOF
【结果：升级失败，旧版代码已恢复（服务保持原停止状态）】
  - 升级失败原因：${reason}
  - 容器状态核验：已确认 api 与 web 容器均处于停止状态
  - 代码目录已还原为升级前版本：v${OLD_VERSION}
  - 失败新版目录：${FAILED_RUNTIME}（如已切入则已隔离保留）
  - 本次验证备份：${BACKUP_HOST_DIR}/${BACKUP_BASENAME}（容器内 ${BACKUP_CONTAINER_PATH}）
  - 数据库处理说明：本次仅恢复代码目录，未覆盖现行数据库（${DATA_HOST_FILE}）。
EOF
      if [[ "$NEW_CODE_STARTED" -eq 1 ]]; then
        echo "  - 数据库兼容提醒：新版本曾尝试启动，如启动旧版发现数据库异常，请先备份现库再联系维护人员。" >&2
      fi
      return 1
    fi
    write_state "ROLLBACK_FAILED" "stopped_mode_version_mismatch: ${reason}"
    FINAL_REPORTED=1
    print_manual_recovery_guide "停机模式下恢复后的 runtime 版本与原版本 v${OLD_VERSION} 不一致"
    return 1
  fi

  echo "[恢复] 正在重新启动旧版 api 与 web 容器..." >&2
  if ! docker compose up -d --force-recreate api web >&2; then
    write_state "ROLLBACK_FAILED" "old_containers_failed_to_start: ${reason}"
    FINAL_REPORTED=1
    print_manual_recovery_guide "旧版容器启动失败（docker compose up 返回非零；原升级失败原因：${reason}）"
    return 1
  fi

  echo "[恢复] 正在核验旧版（v${OLD_VERSION}）API、Web 与实际运行版本..." >&2
  if ! verify_stack_health "$OLD_VERSION"; then
    write_state "ROLLBACK_FAILED" "old_version_health_check_failed: ${reason}"
    FINAL_REPORTED=1
    print_manual_recovery_guide "旧版容器未能通过健康或版本核验（期望 v${OLD_VERSION}；原升级失败原因：${reason}）"
    return 1
  fi

  remove_state
  FINAL_REPORTED=1
  local failed_display="无（新版尚未切入）"
  if [[ -n "$FAILED_RUNTIME" && -d "$FAILED_RUNTIME" ]]; then
    failed_display="${FAILED_RUNTIME}（已隔离保留，供排障分析）"
  fi
  cat >&2 <<EOF

====================================================================
【结果：升级失败，旧版已恢复】
  - 升级失败原因： ${reason}
  - 已验证恢复版本： v${OLD_VERSION}（API、Web 健康检查与容器运行版本均已通过）
  - 失败新版目录： ${failed_display}
  - 本次验证备份： ${BACKUP_HOST_DIR}/${BACKUP_BASENAME}（容器内 ${BACKUP_CONTAINER_PATH}）
  - 现行数据库：   ${DATA_HOST_FILE}（仅回滚了代码，未覆盖现库）
EOF
  if [[ "$NEW_CODE_STARTED" -eq 1 ]]; then
    cat >&2 <<EOF
  - 数据库兼容提醒：新版本容器曾尝试启动，可能已执行过结构升级或产生新写入；
    当前旧版已验证可正常响应。如后续发现业务异常，切勿直接用旧备份覆盖现库，
    请先备份现库再联系维护人员核对迁移记录后处理。
EOF
  else
    cat >&2 <<EOF
  - 数据库兼容说明：新版本容器尚未启动，业务数据库未被新版改动，无需恢复数据库。
EOF
  fi
  echo "====================================================================" >&2
  return 1
}

handle_signal() {
  local sig="$1"
  if [[ "$RECOVERY_ACTIVE" -eq 1 ]]; then
    return
  fi
  recover_on_failure "收到中断信号 SIG${sig}" || true
  exit 130
}

trap 'handle_signal INT' INT
trap 'handle_signal TERM' TERM
trap 'handle_signal HUP' HUP

# ===================== 主流程开始 =====================

cd "$STACK_DIR"
acquire_lock
check_unclean_state

if [[ ! -d "${STACK_DIR}/runtime" || ! -f "${STACK_DIR}/runtime/package.json" ]]; then
  recover_on_failure "未找到有效的 ${STACK_DIR}/runtime/package.json，请确认该目录是按 Dockge 部署包安装的栈" || true
  exit 1
fi

OLD_VERSION="$(read_pkg_version "${STACK_DIR}/runtime/package.json" || true)"
if [[ -z "$OLD_VERSION" ]]; then
  recover_on_failure "无法读取当前运行目录 ${STACK_DIR}/runtime/package.json 中的版本号" || true
  exit 1
fi

RUN_ID="$(date -u +%Y%m%dT%H%M%SZ)-$$-$(random_hex)"
STAGE_RUNTIME="${STACK_DIR}/.runtime-stage-${EXPECTED_VERSION}-${RUN_ID}"
PREV_RUNTIME="${STACK_DIR}/runtime.prev-${OLD_VERSION}-${RUN_ID}"
FAILED_RUNTIME="${STACK_DIR}/runtime.failed-${EXPECTED_VERSION}-${RUN_ID}"

if [[ -e "$PREV_RUNTIME" || -e "$STAGE_RUNTIME" || -e "$FAILED_RUNTIME" ]]; then
  recover_on_failure "目标临时目录或恢复点路径已存在，请稍后重试" || true
  exit 1
fi

STAGE="PREFLIGHT"

# 1. 下载或读取候选发布压缩包并校验版本
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/cipc-dockge-upgrade-XXXXXX")"
TARBALL="${WORK_DIR}/release.tar.gz"

if [[ -n "$RELEASE_TARBALL" ]]; then
  if [[ ! -f "$RELEASE_TARBALL" ]]; then
    recover_on_failure "指定的本地发布包不存在：${RELEASE_TARBALL}" || true
    exit 1
  fi
  echo "[1/7] 正在读取本地发布包：${RELEASE_TARBALL}..."
  cp "$RELEASE_TARBALL" "$TARBALL"
else
  DOWNLOAD_URL="https://github.com/${REPO}/archive/refs/tags/${TAG}.tar.gz"
  echo "[1/7] 正在从 GitHub 下载 ${REPO} ${TAG}..."
  if ! curl -fL --retry 3 --connect-timeout 15 --max-time "$DOWNLOAD_MAX_TIME" "$DOWNLOAD_URL" -o "$TARBALL"; then
    recover_on_failure "从 GitHub 下载 ${TAG} 发布包失败（${DOWNLOAD_URL}）" || true
    exit 1
  fi
fi

if [[ -n "$RELEASE_SHA256" ]]; then
  ACTUAL_SHA256="$(python3 - "$TARBALL" <<'PY'
import hashlib, sys
h = hashlib.sha256()
with open(sys.argv[1], "rb") as f:
    for chunk in iter(lambda: f.read(65536), b""):
        h.update(chunk)
print(h.hexdigest().lower())
PY
)"
  EXPECTED_SHA256="$(printf '%s' "$RELEASE_SHA256" | tr '[:upper:]' '[:lower:]')"
  if [[ "$ACTUAL_SHA256" != "$EXPECTED_SHA256" ]]; then
    recover_on_failure "发布包 SHA-256 校验失败（实际 ${ACTUAL_SHA256}，期望 ${EXPECTED_SHA256}）" || true
    exit 1
  fi
  echo "   - 发布包 SHA-256 校验通过：${ACTUAL_SHA256}"
fi

if ! tar -xzf "$TARBALL" -C "$WORK_DIR"; then
  recover_on_failure "解压发布包失败：${TARBALL}" || true
  exit 1
fi

SRC_DIR="$(find "$WORK_DIR" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
if [[ -z "$SRC_DIR" || ! -f "${SRC_DIR}/package.json" ]]; then
  recover_on_failure "发布压缩包缺少 package.json" || true
  exit 1
fi

ACTUAL_VERSION="$(read_pkg_version "${SRC_DIR}/package.json" || true)"
if [[ "$ACTUAL_VERSION" != "$EXPECTED_VERSION" ]]; then
  recover_on_failure "版本校验失败：压缩包版本为 ${ACTUAL_VERSION:-空}，期望 ${EXPECTED_VERSION}" || true
  exit 1
fi
echo "[2/7] 发布包版本校验通过：v${OLD_VERSION} → v${ACTUAL_VERSION}"

# 组装全新 runtime 目录（与 scripts/package-dockge.py 保持一致）
mkdir -p "${STAGE_RUNTIME}/apps/api/lib" "${STAGE_RUNTIME}/apps/web" "${STAGE_RUNTIME}/scripts"
cp "${SRC_DIR}/package.json" "${STAGE_RUNTIME}/package.json"
cp "${SRC_DIR}/apps/api/server.mjs" "${STAGE_RUNTIME}/apps/api/server.mjs"
cp "${SRC_DIR}"/apps/api/lib/*.mjs "${STAGE_RUNTIME}/apps/api/lib/"
for web_file in index.html app.js styles.css favicon.svg tutorial.html tutorial.js tutorial-api.js; do
  if [[ ! -f "${SRC_DIR}/apps/web/${web_file}" ]]; then
    recover_on_failure "发布包缺少前端文件：apps/web/${web_file}" || true
    exit 1
  fi
  cp "${SRC_DIR}/apps/web/${web_file}" "${STAGE_RUNTIME}/apps/web/${web_file}"
done
for script_name in bootstrap-admin backup-db restore-drill operations-check import-attendance-roster; do
  if [[ -f "${SRC_DIR}/scripts/${script_name}.mjs" ]]; then
    cp "${SRC_DIR}/scripts/${script_name}.mjs" "${STAGE_RUNTIME}/scripts/${script_name}.mjs"
  fi
done
chmod -R a+rX "$STAGE_RUNTIME"

# 2. 检查现有 Docker Compose 状态（严格区分状态检查失败 vs API 未运行）
echo "[3/7] 正在检查当前 Dockge 容器状态..."
RUNNING_SERVICES=""
if ! RUNNING_SERVICES="$(get_running_services)"; then
  recover_on_failure "无法检查 Docker Compose 运行状态（请确认 Docker 服务正常且 compose.yaml/.env 有效）" || true
  exit 1
fi

API_WAS_RUNNING=0
if printf '%s\n' "$RUNNING_SERVICES" | grep -qx "api"; then
  API_WAS_RUNNING=1
fi

if [[ "$API_WAS_RUNNING" -ne 1 && "$ALLOW_STOPPED_API" -ne 1 ]]; then
  recover_on_failure "api 容器当前未运行，默认拒绝在无在线校验状态下继续升级（请先运行 sudo docker compose up -d 启动原服务；如确需在停服状态做离线备份并升级，请显式加参数 --allow-stopped-api）" || true
  exit 1
fi

# 3. 停 Web 冻结浏览器写入，并生成 + 独立验证本次全新 SQLite 一致性备份
BACKUP_MODE="exec"
if [[ "$API_WAS_RUNNING" -eq 1 ]]; then
  echo "[4/7] 正在暂停 web 入口（冻结浏览器写入）并备份运行数据库..."
  write_state "WEB_STOPPED" "stopping_web_before_backup"
  if ! docker compose stop web; then
    recover_on_failure "停止 web 容器失败" || true
    exit 1
  fi
else
  BACKUP_MODE="run"
  echo "[4/7] api 当前已停止（--allow-stopped-api），正在暂停 web 并执行离线一致性备份..."
  if printf '%s\n' "$RUNNING_SERVICES" | grep -qx "web"; then
    write_state "WEB_STOPPED" "stopping_web_before_cold_backup"
    if ! docker compose stop web; then
      recover_on_failure "停止 web 容器失败" || true
      exit 1
    fi
  fi
fi

PRE_BACKUPS=""
if ! PRE_BACKUPS="$(list_container_backups "$BACKUP_MODE" 2>&1)"; then
  echo "$PRE_BACKUPS" >&2
  recover_on_failure "无法读取备份目录现有快照列表，拒绝继续升级" || true
  exit 1
fi
BACKUP_OUTPUT=""
if [[ "$BACKUP_MODE" == "exec" ]]; then
  if ! BACKUP_OUTPUT="$(docker compose exec -T api sh -ec 'umask 077; exec node scripts/backup-db.mjs' 2>&1)"; then
    echo "$BACKUP_OUTPUT" >&2
    recover_on_failure "数据库一致性备份命令执行失败（backup-db.mjs 返回非零）" || true
    exit 1
  fi
else
  if ! BACKUP_OUTPUT="$(docker compose run --rm --no-deps --entrypoint sh api -ec 'umask 077; exec node scripts/backup-db.mjs' 2>&1)"; then
    echo "$BACKUP_OUTPUT" >&2
    recover_on_failure "离线数据库一致性备份命令执行失败（backup-db.mjs 返回非零）" || true
    exit 1
  fi
fi
echo "$BACKUP_OUTPUT"

BACKUP_CONTAINER_PATH="$(printf '%s\n' "$BACKUP_OUTPUT" | sed -n 's/^Verified SQLite backup:[[:space:]]*//p' | tail -n 1 | tr -d '\r')"
if [[ -z "$BACKUP_CONTAINER_PATH" ]]; then
  recover_on_failure "备份脚本未输出可识别的 Verified SQLite backup 路径，拒绝继续升级" || true
  exit 1
fi
BACKUP_BASENAME="$(basename "$BACKUP_CONTAINER_PATH")"
if [[ ! "$BACKUP_BASENAME" =~ ^cipc-labequip-[0-9]{8}T[0-9]{6}Z-[a-f0-9]{8}\.sqlite$ ]]; then
  recover_on_failure "备份文件名格式异常（${BACKUP_BASENAME}），拒绝继续升级" || true
  exit 1
fi
if printf '%s\n' "$PRE_BACKUPS" | grep -qxF "$BACKUP_BASENAME"; then
  recover_on_failure "备份校验失败：${BACKUP_BASENAME} 在本次升级前已存在，无法确认为本次新生成的备份" || true
  exit 1
fi

if ! verify_container_backup "$BACKUP_MODE" "$BACKUP_CONTAINER_PATH"; then
  recover_on_failure "本次生成的备份未通过存在性/非空/PRAGMA integrity_check 复验（${BACKUP_CONTAINER_PATH}）" || true
  exit 1
fi
echo "   - 本次全新备份已通过独立完整性校验：${BACKUP_HOST_DIR}/${BACKUP_BASENAME}（容器内 ${BACKUP_CONTAINER_PATH}）"

# 4. 停止 api 并按阶段切换 runtime 目录
echo "[5/7] 正在停止 api 并切换 runtime 目录（旧版恢复点：${PREV_RUNTIME}）..."
write_state "ALL_STOPPED" "stopping_api_before_swap"
if ! docker compose stop api; then
  recover_on_failure "停止 api 容器失败" || true
  exit 1
fi

write_state "OLD_MOVING" "moving_old_runtime_to_prev"
if ! mv "${STACK_DIR}/runtime" "$PREV_RUNTIME"; then
  recover_on_failure "移走旧版 runtime 目录失败（${STACK_DIR}/runtime -> ${PREV_RUNTIME}）" || true
  exit 1
fi
write_state "OLD_MOVED" "old_runtime_moved_installing_new"

if ! mv "$STAGE_RUNTIME" "${STACK_DIR}/runtime"; then
  recover_on_failure "切入新版 runtime 目录失败（${STAGE_RUNTIME} -> ${STACK_DIR}/runtime）" || true
  exit 1
fi
write_state "NEW_MOVED" "new_runtime_installed"

# 5. 重建并启动新版 api 与 web 容器
echo "[6/7] 正在重建并启动新版 api / web 容器..."
NEW_CODE_STARTED=1
write_state "NEW_STARTING" "starting_new_containers"
if ! docker compose up -d --force-recreate api web; then
  recover_on_failure "新版容器启动失败（docker compose up -d --force-recreate api web 返回非零）" || true
  exit 1
fi
write_state "NEW_STARTED" "verifying_new_version_health"

# 6. 核验新版 API、Web、容器运行版本号及静态页面版本
echo "[7/7] 正在执行新版健康与运行版本核验（总时限 ${HEALTH_TIMEOUT}s）..."
if ! verify_stack_health "$EXPECTED_VERSION"; then
  recover_on_failure "新版健康或运行版本核验未通过（期望 v${EXPECTED_VERSION}）" || true
  exit 1
fi

remove_state
FINAL_REPORTED=1
echo ""
echo "✅ 升级完成！当前已验证运行版本：v${EXPECTED_VERSION}（升级前：v${OLD_VERSION}）"
echo "   - 本次验证备份：${BACKUP_HOST_DIR}/${BACKUP_BASENAME}（容器内 ${BACKUP_CONTAINER_PATH}）"
echo "   - 旧版代码恢复点：${PREV_RUNTIME}"
echo "   - 验证命令：curl -fsS ${API_HEALTH_URL} && curl -fsS ${WEB_HEALTH_URL}"
if [[ -f "${STACK_DIR}/nginx.conf.template" ]]; then
  if ! python3 - "${STACK_DIR}/nginx.conf.template" <<'PY'
import re, sys

text = open(sys.argv[1], "r", encoding="utf-8", errors="ignore").read()
# Quick read-only check for standard deployment templates (custom/complex Nginx syntax should be verified manually).
cleaned = "\n".join(re.sub(r"#.*$", "", line) for line in text.splitlines())
cleaned = re.sub(r"\$\{[A-Za-z0-9_]+\}", "__VAR__", cleaned)
MIN_BYTES = 16 * 1024 * 1024

def to_bytes(num, unit):
    n = int(num)
    return (1 << 60) if n == 0 else n * {"": 1, "k": 1024, "m": 1024**2, "g": 1024**3}[unit.lower()]

def extract_min_limit(src):
    matches = re.findall(r"""\bclient_max_body_size\s+["']?([0-9]+)([kKmMgG]?)["']?\s*;""", src)
    if not matches:
        return None
    return min(to_bytes(n, u) for n, u in matches)

def extract_block(src, open_brace_idx):
    depth = 1
    i = open_brace_idx + 1
    while i < len(src) and depth > 0:
        if src[i] == "{":
            depth += 1
        elif src[i] == "}":
            depth -= 1
        i += 1
    return (src[open_brace_idx + 1:i - 1], i) if depth == 0 else (None, len(src))

api_limits = []
spans_to_strip = []
last_end = 0
for m in re.finditer(r"\blocation\b[^{;]*\{", cleaned):
    if m.start() < last_end:
        continue
    body, end_idx = extract_block(cleaned, m.end() - 1)
    if body is None:
        sys.exit(1)
    last_end = end_idx
    spans_to_strip.append((m.start(), end_idx))
    header = m.group(0)
    if re.search(r"""\blocation\s+(?:\^~\s+)?["']?/api(?:/|["'\s{])""", header):
        if re.search(r"\binclude\s+", body):
            sys.exit(1)
        api_limits.append(extract_min_limit(body))
    elif re.search(r"""\blocation\s+=\s*["']?/api/attendance/(?:import|roster/import)["'\s{]""", header):
        if re.search(r"\binclude\s+", body):
            sys.exit(1)
        api_limits.append(extract_min_limit(body))

# Remove location blocks to inspect inherited server/http-level client_max_body_size cleanly.
outer_parts = []
pos = 0
for start, end in spans_to_strip:
    if start >= pos:
        outer_parts.append(cleaned[pos:start])
        pos = end
outer_parts.append(cleaned[pos:])
outer_text = "".join(outer_parts)
if re.search(r"\binclude\s+", outer_text):
    sys.exit(1)
inherited = extract_min_limit(outer_text)

if not api_limits:
    valid = inherited is not None and inherited >= MIN_BYTES
else:
    effs = [lim if lim is not None else inherited for lim in api_limits]
    valid = all(v is not None and v >= MIN_BYTES for v in effs)
sys.exit(0 if valid else 1)
PY
  then
    echo ""
    echo "⚠️  大文件上传提醒：未能确认 ${STACK_DIR}/nginx.conf.template 中 location /api/（或外层 server）已配置 client_max_body_size >= 16m（Nginx 默认仅 1 MB；如含自定义正则 location 或 include 请人工核对）。"
    echo "   如需支持上传最大 10 MB 的海康门禁表或学生名单，请在 ${STACK_DIR}/nginx.conf.template 的 location /api/ 块中确认配置：client_max_body_size 16m;"
    echo "   修改后执行：cd ${STACK_DIR} && sudo docker compose up -d --force-recreate --no-deps web"
  fi
fi
