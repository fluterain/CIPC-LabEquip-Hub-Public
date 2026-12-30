# 版本与发布状态矩阵

核对日期：2026-12-30。

| 位置 | 版本 | 说明 |
| --- | --- | --- |
| 公开部署仓库 | `v1.6.1` | `main`、标签 `v1.6.1` 和正式 GitHub Release 发布于 `fluterain/CIPC-LabEquip-Hub-Public`；在 `v1.6.0` 基础上完成独立代码与安全审计修复：多对多导师账号绑定与换导师即时撤权、同名账号严格隔离、跨账号退出 DOM/文件深度清理、Nginx 16 MB 上传支持、双门禁上传取消与未来日期隔离、严格门禁表头校验及文档一致性对齐。 |
| 当前开发分支 | `v1.6.1` | 与公开发布代码一致；工作区仅保留未纳入发布的本地历史资料。 |
| 学校机房环境（Dockge） | 推荐升级至 `v1.6.1` | 先在短维护窗口备份数据库，执行 [v1.6.1 老师服务器升级与考勤导入手册](TEACHER_UPGRADE_GUIDE_v1.6.1.md) 中的安全一键升级命令，并按提示确认 `nginx.conf.template` 已配置 `client_max_body_size 16m;`。 |
| 公网测试环境 | 可通过系统升级同步至 `v1.6.1` | 保持现有数据与账号，通过开发者网页「系统升级」一键升级或手动脚本升至 `v1.6.1`。 |

老师应固定使用已发布标签，不要直接部署会变化的开发分支：

```bash
git clone --branch v1.6.1 --depth 1 \
  https://github.com/fluterain/CIPC-LabEquip-Hub-Public.git \
  /opt/cipc-labequip/current
```

已部署 Dockge 栈（5255 端口）的服务器请按 [v1.6.1 老师服务器升级与考勤导入手册](TEACHER_UPGRADE_GUIDE_v1.6.1.md) 一键升级；已部署 systemd（8080 端口）的环境可按 [发布、迁移与部署流程](RELEASE_AND_MIGRATION.md) 升级。数据库、备份、实际人员账号、服务器网段和本机凭据不从 GitHub 获取，必须按部署文档单独初始化或迁移。
