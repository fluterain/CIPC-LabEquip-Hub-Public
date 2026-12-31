# 实验室管理平台 v1.6.2 老师服务器升级与考勤导入手册

适用对象：已按 Dockge 方案部署在 Ubuntu 22.04 服务器（默认目录 `/opt/stacks/cipc-labequip`，访问端口 `5255`，数据库 `/var/lib/cipc-labequip-dockge/data/production.sqlite`）的实验室服务器。

> **数据安全原则**：本升级只替换 `./runtime` 中的程序代码，**不会覆盖** `.env`、`compose.yaml`、`nginx.conf.template`，也**不会删除** `/var/lib/cipc-labequip-dockge/data/production.sqlite` 中已有的设备、预约、账号或历史打卡记录；从 `v1.6.1` 升级至 `v1.6.2` 无新增数据库迁移，从 `v1.6.0` 及更早版本直升时会自动执行无损幂等迁移；任何情况下都**不会用旧备份自动覆盖现行生产数据库**。

---

## 一、从 GitHub 一键升级到 v1.6.2（Dockge 部署）

> **维护窗口提示**：升级脚本会在备份前先自动暂停 Web 入口（`5255` 端口）以冻结浏览器写入，整个过程约 30 秒至 1 分钟。请在**无人正在提交预约或导入考勤的短维护窗口**执行，期间也不要在服务器本机用命令行脚本向 `127.0.0.1:4000` 写入数据。

在老师服务器上打开终端（使用有 `sudo` 权限的账号），执行以下**单段串联命令**（自动使用权限受限的独立临时目录，下载失败不会误执行旧脚本，结束后自动清理临时目录）：

```bash
(
  set -euo pipefail
  umask 077
  tmp_dir="$(mktemp -d)"
  trap 'rm -rf "$tmp_dir"' EXIT
  curl -fsSL --retry 3 \
    "https://raw.githubusercontent.com/fluterain/CIPC-LabEquip-Hub-Public/v1.6.2/scripts/upgrade-dockge.sh" \
    -o "${tmp_dir}/upgrade-dockge.sh" && \
  sudo bash "${tmp_dir}/upgrade-dockge.sh" v1.6.2
)
```

> - 若服务器上的 Dockge 栈目录不在 `/opt/stacks/cipc-labequip`，可把最后一行改为：
>   `sudo env DOCKGE_STACK_DIR=/你的实际路径/cipc-labequip bash "${tmp_dir}/upgrade-dockge.sh" v1.6.2`
> - 如需启用发布包 SHA-256 摘要校验，可在 `sudo env` 中追加 `DOCKGE_RELEASE_SHA256="64位校验和"`（对应 GitHub 标签源码压缩包 `https://github.com/fluterain/CIPC-LabEquip-Hub-Public/archive/refs/tags/v1.6.2.tar.gz`）。
> - 默认要求 `api` 容器处于正常运行状态再执行在线热备与升级；若确认服务本就处于停机状态且需要离线备份后升级，可显式追加 `--allow-stopped-api`（脚本依然会强制执行并验证一次全新 SQLite 备份，不会跳过备份）。

**脚本会自动完成以下 7 步：**
1. **并发锁与现场预检**：防止同时启动两个升级进程，并检查是否存在上次异常中断残留的状态文件（`.upgrade-dockge-state`）；
2. **下载与版本校验**：从公开仓库 `fluterain/CIPC-LabEquip-Hub-Public` 下载固定标签 `v1.6.2` 的发布包，核对包内 `package.json` 版本号（及可选 SHA-256）与目标版本完全一致；
3. **容器状态核验**：严格区分 Docker 状态检查失败与 `api` 容器未运行，异常时直接中止且不动现场；
4. **停 Web 冻结写入 + 全新一致性备份复验**：暂停 `web` 容器冻结浏览器写入，调用 `backup-db.mjs` 生成本次全新 SQLite 事务一致性备份（`VACUUM INTO`），并独立复验该文件存在、非空、不是旧备份冒充且通过 `PRAGMA integrity_check`；
5. **停 `api` 并按阶段切换代码**：停止 `api`，将旧版 `./runtime` 移至带唯一时间戳与随机后缀的恢复点（例如 `runtime.prev-1.6.1-20261231T...`，绝不覆盖历史恢复点），再切入新版 `./runtime`；
6. **重建并启动容器**：重建 `api` 与 `web` 容器，若由旧版跨升则自动执行无损迁移；
7. **带时限的健康与真实版本核验**：校验 `http://127.0.0.1:4000/api/health`、`http://127.0.0.1:5255/healthz`、运行中 `api` 容器内 `/app/package.json` 实际版本号、`web` 首页静态资源版本（`app.js?v=1.6.2`），并只读检查 `nginx.conf.template` 是否已支持大文件上传。

