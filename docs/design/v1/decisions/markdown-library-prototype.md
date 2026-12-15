# Markdown 会话库

「设置 → 会话复用」显示会话库路径，位置菜单提供「更改位置…」，见[会话库设置](markdown-library-settings.md)。
路径旁沿用资料页的无边框文件夹图标，点击即可在 Finder 或 Windows 文件资源管理器中打开整个库。
路径为只读文字，悬停可查看完整位置，只有文件夹图标可以打开。更改位置时选择父目录，再确认迁移到其中的
`Catch Sessions`。项目标题右侧的阅读入口与项目操作位置见
[Markdown 阅读入口与项目操作](markdown-reader-actions.md)。
会话详情不再提供重复的「打开 Markdown」菜单；页面阅读入口统一见
[会话库阅读入口](library-entry-unification.md)。

迁移由持有写锁的引擎执行。它逐份复制并校验当前登记的文件，再切换位置，最后清理旧副本。
手工修改的文件按磁盘原文复制到新位置，同时保留旧位置的原件。另放入目录的文件留在原处。

## 隔离验证

在工作树根目录执行以下命令。开发服务器复制设计样本到自己的临时 home，测试覆盖三个入口、文件逐份迁移和迁移后新增消息的自动更新。

```sh
CARGO_PROFILE_DEV_DEBUG=0 CARGO_INCREMENTAL=0 cargo build -p catch-dev-server
CATCH_DEV_SERVER="$PWD/target/debug/catch-dev-server" \
  pnpm --filter @catch/desktop-ui e2e:engine markdown-library --project=design --project=design-webkit
```

桌面版首次启动时，在当前 Catch 数据目录下创建 `Catch Sessions`。新安装和升级走同一流程。
原有清单继续使用已选的库位置；默认目录如被占用，采用带编号的新目录。
CLI 继续更新已配置的库。引擎在清单中维护相对路径、内容摘要和生成状态。
Markdown 展示主会话原文，沿用 Catch 的脱敏规则；Markdown 会话库不提供工具记录入口，见[Markdown 会话阅读](markdown-reader.md)。

设置页显示生成进度，首轮包含可生成的历史会话，之后随同步更新。首个文件生成后即可阅读。
「暂停生成」保留已有文件和阅读入口，重启后仍然有效。「继续生成」会补上暂停期间的变化。
