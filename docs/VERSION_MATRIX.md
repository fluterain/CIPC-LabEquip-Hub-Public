# 版本与发布状态矩阵

核对日期：2026-12-30。

| 位置 | 版本 | 说明 |
| --- | --- | --- |
| 公开部署仓库 | `v1.6.0` | `main`、标签 `v1.6.0` 和正式 GitHub Release 发布于 `fluterain/CIPC-LabEquip-Hub-Public`；新增「设备预约」同级入口、收口考勤管理权限与普通老师分表隔离、升级「导入门禁记录」3楼/4楼双上传框并明示「最新 7 天 / 最新 30 天」口径。 |
| 当前开发分支 | `v1.6.0` | 与公开发布代码一致；工作区仅保留未纳入发布的本地历史资料。 |
| 学校机房环境（Dockge） | 可升级至 `v1.6.0` | 先在短维护窗口备份数据库，执行 [v1.6.0 老师服务器升级与考勤导入手册](TEACHER_UPGRADE_GUIDE_v1.6.0.md) 中的 `upgrade-dockge.sh v1.6.0` 一键升级。 |
| 公网测试环境 | 可通过系统升级同步至 `v1.6.0` | 保持现有数据与账号，通过开发者网页「系统升级」一键升级或手动脚本升至 `v1.6.0`。 |

老师应固定使用已发布标签，不要直接部署会变化的开发分支：

```bash
git clone --branch v1.6.0 --depth 1 \
  https://github.com/fluterain/CIPC-LabEquip-Hub-Public.git \
  /opt/cipc-labequip/current
```

已部署 Dockge 栈（5255 端口）的服务器请按 [v1.6.0 老师服务器升级与考勤导入手册](TEACHER_UPGRADE_GUIDE_v1.6.0.md) 一键升级；已部署 systemd（8080 端口）的环境可按 [发布、迁移与部署流程](RELEASE_AND_MIGRATION.md) 升级。数据库、备份、实际人员账号、服务器网段和本机凭据不从 GitHub 获取，必须按部署文档单独初始化或迁移。
