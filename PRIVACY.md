# Privacy · 数据处理

The sidebar runs through a local Node service on 127.0.0.1. A read brings the selection into the pane. Nearby context is optional. Sending shares the question and attached text with the chosen service. Standalone requests can include previous turns and review rules.

网页模式下，Chrome 扩展在 chatgpt.com 页面加载脚本，按关联地址定位对话，操作网页输入框并读取回答。提交内容保存在对应网页会话中。复制和粘贴功能按操作访问系统剪贴板。请勿把配对码、对话链接或私人原文贴到公开 Issue。

Local state includes drafts in browser session storage, transient Ribbon snapshots in WPS PluginStorage, extension pairing in Chrome storage, and settings, credentials and history under `~/Library/Application Support/ManuscriptReview/data`. Treat this directory and generated WPS entry scripts as private. Account credentials use encryption with a macOS Keychain key. Uninstalling leaves local data and remote chats intact. Revoke pairing in settings and remove the extension separately. The offline demo may keep example history in browser storage.
