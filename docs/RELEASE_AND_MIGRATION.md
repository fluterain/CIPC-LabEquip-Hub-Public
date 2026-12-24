# 发布、迁移与部署流程

本文件用于把本地开发版交付给老师或其他部署人员。当前仓库同时保留公网 VPS 模板和校内局域网模板；老师的场景优先使用 `deploy/lan/`。

## 0. 发布前版本确认

在发布机器执行：

```bash
git status --short --branch
git fetch --prune origin
git branch -avv
git tag --sort=-creatordate | head
pnpm check
```

必须确认：

- 工作区没有未审查的改动；
- `pnpm check` 全部通过；
- 发布提交的 `package.json.version`、发布说明和 Git 标签一致；
- 生产版本、GitHub 默认分支和待发布版本的差异已记录在 `docs/VERSION_MATRIX.md`。

## 1. 老师首次部署（无旧生产数据）

### 1.1 准备主机

推荐一台长期运行的 Linux 主机，具备：

- Node.js 22–24；
- pnpm 9–11；
- Docker Compose；
- systemd；
- 校内网络中的稳定地址（DHCP 静态租约或校内 DNS）。

### 1.2 获取固定版本代码

不要直接使用会变化的开发分支。正式标签发布后执行；在标签尚未创建时，先使用老师指定的验收分支：

```bash
git clone --branch v1.3.0 --depth 1 https://github.com/fluterain/CIPC-LabEquip-Hub-Public.git /opt/cipc-labequip/source
sudo mkdir -p /opt/cipc-labequip/current
sudo rsync -a --delete /opt/cipc-labequip/source/ /opt/cipc-labequip/current/
cd /opt/cipc-labequip/current
pnpm install --frozen-lockfile
pnpm check
```

### 1.3 创建运行账号和数据目录

```bash
sudo useradd --system --home /var/lib/cipc-labequip \
  --shell /usr/sbin/nologin cipc-labequip
sudo install -d -o cipc-labequip -g cipc-labequip \
  /var/lib/cipc-labequip/data /var/lib/cipc-labequip/backups
```

### 1.4 安装局域网 API

```bash
sudo install -m 0644 \
  /opt/cipc-labequip/current/deploy/lan/cipc-labequip-api.service \
  /etc/systemd/system/cipc-labequip-api.service
sudo systemctl daemon-reload
```

生产单元默认不播种演示账号。若这是全新的空数据库，先设置一次性管理员密码并执行初始化脚本：

```bash
read -r -s BOOTSTRAP_ADMIN_PASSWORD
export BOOTSTRAP_ADMIN_PASSWORD
node /opt/cipc-labequip/current/scripts/bootstrap-admin.mjs \
  --data /var/lib/cipc-labequip/data/production.sqlite \
  --username labadmin \
  --display-name "实验室管理员"
unset BOOTSTRAP_ADMIN_PASSWORD
```

脚本只在数据库没有任何用户时执行，创建 `admin` 账号并立即完成首次改密；已有生产数据库不要重复执行。

初始化完成后启动 API：

```bash
sudo systemctl enable --now cipc-labequip-api.service
curl -fsS http://127.0.0.1:4000/api/health
```

### 1.5 启动局域网 Web 入口

```bash
sudo cp /opt/cipc-labequip/current/deploy/lan/compose.yaml \
  /opt/cipc-labequip/compose.yaml
sudo cp /opt/cipc-labequip/current/deploy/lan/nginx.conf \
  /opt/cipc-labequip/nginx.conf
# 将示例 allow 192.168.10.0/24 改成学校实际网段
sudoedit /opt/cipc-labequip/nginx.conf
cd /opt/cipc-labequip
sudo docker compose up -d --force-recreate web
curl -fsS http://127.0.0.1:8080/healthz
```

访问地址：

```text
http://<主机内网IP>:8080
```

如果配置了校内 DNS，则使用固定名称，例如：

```text
http://labequip.school.lan:8080
```

### 1.6 防火墙和网络

只允许实际实验室网段访问 8080；4000 不对外开放。示例：

```bash
sudo ufw default deny incoming
sudo ufw default allow outgoing
sudo ufw allow from 192.168.10.0/24 to any port 8080 proto tcp
sudo ufw enable
```

同时在 `deploy/lan/nginx.conf` 中补充实际网段的 `allow` 规则。若校园网启用了无线隔离或 VLAN 隔离，需要由网络管理员确认客户端能访问服务器。

## 2. 从旧机器迁移生产数据

### 2.1 旧机器创建一致性快照

不要直接复制 WAL 模式下正在运行的单独 `.sqlite` 主文件。旧机器执行：

