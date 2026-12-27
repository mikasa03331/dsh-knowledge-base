# Changelog

## 0.2.1

- Default the cloud model dialog to OpenAI-compatible (custom).
- Separate provider-facing model ID from the local display name.
- Clarify API key reuse and first-time requirements.
- Support DSH 0.4.0-rc.1 in addition to DSH 0.3.0-rc.4+ (tested on 0.3.0-rc.5 and 0.4.0-rc.1).

## 0.2.0

- Add cloud embedding and rerank model setup directly in the library editor.
- Add ready-filled presets for SiliconFlow, OpenAI and Cohere, plus a custom OpenAI-compatible option. Alibaba Cloud Bailian is intentionally not a preset.
- Test cloud models before saving; embedding dimensions can be detected by the test.
- Store cloud API keys in DSH credentials (not plugin state) and share one key per API URL.
- Add removal of unused cloud models while protecting models used by a knowledge base.

## 0.1.0

- Initial public release: per-library parsers and models, hybrid vision, page-vision Markdown, MinerU adapter and citation-aware retrieval.
