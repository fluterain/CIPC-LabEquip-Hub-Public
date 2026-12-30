# 实验室资源平台 v1.6.1 老师服务器升级与考勤导入手册

适用对象：已按 Dockge 方案部署在 Ubuntu 22.04 服务器（默认目录 `/opt/stacks/cipc-labequip`，访问端口 `5255`，数据库 `/var/lib/cipc-labequip-dockge/data/production.sqlite`）的实验室服务器。

> **数据安全原则**：本升级只替换 `./runtime` 中的程序代码，**不会覆盖** `.env`、`compose.yaml`、`nginx.conf.template`，也**不会删除** `/var/lib/cipc-labequip-dockge/data/production.sqlite` 中已有的设备、预约、账号或历史打卡记录；首次启动新版本时会自动执行无损表结构迁移（新建多对多导师绑定表与历史工号表，并将无法确认来源的旧版同名/改名/联导绑定置为「待核对」由管理员复核）；任何情况下都**不会用旧备份自动覆盖现行生产数据库**。

---

## 一、从 GitHub 一键升级到 v1.6.1（Dockge 部署）

> **维护窗口提示**：升级脚本会在备份前先自动暂停 Web 入口（`5255` 端口）以冻结浏览器写入，整个过程约 30 秒至 1 分钟。请在**无人正在提交预约或导入考勤的短维护窗口**执行，期间也不要在服务器本机用命令行脚本向 `127.0.0.1:4000` 写入数据。

在老师服务器上打开终端（使用有 `sudo` 权限的账号），执行以下**单段串联命令**（自动使用权限受限的独立临时目录，下载失败不会误执行旧脚本，结束后自动清理临时目录）：

```bash
(
  set -euo pipefail
  umask 077
  tmp_dir="$(mktemp -d)"
  trap 'rm -rf "$tmp_dir"' EXIT
  curl -fsSL --retry 3 \
    "https://raw.githubusercontent.com/fluterain/CIPC-LabEquip-Hub-Public/v1.6.1/scripts/upgrade-dockge.sh" \
    -o "${tmp_dir}/upgrade-dockge.sh" && \
  sudo bash "${tmp_dir}/upgrade-dockge.sh" v1.6.1
)
```

> - 若服务器上的 Dockge 栈目录不在 `/opt/stacks/cipc-labequip`，可把最后一行改为：
>   `sudo env DOCKGE_STACK_DIR=/你的实际路径/cipc-labequip bash "${tmp_dir}/upgrade-dockge.sh" v1.6.1`
> - 如需启用发布包 SHA-256 摘要校验，可在 `sudo env` 中追加 `DOCKGE_RELEASE_SHA256="64位校验和"`（注意：该摘要对应 GitHub 标签源码压缩包 `https://github.com/fluterain/CIPC-LabEquip-Hub-Public/archive/refs/tags/v1.6.1.tar.gz`，与另行打包的离线 Dockge 部署包 `.tar.gz.sha256` 不同）。
> - 默认要求 `api` 容器处于正常运行状态再执行在线热备与升级；若确认服务本就处于停机状态且需要离线备份后升级，可显式追加 `--allow-stopped-api`（脚本依然会强制执行并验证一次全新 SQLite 备份，不会跳过备份）。