```bash
cd /opt/cipc-labequip/current
sudo -u cipc-labequip node scripts/backup-db.mjs \
  --data /var/lib/cipc-labequip/data/production.sqlite \
  --output-dir /var/lib/cipc-labequip/backups \
  --keep 14
```

查看最新快照并记录文件名：

```bash
ls -lht /var/lib/cipc-labequip/backups | head
```

### 2.2 将快照传到新机器

```bash
scp /var/lib/cipc-labequip/backups/<BACKUP.sqlite> \
  <new-host>:/tmp/<BACKUP.sqlite>
```

### 2.3 新机器安装并验证快照

```bash
cd /opt/cipc-labequip/current
sudo -u cipc-labequip node scripts/restore-drill.mjs \
  --backup /tmp/<BACKUP.sqlite>
```

确认输出中的完整性检查和关键表检查均为 `ok` 后，再安装数据库：

```bash
# 进入维护窗口，先停止 Web 写入入口和 API
cd /opt/cipc-labequip
sudo docker compose stop web
sudo systemctl stop cipc-labequip-api.service

# 若新机器已有数据库，先保留一份回滚快照
if [ -f /var/lib/cipc-labequip/data/production.sqlite ]; then
  sudo -u cipc-labequip /usr/bin/node \
    /opt/cipc-labequip/current/scripts/backup-db.mjs \
    --data /var/lib/cipc-labequip/data/production.sqlite \
    --output-dir /var/lib/cipc-labequip/backups --keep 14
fi

sudo install -o cipc-labequip -g cipc-labequip -m 0600 \
  /tmp/<BACKUP.sqlite> \
  /var/lib/cipc-labequip/data/production.sqlite
sudo rm -f \
  /var/lib/cipc-labequip/data/production.sqlite-wal \
  /var/lib/cipc-labequip/data/production.sqlite-shm
sudo systemctl start cipc-labequip-api.service
sudo docker compose start web
curl -fsS http://127.0.0.1:4000/api/health
curl -fsS http://127.0.0.1:8080/api/health
```

## 3. 生产发布新代码

1. 先执行数据库备份。
2. 保留当前 release 目录和回滚指针。
3. 将新标签导出到新的 release 目录，不覆盖旧目录。
4. 执行 `pnpm install --frozen-lockfile` 和 `pnpm check`。
5. 切换 `current` 指针。
6. 重启 API，重建 Web 容器。
7. 执行本机和局域网健康检查。

示例（将 `vX.Y.Z` 替换为实际新标签）：

```bash
VERSION=vX.Y.Z
cd /opt/cipc-labequip/current
git fetch --tags --prune
git rev-parse --verify "refs/tags/$VERSION"

sudo install -d /opt/cipc-labequip/releases
sudo systemctl stop cipc-labequip-api.service
cd /opt/cipc-labequip
sudo docker compose stop web
sudo cp -a /opt/cipc-labequip/current \
  /opt/cipc-labequip/releases/pre-$VERSION-$(date -u +%Y%m%dT%H%M%SZ)

cd /opt/cipc-labequip/current
git checkout --detach "$VERSION"
pnpm install --frozen-lockfile
pnpm check

sudo systemctl start cipc-labequip-api.service
cd /opt/cipc-labequip
sudo docker compose up -d --force-recreate web
curl -fsS http://127.0.0.1:4000/api/health
curl -fsS http://127.0.0.1:8080/healthz
```

## 4. 回滚

代码回滚与数据库回滚分开处理：

- 代码异常：恢复上一 release，重启 API 和 Web；
- 数据异常：停止 API，先创建当前数据库快照，再按备份恢复步骤安装经验证的快照；
- 回滚完成后重新检查 `/api/health`、登录、设备列表和预约数据。

不要为了回滚代码删除生产数据库。

## 5. 公开仓库前检查

```bash
git status --short
git ls-files | rg '(^|/)(\.env|.*\.sqlite|.*\.sqlite-wal|.*\.sqlite-shm)$' || true
rg -n -i 'BEGIN (RSA|OPENSSH|EC) PRIVATE|api[_-]?key|access[_-]?token|secret|password|123456|真实域名|真实姓名' \
  --glob '!pnpm-lock.yaml' .
pnpm check
git diff --check
```

公开前必须另外人工确认：

- `docs/ACCOUNT_DIRECTORY.md` 和 `apps/api/lib/database.mjs` 中是否仍含真实人员姓名、可识别用户名；
- `.env.example`、Compose 默认值和 systemd 配置是否都只是开发占位值；
- 生产域名、Cloudflare/Caddy 配置是否确实允许公开；
- 生产数据库、备份、临时密码和私钥没有进入 Git 历史；
- 发布标签对应的提交已经推送，并且老师能从标签复现部署。

