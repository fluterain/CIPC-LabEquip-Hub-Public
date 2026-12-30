# 实验室资源平台 v1.5.0 老师服务器升级与考勤导入手册

> **最新版提示**：现已发布 `v1.6.0`（新增「设备预约」同级入口、考勤管理权限收口与普通老师分表隔离、3楼/4楼双框门禁导入及最新 7/30 天口径），新升级请直接参考 [v1.6.0 老师服务器升级与考勤导入手册](TEACHER_UPGRADE_GUIDE_v1.6.0.md)。

适用对象：已按 Dockge 方案部署在 Ubuntu 服务器（默认目录 `/opt/stacks/cipc-labequip`，访问端口 `5255`，数据库 `/var/lib/cipc-labequip-dockge/data/production.sqlite`）的实验室服务器。

> **数据安全原则**：本升级只替换 `./runtime` 中的程序代码，**不会修改** `.env`、`compose.yaml`、`nginx.conf.template` 或 `/var/lib/cipc-labequip-dockge/data/production.sqlite` 中已有的设备、预约、账号和历史记录；升级脚本启动后会自动先做一份 SQLite 完整性备份。

---

## 一、从 GitHub 一键升级（Dockge 部署）

> **维护窗口提示**：升级脚本会在备份前先自动暂停 Web 入口（`5255` 端口）以冻结浏览器写入，整个过程约 30 秒至 1 分钟。请在**无人正在提交预约或导入考勤的短维护窗口**执行，期间也不要在服务器本机用命令行脚本向 `127.0.0.1:4000` 写入数据。

在老师服务器上打开终端（使用有 `sudo` 权限的账号），依次执行（当前已正式发布的标签为 `v1.5.0`；后续新版本发布后再将命令中的版本号替换为实际已发布标签）：

```bash
curl -fL --retry 3 \
  "https://raw.githubusercontent.com/fluterain/CIPC-LabEquip-Hub-Public/v1.5.0/scripts/upgrade-dockge.sh" \
  -o /tmp/upgrade-dockge.sh

sudo bash /tmp/upgrade-dockge.sh v1.5.0
```

> - 若服务器上的 Dockge 栈目录不在 `/opt/stacks/cipc-labequip`，可在命令前指定实际目录：
>   `sudo env DOCKGE_STACK_DIR=/你的实际路径/cipc-labequip bash /tmp/upgrade-dockge.sh v1.5.0`
> - 默认要求 `api` 容器处于正常运行状态再执行在线热备与升级；若确认服务本就处于停机状态且需要离线备份后升级，可显式追加 `--allow-stopped-api`（脚本依然会强制执行并验证一次全新 SQLite 备份，不会跳过备份）。

**脚本会自动完成以下 7 步：**
1. **并发锁与现场预检**：防止同时启动两个升级进程，并检查是否存在上次异常中断残留的状态文件（`.upgrade-dockge-state`）；
2. **下载与版本校验**：从公开仓库 `fluterain/CIPC-LabEquip-Hub-Public` 下载指定标签发布包，核对包内 `package.json` 版本号与目标版本完全一致；
3. **容器状态核验**：严格区分 Docker 状态检查失败与 `api` 容器未运行，异常时直接中止且不动现场；
4. **停 Web 冻结写入 + 全新一致性备份复验**：暂停 `web` 容器冻结浏览器写入，调用 `backup-db.mjs` 生成本次全新 SQLite 事务一致性备份（`VACUUM INTO`），并独立复验该文件存在、非空、不是旧备份冒充且通过 `PRAGMA integrity_check`；
5. **停 `api` 并按阶段切换代码**：停止 `api`，将旧版 `./runtime` 移至带唯一时间戳与随机后缀的恢复点（`runtime.prev-<旧版本>-<标识>`，绝不覆盖历史恢复点），再切入新版 `./runtime`；
6. **重建并启动容器**：重建 `api` 与 `web` 容器（首次启动按需执行无损增量建表，不改动 `.env`、`compose.yaml`、`nginx.conf.template` 及旧业务表）；
7. **带时限的健康与真实版本核验**：校验 `http://127.0.0.1:4000/api/health`、`http://127.0.0.1:5255/healthz`、运行中 `api` 容器内 `/app/package.json` 实际版本号，以及 `web` 首页返回的静态资源版本。

升级完成后，浏览器强刷页面（`Ctrl+Shift+R` / `Cmd+Shift+R`）即可看到更新。

---

### 升级失败时的三种结果与处理办法（老师必读）

