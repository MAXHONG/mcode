/**
 * 插件连接器的文案。由 i18n/locales 的中英两份文案展开合并，两份的 key 和顺序一致；
 * 其他语言没有这些 key，按 localeMessages 的规则显示英文。
 */
export const connectorPluginMessagesZhCN = {
  "connections.plugins.title": "插件里的连接器",
  "connections.plugins.intro":
    "用来接入更多产品，不是 Mcode 自带的。看过说明并允许之后，才能登录使用。",
  "connections.plugins.empty": "还要连接别的产品？在插件市场装好它的连接器，就会出现在这一页。",
  "connections.plugins.openStore": "去插件市场看看",
  "connections.plugins.loading": "正在读取已安装的插件…",
  "connections.plugins.loadFailed": "没有读到插件的状态。{reason}",
  "connections.plugins.chip": "来自插件",
  "connections.plugins.unnamed": "插件里的连接器",
  "connections.plugins.installed": "{names}装好了，还差一步：看过说明并允许之后，就能登录使用。",
  "connections.plugins.updated": "{names}更新后有变化，你重新允许之前不会运行。",
  "connections.plugins.goReview": "去看说明",
  "connections.plugins.meta.author": "作者：{name}",
  "connections.plugins.meta.noAuthor": "没有写明作者",
  "connections.plugins.meta.marketplace": "来自插件市场“{name}”",
  "connections.plugins.meta.local": "来自这台电脑上的文件夹",
  "connections.plugins.meta.reason": "说明：{reason}",
  "connections.plugins.state.pending": "等你允许",
  "connections.plugins.state.changed": "要重新允许",
  "connections.plugins.state.declined": "没有允许",
  "connections.plugins.state.allowed": "已允许",
  "connections.plugins.state.disabled": "插件已停用",
  "connections.plugins.state.incompatible": "版本不合适",
  "connections.plugins.state.invalid": "不能使用",
  "connections.plugins.state.revoked": "市场已停用",
  "connections.plugins.note.pending": "还不能用。先看看它是谁做的、能做什么，再决定要不要允许。",
  "connections.plugins.note.changed.more": "更新之后它要的更多了。你重新允许之前不会运行。",
  "connections.plugins.note.changed.author": "插件换了作者。你重新允许之前不会运行。",
  "connections.plugins.note.changed.other": "插件有了变化。你重新允许之前不会运行。",
  "connections.plugins.note.declined": "你没有允许它，它不会运行。改变主意时可以重新决定。",
  "connections.plugins.note.allowed": "已经允许，正在准备。",
  "connections.plugins.note.disabled": "插件停用了，它不会运行。重新启用插件后可以接着用。",
  "connections.plugins.note.disabledUsed":
    "插件停用了，它已经停止运行。账号和已同步的文档都还在，重新启用插件后接着用。",
  "connections.plugins.note.uninstalled":
    "插件已经卸载，登录信息也删除了。文档还在资料库里，不再更新。装回插件并重新登录后接着用；不需要了可以移除账号，到时再选文档删不删。",
  "connections.plugins.note.incompatible": "它和现在的 Mcode 版本不合适，不会运行。",
  "connections.plugins.note.invalid":
    "这个插件有问题，不会运行。请更新插件；还是不行时联系插件作者。",
  "connections.plugins.note.revoked":
    "插件市场停用了这个版本，它已经停止运行。请更新插件；没有新版本时建议卸载。",
  "connections.plugins.action.review": "看说明并决定",
  "connections.plugins.action.reconsider": "重新决定",
  "connections.plugins.action.view": "查看权限",
  "connections.plugins.action.manage": "去插件管理",
  "connections.plugins.action.store": "去插件市场",
  "connections.plugins.review.title": "允许“{name}”运行吗？",
  "connections.plugins.review.changedTitle": "“{name}”变了，还允许它运行吗？",
  "connections.plugins.review.allowedTitle": "“{name}”的权限",
  "connections.plugins.review.protection":
    "它是插件带来的程序，不是 Mcode 自带的。Mcode 不让它读写电脑上的其他文件，也不让它启动别的程序；但限制不了它联网，也限制不了它连接这台电脑上的其他服务。只允许你信得过的。",
  "connections.plugins.review.replaced": "插件刚刚又变了。下面是新的内容，请重新看一遍。",
  "connections.plugins.review.gone": "插件刚刚有了变化，现在不能做决定。请看它最新的状态。",
  "connections.plugins.change.title": "和上次允许时相比：",
  "connections.plugins.change.author": "作者换了。原来：{before}；现在：{after}。",
  "connections.plugins.change.noAuthor": "没有写明",
  "connections.plugins.change.grants": "多了权限：{names}。",
  "connections.plugins.change.hosts": "多了会连接的地方：{names}。",
  "connections.plugins.change.anyHost": "由你填写的地址",
  "connections.plugins.change.search": "多了一件事：提问时会把检索词发给{name}自己的搜索。",
  "connections.plugins.change.files": "内容变了。",
  "connections.plugins.change.unsure": "不清楚为什么会变时，先不要允许。",
  "connections.plugins.change.added": "新增",
  "connections.plugins.fact.author": "谁做的",
  "connections.plugins.fact.source": "从哪来",
  "connections.plugins.fact.plugin": "插件",
  "connections.plugins.fact.checks": "多久检查",
  "connections.plugins.fact.login": "登录信息",
  "connections.plugins.fact.unknown": "没有写明",
  "connections.plugins.fact.marketplace": "插件市场“{name}”",
  "connections.plugins.fact.local": "这台电脑上的文件夹",
  "connections.plugins.signature.checked": "下载时核对过 Mcode 的签名，和 Mcode 发布的一样。",
  "connections.plugins.signature.modified":
    "下载时和 Mcode 发布的一样，但装好以后内容被改过。建议卸载后重新安装。",
  "connections.plugins.signature.none": "这个市场没有签名可以核对，Mcode 也没有核实过作者。",
  "connections.plugins.signature.local": "没有签名可以核对，Mcode 也没有核实过作者。",
  "connections.plugins.checks.hourly": "大约每 1 小时检查一次有没有新的和改过的文档。",
  "connections.plugins.checks.hours": "大约每 {count} 小时检查一次有没有新的和改过的文档。",
  "connections.plugins.checks.minutes": "大约每 {count} 分钟检查一次有没有新的和改过的文档。",
  "connections.plugins.login.stored": "加密后存在这台电脑上，Mcode 不会上传。",
  "connections.plugins.login.scope": "它只能拿到自己的登录信息，拿不到钉钉、飞书和其他连接器的。",
  "connections.plugins.documents.readOnly": "Mcode 只用它读文档，AI 改不了里面的内容。",
  "connections.plugins.messages.none": "它不收发消息。",
  "connections.plugins.messages.receive": "它能收消息，不能发消息。",
  "connections.plugins.messages.send":
    "它能收消息，也能用你的名义发消息。在 Mcode 里发，每次都要你确认，除非你为某个会话设置了自动回复；它如果自己去发，Mcode 拦不住。",
  "connections.plugins.grants.title": "它能做什么",
  "connections.plugins.grants.optional": "登录时可以只同意其中一部分。",
  "connections.plugins.grants.send": "能替你发消息",
  "connections.plugins.search.title": "提问时把检索词发给{name}",
  "connections.plugins.search.description":
    "文档太多、不能逐篇打开时，会把检索词发给{name}自己的搜索，用来决定先看哪几篇。检索词由 AI 按你的问题挑选，可能包括它在其他文档里查到的词。登录后默认打开，可以在账号的同步设置里关闭。",
  "connections.plugins.hosts.title": "它会连接哪里",
  "connections.plugins.hosts.declared": "这是作者自己写的，Mcode 不能保证它只连接这些地方。",
  "connections.plugins.hosts.any": "由你填写的地址",
  "connections.plugins.hosts.none": "插件没有写明它会连接哪里。",
  "connections.plugins.decide.allow": "允许",
  "connections.plugins.decide.decline": "不允许",
  "connections.plugins.revoke.confirm": "收回允许",
  "connections.plugins.revoke.unused": "收回之后它不能再运行，重新允许后才能登录。",
  "connections.plugins.revoke.used":
    "收回之后它会立即停止运行。账号和已同步的文档都留着，重新允许后接着用。",
  "connections.plugins.uninstall.accounts":
    "有 {count} 个账号是用这个插件登录的：{names}。卸载时会一起移除，并删除这台电脑上的登录信息。",
  "connections.plugins.uninstall.account": "{name}（{organization}）",
  "connections.plugins.uninstall.elsewhere":
    "这个插件带有连接器。用它登录的账号会退出，登录信息会删除；已同步的文档会留在资料库里，不再更新。",
  "connections.plugins.uninstall.separator": "；",
  "connections.plugins.uninstall.messages": "收件箱里这些账号的消息、事项和草稿也会一起删除。",
  "connections.plugins.uninstall.failed": "账号没有全部移除，所以还没有卸载。{reason}",
  "connections.plugins.loginCutOff": "插件停用或更新时，登录中断了。可以重新登录。",
  "connections.plugins.unverifiedNote":
    "这个连接器来自插件，Mcode 没有用真实账号验证过，实际使用时可能会出错。",
  "connections.account.stopped": "没有在运行",
  "connections.issue.connector-disabled":
    "这个连接器现在没有运行：插件停用了、卸载了，或者在等你允许。请到设置 › 连接里处理。",
  "connections.issue.connector-disabled.crashed":
    "连接器接连几次自己退出，先停下来了。一直这样时，请更新插件或联系它的作者。",
  "connections.issue.connector-disabled.unresponsive":
    "连接器一直没有反应，先停下来了。一直这样时，请更新插件或联系它的作者。",
  "connections.issue.connector-disabled.invalid-output":
    "连接器给出的内容不对，先停下来了。一直这样时，请更新插件或联系它的作者。",
  "connections.issue.connector-disabled.too-much-memory":
    "连接器接连几次占用太多内存，先停下来了。一直这样时，请更新插件或联系它的作者。",
  "connections.issue.connector-failed":
    "连接器自己出错了，不是平台的问题。一直这样时，请更新插件或联系它的作者。",
  "connections.issue.connector-failed.crashed":
    "连接器自己退出了，不是平台的问题。一直这样时，请更新插件或联系它的作者。",
  "connections.issue.connector-failed.unresponsive":
    "连接器没有反应，不是平台的问题。一直这样时，请更新插件或联系它的作者。",
  "connections.issue.connector-failed.invalid-output":
    "连接器给出的内容不对。一直这样时，请更新插件或联系它的作者。",
  "connections.issue.connector-failed.too-much-memory":
    "连接器占用太多内存，被停下了。一直这样时，请更新插件或联系它的作者。",
  "connections.issue.source-incomplete": "内容太多或文件夹层级太深，只登记了一部分。",
  "library.issue.source-disabled":
    "带来这份文档的连接器现在没有运行，读不到原文。请到设置 › 连接里看看。",
  "library.source.uninstalled": "{product}（插件已卸载）",
  "library.status.detached.uninstalled.hint":
    "内容停在 {date}，之后的修改不会更新到这里。已有的要点照常能查、能用来回答。带来它的插件已经卸载，到插件市场重新安装并登录后可以继续更新。",
  "library.status.detached.uninstalled.emptyHint":
    "停止同步前还没有整理，所以没有要点。带来它的插件已经卸载，到插件市场重新安装并登录后可以继续更新。",
  "library.original.uninstalled":
    "带来这份文档的插件已经卸载，读不到原文。到插件市场重新安装并登录后可以再打开。",
  "settings.plugins.store.connector.signIn":
    "已经允许，还没有登录。到 设置 › 连接 里登录后就能使用。",
  "settings.plugins.store.connector.ready":
    "已经连接 {count} 个账号。账号和权限在 设置 › 连接 里管理。",
  "settings.plugins.store.connector.remoteHost":
    "连接器要装在本机才能用。这里管理的是远程主机上的插件，请到本机的工作区里安装。",
  "settings.plugins.store.connector.off":
    "插件停用了。启用之后，到 设置 › 连接 里允许并登录就能使用。",
  "settings.plugins.store.connector.stopped": "里面的连接器现在不能用。到 设置 › 连接 里看原因。",
} satisfies Record<string, string>;

