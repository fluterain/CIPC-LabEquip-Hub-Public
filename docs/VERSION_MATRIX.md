# 版本与发布状态矩阵

核对日期：2026-12-31。

| 位置 | 版本 | 说明 |
| --- | --- | --- |
| 公开部署仓库 | `v1.6.3` | `main`、标签 `v1.6.3` 和正式 GitHub Release 发布于 `fluterain/CIPC-LabEquip-Hub-Public`；在 `v1.6.2` 基础上优化考勤报表、门禁日志与操作审计筛选栏中的「从 / 到」日期选择器布局为同行水平居中对齐。 |
| 当前开发分支 | `v1.6.3` | 与公开发布代码一致；工作区仅保留未纳入发布的本地历史资料。 |
| 学校机房环境（Dockge） | 推荐升级至 `v1.6.3` | 先在短维护窗口备份数据库，执行 `upgrade-dockge.sh v1.6.3` 一键升级（步骤详见 [老师服务器升级与考勤导入手册](TEACHER_UPGRADE_GUIDE_v1.6.2.md)）。 |
| 公网测试环境 | 已同步至 `v1.6.3` | 保持现有数据与账号，通过官方升级代理升至 `v1.6.3`。 |

老师应固定使用已发布标签，不要直接部署会变化的开发分支：

```bash
git clone --branch v1.6.3 --depth 1 \
  https://github.com/fluterain/CIPC-LabEquip-Hub-Public.git \
  /opt/cipc-labequip/current
```

已部署 Dockge 栈（5255 端口）的服务器请按 [v1.6.2 老师服务器升级与考勤导入手册](TEACHER_UPGRADE_GUIDE_v1.6.2.md) 一键升级；已部署 systemd（8080 端口）的环境可按 [发布、迁移与部署流程](RELEASE_AND_MIGRATION.md) 升级。数据库、备份、实际人员账号、服务器网段和本机凭据不从 GitHub 获取，必须按部署文档单独初始化或迁移。
