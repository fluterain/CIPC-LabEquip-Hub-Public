# 版本与发布状态矩阵

核对日期：2026-12-25。

| 位置 | 版本 | 说明 |
| --- | --- | --- |
| 公开部署仓库 | `v1.5.1` | `main`、标签 `v1.5.1` 和正式 GitHub Release 发布于 `fluterain/CIPC-LabEquip-Hub-Public`；含日常工作台分离、按需统计、超长区间汇总、Dockge 故障恢复与符号链接入口修复。 |
| 当前开发分支 | `v1.5.1` | 与公开发布代码一致；工作区仅保留未纳入发布的本地历史资料。 |
| 学校机房环境（Dockge） | 可升级至 `v1.5.1` | 先在短维护窗口备份数据库，执行 [v1.5.1 老师服务器升级与考勤导入手册](TEACHER_UPGRADE_GUIDE_v1.5.1.md) 中的 `upgrade-dockge.sh v1.5.1` 一键升级。 |
| 公网测试环境 | 待升级（当前 `v1.5.0`） | 保持现有数据与账号，按需执行 systemd 升级链路升至 `v1.5.1`。 |

老师应固定使用已发布标签，不要直接部署会变化的开发分支：

```bash
git clone --branch v1.5.1 --depth 1 \
  https://github.com/fluterain/CIPC-LabEquip-Hub-Public.git \
  /opt/cipc-labequip/current
```

已部署 Dockge 栈（5255 端口）的服务器请按 [v1.5.1 老师服务器升级与考勤导入手册](TEACHER_UPGRADE_GUIDE_v1.5.1.md) 一键升级；已部署 systemd（8080 端口）的环境可按 [发布、迁移与部署流程](RELEASE_AND_MIGRATION.md) 升级。数据库、备份、实际人员账号、服务器网段和本机凭据不从 GitHub 获取，必须按部署文档单独初始化或迁移。
