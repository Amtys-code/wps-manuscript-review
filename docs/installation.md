# Install on macOS · macOS 安装指南

Use Node.js 24+ and the desktop version of WPS Writer. Open WPS once, save your documents and quit WPS. Download and extract the release or clone this repository. Run the following command from the project root.

```sh
npm run install:mac
```

首次安装前请启动一次 WPS，然后保存文档并完全退出。从解压目录运行上述命令，或双击“安装助手.command”。安装器将运行文件复制到 `~/Library/Application Support/ManuscriptReview`，注册 WPS 加载项和本机登录启动服务。已有本地版使用相同路径，安装会更新其代码，请先保留原版本。

1. 重开 WPS，在“书稿审阅”中点“启用助手”。本地侧栏地址是 `127.0.0.1:58931`。
2. 要使用网页联动，在 Chrome 登录自己的 ChatGPT，打开专用测试对话。将地址栏中的对话链接填入侧栏“会话与连接设置”，保存关联。不要使用分享链接。
3. 打开 `chrome://extensions`，开启开发者模式并加载已解压的扩展程序。选择 `~/Library/Application Support/ManuscriptReview/Chrome原会话联动`。在侧栏复制配对码，粘贴到扩展弹窗，连接后刷新该对话。
4. 在测试文档选中文字，点侧栏“读取选段”，核对后再发送。若网页已收到消息而侧栏未更新，先点“同步最新回答”，避免重复发送。

For linked chat, enable **书稿审阅 → 启用助手**, save your own conversation URL under **会话与连接设置**, load the extension from the installed folder above, pair it and refresh the chat tab. For standalone mode, choose **独立问答** in settings and follow the sign-in prompt.

## Maintenance

Run `node scripts/install-mac.mjs --diagnose` for local diagnostics. If the sidebar stops responding, pause and enable it again after saving drafts. For upgrades, quit WPS, run the new installer and reload the Chrome extension. To revert, install a previously saved compatible build.

运行 `node scripts/install-mac.mjs --disable-wps` 停用，或 `node scripts/install-mac.mjs --uninstall` 注销加载项和自启动服务。两者均保留本地数据。Chrome 扩展需在浏览器中单独移除。