升级完成后，浏览器强刷页面（`Ctrl+Shift+R` / `Cmd+Shift+R`）即可看到新版「实验室管理平台」及登录后默认打开的「运行统计」首页。

---

## 二、首次从 v1.4.x / v1.5.x / v1.6.0 升级必看：补配 Nginx 16 MB 上传限制

若服务器已配置过 `client_max_body_size 16m;`，本节无需重复修改；否则请按以下步骤检查并补齐（升级脚本不会自动改写现有的 `nginx.conf.template`）：

```bash
cd /opt/stacks/cipc-labequip
grep -nE "client_max_body_size|location|include" nginx.conf.template || echo "尚未配置，建议补充"
```

用编辑器打开 `sudoedit /opt/stacks/cipc-labequip/nginx.conf.template`，在 `location /api/` 段加入 `client_max_body_size 16m;`（若存在更具体的子 `location` 或 `include` 片段，也请一并确认其生效上限 ≥ `16m`）：

```nginx
    location /api/ {
        client_max_body_size 16m;
        proxy_pass http://127.0.0.1:4000;
```

保存后仅重启 `web` 容器立即生效（不影响数据库）：

```bash
cd /opt/stacks/cipc-labequip && sudo docker compose up -d --force-recreate --no-deps web
```

---

## 三、v1.6.2 界面变化与日常使用要点

1. **品牌与首页布局更新**：
   - 页面标题、登录页与左侧导航顶部统一显示为 **「实验室管理平台」**；
   - **「运行统计」位于左侧导航「日常使用」首位（在「日常工作台」之前），且为所有角色登录后的默认首页**；点击「日常工作台」可随时切回今日安排与快捷预约面板。
2. **「设备预约」同级入口**：左侧「日常使用」中「设备预约」与「会议室预约」并列，全体师生可直接浏览可用状态、查看排期并发起预约。
3. **「考勤统计」角色权限与导师账号绑定**（位于左侧「统计分析」）：
   - **管理员 / 开发者**：可见全部 4 个页签（管理总表、导师分表、学生与导师名单、门禁导入与原始日志）；
   - **普通用户（老师）**：登录进入「考勤统计」仅查看本人绑定学生的「导师分表」，看不到其他导师学生及管理入口；
   - **同名导师核对**：若某导师姓名在现行账号或历史改名记录中对应多位账号，系统会标记「待核对」并冻结自动授权，由管理员在「学生与导师名单」编辑并显式指定关联账号后生效。
4. **学生名单永久保存与 3楼/4楼双框门禁导入**：名单一次导入永久保存，人员变动时增量重传或单条编辑即可；「↑ 导入门禁记录」支持同时上传「3楼门禁」「4楼门禁」海康《事件列表》（单文件 ≤ 10 MB），同日跨门刷脸仅计 1 天到岗。
5. **已知边界说明**：
   - 从无逐人审计的 `v1.6.0` 升级时，系统基于现行名单与审计中明确出现过的工号建立防误复用记录，不尝试自动反推升级前未记录的历史批量改名/换号组合；
   - 升级脚本末尾的 Nginx `client_max_body_size` 检查面向标准模板提供只读提醒，不解析非常规 Nginx 语法。

