# DSH Knowledge Base

`@local/dsh-knowledge-base` adds a knowledge-base manager to **Settings → 知识库** and a multi-select **知识库** control to the chat composer.

Public source: <https://github.com/mikasa03331/dsh-knowledge-base>

## Install

Requirements:

- DeepSeek Harness `^0.3.0-rc.4` or `^0.4.0-rc.1` (verified on `0.3.0-rc.5` and `0.4.0-rc.1`).
- No build step is needed.
- The **MinerU** parser is optional and additionally requires the installed [`dsh-pdf-mineru`](https://github.com/Yurzi/dsh-pdf-mineru) bundle. The other parsers work without it.

Install from GitHub:

1. In DSH, open **Plugins → Add plugin → Install third-party plugin**.
2. Enter `github:mikasa03331/dsh-knowledge-base`, then choose **Install** and **Enable**.

Or from a terminal:

```sh
dsh plugin --profile desktop add github:mikasa03331/dsh-knowledge-base
```

Then open **Settings → 知识库**, add a library, and choose its parser, embedding model, optional reranker and optional vision model. If you do not have a local embedding/rerank model, use the **接入云端嵌入模型…** / **接入云端重排模型…** buttons in the same dialog.

## Use

1. Open **Settings → 知识库 → ＋ 添加**.
2. Name the library and choose its document parser, embedding model, optional reranker and optional vision model. Every choice is saved per library and is resolved independently at import and retrieval time. There is **no separate model-provider field**: the chat answer always uses the model currently selected in the chat composer. The embedding and rerank fields also have cloud setup buttons for OpenAI-compatible services.
3. Add `md`, `txt`, `pdf` or `docx` files (and images when a vision model is selected) from the library card; multiple files can be selected at once (up to 128 MB per file). The document list is open by default (and opens automatically when a document is added). Each ready document has **查看效果**, which shows the exact parsed text / vision description that was stored in the knowledge base and will be used for retrieval.
4. In the composer, open **知识库**. **当前对话默认** is saved per conversation. **本条消息临时选择** overrides the selection for the next sent user message only and then reverts to the conversation default.
5. Only libraries selected for that message are searched. Results with `[n]` source markers and explicit citation instructions are inserted for that message. The top hits are returned with their immediate neighbouring chunks (a shared 5,000-character budget) so a derivation that crosses a 900-character chunk boundary is not cut in half; the source header shows the expanded range, e.g. `片段 3–5（含相邻片段）`. Deselecting every library sends no knowledge-base context.

## Configuration overview

- **文档解析器**: 默认解析 uses the text layer of md/txt/pdf (PDF.js) and mammoth for docx. 混合模式 (hybrid) is for text-layer PDFs: it reads the same clean text layer and then uses the selected vision model to transcribe the embedded image formulas / describe diagrams, appending them after the corresponding page text. 整页视觉 (pagevision) is the higher-quality PDF mode: every page is rendered to a 1600 px image and transcribed by the vision model into structured Markdown with LaTeX, headings, tables and `[图：…]` descriptions, then grouped into page-aligned chunks. MinerU reuses the active provider from the installed `dsh-pdf-mineru` plugin and its already stored credential; it remains the right choice for scanned PDFs without a text layer. The current MinerU adapter supports its official cloud v4 provider; open **测试连接** to probe it without editing the MinerU plugin's settings.
- **嵌入模型**: required. Sources include the current `dsh-library` embedding setting, endpoints added through **接入云端嵌入模型…**, and the manual `config.embeddingModels` extension. Each library stores a snapshot; saving a different embedding model rebuilds that library's existing vectors.
- **重排模型**: optional. When no selectable reranker is configured the field is clearly **未配置（不使用重排）**. A configured OpenAI-compatible reranker is called for that library's candidates. If it fails, the response notes the fallback in its retrieval context and in `lastApplied.warnings`.
- **视觉模型**: optional, discovered live from all configured DSH LLM providers, restricted to models advertising image input. The selector lists candidates from every configured provider (each labelled with its provider). It is used to describe standalone image documents and images embedded in DOCX files, and is required for 混合模式 on PDFs; the default suggestion is `qwen4-max` when present. Picking a model also records its provider internally for routing, with no extra provider field for the user to choose.
- **对话模型**: answers continue to use the conversation's own model selection in the chat composer. A library card simply shows **绑定的对话模型：跟随聊天区当前模型**; the knowledge-base settings do not silently switch the chat model or ask you to pick one again.

### Cloud embedding and rerank models

The cloud model dialog defaults to **OpenAI-compatible (custom)**. You can optionally choose a provider preset to fill the API URL, model ID, vector dimensions and a default display name; every field remains editable. **Model ID** is sent to the provider. **Display name** is only used to identify the model in this UI, and can be any name you like.

The **接入云端嵌入模型…** and **接入云端重排模型…** dialogs provide ready-filled provider presets:

| Capability | Preset | Endpoint | Model | Embedding dimensions |
|---|---|---|---|---:|
| Embedding | 硅基流动 | `https://api.siliconflow.cn/v1` | `BAAI/bge-m3` | 1024 |
| Embedding | OpenAI | `https://api.openai.com/v1` | `text-embedding-3-small` | 1536 |
| Rerank | 硅基流动 | `https://api.siliconflow.cn/v1` | `BAAI/bge-reranker-v2-m3` | — |
| Rerank | Cohere | `https://api.cohere.com/v2` | `rerank-v3.5` | — |

Enter the API URL, model ID and API key (and optionally a display name) for a custom service, or choose a preset first. Use **测试连接** to check the configuration. The connection test makes one small real request. For embeddings, an empty dimension field is filled from the vector returned by the test. **测试并保存** stores the endpoint and makes it appear in the library's model dropdown.

The first time you use an API URL, enter its API key. If that URL already has a saved key from an earlier cloud model, the field can be left empty to reuse it. API keys are saved through the DSH credentials service, not in `state.json` or this repository. Keys are shared by cloud models using the same API URL, so the embedding and rerank entries for one provider do not ask for the key twice. The full key is never returned to the UI after saving. **移除** deletes a saved cloud model; removal is refused while a knowledge base still uses it.

Cloud endpoints and API keys are not transferred with this repository. Every user adds their own account and credential. The cloud provider receives the document text or query sent for embedding/reranking.

### 混合模式 (hybrid)

For text-layer PDFs, 混合模式 combines both worlds:

1. The clean text layer is extracted with the same PDF.js reader as 默认解析.
2. Embedded image candidates that look like formulas or diagrams (largely transparent backgrounds, not tiny slide decorations, up to 240 unique images per document) are composited for readability, deduplicated by pixel content and sent concurrently (3 at a time) to the library's selected vision model.
3. Formula transcriptions in LaTeX and short diagram descriptions are appended after their page text as `【第 N 页 · 图片公式/图示补充】`.
4. Images the vision model considers decorative return `SKIP` and are omitted. A vision failure leaves the text-layer content intact and adds a visible warning. If the PDF has no text layer, choose MinerU instead.

The first verified hybrid run on the 61-page 第三章 slide deck identified 93 unique image candidates, used 87 descriptions, skipped 6, failed 0, and produced 18,303 chars (24 chunks) in about 71 seconds.

### 整页视觉（pagevision）

For formula-heavy slide PDFs where the text layer is not enough:

1. Each PDF page is rendered locally by a bounded PDF.js worker adapted from `dsh-pdf-mineru`. It uses PDF.js 6.3.289, which renders formula-heavy pages correctly with `@napi-rs/canvas`. The long edge is 1600 px; image-heavy pages are supported by a larger temporary canvas budget.
2. The page image is sent to the library's selected vision model with a strict prompt: output only that page as Markdown; headings and tables preserved; formulas in `$...$` / `$$...$$`; diagrams as `[图：…]`; ignore PPT navigation toolbars; keep the page number. Up to 5,000 output tokens (complex arithmetic-alignment pages need room for reasoning + output).
3. Pages are processed 3 at a time. Each page may be retried once. A page that still fails is recorded as a visible `【整页视觉提示】` note, and the rest of the document still completes. If page 1 cannot be rendered at all, the document fails with a clear error.
4. Each page is wrapped as `<!-- 第 N 页 -->` and grouped into page-aligned chunks (target about 1,400 chars) so a `$$` block is never cut across two chunks. `documentPreview` shows the actual per-page Markdown chunks.
5. The mode requires a vision model. It is slower and costs one image call per page (for example 93 pages = 93 calls), so use it only for the courseware that needs formula-level fidelity. 默认解析 and hybrid remain available for cheaper/faster imports, and MinerU for scans.

The first 3-page end-to-end test (第二章 pages 2, 8, 10) produced 999 chars / 1 chunk in 6.3 seconds, with no failed pages.

## Data and compatibility

- The plugin's durable state lives only in `$DSH_HOME/storages/dsh_knowledge_base` (`state.json` and `chunks/`). It is separate from both the plugin installation directory and `dsh-library`'s domain.
- On first start it copies existing `dsh-library` libraries and documents read-only into its own state and chunks files. The original `$DSH_HOME/storages/dsh_library` files and the `dsh-library` plugin/configuration are never written by this plugin.
- A deleted library or document affects only this plugin's copy. Source files on disk and the original `dsh-library` data remain untouched.
- Interrupted document imports (DSH restart or plugin reload) are marked as failed instead of staying stuck in a processing state.
- Embedding endpoints and rerank endpoints use plain `fetch`; MinerU API traffic goes to the endpoint already configured in `dsh-pdf-mineru`. Image descriptions and page images (整页视觉) are sent to the selected configured DSH vision model. No other network requests are made. Page renders and temporary PDF copies live under the OS temp directory and are removed after ingestion.
- After plugin unload, the RPC and pre-step retrieval hook are disposed. The data stays on disk for the next enable.

## Optional extension configuration

Cloud models added in the UI are kept in the plugin's own state. For deployments that also want to declare model choices in the bundle patch, `config.embeddingModels` and `config.rerankModels` arrays are still accepted. Each entry uses `baseURL`, `model`, `apiKeyEnv` and (for embeddings) `dims`; optional `label` changes the display name. Those extra choices appear in the same UI selectors.

## Limits

- The `.doc` binary format is not supported; save it as `.docx`.
- A single uploaded file is limited to 128 MB; courseware PDFs up to 72 MB were successfully text-extracted during verification.
- The default PDF parser reads the text layer only. 混合模式 adds image-formula transcription with the selected vision model but still needs a text layer; scanned PDFs without one need MinerU.
- Hybrid vision transcription is best-effort: only embedded images passing the candidate filter are sent, at most 240 unique candidates per document, and the vision model can still make mistakes. Use **查看效果** to review the result.
- 整页视觉 renders one image per page and makes one vision call per page; it installs `pdfjs-dist` 6.3.289 and `@napi-rs/canvas` as dependencies for this renderer. MinerU mode additionally uses the optional `dsh-pdf-mineru` bundle. The vision model can still misread small formulas. Review with **查看效果**.
- Cloud rerankers must expose an OpenAI-compatible `/rerank` endpoint under the configured base URL (response shape `{ results: [{ index, relevance_score }] }`). Reranking remains optional; no reranker is configured by default.
- Changing a parser or vision model affects documents imported afterwards. Changing the embedding model re-embeds existing chunks; changing the reranker affects the next message immediately.
- Re-embedding a library is capped at 1,500 existing chunks. While a library configuration is being saved or its vectors rebuilt, add/delete document operations on that library are rejected with a clear busy error rather than racing the index.

## License

[MIT](LICENSE) © 2026 mikasa03331 and contributors. The adapted PDF page renderer and runtime dependencies are credited in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