<a id="update-repository"></a>

## 已有部署的更新仓库设置

公开更新仓库为 `fluterain/CIPC-LabEquip-Hub-Public`。已有部署和使用原版 `v1.4.14` 标签新装的主机，需要同时配置 API 服务（检查版本）和升级服务（下载并安装）。使用自有发布仓库的站点请保留其仓库配置。

在两个服务均已安装、没有正在运行或排队的升级任务时，分别用 `sudo systemctl edit cipc-labequip-api.service` 和 `sudo systemctl edit cipc-labequip-upgrade.service` 在各自的覆盖配置中加入：

```ini
[Service]
Environment="UPDATE_REPOSITORY=fluterain/CIPC-LabEquip-Hub-Public"
```

在维护窗口运行 `sudo systemctl daemon-reload` 和 `sudo systemctl restart cipc-labequip-api.service`。升级服务会在下次任务启动时读取新配置。执行以下只读检查，两行均应显示同一个新仓库，再到网页点“检查更新”：

```bash
for unit in cipc-labequip-api.service cipc-labequip-upgrade.service; do
  systemctl show "$unit" --property=Environment --value | tr ' ' '\n' | grep '^UPDATE_REPOSITORY='
done
```

原版网页生成的手动命令仍使用发布时写入的地址。在使用修正版网页前，手动升级请用下节明确指定仓库的命令。

<a id="upgrade-v1-4-14"></a>

## v1.3.0 一键升级到 v1.4.14

这是给已经部署 v1.3.0 的学校环境准备的最短路径。请**直接在 Ubuntu 生产服务器上执行**，不要在自己的电脑上执行。命令从公开仓库的固定 `v1.4.14` 标签下载升级入口，脚本会再次解析并校验标签对应的提交 SHA，然后交给 v1.4.14 升级代理完成备份、候选包检查、停机切换和健康检查。

升级前请确认：服务器能访问 `github.com` 和 `api.github.com`；当前没有其他升级任务；已预留约 15 分钟维护窗口；不要删除 `/var/lib/cipc-labequip`。先做只读检查：

```bash
readlink -f /opt/cipc-labequip/current
node -p "require('/opt/cipc-labequip/current/package.json').version"
sudo systemctl status cipc-labequip-api.service --no-pager
sudo test -f /var/lib/cipc-labequip/data/production.sqlite && echo "数据库文件存在"
```

确认无误后执行下面这一条（无需进入 Git 仓库、无需手动 `git fetch`，也不会把生产目录切换到开发分支）：

```bash
curl --fail --location --retry 3 --connect-timeout 10 \
  https://raw.githubusercontent.com/fluterain/CIPC-LabEquip-Hub-Public/v1.4.14/scripts/upgrade-lan-from-v1.3.sh \
  -o /tmp/upgrade-lan-from-v1.4.14.sh && \
sudo env UPDATE_REPOSITORY=fluterain/CIPC-LabEquip-Hub-Public bash /tmp/upgrade-lan-from-v1.4.14.sh v1.4.14
```

脚本默认路径是 `/opt/cipc-labequip`、数据目录是 `/var/lib/cipc-labequip`；如果学校安装时使用了其他路径，可在命令前通过已安装升级服务的允许环境变量配置，或先按本目录的部署说明调整。脚本使用系统锁防止并行执行，失败时尝试恢复上一份**代码 release**；数据库不会自动降级，升级前生成的 SQLite/WAL 快照会保留在 `/var/lib/cipc-labequip/backups`，不能把代码回滚当成数据库回滚。

升级完成后执行验收：

```bash
readlink -f /opt/cipc-labequip/current
node -p "require('/opt/cipc-labequip/current/package.json').version"
sudo systemctl status cipc-labequip-api.service --no-pager
sudo docker compose -f /opt/cipc-labequip/compose.yaml ps
curl -fsS http://127.0.0.1:4000/api/health
curl -fsS http://127.0.0.1:8080/healthz
```

两条版本检查都应显示 `1.4.14`（`readlink` 指向包含该版本的 release），健康接口应返回成功。升级期间页面短暂显示网络错误属于正常现象；不要重复点击或并行再次执行脚本，先查看状态和日志：

```bash
cat /var/lib/cipc-labequip/data/upgrade/status.json
sudo journalctl -u cipc-labequip-upgrade.service -n 120 --no-pager
```