---

## 四、升级失败时的四种结果与处理办法

本升级脚本严格区分**代码回滚**与**数据库恢复**：任何时候都**不会用旧备份自动覆盖现行生产数据库**（`/var/lib/cipc-labequip-dockge/data/production.sqlite`）。

| 脚本提示结果 | 现场状态说明 | 老师下一步怎么做 |
| --- | --- | --- |
| **【结果：升级前中止】** | 尚未切换线上代码，原服务保持升级前状态（正常运行或原停机状态） | 按屏幕提示排查网络、磁盘、参数或上次遗留状态后再重跑 |
| **【结果：升级失败，旧版已恢复】** | 代码已自动切回旧版并验证健康通过，未覆盖现库 | 服务可继续正常使用；把报错截图发给开发排查后再升级 |
| **【结果：升级失败，旧版代码已恢复（服务保持原停止状态）】** | 使用 `--allow-stopped-api` 停机模式升级失败，脚本已停止临时容器并独立确认 `api`/`web` 均已处于停止状态、核对旧版 `runtime` 目录版本还原，未覆盖现库 | 把报错截图发给开发排查；如新版本曾尝试启动，重启旧版前建议先用 `docker compose ps` 确认容器状态并备份现库 |
| **【结果：自动恢复失败，需要人工介入】** | 异常中断或旧版拉起失败，已保留 `.upgrade-dockge-state` | **切勿覆盖现行数据库**，按下方「断电/中断现场恢复」核对后再联系开发协助 |

### 断电/中断现场恢复

如果升级过程中遇到断电、`kill -9` 强杀或自动恢复失败，重跑升级脚本会优先因残留锁目录 `/opt/stacks/cipc-labequip/.upgrade-dockge.lock`（退出码 `75`）或残留状态文件 `/opt/stacks/cipc-labequip/.upgrade-dockge-state`（退出码 `1`）中止以保护现场。请严格按以下与脚本一致的顺序核对恢复（仅恢复代码，绝不自动覆盖数据库）：

1. **确认无升级进程并查看锁与状态文件**：
   ```bash
   ps -ef | grep upgrade-dockge
   cd /opt/stacks/cipc-labequip
   [[ -f .upgrade-dockge.lock/owner ]] && cat .upgrade-dockge.lock/owner
   [[ -f .upgrade-dockge-state ]] && cat .upgrade-dockge-state
   sudo docker compose ps -a
   ls -la /opt/stacks/cipc-labequip
   ```
   - **仅残留锁目录、且不存在 `.upgrade-dockge-state`**：说明升级尚未进入切换阶段（或已清理状态文件）；确认无运行中的 `upgrade-dockge.sh` 进程，直接跳到第 4 步核验当前 `runtime/package.json` 版本与健康接口均正常后，执行 `sudo rm -rf /opt/stacks/cipc-labequip/.upgrade-dockge.lock` 即可重跑升级。
   - **存在 `.upgrade-dockge-state`**：继续执行下方第 2～5 步。
2. **先停止异常容器并核对 `runtime` 与 `prevRuntime` 目录**：
   ```bash
   cd /opt/stacks/cipc-labequip && sudo docker compose stop web api
   ```
   核对 `.upgrade-dockge-state` 中记录的 `prevRuntime`（例如 `runtime.prev-1.6.1-20261231T...`）与当前 `runtime/package.json` 版本号；**任何情况下都严禁直接用旧备份覆盖现行生产数据库 `/var/lib/cipc-labequip-dockge/data/production.sqlite`**。