本升级脚本严格区分**代码回滚**与**数据库恢复**：任何时候都**不会用旧备份自动覆盖现行生产数据库**（`/var/lib/cipc-labequip-dockge/data/production.sqlite`）。如果升级未能成功，脚本会明确输出以下三种结果之一：

| 脚本提示结果 | 现场状态说明 | 老师下一步怎么做 |
| --- | --- | --- |
| **【结果：升级前中止】** | 尚未切换代码，也未启动新版本（常见原因：网络下载失败、Docker 状态检查失败、`api` 未运行、备份或完整性复验失败、检测到并发锁或上次未清理中断状态）。如果已暂停过 `web`，脚本会自动拉起原 `web` 并验证原版本恢复正常。 | 1. 根据终端给出的具体原因先处理（例如先 `sudo docker compose up -d` 拉起原服务，或检查磁盘空间 / 网络）；<br>2. **完全不需要恢复数据库**，排障后重新执行升级命令即可。 |
| **【结果：升级失败，旧版已恢复】** | 新版目录切入失败、新版启动失败或健康/版本核验超时，但脚本已经把旧版代码切回 `./runtime`、重新启动旧版容器，并且**实际验证旧版 API、Web 与运行版本号均已恢复可用**（命令退出码仍为非零以提示升级未成功）。失败的新版已隔离保留在 `runtime.failed-*`，本次验证备份保留在 `/var/lib/cipc-labequip-dockge/backups/`。 | 1. **优先检查页面能否正常登录和查看数据**；<br>2. 若提示“新版本容器尚未启动”，数据库未被新版碰过，继续正常使用旧版即可；<br>3. 若提示“新版本容器曾尝试启动”，且旧版页面报错或数据异常，**切勿直接用旧备份覆盖现库**——先保护现库（见下方红线），再把错误日志发给维护人员处理。 |
| **【结果：自动恢复失败，需要人工介入】** | 升级失败后，自动切回旧目录、重启旧容器或验证旧版健康时也失败了。脚本绝不会谎报回滚成功，而是会保留状态文件 `.upgrade-dockge-state`，并在终端打印出容器状态、所有关键路径和人工恢复命令。 | 1. **完整复制或拍照保存终端输出**（含 `runtime.prev-*` 路径与本次备份文件名）；<br>2. 若仅是旧版代码没切回或容器未启动，按终端打印的“人工恢复步骤”仅恢复 `./runtime` 代码并重启容器；<br>3. 只要涉及数据库报错，**先保护现库再联系维护人员**，切勿覆盖原库；<br>4. 服务确认恢复正常后再删除 `.upgrade-dockge-state`。 |

#### 断电、SSH 掉线或强杀（`kill -9`）等无法自动捕获的中断怎么办？
- 升级进行到关键阶段时，会在 `/opt/stacks/cipc-labequip/.upgrade-dockge-state` 记录当前进度，并用 `.upgrade-dockge.lock` 防止重复运行。
- 如果机器突然断电重启，再次运行 `upgrade-dockge.sh` 时脚本会自动识别残留状态并**主动中止**，防止覆盖恢复点。此时按以下 3 步排查：
  1. 查看中断记录与容器状态：`cat /opt/stacks/cipc-labequip/.upgrade-dockge-state && cd /opt/stacks/cipc-labequip && sudo docker compose ps -a`；
  2. 看里面的 `stage` 与 `prevRuntime`：若 `runtime` 目录缺失而 `prevRuntime` 存在，把 `prevRuntime` 移回 `runtime` 后执行 `sudo docker compose up -d --force-recreate api web`；
  3. 确认 `curl -fsS http://127.0.0.1:4000/api/health && curl -fsS http://127.0.0.1:5255/healthz` 正常后，再清理 `.upgrade-dockge-state` 和 `.upgrade-dockge.lock`。

#### 什么时候只需恢复代码？什么时候必须保护现库并联系维护人员？
- **只需恢复代码**：终端提示 `newCodeStarted=false`（新版本还没启动过），或者新版本虽启动过但旧版恢复后登录、预约、设备、考勤全部读写正常。此时只需确保 `./runtime` 是旧版代码并启动容器，不要动 `/var/lib/cipc-labequip-dockge/data/production.sqlite`。
- **必须保护现库并联系维护人员**：新版本已经启动过（`newCodeStarted=true`），随后切回旧版时 API 启动报 SQLite 表结构错误，或新版本运行期间已有师生提交了新数据。此时**严禁直接把 `/backups/` 下的旧快照拷回去覆盖现库**（会丢掉新增记录或破坏 WAL 文件）；请先停服并完整拷贝保留整个 `/var/lib/cipc-labequip-dockge/data/` 目录（含 `production.sqlite`、`-wal`、`-shm`），连同本次备份文件名一起发给维护人员评估处理。