如果状态为失败，先保留日志和 `/var/lib/cipc-labequip/backups`，不要删除当前/上一 release；代码回滚由代理自动尝试，数据库恢复必须依据备份恢复流程单独执行。升级成功后，开发者进入“成员与权限 → 系统升级”即可检查后续稳定版。

已部署 v1.4.10–v1.4.13 的环境也可使用同一命令；命令中的目标标签保持为 `v1.4.14`。

生产 v1.4.13 的旧升级单元应重新安装带 `--flock-held` 的 v1.4.14 单元，避免外层 flock 与代理内部锁重复：

```bash
cd /opt/cipc-labequip/current
sudo install -m 0644 deploy/lan/cipc-labequip-upgrade.service /etc/systemd/system/cipc-labequip-upgrade.service
sudo systemctl daemon-reload
sudo systemctl restart cipc-labequip-upgrade.path
```

## v1.4.11 交互式使用指南与 Safari 修复

v1.4.11 的“边做边学”直接复用正式版本的页面、样式、表单和交互，只替换为严格隔离的内存数据适配器。普通用户、管理员和开发者分别看到对应教程；系统升级课程只模拟流程，不执行真实部署。

Safari/WebKit 下，教程的两层演示 iframe 同时启用 `allow-scripts` 以保留宿主事件处理；子文档仍由 `script-src 'none'`、`connect-src 'none'`、`form-action 'none'` 和脚本剥离保护，所有业务请求强制进入内存适配器。公网生产仍保持 v1.4.10，本版本可先在测试环境验证。

## v1.4.10 检查更新入口优化

v1.4.10 将“检查更新”从普通灰色按钮升级为带同步图标和辅助说明的主操作按钮。请求期间按钮显示“正在检查…”、旋转状态和 `aria-busy`，移动端改为通栏显示。公网生产保持 v1.4.9，便于直接从页面测试“备份并升级”到本版。

## v1.4.9 前端缓存版本修复

v1.4.9 将 Web 的 CSS/JavaScript 资源查询版本同步到发布版本，避免浏览器继续复用旧的 `app.js`，从而确保 v1.4.8 的手动升级显示修复立即生效。

## v1.4.8 手动升级版本显示修复

v1.4.8 修复系统升级页面在尚未检查更新时把手动命令错误回退到旧版本的问题。现在必须先点击“检查更新”，页面只会为确实可升级的稳定版本生成命令；已经是最新版本时不会提供误导性的可执行命令。

## v1.4.7 超时恢复与绑定校验

v1.4.7 修复 systemd 超时后 `running` 状态残留的问题，并在升级前重新校验版本标签与提交 SHA 的绑定关系。升级单元同时使用 `flock`，失败状态会保留当前版本、目标标签和提交 SHA。

## v1.4.6 升级链路说明

v1.4.6 会在检查更新时记录目标提交 SHA；升级代理按该 SHA 下载代码，而不是重新解析可变标签。升级任务使用独立锁，失败请求会被隔离，systemd 单元最长允许运行 15 分钟。升级状态页面会在排队和执行期间自动刷新。

升级代理仍只回滚代码 release，不自动回滚 SQLite 数据。涉及数据库迁移的版本，必须保留升级前快照并按恢复演练流程执行。

## 开发者升级中心（v1.4.0 起）

学校部署升级到 v1.4.0 后，可以安装一次升级代理：

```bash
cd /opt/cipc-labequip/current
sudo install -d -o cipc-labequip -g cipc-labequip /var/lib/cipc-labequip/data/upgrade
sudo install -m 0644 deploy/lan/cipc-labequip-upgrade.service /etc/systemd/system/cipc-labequip-upgrade.service
sudo install -m 0644 deploy/lan/cipc-labequip-upgrade.path /etc/systemd/system/cipc-labequip-upgrade.path
sudo systemctl daemon-reload
sudo systemctl enable --now cipc-labequip-upgrade.path
```

安装后，开发者进入“系统升级”页面即可检查稳定版并提交升级。服务器上的 `cipc-labequip-upgrade.path` 监听升级请求，`cipc-labequip-upgrade.service` 负责：

- 校验目标版本是公开仓库的稳定标签；
- 创建经过完整性检查的数据库快照；
- 下载版本并运行语法检查和全量测试；
- 停止服务、切换 release、启动 API、重建 Web；
- 检查 API、Nginx 和数据库；
- 失败时恢复上一代码 release，并把结果写入 `status.json`。

升级代理不删除数据库，也不执行数据库降级。网页升级期间如果暂时显示网络错误，刷新页面查看任务状态即可。若代理安装不完整，系统升级页面会显示“升级服务未配置”，不影响原有业务。