**脚本会自动完成以下 7 步：**
1. **并发锁与现场预检**：防止同时启动两个升级进程，并检查是否存在上次异常中断残留的状态文件（`.upgrade-dockge-state`）；
2. **下载与版本校验**：从公开仓库 `fluterain/CIPC-LabEquip-Hub-Public` 下载固定标签 `v1.6.1` 的发布包，核对包内 `package.json` 版本号（及可选 SHA-256）与目标版本完全一致；
3. **容器状态核验**：严格区分 Docker 状态检查失败与 `api` 容器未运行，异常时直接中止且不动现场；
4. **停 Web 冻结写入 + 全新一致性备份复验**：暂停 `web` 容器冻结浏览器写入，调用 `backup-db.mjs` 生成本次全新 SQLite 事务一致性备份（`VACUUM INTO`），并独立复验该文件存在、非空、不是旧备份冒充且通过 `PRAGMA integrity_check`；
5. **停 `api` 并按阶段切换代码**：停止 `api`，将旧版 `./runtime` 移至带唯一时间戳与随机后缀的恢复点（例如 `runtime.prev-1.6.0-20261230T...`，绝不覆盖历史恢复点），再切入新版 `./runtime`；
6. **重建并启动容器**：重建 `api` 与 `web` 容器，API 启动时自动执行无损迁移 `20261230_attendance_roster_advisors_and_constraints`（建立多对多导师账号绑定表并清理存量不一致的旧绑定）；
7. **带时限的健康与真实版本核验**：校验 `http://127.0.0.1:4000/api/health`、`http://127.0.0.1:5255/healthz`、运行中 `api` 容器内 `/app/package.json` 实际版本号、`web` 首页静态资源版本（`app.js?v=1.6.1`），并只读检查 `nginx.conf.template` 是否已支持大文件上传。

升级完成后，浏览器强刷页面（`Ctrl+Shift+R` / `Cmd+Shift+R`）即可看到新版界面。

---

## 二、首次从 v1.4.x / v1.5.x / v1.6.0 升级必看：补配 Nginx 16 MB 上传限制

升级脚本按数据安全原则**不会自动改写**服务器上现有的 `/opt/stacks/cipc-labequip/nginx.conf.template`。由于 Nginx 默认上传体上限仅 `1 MB`，而页面上传 10 MB 门禁表格经 Base64 编码后约 `13.5 MB`，若不调整该配置，上传超过约 `750 KB` 的大表会遇到 `413` 报错。

升级脚本在结束时会对标准部署模板中的 `location /api/`（及外层 `server` 继承配置）做只读快速巡检；若收到提醒（或希望提前确认，尤其是手工定制了复杂正则 `location` 或 `include` 片段时），请检查实际命中上述上传路径的配置块：

```bash
cd /opt/stacks/cipc-labequip
grep -nE "client_max_body_size|location|include" nginx.conf.template || echo "尚未配置，建议补充"
```

用编辑器打开 `sudoedit /opt/stacks/cipc-labequip/nginx.conf.template`，在默认 `location /api/` 段加入 `client_max_body_size 16m;`；若该文件额外自定义了更具体的嵌套 `location`（如 `/api/attendance/`）、正则 `location ~ ...` 或外部 `include` 片段，也请一并确认实际命中的块未设置更小上限（例如 `1m`）：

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

## 三、升级后日常使用要点与旧版门禁点位提醒

1. **「设备预约」独立同级入口**：左侧「日常使用」中「设备预约」与「会议室预约」并列，全体师生可直接浏览可用状态、查看排期并发起预约。
2. **「运行统计」全员可见与「最新 7 天 / 最新 30 天」口径**：
   - 全员可查看全室运行态势、各导师课题组对比与学生到岗摘要；
   - 周期固定按库中最新有效门禁记录日期向前倒推（异常未来日期记录会被自动隔离不污染统计），超过 7 天未更新自动提示；
   - 本页不再重复放置门禁导入按钮，导入统一收口在管理员的「考勤统计」。
3. **「考勤统计」角色权限与导师账号绑定**：
   - **管理员 / 开发者**：可见全部 4 个页签（管理总表、导师分表、学生与导师名单、门禁导入与原始日志）；
   - **普通用户（老师）**：登录进入「考勤统计」仅查看本人绑定学生的「导师分表」，看不到其他导师学生及管理入口；
   - **同名导师与升级后核对**：系统会持久化区分管理员显式确认的绑定（`explicit`）与按唯一姓名自动匹配的绑定（`auto`）。升级迁移、新增/导入名单以及新增或改名成员账号时，若某导师姓名在现行账号或改名审计历史中对应多位不同账号，所有尚未显式确认（含自动匹配生成）的对应槽位均会保守冻结并标记「待核对」，不自动按姓名授权；管理员显式确认过的绑定则会保留。升级完成后，请管理员进入「考勤统计 → 学生与导师名单」，按「待核对」标记逐一点击编辑并显式指定对应「关联导师账号」后保存生效（对仍为自动匹配的记录，在编辑弹窗仅修改备注不会误确认绑定；如需转为人工确认，请勾选弹窗中的「显式确认当前自动匹配的导师账号」后保存；被显式关联的导师账号姓名不可包含 `/`、`、`、`,` 等联合导师分隔符）。