3. **分情况恢复旧版代码并启动容器**：
   - **情况 A（尚未移动旧版目录或旧版已归位：`runtime` 完整且版本号等于 `oldVersion`，`prevRuntime` 不存在）**：常见于在 `WEB_STOPPED`、`ALL_STOPPED` 或尚未移动目录的 `OLD_MOVING` 阶段中断，或回滚已将目录归位但停/启容器失败的场景。无需移动目录，先核对当前 `runtime/package.json` 版本与状态文件 `oldVersion` 一致：
     ```bash
     cd /opt/stacks/cipc-labequip
     python3 -c 'import json,sys; s=json.load(open(sys.argv[1],encoding="utf-8")); p=json.load(open(sys.argv[2],encoding="utf-8")); v,o=p.get("version"),s.get("oldVersion"); assert isinstance(o,str) and o and v==o, f"版本不匹配: {v!r} != {o!r}"; print(f"OK v{v}")' /opt/stacks/cipc-labequip/.upgrade-dockge-state /opt/stacks/cipc-labequip/runtime/package.json
     ```
     - 若服务原本处于运行状态：核对输出 `OK v<旧版本号>` 后直接重建启动旧版容器，再继续执行第 4 步：
       ```bash
       sudo docker compose up -d --force-recreate api web
       ```
     - 若原服务器本处于 `--allow-stopped-api` 停机维护状态且暂不需要对外恢复：执行 `sudo docker compose ps -a` 确认 `api` 与 `web` 均已停止即可，跳过第 4 步健康接口核验直接进入第 5 步清理。
   - **情况 B（`runtime` 缺失或仍停留在失败新版，且 `prevRuntime` 存在）**：请执行以下带 `set -euo pipefail` 保护的完整命令块——会用规范化绝对路径严格核验恢复点为 `/opt/stacks/cipc-labequip/runtime.prev-*` 直属目录（拒绝 `../` 越界）、`package.json` 含合法语义化版本号且与状态文件 `oldVersion` 一致；**任一校验失败均立即中止，绝不移动现行 `runtime` 目录或启动容器**：
   ```bash
   (
     set -euo pipefail
     STACK_DIR="/opt/stacks/cipc-labequip"
     STATE_FILE="${STACK_DIR}/.upgrade-dockge-state"
     cd "$STACK_DIR"
     PREV_RUNTIME="$(python3 - "$STACK_DIR" "$STATE_FILE" <<'PY'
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
semver_re = r"(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-((?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9][0-9]*|[0-9]*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?"
if not isinstance(old_ver, str) or not re.fullmatch(semver_re, old_ver):
    sys.exit(f"状态文件缺少合法 oldVersion：{old_ver!r}")
if not isinstance(ver, str) or not re.fullmatch(semver_re, ver):
    sys.exit(f"恢复点版本号无效：{ver!r}")
if ver != old_ver:
    sys.exit(f"恢复点版本 {ver} 与状态文件 oldVersion {old_ver} 不一致")
print(real_prev)
PY
)"
     echo "已核验旧版恢复点：${PREV_RUNTIME}"
     if [[ -d "${STACK_DIR}/runtime" ]]; then
       sudo mv "${STACK_DIR}/runtime" "${STACK_DIR}/runtime.broken-$(date -u +%Y%m%dT%H%M%SZ)"
     fi
     sudo mv "$PREV_RUNTIME" "${STACK_DIR}/runtime"
     sudo docker compose up -d --force-recreate api web
   )
   ```
4. **核对健康状态与实际运行版本**：
   ```bash
   curl -fsS http://127.0.0.1:4000/api/health && echo ""
   curl -fsS http://127.0.0.1:5255/healthz && echo ""
   sudo docker compose exec -T api node -p "require('/app/package.json').version"
   ```
   若新版本曾启动过（`newCodeStarted=true`）且旧版启动后报数据库异常，请先复制保护现行数据库及 `-wal/-shm` 文件，再联系开发评估是否需要从本次备份恢复。
5. **确认旧版服务与版本号恢复正常后再清理残留状态与锁目录**：
   ```bash
   sudo rm -f /opt/stacks/cipc-labequip/.upgrade-dockge-state
   sudo rm -rf /opt/stacks/cipc-labequip/.upgrade-dockge.lock
   ```
   清理完成后，再按第一章命令重新执行升级。
