# Ubuntu 校内局域网部署模板

此目录提供 Ubuntu 22.04/24.04 的局域网部署文件：

- `cipc-labequip-api.service`：Node.js API，只监听 `127.0.0.1:4000`；
- `compose.yaml`：Docker Nginx，监听局域网 `8080`；
- `nginx.conf`：静态页面、`/api` 代理和私有网段白名单；
- `cipc-labequip-backup.service/.timer`：每日 SQLite 一致性备份；
- `cipc-labequip-operations.service/.timer`：每 15 分钟检查 API、数据库、备份时效和磁盘。

完整的从零安装命令位于仓库根目录 [README](../../README.md)。建议老师严格按根 README 的顺序部署，不要混用 `deploy/vps/` 的公网 Caddy 配置。

## 固定边界

```text
校内电脑 -> Ubuntu:8080 -> Docker Nginx -> 127.0.0.1:4000 -> Node API -> SQLite
```

- 不配置公网域名或端口映射；
- API 4000 端口不对局域网开放；
- 生产单元不创建演示用户；
- 空数据库用 `scripts/bootstrap-admin.mjs` 初始化首个管理员；
- 数据位于 `/var/lib/cipc-labequip`，不随 Git 更新覆盖；
- Node.js 由 Ubuntu NodeSource 安装到 `/usr/bin/node`。

部署前需要把防火墙和 `nginx.conf` 白名单收窄到学校实际网段，并优先申请 DHCP 静态租约或校内 DNS 名称。

## 从 v1.3.0 快速升级到 v1.4.14

如果学校当前仍是 v1.3.0，最简单的方式是在 Ubuntu 服务器上直接运行公开仓库固定标签中的升级入口：

```bash
curl --fail --location --retry 3 --connect-timeout 10 \
  https://raw.githubusercontent.com/fluterain/CIPC-LabEquip-Hub-Public/v1.4.14/scripts/upgrade-lan-from-v1.3.sh \
  -o /tmp/upgrade-lan-from-v1.4.14.sh && \
sudo env UPDATE_REPOSITORY=fluterain/CIPC-LabEquip-Hub-Public bash /tmp/upgrade-lan-from-v1.4.14.sh v1.4.14
```

执行前确认当前 API 正常、服务器可访问 GitHub，并安排维护窗口；不要在升级期间重复执行。脚本会自动创建数据库一致性备份、校验 v1.4.14、运行候选检查、切换代码并重启服务。它只自动回滚代码 release，不自动回滚数据库；备份位于 `/var/lib/cipc-labequip/backups`。完整验收与失败处理见根目录 [发布、迁移与部署流程](../../docs/RELEASE_AND_MIGRATION.md#upgrade-v1-4-14)。

升级后快速确认：

```bash
node -p "require('/opt/cipc-labequip/current/package.json').version"
curl -fsS http://127.0.0.1:4000/api/health
curl -fsS http://127.0.0.1:8080/healthz
```

## 开发者一键升级通道（v1.4.0 及之后版本）

升级中心不是网页直接执行 shell 命令，而是“网页提交请求 + systemd 升级代理执行”。首次部署或升级到 v1.4.0 或之后版本时安装一次：

```bash
cd /opt/cipc-labequip/current
sudo install -d -o cipc-labequip -g cipc-labequip /var/lib/cipc-labequip/data/upgrade
sudo install -m 0644 deploy/lan/cipc-labequip-upgrade.service /etc/systemd/system/cipc-labequip-upgrade.service
sudo install -m 0644 deploy/lan/cipc-labequip-upgrade.path /etc/systemd/system/cipc-labequip-upgrade.path
sudo systemctl daemon-reload
sudo systemctl enable --now cipc-labequip-upgrade.path
```

以后登录开发者账号，打开“系统升级”：

1. 点击“检查更新”；
2. 阅读正式版本说明；
3. 点击“备份并升级”；
4. 等待任务状态变为完成。

升级代理会固定读取公开稳定版本对应的提交 SHA，创建 SQLite 快照，按提交下载版本并以运行账号执行测试，再切换 release、重启 API、重建 Web 容器和执行健康检查。任务带有并发锁，最长运行 15 分钟；失败请求会被隔离，失败时会尝试恢复上一代码 release；数据库不会自动回滚。

查看升级日志：

```bash
sudo systemctl status cipc-labequip-upgrade.service
sudo journalctl -u cipc-labequip-upgrade.service -n 100 --no-pager
cat /var/lib/cipc-labequip/data/upgrade/status.json
```

升级期间页面可能短暂显示网络错误，页面会自动轮询排队/执行状态，完成或失败后停止轮询。升级代理使用 root 运行是因为它需要切换 release、重启 systemd 服务和重建 Docker 容器；下载版本的语法检查和测试使用 `cipc-labequip` 运行账号，网页本身不会直接获得这些权限。
