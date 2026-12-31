# 版本与发布状态矩阵

核对日期：2026-12-31。

| 位置 | 版本 | 说明 |
| --- | --- | --- |
| 公开部署仓库 | `v1.6.2` | `main`、标签 `v1.6.2` 和正式 GitHub Release 发布于 `fluterain/CIPC-LabEquip-Hub-Public`；在 `v1.6.1` 基础上完成年终汇报界面调整：平台统一更名为「实验室管理平台」、将「运行统计」移至左侧导航首位（「日常工作台」之前）并设为所有角色登录后默认首页。 |
| 当前开发分支 | `v1.6.2` | 与公开发布代码一致；工作区仅保留未纳入发布的本地历史资料。 |
| 学校机房环境（Dockge） | 推荐升级至 `v1.6.2` | 先在短维护窗口备份数据库，执行 [v1.6.2 老师服务器升级与考勤导入手册](TEACHER_UPGRADE_GUIDE_v1.6.2.md) 中的安全一键升级命令，并按提示确认 `nginx.conf.template` 已配置 `client_max_body_size 16m;`。 |
| 公网测试环境 | 可通过系统升级同步至 `v1.6.2` | 保持现有数据与账号，通过开发者网页「系统升级」一键升级或手动脚本升至 `v1.6.2`。 |

老师应固定使用已发布标签，不要直接部署会变化的开发分支：

```bash
git clone --branch v1.6.2 --depth 1 \
  https://github.com/fluterain/CIPC-LabEquip-Hub-Public.git \
  /opt/cipc-labequip/current
```

已部署 Dockge 栈（5255 端口）的服务器请按 [v1.6.2 老师服务器升级与考勤导入手册](TEACHER_UPGRADE_GUIDE_v1.6.2.md) 一键升级；已部署 systemd（8080 端口）的环境可按 [发布、迁移与部署流程](RELEASE_AND_MIGRATION.md) 升级。数据库、备份、实际人员账号、服务器网段和本机凭据不从 GitHub 获取，必须按部署文档单独初始化或迁移。