export const connectorPluginMessagesEnUS: Record<keyof typeof connectorPluginMessagesZhCN, string> =
  {
    "connections.plugins.title": "Connectors from plugins",
    "connections.plugins.intro":
      "They connect more products and are not part of Mcode itself. Review and allow one before you sign in.",
    "connections.plugins.empty":
      "Need another product? Install its connector from the plugin marketplace and it will show up on this page.",
    "connections.plugins.openStore": "Browse the marketplace",
    "connections.plugins.loading": "Reading installed plugins…",
    "connections.plugins.loadFailed": "Could not read the state of your plugins. {reason}",
    "connections.plugins.chip": "From a plugin",
    "connections.plugins.unnamed": "Connector from a plugin",
    "connections.plugins.installed":
      "{names} is installed. One more step: review and allow it, then sign in.",
    "connections.plugins.updated":
      "{names} changed after the update and won't run until you allow it again.",
    "connections.plugins.goReview": "Review",
    "connections.plugins.meta.author": "By {name}",
    "connections.plugins.meta.noAuthor": "Author not stated",
    "connections.plugins.meta.marketplace": "From marketplace “{name}”",
    "connections.plugins.meta.local": "From a folder on this computer",
    "connections.plugins.meta.reason": "Details: {reason}",
    "connections.plugins.state.pending": "Needs your OK",
    "connections.plugins.state.changed": "Needs your OK again",
    "connections.plugins.state.declined": "Not allowed",
    "connections.plugins.state.allowed": "Allowed",
    "connections.plugins.state.disabled": "Plugin off",
    "connections.plugins.state.incompatible": "Wrong version",
    "connections.plugins.state.invalid": "Can't be used",
    "connections.plugins.state.revoked": "Withdrawn",
    "connections.plugins.note.pending":
      "Not usable yet. See who made it and what it can do, then decide whether to allow it.",
    "connections.plugins.note.changed.more":
      "It asks for more after an update. It won't run until you allow it again.",
    "connections.plugins.note.changed.author":
      "The plugin has a different author. It won't run until you allow it again.",
    "connections.plugins.note.changed.other":
      "The plugin has changed. It won't run until you allow it again.",
    "connections.plugins.note.declined":
      "You did not allow it, so it won't run. You can change your mind any time.",
    "connections.plugins.note.allowed": "Allowed. Getting it ready.",
    "connections.plugins.note.disabled":
      "The plugin is off, so it won't run. Turn the plugin back on to use it.",
    "connections.plugins.note.disabledUsed":
      "The plugin is off, so it has stopped. Its accounts and synced documents are still here. Turn the plugin back on to continue.",
    "connections.plugins.note.uninstalled":
      "The plugin is uninstalled and its sign-in information is deleted. Its documents are still in the library but no longer update. Reinstall the plugin and sign in again to continue, or remove the account and choose what happens to the documents.",
    "connections.plugins.note.incompatible":
      "It doesn't work with this version of Mcode, so it won't run.",
    "connections.plugins.note.invalid":
      "There is a problem with this plugin, so it won't run. Update the plugin; if that doesn't help, contact its author.",
    "connections.plugins.note.revoked":
      "The marketplace withdrew this version, so it has stopped. Update the plugin; if there is no newer version, we suggest uninstalling it.",
    "connections.plugins.action.review": "Review",
    "connections.plugins.action.reconsider": "Decide again",
    "connections.plugins.action.view": "View permissions",
    "connections.plugins.action.manage": "Manage plugins",
    "connections.plugins.action.store": "Open the marketplace",
    "connections.plugins.review.title": "Allow “{name}” to run?",
    "connections.plugins.review.changedTitle": "“{name}” has changed. Still allow it to run?",
    "connections.plugins.review.allowedTitle": "Permissions of “{name}”",
    "connections.plugins.review.protection":
      "This program comes from a plugin and is not part of Mcode itself. Mcode keeps it from reading or changing other files on your computer and from starting other programs, but can't limit what it connects to, on the internet or on this computer. Only allow what you trust.",
    "connections.plugins.review.replaced":
      "The plugin just changed again. This is the new content; please read it once more.",
    "connections.plugins.review.gone":
      "The plugin just changed and can't be decided on now. Check its latest status.",
    "connections.plugins.change.title": "Since you last allowed it:",
    "connections.plugins.change.author": "Different author. Before: {before}; now: {after}.",
    "connections.plugins.change.noAuthor": "not stated",
    "connections.plugins.change.grants": "New permissions: {names}.",
    "connections.plugins.change.hosts": "New places it connects to: {names}.",
    "connections.plugins.change.anyHost": "the address you enter",
    "connections.plugins.change.search":
      "New: search terms are sent to {name}'s own search when you ask a question.",
    "connections.plugins.change.files": "Its contents changed.",
    "connections.plugins.change.unsure": "If you don't know why it changed, don't allow it yet.",
    "connections.plugins.change.added": "New",
    "connections.plugins.fact.author": "Made by",
    "connections.plugins.fact.source": "From",
    "connections.plugins.fact.plugin": "Plugin",
    "connections.plugins.fact.checks": "Checks",
    "connections.plugins.fact.login": "Sign-in info",
    "connections.plugins.fact.unknown": "Not stated",
    "connections.plugins.fact.marketplace": "Marketplace “{name}”",
    "connections.plugins.fact.local": "A folder on this computer",
    "connections.plugins.signature.checked":
      "Its signature was checked when downloaded, and it was the same as what Mcode published.",
    "connections.plugins.signature.modified":
      "It was the same as what Mcode published when downloaded, but its contents were changed after it was installed. We suggest uninstalling it and installing it again.",
    "connections.plugins.signature.none":
      "This marketplace has no signature to check, and Mcode has not verified the author.",
    "connections.plugins.signature.local":
      "There is no signature to check, and Mcode has not verified the author.",
    "connections.plugins.checks.hourly": "About every hour, for new and changed documents.",
    "connections.plugins.checks.hours": "About every {count} hours, for new and changed documents.",
    "connections.plugins.checks.minutes":
      "About every {count} minutes, for new and changed documents.",
    "connections.plugins.login.stored":
      "Encrypted and kept on this computer. Mcode doesn't upload it.",
    "connections.plugins.login.scope":
      "It only gets its own sign-in info, not the info of DingTalk, Feishu or other connectors.",
    "connections.plugins.documents.readOnly":
      "Mcode only uses it to read documents. AI can't change anything in them.",
    "connections.plugins.messages.none": "It doesn't receive or send messages.",
    "connections.plugins.messages.receive": "It can receive messages but not send them.",
    "connections.plugins.messages.send":
      "It can receive messages and send them as you. Mcode asks you before every message sent here, unless you set up auto-replies for a conversation. It can't stop the connector from sending on its own.",
    "connections.plugins.grants.title": "What it can do",
    "connections.plugins.grants.optional": "You can agree to only some of these when you sign in.",
    "connections.plugins.grants.send": "Can send as you",
    "connections.plugins.search.title": "Send search terms to {name} when you ask a question",
    "connections.plugins.search.description":
      "When there are too many documents to open one by one, search terms are sent to {name}'s own search to decide which ones to read first. AI picks the terms for your question, and they may include words it found in other documents. This is on after you sign in; you can turn it off in the account's sync settings.",
    "connections.plugins.hosts.title": "Where it connects",
    "connections.plugins.hosts.declared":
      "Stated by the author. Mcode can't guarantee it only connects to these places.",
    "connections.plugins.hosts.any": "The address you enter",
    "connections.plugins.hosts.none": "The plugin does not say where it connects.",
    "connections.plugins.decide.allow": "Allow",
    "connections.plugins.decide.decline": "Don't allow",
    "connections.plugins.revoke.confirm": "Stop allowing",
    "connections.plugins.revoke.unused":
      "If you stop allowing it, it can't run or be signed in to until you allow it again.",
    "connections.plugins.revoke.used":
      "If you stop allowing it, it stops right away. Its accounts and synced documents stay, and it continues once you allow it again.",
    "connections.plugins.uninstall.accounts":
      "Accounts signed in through this plugin ({count}): {names}. They will be removed, and their sign-in information on this computer will be deleted.",
    "connections.plugins.uninstall.account": "{name} ({organization})",
    "connections.plugins.uninstall.elsewhere":
      "This plugin includes a connector. Accounts signed in through it will be signed out and their sign-in information deleted. Synced documents stay in the library but no longer update.",
    "connections.plugins.uninstall.separator": "; ",
    "connections.plugins.uninstall.messages":
      "Their messages, items and drafts in the inbox will be deleted too.",
    "connections.plugins.uninstall.failed":
      "Not all accounts were removed, so the plugin was not uninstalled. {reason}",
    "connections.plugins.loginCutOff":
      "The plugin was turned off or updated, so signing in was interrupted. You can sign in again.",
    "connections.plugins.unverifiedNote":
      "This connector comes from a plugin. Mcode has not tested it with a real account, so it may not work properly.",
    "connections.account.stopped": "Not running",
    "connections.issue.connector-disabled":
      "This connector is not running: its plugin is off, uninstalled or needs your OK. Go to Settings › Connections.",
    "connections.issue.connector-disabled.crashed":
      "The connector quit several times in a row, so it was paused. If this keeps happening, update the plugin or contact its author.",
    "connections.issue.connector-disabled.unresponsive":
      "The connector stopped responding, so it was paused. If this keeps happening, update the plugin or contact its author.",
    "connections.issue.connector-disabled.invalid-output":
      "The connector returned invalid content, so it was paused. If this keeps happening, update the plugin or contact its author.",
    "connections.issue.connector-disabled.too-much-memory":
      "The connector used too much memory several times in a row, so it was paused. If this keeps happening, update the plugin or contact its author.",
    "connections.issue.connector-failed":
      "The connector itself ran into a problem; the platform is not at fault. If this keeps happening, update the plugin or contact its author.",
    "connections.issue.connector-failed.crashed":
      "The connector quit unexpectedly; the platform is not at fault. If this keeps happening, update the plugin or contact its author.",
    "connections.issue.connector-failed.unresponsive":
      "The connector stopped responding; the platform is not at fault. If this keeps happening, update the plugin or contact its author.",
    "connections.issue.connector-failed.invalid-output":
      "The connector returned invalid content. If this keeps happening, update the plugin or contact its author.",
    "connections.issue.connector-failed.too-much-memory":
      "The connector used too much memory and was stopped. If this keeps happening, update the plugin or contact its author.",
    "connections.issue.source-incomplete":
      "There is too much content or the folders are nested too deeply, so only part of it was added.",
    "library.issue.source-disabled":
      "The connector behind this document is not running, so the original can't be read. Check Settings › Connections.",
    "library.source.uninstalled": "{product} (plugin uninstalled)",
    "library.status.detached.uninstalled.hint":
      "Content stays as of {date}. Existing key points can still be searched and used in answers. The plugin it came from is uninstalled. To keep it up to date, reinstall the plugin from the marketplace and sign in.",
    "library.status.detached.uninstalled.emptyHint":
      "Sync stopped before it was organized, so it has no key points. The plugin it came from is uninstalled. To keep it up to date, reinstall the plugin from the marketplace and sign in.",
    "library.original.uninstalled":
      "The plugin this document came from is uninstalled, so the original can't be read. Reinstall the plugin from the marketplace and sign in to open it again.",
    "settings.plugins.store.connector.signIn":
      "Allowed, but not signed in yet. Sign in at Settings › Connections to use it.",
    "settings.plugins.store.connector.ready":
      "Connected accounts: {count}. Manage accounts and permissions in Settings › Connections.",
    "settings.plugins.store.connector.remoteHost":
      "A connector only works when installed on this computer. These are the plugins of a remote host; install it from a local workspace.",
    "settings.plugins.store.connector.off":
      "The plugin is off. Turn it on, then allow it and sign in at Settings › Connections.",
    "settings.plugins.store.connector.stopped":
      "Its connector can't be used right now. See why in Settings › Connections.",
  };
