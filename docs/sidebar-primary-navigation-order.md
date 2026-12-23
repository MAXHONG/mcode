# Sidebar Primary Navigation Order

## 背景

WorkspaceSidebar 顶部主导航承载新建任务和几个主视图入口：自动化、插件市场、收藏夹、资料库、收件箱。自动化属于用户高频查看的任务型能力，紧邻新建任务；收藏夹和资料库都是查找已有内容的地方，放在一起，资料库紧跟在收藏夹下面；收件箱处理的是连接带来的消息，回复时常要查资料，放在资料库下面。Command Center 搜索在侧栏标题栏，不占主导航。

## 规范

桌面端和普通 Web（包括 Linux 网页版）的顶部主导航固定顺序为：

```text
New Task
  |
  v
Automations / 自动化
  |
  v
Plugins / 插件市场
  |
  v
Favorites / 收藏夹
  |
  v
Library / 资料库
  |
  v
Inbox / 收件箱（有授权收消息的账号时）
  |
  v
扩展导航条目（nav.primary，docs/plugins/extension-host.md §16.4）
  |
  v
Workspace task view switcher
```

手机 `/remote` 只保留新建任务和收件箱，其余入口都不显示：

```text
New Task
  |
  v
Inbox / 收件箱（电脑上有授权收消息的账号时）
  |
  v
Workspace task view switcher
```

收件箱入口的规则：

- 没有授权收消息的账号时不显示，读取失败或还没有读出来时也不显示。正停在收件箱页面时账号被移除：桌面端和普通 Web 留在原页，说明怎么连接；手机不能连接账号，回到任务列表。
- 右侧的数字是“需要回复”和“需要处理”里没看过的件数，0 不显示，超过 99 显示 99+。“知道就行”和“其他”不计入。

各入口的视觉样式、主题 token、按钮尺寸一致；打开对应主视图时用同一种选中态（`bg-selected` 和 `aria-pressed`）。