*(如果旧服务器仍采用 systemd 部署而非 Dockge，可使用开发者账号在网页「系统升级」页点击「检查更新 → 备份并升级」，或按 `docs/RELEASE_AND_MIGRATION.md` 执行手动升级命令。)*

---

## 二、导入《学生总名单》（两种方式任选其一，均无损增量更新）

兼容四列表头：**`学生姓名`、`学号`（可留空）、`导师姓名`（支持 `导师A/导师B` 联合指导）、`硕士/博士`**；也支持可选列 `门禁工号`、`备注`。重复导入会自动按学号或“姓名+导师”更新，不会重复建档。

### 方式 A：网页直接导入（推荐，最省事）
1. 登录平台，点击左侧 **`考勤统计`**；
2. 点击右上角 **`导入学生名单`**（或切到「学生与导师名单」标签点击 **`↑ 批量导入名单`**）；
3. 拖入或选择《学生总名单》`.xlsx` / `.csv` 文件，点击 **`解析并导入名单`** 即可生效。

### 方式 B：服务器命令行导入（直接写入正在运行的数据库）
先把名单 Excel 传到老师服务器（例如 `/tmp/学生总名单.xlsx`），在栈目录执行：

```bash
cd /opt/stacks/cipc-labequip

# 1. 先预检解析结果（不写入数据库）
sudo docker compose exec -T api node scripts/import-attendance-roster.mjs /data/学生总名单.xlsx --db /data/production.sqlite --dry-run
```

更简便的做法（无需把文件拷进 `/data`，直接用宿主机 Node 或临时挂载；若容器内已挂载）：

```bash
# 将名单临时复制到容器可读路径 -> 预检 -> 导入 -> 清理临时文件
sudo cp /tmp/学生总名单.xlsx /var/lib/cipc-labequip-dockge/data/.tmp-roster.xlsx
sudo chown 1000:1000 /var/lib/cipc-labequip-dockge/data/.tmp-roster.xlsx
sudo docker compose exec -T api node scripts/import-attendance-roster.mjs /data/.tmp-roster.xlsx --db /data/production.sqlite --dry-run
sudo docker compose exec -T api node scripts/import-attendance-roster.mjs /data/.tmp-roster.xlsx --db /data/production.sqlite
sudo rm -f /var/lib/cipc-labequip-dockge/data/.tmp-roster.xlsx /tmp/学生总名单.xlsx
```

---

## 三、日常每月导入海康门禁表与导出报表

1. 从海康门禁后台导出《事件列表》原始 `.xlsx` 或 `.csv`（例如 `AcsEvent.xlsx`，无需手动删列）；
2. 打开平台 **`考勤统计`**（或 **`运行统计`**），点击右上角 **`↑ 导入门禁表`** 上传即可；
   - 系统自动按流水号与时间去重，同一份文件重复上传不会重复计数；
   - 如误传错文件，可在「门禁导入与原始日志 → 历史门禁表导入批次」中整批撤销。
3. **查看与导出**：
   - **`管理总表`**：查看全实验室 4 项总览、未匹配门禁人员预警、`01 个人到岗汇总`、`02 每日到岗明细`（`01–31` 按月 `√ / —` 矩阵）；
   - **`导师分表`**：点击顶部任意一位导师卡片即可切换至该导师专属分表（自动含联合指导学生、自动隐藏全室未匹配提醒）；
   - 点击 **`打印 / 存为 PDF`** 可直接按 A4 横向白底格式打印或存为 PDF，点击 **`导出汇总 CSV` / `导出本分表 CSV`** 可导出表格。

---

## 四、后续有新版本时怎么再升级？

以后每次 GitHub 正式发布新标签（以实际已发布的版本号 `<新版本号>` 替换，切勿填写尚未发布的版本号），在老师服务器执行同一条命令即可：

```bash
VERSION=v1.5.0  # 发布新版本后替换为实际正式标签
curl -fL --retry 3 \
  "https://raw.githubusercontent.com/fluterain/CIPC-LabEquip-Hub-Public/${VERSION}/scripts/upgrade-dockge.sh" \
  -o /tmp/upgrade-dockge.sh
sudo bash /tmp/upgrade-dockge.sh "${VERSION}"
```
