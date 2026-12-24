# 实验室资源平台 v1.5.0 老师服务器升级与考勤导入手册

适用对象：已按 Dockge 方案部署在 Ubuntu 服务器（默认目录 `/opt/stacks/cipc-labequip`，访问端口 `5255`，数据库 `/var/lib/cipc-labequip-dockge/data/production.sqlite`）的实验室服务器。

> **数据安全原则**：本升级只替换 `./runtime` 中的程序代码，**不会修改** `.env`、`compose.yaml`、`nginx.conf.template` 或 `/var/lib/cipc-labequip-dockge/data/production.sqlite` 中已有的设备、预约、账号和历史记录；升级脚本启动后会自动先做一份 SQLite 完整性备份。

---

## 一、从 GitHub 一键升级到 v1.5.0（Dockge 部署）

在老师服务器上打开终端（使用有 `sudo` 权限的账号），依次执行：

```bash
curl -fL --retry 3 \
  "https://raw.githubusercontent.com/fluterain/CIPC-LabEquip-Hub-Public/v1.5.0/scripts/upgrade-dockge.sh" \
  -o /tmp/upgrade-dockge.sh

sudo bash /tmp/upgrade-dockge.sh v1.5.0
```

> 若服务器上的 Dockge 栈目录不在 `/opt/stacks/cipc-labequip`，可在命令前指定实际目录：
> `sudo env DOCKGE_STACK_DIR=/你的实际路径/cipc-labequip bash /tmp/upgrade-dockge.sh v1.5.0`

**脚本会自动完成以下 6 步：**
1. 从公开仓库 `fluterain/CIPC-LabEquip-Hub-Public` 下载固定标签 `v1.5.0` 的发布包；
2. 校验压缩包内 `package.json` 版本号与 `v1.5.0` 一致；
3. 调用当前运行中的 `api` 容器创建一份 SQLite 事务一致性备份（保存到 `/var/lib/cipc-labequip-dockge/backups`）；
4. 停服并原子替换 `./runtime`（旧代码自动保留在 `runtime.prev-<时间>` 作为回滚点）；
5. 重建并启动 `api` 与 `web` 容器（首次启动会自动新建考勤数据表，不改动旧业务表）；
6. 校验 `http://127.0.0.1:4000/api/health` 与 `http://127.0.0.1:5255/healthz`；若未通过则自动回滚旧版代码。

升级完成后，浏览器强刷页面（`Ctrl+Shift+R` / `Cmd+Shift+R`）即可看到新增的 **`运行统计`**、**`考勤统计`** 与右上角 **`浅色 / 深蓝`** 切换。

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

以后每次 GitHub 发布新标签（例如 `v1.5.1`），在老师服务器执行同一条命令并替换版本号即可：

```bash
curl -fL --retry 3 \
  "https://raw.githubusercontent.com/fluterain/CIPC-LabEquip-Hub-Public/v1.5.1/scripts/upgrade-dockge.sh" \
  -o /tmp/upgrade-dockge.sh
sudo bash /tmp/upgrade-dockge.sh v1.5.1
```
