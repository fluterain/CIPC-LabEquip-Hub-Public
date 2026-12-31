# 实验室管理平台 v1.6.3 部署与数据库迁移教程

适用于把旧系统迁到一台已有 Docker Compose 和 Dockge 的 Ubuntu 22.04 服务器。切换后，师生在实验室 Wi-Fi 打开 `http://服务器固定内网IP:5255`，用原账号登录。原系统的网页端口为 `8080`。以下命令使用 Bash。

| 现场情况 | 操作顺序 |
| --- | --- |
| 旧系统有账号、设备或预约记录 | 先在新机完成第 1、2 节，再按第 3 节从旧机导出并导入新机，最后做第 5、6 节 |
| 已按先前的 PDF 解包、配好网络且新栈尚未启动 | 核对第 2 节的空数据目录，直接从[数据库迁移](#db-migration)开始。之前的部署包可以配合单独收到的 `db-transfer.py` 使用 |
| 已经拿到旧机最终导出的 `lab-db.zip` | 新机完成第 1、2 节后，按[新机导入](#db-import)恢复，跳过再次导出及管理员初始化 |
| 全新安装，没有旧数据 | 完成第 1、2 节，跳到第 4 节创建管理员，再做第 5、6 节 |

**先在新机备好配置和镜像，再暂停旧机写入。导入成功之前，新机的栈保持停止。**

## 1. 新机 · 准备文件与网络

准备同一套 `cipc-labequip-dockge-v1.6.3-*.tar.gz` 部署包与同名 `.tar.gz.sha256` 校验文件。新版包内的 `db-transfer.py` 可以单独复制到旧机。使用先前的包时，把单独收到的脚本放到两台主机。脚本只使用 Python 3 标准库。

若新机只有 Ubuntu，可查阅官方安装页。纸质版可按网址访问。

- Docker Engine 和 Compose 插件　https://docs.docker.com/engine/install/ubuntu/
- Dockge 安装与首次启动　https://github.com/louislam/dockge#-how-to-install

在新机终端检查环境。

```bash
sudo docker info --format '{{.ServerVersion}}'
sudo docker compose version
python3 -c 'import sqlite3; print(sqlite3.sqlite_version)'
ip -br -4 address
sudo ss -ltnp '( sport = :5255 or sport = :4000 )'
```

前三条命令应分别输出 Docker 服务端版本、Compose 版本和 Python 3 加载的 SQLite 版本。确认固定 IPv4 已在新机网卡上，端口检查应无冲突监听。

| 需要填写的值 | 如何确定 |
| --- | --- |
| `LAB_IP` | 新机网卡上实际分配的固定 IPv4，从 `ip -br -4 address` 核对。填地址本身，不带斜杠 |
| `LAB_WIFI_CIDR` | 请网管确认实验室 Wi-Fi 客户端**到达这台服务器时**的源网段。本模板支持一个 IPv4 CIDR。多个网段须由管理员调整 Nginx 模板，在 `deny all;` 前每个网段单列一条 `allow` |
| `EXTRA_ORIGINS` | 直接用 IP 访问时留空。若已有内网域名，用内网 DNS 的 A 记录指向 `LAB_IP`，再填完整地址，如 `http://labequip.school.lan:5255`。多个来源用英文逗号分隔，每项只含协议、主机和端口，去掉路径与末尾斜杠 |

**请网管确认**：哪些源地址只属于实验室无线、是否经过 NAT，以及其他网络能否通过端口转发或代理抵达服务。

网页使用固定 IP 的 TCP `5255`，API 使用回环地址 `127.0.0.1:4000`。部署前确认这两个监听地址可用。网管应只允许实验室来源到达固定 IP 的 TCP `5255`，并核实公网端口转发、FRP 和外部反向代理均已关闭。

**仅实验室 Wi-Fi 可访问的前提**是实验室无线使用专用子网/VLAN，或在路由器实施等效隔离。若教室有线、访客 Wi-Fi 或 VPN 与实验室无线共用同一来源，服务器无法凭 IP 区分。若路由器做 NAT，只有在出口专供该实验室无线时，才可以填写出口 IPv4 加 `/32`。

## 2. 新机 · 解包并配置 Dockge 栈

### 2.1 准备目录，核对部署包

在新机用部署管理员账号执行下列命令。把本次部署包和它对应的校验文件放到 `~/cipc-install/`；`~/cipc-transfer/` 用于后面接收数据库。

```bash
mkdir -p "$HOME/cipc-install"
install -d -m 0700 "$HOME/cipc-transfer"
```

确认 Dockge 实际使用的 stacks 目录。下文采用默认值 `/opt/stacks`；若自定义过，请在后文命令和定时任务中一并替换。宿主机和 Dockge 容器看到的 stacks 挂载路径应相同。在新机执行首次解包。

```bash
(
  set -eu
  cd "$HOME/cipc-install"
  shopt -s nullglob
  bundles=(cipc-labequip-dockge-v1.6.3-*.tar.gz)
  [[ ${#bundles[@]} -eq 1 ]] || { echo '请在 cipc-install 中只放一套本次部署包'; exit 1; }
  bundle=${bundles[0]}
  sha256sum -c "$bundle.sha256"
  stack=/opt/stacks/cipc-labequip
  sudo mkdir "$stack"
  sudo tar --no-same-owner -xzf "$bundle" -C "$stack" --strip-components=1
)
```

校验结果应为 `OK`。若 `mkdir` 提示目标已存在，先核对是否就是先前准备好的栈。已有正确栈时直接继续配置，无需再次解包。

### 2.2 填写 .env，准备空数据目录

```bash
cd /opt/stacks/cipc-labequip
sudo cp -n .env.example .env
sudoedit .env
```

下面是格式示例。两个网络值请替换成第 1 节确认的实际值。

```dotenv
LAB_IP=192.168.10.20
LAB_WIFI_CIDR=192.168.10.0/24
EXTRA_ORIGINS=
```

在同一栈目录检查配置并准备持久目录。下列命令仅创建缺少的目录，同时显示现有目录的所有者和模式，以便复用先前的配置。

```bash
(
  set -eu
  sudo docker compose config --quiet
  base=/var/lib/cipc-labequip-dockge
  sudo test -e "$base/data" || sudo install -d -m 0700 -o 1000 -g 1000 "$base/data"
  sudo test -e "$base/backups" || sudo install -d -m 0700 -o 1000 -g 1000 "$base/backups"
  sudo stat -c '%n %u:%g %a' "$base"/{data,backups}
  sudo ls -la "$base/data"
)
```

两个目录的预期输出均为 `1000:1000  700`。首次导入要求 **data 是空目录**（`ls -la` 只显示 `.` 和 `..`）。API 容器使用 UID/GID `1000:1000`；正式库的宿主机路径为 `/var/lib/cipc-labequip-dockge/data/production.sqlite`。如已存在业务文件，先去第 7 节核对。

在旧机停写前，联网的新机可在栈目录执行 `sudo docker compose pull` 预取镜像。离线环境提前载入 `node:22-bookworm` 和 `nginx:stable-alpine` 即可。到这里先保持栈停止。

<a id="db-migration"></a>

## 3. 有旧数据 · 用脚本导出、传输、导入

### 3.1 两台主机各放一份脚本

两台机器都使用部署管理员自己的 `~/cipc-transfer/`。在旧机也执行 `install -d -m 0700 "$HOME/cipc-transfer"`。把同一份 `db-transfer.py` 放到两边的这个目录。新版包解压后，可在新机用下面的命令取得脚本，再通过实验室批准的渠道将脚本复制到旧机。

```bash
cp /opt/stacks/cipc-labequip/db-transfer.py "$HOME/cipc-transfer/"
```

若允许 SSH，在新机执行以下两行，把脚本发到旧机已准备好的私有目录，核对旧机身份。

```bash
read -r -p '旧机 SSH 用户@地址：' old_host
scp "$HOME/cipc-transfer/db-transfer.py" "${old_host}:cipc-transfer/"
```

若先前包内没有这个文件，直接使用单独收到的脚本。两台主机分别执行下面的命令，确认均能显示 `export` 和 `import`。

```bash
cd "$HOME/cipc-transfer"
python3 db-transfer.py --help
```

### 3.2 旧机 · 确定真实数据库，暂停写入

| 旧系统部署方式 | 如何核对数据位置 | 如何暂停写入 |
| --- | --- | --- |
| 原 systemd 部署 | 服务为 `cipc-labequip-api.service`，默认数据库是 `/var/lib/cipc-labequip/data/production.sqlite`。有自定义配置时核对该服务的 `DATA_FILE` | 在维护窗口执行 `sudo systemctl stop cipc-labequip-api.service`；运行 `systemctl is-active cipc-labequip-api.service` 应显示 `inactive` |
| Dockge / Compose | 在旧栈目录、API 仍运行时执行 `sudo docker compose exec -T api printenv DATA_FILE`，结合旧 Compose 的挂载核对宿主机路径。本教程栈中容器的 `/data/production.sqlite` 对应宿主机的 `/var/lib/cipc-labequip-dockge/data/production.sqlite` | 在旧机 Dockge 停止这个应用栈，在旧栈目录用 `sudo docker compose ps -a` 确认写库容器都已退出（Exited）或已移除，且无其他进程写这个库。如旧服务名不同，以现场名称为准 |

记录一条已知设备和一笔历史预约，用于新机验收。最终快照生成后，旧系统需继续保持停写，以免新提交的记录落在快照之外。

### 3.3 旧机 · 导出一个 ZIP

```bash
cd "$HOME/cipc-transfer"
sudo python3 db-transfer.py export lab-db.zip
```

脚本会打印实际源库路径、生成的 ZIP 绝对路径，以及 `核对记录数`。请保留这行输出，并确认源库就是第 3.2 节核实的生产库。脚本制作包含已提交 WAL 数据的 SQLite 一致性快照。

如果两个默认位置都存在或都找不到，使用已核实的**宿主机文件路径**显式导出。下面以原 systemd 生产路径为例。

```bash
sudo python3 db-transfer.py export lab-db.zip --source /var/lib/cipc-labequip/data/production.sqlite
```

一次成功的导出只需运行一条命令。如果目录中已经有同名 ZIP，请为新导出选择新文件名，并在后续传输和导入时使用相同名称。

### 3.4 旧机 → 新机 · 传输 ZIP

将 `lab-db.zip` 原样复制到新机部署管理员的 `~/cipc-transfer/`。ZIP 内含完整账号、密码哈希和业务记录，未加密，请用实验室批准的私密传输渠道。保留旧机原库和最终 ZIP。

如果两台主机之间已允许 SSH/SCP，可在旧机执行以下命令。按提示输入新机实际的部署账号和地址，核对 SSH 主机身份。两端的 `cipc-transfer` 目录均应已准备好，新机接收目录中应没有同名备份。

```bash
cd "$HOME/cipc-transfer"
read -r -p '新机 SSH 用户@固定内网IP：' new_host
scp ./lab-db.zip "${new_host}:cipc-transfer/"
```

<a id="db-import"></a>

### 3.5 新机 · 导入空库并核对结果

确认新机 Dockge 栈尚未启动，且 `db-transfer.py` 和刚收到的 ZIP 在同一目录。**ZIP 留在接收目录，生产数据目录保持为空。**

```bash
cd "$HOME/cipc-transfer"
sudo python3 db-transfer.py import lab-db.zip
```

出现 `导入完成` 后，核对输出路径为 `/var/lib/cipc-labequip-dockge/data/production.sqlite`，确认文件已生成，再将以下五项计数与旧机逐项比对。

| 输出字段 | 内容 |
| --- | --- |
| `users` | 用户 |
| `equipment` | 设备 |
| `reservations` | 设备预约 |
| `meeting_rooms` | 会议室 |
| `audit_logs` | 审计日志 |

迁移的是**整库**；上表列出额外核对计数的五张表。导入会核验 ZIP 内数据库的 SHA-256、SQLite 完整性和清单计数，通过后才安装为生产库。核对成功后**跳到第 5 节，用原账号登录**。

**手上只有先前导出的单个 SQLite 快照时**，若它配有之前生成的 `snapshot.sha256`，先在快照目录执行 `sha256sum -c snapshot.sha256`，确认输出的文件名与准备恢复的快照一致且结果为 `OK`。然后按下例将这个快照封装为脚本可导入的 ZIP，替换引号中的文件名，再从第 3.4 或 3.5 节继续。仅对已经一致性导出的快照使用此步骤；运行中的生产库按第 3.2、3.3 节操作。

```bash
sudo python3 "$HOME/cipc-transfer/db-transfer.py" export "$HOME/cipc-transfer/lab-db.zip" \
  --source "./实际的已校验快照.sqlite"
```

## 4. 仅全新空库 · 创建首位管理员

迁移成功的站点跳过本节。只有确实没有旧数据、需要新建站点时，在新机的交互式 Bash 终端执行。管理员用户名为 `labadmin`，密码在提示时输入，要求 8 至 128 位且同时含字母和数字。

```bash
(
  set -eu
  cd /opt/stacks/cipc-labequip
  existing=$(sudo find /var/lib/cipc-labequip-dockge/data -mindepth 1 -print -quit)
  [[ -z "$existing" ]] || { echo '目标目录已有数据，请先核对'; exit 1; }
  read -rsp '管理员初始密码：' BOOTSTRAP_ADMIN_PASSWORD
  echo
  [[ ${#BOOTSTRAP_ADMIN_PASSWORD} -ge 8 && ${#BOOTSTRAP_ADMIN_PASSWORD} -le 128 &&
     $BOOTSTRAP_ADMIN_PASSWORD == *[a-zA-Z]* && $BOOTSTRAP_ADMIN_PASSWORD == *[0-9]* ]] ||
    { echo '密码需为 8 至 128 位且同时含字母和数字'; exit 1; }
  export BOOTSTRAP_ADMIN_PASSWORD
  sudo --preserve-env=BOOTSTRAP_ADMIN_PASSWORD docker compose run --rm --no-deps \
    -e BOOTSTRAP_ADMIN_PASSWORD api sh -ec 'umask 077; exec node scripts/bootstrap-admin.mjs --username labadmin'
)
```

看到 `Created administrator labadmin` 后继续。

## 5. 新机 · 启动、验收和切换

在 Dockge 右上角菜单选择 **Scan Stacks Folder**（扫描栈目录），打开 `cipc-labequip` 后点击启动/部署。若列表里找不到栈，核对 `compose.yaml` 是否直接位于 `<实际 stacks 目录>/cipc-labequip/`。[Dockge 官方导入说明](https://github.com/louislam/dockge#can-i-manage-existing-stacks)

在新机执行主机检查。

```bash
cd /opt/stacks/cipc-labequip
sudo docker compose ps
sudo ss -ltnp '( sport = :5255 or sport = :4000 )'
curl -fsS http://127.0.0.1:5255/api/health
```

| 从哪里检查 | 通过条件 |
| --- | --- |
| 新机终端 | `api`、`web` 均为 `healthy`；`5255` 只绑定 `LAB_IP:5255` 和 `127.0.0.1:5255`；若显示 `0.0.0.0:5255`、`*:5255` 或 `[::]:5255`，先排查再验收；`4000` 只监听 `127.0.0.1`；健康响应含 `"status":"ok"` |
| 实验室 Wi-Fi | 以 `http://实际固定内网IP:5255` 打开首页并登录。迁移站点用原账号，核对第 3.2 节记下的设备与预约。若使用内网域名，再用域名测一次 |
| 其他校园 Wi-Fi | 访问同一入口的首页和 `/api/health`，两者均应无法连接或返回 `403` |
| 手机流量 | 关闭手机的 Wi-Fi 和 VPN，用流量重复上项。首页和健康接口均应无法连接或返回 `403` |

验收通过后，向师生提供新地址。停用旧机原访问入口（本次旧端口 `8080`）及指向旧机的代理，核对实验室域名已指向新机，让后续预约都写入同一个库。

**需要回退时**，若新机尚无需要保留的新业务记录，先停新栈，再恢复旧服务与原入口。若已有人在新机提交预约或修改数据，先停止两端写入，在新机用第 3 节的方法单独导出新库并核对新增记录，再决定如何回退。直接切回旧库会让这些新增记录在旧站缺失。

**回退窗口结束后**，确认新站稳定、正式备份已验证可恢复，并按实验室留存要求归档所需副本。再清理新旧两机 `~/cipc-transfer/` 中本次传输留下的未加密 ZIP。回退期间保留旧库和最终快照。

## 6. 上线后 · 备份与恢复

在新机栈目录做首次备份和巡检。

```bash
cd /opt/stacks/cipc-labequip
sudo docker compose exec -T api sh -ec 'umask 077; exec node scripts/backup-db.mjs'
sudo docker compose exec -T api node scripts/operations-check.mjs --api http://127.0.0.1:5255/api/health
```

备份命令打印 `Verified SQLite backup` 和快照路径。容器内的 `/backups` 对应宿主机 `/var/lib/cipc-labequip-dockge/backups`，默认保留最近 14 份该脚本生成的快照。巡检输出的整体 `status` 应为 `ok`。

旧机的定时器不会随数据库迁移。如需在新机每日备份，在 `sudo crontab -e` 中加入以下**一整行**。它按服务器本地时间 03:15 运行；用 `command -v docker` 核对可执行文件路径，并按实际 stacks 目录调整。

```cron
15 3 * * * cd /opt/stacks/cipc-labequip && /usr/bin/docker compose exec -T api sh -ec 'umask 077; exec node scripts/backup-db.mjs'
```

演练恢复时，可在新机用下面的命令。它把具名快照复制到临时目录，输出完整性检查结果和五项计数，默认自动清理临时副本。先用上一步备份输出的实际文件名替换示例。

```bash
sudo docker compose exec -T api node scripts/restore-drill.mjs --backup /backups/实际备份文件名.sqlite
```

将来换机也可以再次使用 `db-transfer.py export` 导出当时的整库 ZIP。Dockge 管理栈的生命周期；更新前务必在短维护窗口内先完成本次 SQLite 一致性备份并保留本站的 `.env`、`compose.yaml`、`nginx.conf.template` 与独立数据目录。日常小版本代码升级可使用 `scripts/upgrade-dockge.sh`（详见 `docs/TEACHER_UPGRADE_GUIDE_v1.6.2.md`），脚本仅替换 `./runtime` 并在失败时自动回滚并核验旧版，绝不会用旧备份自动覆盖现行生产库；如遇“自动恢复失败”或断电/`kill -9` 中断，重跑可能因残留 `.upgrade-dockge.lock`（退出码 `75`）或 `.upgrade-dockge-state`（退出码 `1`）中止：请先确认无运行中的升级进程、保留现场及 `/var/lib/cipc-labequip-dockge/data/`，若存在 `.upgrade-dockge-state` 则按手册“断电/中断现场恢复”先停 `web api`、严格校验后恢复 `prevRuntime` 至 `runtime`、执行 `docker compose up -d --force-recreate api web` 并核验健康接口与运行版本号后，再清理状态文件与锁目录（若仅残留锁目录且无状态文件，核验当前版本与健康接口正常后仅清理 `.upgrade-dockge.lock`）。此部署关闭了依赖宿主机 systemd 的网页一键升级。

## 7. 遇到问题时

| 现象 | 处理方法 |
| --- | --- |
| 导出提示“未能唯一确定生产库” | 核对正在使用的旧服务配置与宿主机挂载，按第 3.3 节使用 `--source`。留意脚本打印的源库绝对路径 |
| 导出提示文件已存在 | 为这一版快照换一个新文件名。传输、导入时使用同一个新名字 |
| 导入提示目录不存在或所有者不对 | 按第 2.2 节查看并创建缺少的目录。若现有目录的所有者有误，先确认路径、内容及实际用途，再由管理员将本站专用目录设为 `1000:1000` |
| 导入提示目标非空 | 保持栈停止，执行 `sudo ls -la /var/lib/cipc-labequip-dockge/data`。若只有误放的 ZIP，将它移回接收目录；若已有数据库、WAL、SHM 或其他未知文件，先保全整个目录并确认归属，再决定恢复目标。脚本不会覆盖现有数据 |
| 想先演练导入 | 可运行 `drill=$(mktemp -d)`，再从接收目录运行 `python3 db-transfer.py import lab-db.zip --data-dir "$drill"`。结果保存在这个私有目录，里面含完整业务数据。演练结束后显示并核对 `"$drill"` 的实际路径及内容；确认后只删除该演练库文件及其空目录。正式导入仍按第 3.5 节执行 |
| ZIP 格式、SHA-256 或计数校验失败 | 从旧机保留的最终 ZIP 重新传输。若原文件是单独的 SQLite 快照，按第 3.5 节末尾处理 |
| `web` 或 `api` 未健康 | 在新机栈目录执行 `sudo docker compose logs --tail=80 api web`。核对固定 IP 是否属于本机、5255/4000 是否已占用，以及数据目录权限 |
| 本机健康，实验室 Wi-Fi 打不开 | 核对 `LAB_WIFI_CIDR` 与客户端实际出口、无线客户端隔离和防火墙。若反而是校外能访问，暂缓交付，检查 FRP、端口转发以及是否有其他网络共用放行的源地址 |
