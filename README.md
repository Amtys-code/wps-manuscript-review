# WPS Manuscript Review

[中文说明](README.zh-CN.md) · [Install](docs/installation.md) · [Privacy](PRIVACY.md) · [Changelog](CHANGELOG.md)

Review a selected passage in WPS Writer on macOS. Ask a question in Chinese, compare suggestions with the original, and decide what to edit. Reading a selection does not send it. The add-in leaves changes to the author.

**v0.4.0 preview** · MIT · Node.js 24+ · Chinese interface

## Try it

Run `npm run preview` and open `界面预览.html` for a local demo with simulated replies. Use fictional text. No packages need installing. To use the real sidebar, follow the [macOS guide](docs/installation.md).

1. Select a paragraph and click **读取选段**. Expand **待审原文** to check the text.
2. Ask e.g. “这段结论依赖哪些未说明的前提？” and click **发送**.
3. Read the response, select a different passage and ask a follow-up.

## Choose a workflow

- **Linked chat** uses an optional unpacked Chrome extension to interact with a ChatGPT conversation you explicitly select. It depends on the website UI. Changes to that UI can break synchronization. Review your service terms before enabling this integration.
- **Standalone Q&A** uses an experimental browser authorization flow and the OpenAI Responses API. Availability depends on account access and authorization. No credentials are included.

This independent project is not affiliated with Kingsoft or OpenAI. Earlier local builds were exercised on WPS 12.1.29182. The public build still needs broader macOS compatibility testing.

## Development

Run `npm test` with Node 24 or later. Tests use temporary files and simulated hosts. See [architecture](docs/architecture.md), [contributing](CONTRIBUTING.md) and [security](SECURITY.md). Please use synthetic examples in issues.