4. **学生名单一次导入永久保存**：名单入库后每月无需重传；新生入学或换导师时增量重传（建议填写唯一「学号」和「门禁工号」），在强标识无冲突且不与其他行重名歧义的前提下会自动去重更新，并在换导师时立即撤销原导师查看权限；存在同文件重复、跨学生标识冲突、同姓名同规范化导师集合（含 `甲/乙` 与 `乙、甲` 等联合导师等价写法）分别仅填学号与仅填工号的互补歧义行，或无标识重名歧义的记录会被跳过，前端导入弹窗会列出冲突总数及前 5 条明细供人工核对。在 `v1.6.1` 中删除学生后会保留其历史门禁工号归属（含先录工号后补学号的场景）以防错归他人；在 `v1.6.1` 内误删的学生可凭原学号、原姓名与原工号通过单条新增或批量导入恢复并跨重启持久接通考勤，而升级前在旧版 `v1.6.0` 中已删除的历史记录因旧版审计缺少最终学号证据，禁止自动恢复，需管理员人工核对后处理。
5. **3楼 / 4楼双框「导入门禁记录」与旧版「主门禁 · 1号门」说明**：
   - 点击「↑ 导入门禁记录」可单选或同时拖入「3楼门禁」「4楼门禁」两份海康《事件列表》（优先推荐含「时间」与「事件次类型」的标准表头，也兼容旧版成对表头「事件类型 + 事件详情/事件描述」及单列「事件类型」；缺少有效事件列的普通表格会被拒绝）；同一学生同一自然日跨 3楼/4楼刷脸仅计 1 天到岗。
   - 若旧版 `v1.5.x` 曾以「主门禁 · 1号门」导入过同一月份的数据，再用「3楼门禁」或「4楼门禁」导入新记录时，系统会对本次新入库记录检测与旧版「主门禁 · 1号门」同时间/同事件/同姓名的重叠并在导入摘要中提示条数（若整份文件已被同点位去重跳过而无新增记录，则不再重复提示）；如需避免“通过次数”重复计数，可在「门禁导入与原始日志」中删除旧版对应批次（**注意：删除批次会一并移除该批次的全部关联门禁事件，删除前请先确认新导入的 3楼/4楼记录已完整覆盖原批次的时间范围**）。
6. **从旧版 `v1.6.0` 升级的已知边界说明**：
   - `v1.6.0` 批量导入不记录逐人初始姓名与工号，单条编辑/删除审计亦未记录变更前旧值。升级至 `v1.6.1` 时，系统基于现行名单及审计中明确出现过的工号建立历史工号防误复用记录，**不会尝试自动反推升级前复杂批量改名/换号/清空工号前的未记录归属**；如升级前存在此类历史变更，或存在同名空工号四列学生，请管理员升级后在「考勤统计 → 学生与导师名单」人工核对并补齐工号。
   - 升级脚本末尾的 Nginx `client_max_body_size` 检查面向标准模板提供只读提醒，不解析非常规 Nginx 语法；如服务器手工定制了复杂配置，请自行按第二章确认生效上限 ≥ `16m`。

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
   核对 `.upgrade-dockge-state` 中记录的 `prevRuntime`（例如 `runtime.prev-1.6.0-20261230T...`）与当前 `runtime/package.json` 版本号；**任何情况下都严禁直接用旧备份覆盖现行生产数据库 `/var/lib/cipc-labequip-dockge/data/production.sqlite`**。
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
