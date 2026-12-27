/*
 * dsh-knowledge-base — Client UI (self-contained, no build step).
 *
 * Registers:
 *   - settings.section        id "knowledge-base" (management page inside Settings)
 *   - settings.section.icon   id "knowledge-base" (book glyph)
 *   - conversation.input.left id "knowledge-base" (composer library picker)
 *
 * All host data flows through ctx.connection.rpc.call('/dsh-knowledge-base-api', endpoint, payload)
 * with the { ok:true, value } / { ok:false, error:{code,message,details} } envelope (see _design/RPC.md).
 * React comes only from require('react'); colors only from --dsw-alias-* theme tokens.
 */
window.__ModuleLoader__.load({
	id: "@local/dsh-knowledge-base",
	factory(require) {
		const React = require("react");
		const h = React.createElement;
		const { createContext, useContext, useState, useEffect, useRef, useCallback } = React;

		const NS = "dsh-knowledge-base";
		const CHANNEL = "/dsh-knowledge-base-api";
		const FILE_ACCEPT = ".md,.txt,.pdf,.docx,.png,.jpg,.jpeg,.webp,.gif";
		const SESSION_POLL_MS = 1300;
		const LIBRARY_POLL_MS = 1200;

		//#region dictionaries
		const zh = {
			"nav.label": "知识库",
			"page.title": "知识库",
			"page.desc": "在对话中关联知识库后，模型可以检索这些文档。",
			"page.loading": "正在加载知识库…",
			"page.loadFailed": "无法加载知识库：{message}",
			"action.retry": "重试",
			"action.refresh": "刷新",
			"action.create": "添加",
			"action.edit": "编辑",
			"action.addFiles": "添加文件",
			"action.delete": "删除",
			"action.cancel": "取消",
			"action.close": "关闭",
			"action.save": "保存",
			"action.createSubmit": "创建",
			"action.working": "处理中…",
			"search.placeholder": "搜索名称、模型或文档…",
			"search.label": "搜索知识库",
			"search.empty": "没有匹配「{query}」的知识库。",
			"empty.title": "还没有知识库",
			"empty.desc": "创建第一个知识库并上传文档，即可在对话中检索引用。",
			"legacy.title": "发现旧版 dsh-library 数据",
			"legacy.import": "导入旧数据",
			"legacy.rescan": "重新扫描",
			"legacy.importing": "正在导入…",
			"legacy.done": "已导入 {libraries} 个知识库、{documents} 个文档。",
			"card.docs": "{count} 个文档",
			"card.docsList": "文档列表（{count}）",
			"card.parser": "文档解析器",
			"card.embedding": "嵌入模型",
			"card.rerank": "重排模型",
			"card.vision": "视觉模型",
			"card.chatModel": "绑定的对话模型",
			"card.chatModelFollow": "跟随聊天区当前模型",
			"card.rerankNone": "未配置（不使用重排）",
			"card.visionNone": "未配置",
			"card.originLegacy": "来自 dsh-library",
			"card.deleteLib": "删除知识库",
			"card.deleteDoc": "删除文档",
			"card.deleteDocAria": "删除文档「{name}」",
			"card.noDocs": "暂无文档，点击「添加文件」上传。",
			"card.adding": "正在添加文件…",
			"doc.processing": "处理中",
			"doc.ready": "就绪",
			"doc.error": "处理失败",
			"doc.chars": "{count} 字符",
			"doc.chunks": "{count} 分块",
			"doc.preview": "查看效果",
			"doc.previewAria": "查看文档「{name}」解析后的效果",
			"preview.title": "解析效果预览",
			"preview.subtitle": "下面显示的是从这份文件解析出来、实际存入知识库并用于检索的内容。",
			"preview.loading": "正在读取解析结果…",
			"preview.failed": "读取解析结果失败：{message}",
			"preview.empty": "这份文档还没有可显示的解析内容。",
			"preview.truncated": "文档较长，仅显示 {shown} / {total} 个片段。",
			"preview.chunk": "片段 {number}",
			"confirm.deleteLib.title": "删除知识库？",
			"confirm.deleteLib.body": "将永久删除知识库「{name}」及其 {count} 个文档与全部索引，此操作无法撤销。",
			"confirm.deleteDoc.title": "删除文档？",
			"confirm.deleteDoc.body": "将从知识库「{library}」中删除文档「{name}」及其索引，此操作无法撤销。",
			"editor.createTitle": "新建知识库",
			"editor.editTitle": "编辑知识库",
			"editor.name": "知识库名称",
			"editor.namePlaceholder": "例如：产品手册",
			"editor.nameRequired": "请输入知识库名称。",
			"editor.parser": "文档解析器",
			"editor.parserDefault": "默认解析（只读文字层）",
			"editor.parserDefaultHint": "直接读取文件已有的文字层，不调用模型；速度快、正文干净，但 PDF 中做成图片的公式不会识别。",
			"editor.parserHybrid": "混合模式（文字层 + 视觉模型）",
			"editor.parserHybridHint": "PDF 先读文字层，再用视觉模型识别其中的图片公式和图示；需要选择一个视觉模型。",
			"editor.parserPagevision": "整页视觉（逐页 Markdown）",
			"editor.parserPagevisionHint": "每页渲染为图片，由视觉模型完整转写为 Markdown（标题、公式、表格、图示）；需要视觉模型，速度较慢，每页一次调用。",
			"editor.parserMineru": "MinerU",
			"editor.mineruNote": "复用已安装的 dsh-pdf-mineru 配置与其保存的凭据；此处不显示、不修改密钥。",
			"editor.mineruCaution": "有文字层的 PDF 可按需要选择「默认解析」「混合模式」或「整页视觉」；MinerU 的公式识别可能把图片公式误识别成乱码，更适合扫描件或无文字层文件。",
			"editor.mineruUnavailable": "MinerU 当前不可用。",
			"editor.mineruCredentialSaved": "凭据已保存",
			"editor.mineruCredentialMissing": "凭据未设置",
			"editor.mineruCredential": "凭据",
			"editor.mineruProtocol": "协议",
			"editor.mineruBaseURL": "服务地址",
			"editor.mineruModel": "默认模型",
			"editor.test": "测试连接",
			"editor.testing": "测试中…",
			"editor.testOk": "连接正常",
			"editor.testFailed": "连接失败",
			"editor.embedding": "嵌入模型",
			"editor.embeddingRequired": "请选择嵌入模型。",
			"editor.embeddingNone": "当前没有可用的嵌入模型；可以通过下方入口接入云端 OpenAI 兼容嵌入模型。",
			"editor.rerank": "重排模型",
			"editor.rerankNone": "未配置（不使用重排）",
			"editor.rerankNoneHint": "留空即不使用重排。也可以点击下方入口，接入云端 OpenAI 兼容重排模型。",
			"editor.vision": "视觉模型",
			"editor.visionNone": "未配置",
			"editor.visionEmpty": "当前没有已配置且支持图片输入的模型。",
			"editor.visionHint": "列出所有已配置服务商中声明支持图片输入的模型；仅用于解析图片、PDF 整页或内嵌图片，对话回答始终使用聊天区当前选择的模型。",
			"editor.hybridVisionRequired": "混合模式需要选择一个视觉模型，用于识别 PDF 中的图片公式。",
			"editor.pagevisionVisionRequired": "整页视觉模式需要选择一个视觉模型，用于逐页转写 PDF。",
			"editor.modelUnavailable": "（不可用）",
			"editor.modelUnavailableHint": "该模型当前不可用，保存后可能无法正常工作。",
			"editor.submitFailed": "保存失败：{message}",
			"file.unnamed": "未命名文件",
			"file.readFailed": "读取文件「{name}」失败：{message}",
			"file.itemError": "「{name}」：{message}",
			"composer.trigger": "知识库",
			"composer.triggerAria": "选择知识库，当前已选 {count} 个",
			"composer.triggerAriaTemp": "选择知识库，本条消息临时选择 {count} 个",
			"composer.tempBadge": "临时",
			"composer.title": "选择知识库",
			"composer.tabDefault": "当前对话默认",
			"composer.tabTemp": "本条消息临时选择",
			"composer.defaultHint": "勾选后对本对话的每条消息生效，可随时修改。",
			"composer.tempHint": "仅对下一条发送的消息生效，发送后自动恢复对话默认。",
			"composer.useDefault": "使用对话默认",
			"composer.usingDefault": "当前跟随对话默认。",
			"composer.tempZero": "本条消息不使用任何知识库。",
			"composer.count": "已选 {count} 个",
			"composer.none": "未选择任何知识库",
			"composer.empty": "还没有知识库，请先在 设置 → 知识库 中创建。",
			"composer.loading": "正在加载知识库…",
			"composer.loadFailed": "无法加载知识库列表：{message}",
			"cloud.addEmbedding": "接入云端嵌入模型…",
			"cloud.addRerank": "接入云端重排模型…",
			"cloud.embeddingTitle": "接入云端嵌入模型",
			"cloud.rerankTitle": "接入云端重排模型",
			"cloud.preset": "服务商预设",
			"cloud.custom": "OpenAI 兼容（自定义）",
			"cloud.presetHint": "选择预设会自动填好 API 地址、模型和维度；选择“OpenAI 兼容（自定义）”时请自己填写。",
			"cloud.displayName": "显示名称",
			"cloud.displayNameHint": "只用于知识库界面里显示，方便自己辨认；可留空，留空时自动使用服务商和模型 ID。",
			"cloud.displayNamePlaceholder": "例如：我的嵌入模型",
			"cloud.console": "打开服务商控制台获取 API Key",
			"cloud.apiKey": "API Key",
			"cloud.apiKeyHint": "第一次使用请填写 API Key；如果这个 API 地址之前已经保存过 Key，可以留空继续使用。Key 只存在 DSH 凭据中，不写进插件配置，保存后也不会回显。",
			"cloud.advanced": "接口细节（已按预设填好，通常无需修改）",
			"cloud.baseURL": "API 地址",
			"cloud.baseURLHint": "通常填到 /v1 为止；嵌入会调用其后的 /embeddings，重排会调用 /rerank。非本机或局域网地址必须使用 https://。",
			"cloud.model": "模型 ID",
			"cloud.dims": "向量维度",
			"cloud.dimsHint": "可留空，测试成功后会自动填入。",
			"cloud.batch": "批大小",
			"cloud.test": "测试连接",
			"cloud.testing": "测试中…",
			"cloud.save": "测试并保存",
			"cloud.saving": "正在测试并保存…",
			"cloud.testOk": "连接成功：{message}",
			"cloud.testFail": "连接失败：{message}",
			"cloud.saveFail": "保存失败：{message}",
			"cloud.requiredBase": "请填写 API 地址。",
			"cloud.requiredModel": "请填写模型名。",
			"cloud.badDims": "向量维度必须是正整数，或留空由测试自动检测。",
			"cloud.savedModels": "已保存的云端模型",
			"cloud.noSaved": "还没有保存的云端模型。",
			"cloud.remove": "移除",
			"cloud.removeBusy": "移除中…",
			"cloud.keySaved": "Key 已保存",
			"cloud.keyMissing": "未保存 Key",
			"cloud.removeFailed": "无法移除：{message}"
		};
		const en = {
			"nav.label": "Knowledge",
			"page.title": "Knowledge bases",
			"page.desc": "Link a knowledge base in a conversation so the model can retrieve these documents.",
			"page.loading": "Loading knowledge bases…",
			"page.loadFailed": "Couldn't load knowledge bases: {message}",
			"action.retry": "Try again",
			"action.refresh": "Refresh",
			"action.create": "Add",
			"action.edit": "Edit",
			"action.addFiles": "Add files",
			"action.delete": "Delete",
			"action.cancel": "Cancel",
			"action.close": "Close",
			"action.save": "Save",
			"action.createSubmit": "Create",
			"action.working": "Working…",
			"search.placeholder": "Search name, model or document…",
			"search.label": "Search libraries",
			"search.empty": "No library matches “{query}”.",
			"empty.title": "No knowledge bases yet",
			"empty.desc": "Create your first library and upload documents to cite them in chat.",
			"legacy.title": "Legacy dsh-library data found",
			"legacy.import": "Import legacy data",
			"legacy.rescan": "Rescan",
			"legacy.importing": "Importing…",
			"legacy.done": "Imported {libraries} libraries and {documents} documents.",
			"card.docs": "{count} documents",
			"card.docsList": "Documents ({count})",
			"card.parser": "Parser",
			"card.embedding": "Embedding model",
			"card.rerank": "Rerank model",
			"card.vision": "Vision model",
			"card.chatModel": "Bound chat model",
			"card.chatModelFollow": "Follows the chat's current model",
			"card.rerankNone": "Not configured (no rerank)",
			"card.visionNone": "Not configured",
			"card.originLegacy": "From dsh-library",
			"card.deleteLib": "Delete library",
			"card.deleteDoc": "Delete document",
			"card.deleteDocAria": "Delete document “{name}”",
			"card.noDocs": "No documents yet. Use “Add files” to upload.",
			"card.adding": "Adding files…",
			"doc.processing": "Processing",
			"doc.ready": "Ready",
			"doc.error": "Failed",
			"doc.chars": "{count} chars",
			"doc.chunks": "{count} chunks",
			"doc.preview": "View result",
			"doc.previewAria": "View the parsed result of “{name}”",
			"preview.title": "Parsed result preview",
			"preview.subtitle": "This is the text actually extracted from the file, stored in the knowledge base and used for retrieval.",
			"preview.loading": "Reading the parsed result…",
			"preview.failed": "Couldn't read the parsed result: {message}",
			"preview.empty": "This document has no parsed text to show yet.",
			"preview.truncated": "This document is long; showing {shown} of {total} chunks.",
			"preview.chunk": "Chunk {number}",
			"confirm.deleteLib.title": "Delete library?",
			"confirm.deleteLib.body": "This permanently deletes “{name}” with its {count} documents and all indexes. This can't be undone.",
			"confirm.deleteDoc.title": "Delete document?",
			"confirm.deleteDoc.body": "This removes “{name}” and its index from “{library}”. This can't be undone.",
			"editor.createTitle": "New knowledge base",
			"editor.editTitle": "Edit knowledge base",
			"editor.name": "Library name",
			"editor.namePlaceholder": "e.g. Product handbook",
			"editor.nameRequired": "Enter a library name.",
			"editor.parser": "Document parser",
			"editor.parserDefault": "Default parser (text layer only)",
			"editor.parserDefaultHint": "Reads the document's existing text layer without calling a model. Fast and clean, but formulas embedded as images in a PDF are not included.",
			"editor.parserHybrid": "Hybrid (text layer + vision model)",
			"editor.parserHybridHint": "Reads the PDF text layer first, then uses a vision model to transcribe embedded formula/diagram images. A vision model is required.",
			"editor.parserPagevision": "Full-page vision (page-by-page Markdown)",
			"editor.parserPagevisionHint": "Renders each page as an image and asks a vision model to transcribe the whole page into Markdown (headings, formulas, tables, figures). A vision model is required; slower, one call per page.",
			"editor.parserMineru": "MinerU",
			"editor.mineruNote": "Reuses the installed dsh-pdf-mineru configuration and its stored credential; no secret is shown or changed here.",
			"editor.mineruCaution": "For PDFs with a text layer, choose Default, Hybrid or Full-page vision as appropriate. MinerU's formula recognition can misread image formulas as garbage; it is better suited to scans and documents without a text layer.",
			"editor.mineruUnavailable": "MinerU is currently unavailable.",
			"editor.mineruCredentialSaved": "Credential stored",
			"editor.mineruCredentialMissing": "No credential stored",
			"editor.mineruCredential": "Credential",
			"editor.mineruProtocol": "Protocol",
			"editor.mineruBaseURL": "Server URL",
			"editor.mineruModel": "Default model",
			"editor.test": "Test connection",
			"editor.testing": "Testing…",
			"editor.testOk": "Connection OK",
			"editor.testFailed": "Connection failed",
			"editor.embedding": "Embedding model",
			"editor.embeddingRequired": "Select an embedding model.",
			"editor.embeddingNone": "No embedding model is available yet. Use the button below to connect a cloud OpenAI-compatible embedding model.",
			"editor.rerank": "Rerank model",
			"editor.rerankNone": "Not configured (no rerank)",
			"editor.rerankNoneHint": "Leave this empty to disable reranking. You can also use the button below to connect a cloud OpenAI-compatible reranker.",
			"editor.vision": "Vision model",
			"editor.visionNone": "Not configured",
			"editor.visionEmpty": "No configured model currently advertises image input.",
			"editor.visionHint": "Lists every configured provider's model that advertises image input. These are used only to parse images, whole PDF pages, or images embedded in documents; chat answers always use the model currently selected in the composer.",
			"editor.hybridVisionRequired": "Hybrid mode requires a vision model to transcribe formulas embedded as images in a PDF.",
			"editor.pagevisionVisionRequired": "Full-page vision requires a vision model to transcribe the PDF page by page.",
			"editor.modelUnavailable": " (unavailable)",
			"editor.modelUnavailableHint": "This model is currently unavailable; the library may not work after saving.",
			"editor.submitFailed": "Couldn't save: {message}",
			"file.unnamed": "Untitled file",
			"file.readFailed": "Couldn't read “{name}”: {message}",
			"file.itemError": "“{name}”: {message}",
			"composer.trigger": "Knowledge",
			"composer.triggerAria": "Choose knowledge bases, {count} selected",
			"composer.triggerAriaTemp": "Choose knowledge bases, one-shot selection of {count} for this message",
			"composer.tempBadge": "Temp",
			"composer.title": "Choose knowledge bases",
			"composer.tabDefault": "Conversation default",
			"composer.tabTemp": "This message only",
			"composer.defaultHint": "Checked libraries apply to every message in this conversation; change anytime.",
			"composer.tempHint": "Applies only to the next sent message, then the conversation default resumes.",
			"composer.useDefault": "Use conversation default",
			"composer.usingDefault": "Currently following the conversation default.",
			"composer.tempZero": "This message will use no knowledge base.",
			"composer.count": "{count} selected",
			"composer.none": "No library selected",
			"composer.empty": "No knowledge base yet. Create one under Settings → Knowledge.",
			"composer.loading": "Loading libraries…",
			"composer.loadFailed": "Couldn't load libraries: {message}",
			"cloud.addEmbedding": "Connect a cloud embedding model…",
			"cloud.addRerank": "Connect a cloud rerank model…",
			"cloud.embeddingTitle": "Connect a cloud embedding model",
			"cloud.rerankTitle": "Connect a cloud rerank model",
			"cloud.preset": "Provider preset",
			"cloud.custom": "OpenAI-compatible (custom)",
			"cloud.presetHint": "Choosing a preset fills the API URL, model and dimensions automatically. With OpenAI-compatible (custom), enter them yourself.",
			"cloud.displayName": "Display name",
			"cloud.displayNameHint": "Shown only in the knowledge-base UI. Optional; when empty, the provider name and model ID are used.",
			"cloud.displayNamePlaceholder": "e.g. My embedding model",
			"cloud.console": "Open the provider console for an API key",
			"cloud.apiKey": "API key",
			"cloud.apiKeyHint": "The first time, enter an API key. If a key is already stored for this API URL, you can leave this empty to reuse it. The key is stored only in DSH credentials, never in plugin configuration, and is never shown again.",
			"cloud.advanced": "Endpoint details (filled by the preset; usually no changes needed)",
			"cloud.baseURL": "API URL",
			"cloud.baseURLHint": "Usually ends at /v1; the plugin calls /embeddings or /rerank after it. Non-local addresses must use https://.",
			"cloud.model": "Model ID",
			"cloud.dims": "Vector dimensions",
			"cloud.dimsHint": "Leave empty to detect it with a successful connection test.",
			"cloud.batch": "Batch size",
			"cloud.test": "Test connection",
			"cloud.testing": "Testing…",
			"cloud.save": "Test and save",
			"cloud.saving": "Testing and saving…",
			"cloud.testOk": "Connection OK: {message}",
			"cloud.testFail": "Connection failed: {message}",
			"cloud.saveFail": "Couldn't save: {message}",
			"cloud.requiredBase": "Enter the API URL.",
			"cloud.requiredModel": "Enter the model name.",
			"cloud.badDims": "Vector dimensions must be a positive integer or left empty for automatic detection.",
			"cloud.savedModels": "Saved cloud models",
			"cloud.noSaved": "No cloud model has been saved yet.",
			"cloud.remove": "Remove",
			"cloud.removeBusy": "Removing…",
			"cloud.keySaved": "Key stored",
			"cloud.keyMissing": "No key stored",
			"cloud.removeFailed": "Couldn't remove: {message}"
		};
		//#endregion

		//#region pure helpers
		let idSeq = 0;
		function nextId(prefix) {
			idSeq += 1;
			return prefix + "-" + idSeq;
		}
		function errorMessage(error) {
			if (error instanceof Error) return error.message;
			if (error && typeof error === "object" && typeof error.message === "string") return error.message;
			return String(error);
		}
		const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"];
		function formatBytes(bytes) {
			let value = Number(bytes);
			if (!Number.isFinite(value) || value < 0) return "—";
			let unit = 0;
			while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
				value /= 1024;
				unit += 1;
			}
			const text = unit === 0 || value >= 100 ? String(Math.round(value)) : value.toFixed(1);
			return text + " " + BYTE_UNITS[unit];
		}
		function readFileBase64(file) {
			return new Promise((resolve, reject) => {
				const reader = new FileReader();
				reader.onload = () => {
					const result = String(reader.result || "");
					const comma = result.indexOf(",");
					resolve(comma >= 0 ? result.slice(comma + 1) : result);
				};
				reader.onerror = () => reject(reader.error || new Error("FileReader failed"));
				try {
					reader.readAsDataURL(file);
				} catch (err) {
					reject(err);
				}
			});
		}
		class RpcError extends Error {
			constructor(message, code) {
				super(message);
				this.name = "RpcError";
				this.code = code;
			}
		}
		function makeCall(rpc) {
			return async function call(endpoint, payload) {
				const result = await rpc.call(CHANNEL, endpoint, payload || {});
				if (!result || result.ok !== true) {
					const info = (result && result.error) || {};
					throw new RpcError(info.message || "RPC " + endpoint + " failed", info.code);
				}
				return result.value;
			};
		}
		function useAlive() {
			const ref = useRef(true);
			useEffect(() => {
				ref.current = true;
				return () => {
					ref.current = false;
				};
			}, []);
			return ref;
		}
		function normCatalog(catalog) {
			const c = catalog && typeof catalog === "object" ? catalog : {};
			return {
				embeddingModels: Array.isArray(c.embeddingModels) ? c.embeddingModels : [],
				rerankModels: Array.isArray(c.rerankModels) ? c.rerankModels : [],
				visionModels: Array.isArray(c.visionModels) ? c.visionModels : [],
				providers: Array.isArray(c.providers) ? c.providers : [],
				defaultVision: c.defaultVision || null,
				defaultProvider: c.defaultProvider || null,
				mineru: c.mineru && typeof c.mineru === "object" ? c.mineru : { available: false, message: "" },
				cloudPresets: {
					embedding: Array.isArray(c.cloudPresets && c.cloudPresets.embedding) ? c.cloudPresets.embedding : [],
					rerank: Array.isArray(c.cloudPresets && c.cloudPresets.rerank) ? c.cloudPresets.rerank : []
				}
			};
		}
		function visionKey(provider, model) {
			return String(provider)
				+ "::" + String(model);
		}
		function libraryMatchesQuery(library, query) {
			const q = query.trim().toLowerCase();
			if (!q) return true;
			const parts = [
				library.name,
				library.provider,
				library.providerName,
				library.parser && library.parser.label,
				library.embedding && library.embedding.label,
				library.embedding && library.embedding.model,
				library.rerank && library.rerank.label,
				library.rerank && library.rerank.model,
				library.vision && library.vision.label,
				library.vision && library.vision.model
			];
			const docs = Array.isArray(library.docs) ? library.docs : [];
			for (const doc of docs) parts.push(doc && doc.name);
			return parts.some((part) => typeof part === "string" && part.toLowerCase().includes(q));
		}
		//#endregion

		//#region shared context + atoms
		const KbContext = createContext(null);
		function useKb() {
			const value = useContext(KbContext);
			if (value === null) throw new Error("dsh-knowledge-base: component rendered outside its context");
			return value;
		}

		function BookIcon(props) {
			const size = props.size || 16;
			return h("svg", {
				width: size, height: size, viewBox: "0 0 16 16", fill: "none",
				"aria-hidden": true, focusable: "false",
				style: { display: "block", flex: "none" }
			},
				h("path", {
					d: "M8 4.4C6.8 3.5 5.1 3.1 2.9 3.1v9.7c2.2 0 3.9.4 5.1 1.3 1.2-.9 2.9-1.3 5.1-1.3V3.1c-2.2 0-3.9.4-5.1 1.3Z",
					stroke: "currentColor", strokeWidth: 1.2, strokeLinejoin: "round"
				}),
				h("path", { d: "M8 4.4v9.7", stroke: "currentColor", strokeWidth: 1.2 }));
		}

		function Spinner() {
			return h("span", { className: "kb-spinner", "aria-hidden": true });
		}

		function SectionIcon(props) {
			return h(BookIcon, { size: props.size || 16 });
		}

		/**
		 * Native <dialog> wrapper: showModal() puts every surface in the top layer
		 * (no portal needed inside the clipped composer or the settings panel).
		 * Escape is handled through cancel; focus returns to the opener on close.
		 */
		function Modal(props) {
			const { open, onClose, labelledBy, className, children } = props;
			const ref = useRef(null);
			const restoreRef = useRef(null);
			const restoreFocus = () => {
				const prev = restoreRef.current;
				restoreRef.current = null;
				if (prev && typeof prev.focus === "function" && typeof document !== "undefined" && document.contains(prev)) {
					try { prev.focus(); } catch (err) { /* opener went away */ }
				}
			};
			useEffect(() => {
				const dlg = ref.current;
				if (!dlg) return;
				if (open) {
					if (!dlg.open) {
						restoreRef.current = typeof document !== "undefined" ? document.activeElement : null;
						try { dlg.showModal(); } catch (err) { dlg.setAttribute("open", ""); }
					}
				} else if (dlg.open) {
					try { dlg.close(); } catch (err) { /* already closed */ }
					restoreFocus();
				}
			}, [open]);
			useEffect(() => () => {
				const dlg = ref.current;
				if (dlg && dlg.open) {
					try { dlg.close(); } catch (err) { /* already closed */ }
				}
				restoreFocus();
			}, []);
			const handleCancel = (event) => {
				event.preventDefault();
				event.stopPropagation();
				onClose();
			};
			const handleKeyDown = (event) => {
				// Keep Escape inside this dialog so the host settings panel doesn't close underneath.
				if (event.key === "Escape") event.stopPropagation();
			};
			const handleClick = (event) => {
				const dlg = ref.current;
				if (!dlg || event.target !== dlg) return;
				const rect = dlg.getBoundingClientRect();
				const x = event.clientX;
				const y = event.clientY;
				if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) onClose();
			};
			return h("dialog", {
				ref,
				className: "kb-modal" + (className ? " " + className : ""),
				"aria-labelledby": labelledBy,
				onCancel: handleCancel,
				onKeyDown: handleKeyDown,
				onClick: handleClick
			}, children);
		}

		function ConfirmDialog(props) {
			const { t } = useKb();
			const { title, body, confirmLabel, busy, error, onCancel, onConfirm } = props;
			const titleId = useRef(nextId("kb-confirm")).current;
			return h(Modal, {
				open: true,
				onClose: busy ? () => {} : onCancel,
				labelledBy: titleId,
				className: "kb-modal-sm"
			},
				h("div", { className: "kb-modal-body" },
					h("h2", { id: titleId, className: "kb-modal-title" }, title),
					h("p", { className: "kb-modal-text" }, body),
					error ? h("p", { className: "kb-alert", role: "alert" }, error) : null,
					h("div", { className: "kb-modal-foot" },
						h("button", { type: "button", className: "kb-btn kb-btn-outline", onClick: onCancel, disabled: busy }, t("action.cancel")),
						h("button", { type: "button", className: "kb-btn kb-btn-danger-solid", onClick: onConfirm, disabled: busy },
							busy ? h(Spinner, null) : null,
							busy ? t("action.working") : confirmLabel))));
		}

		function DocumentPreviewDialog(props) {
			const { t, call } = useKb();
			const { library, document: docInfo, onClose } = props;
			const alive = useAlive();
			const [state, setState] = useState({ phase: "loading", data: null, error: null });
			const titleId = useRef(nextId("kb-preview")).current;
			const load = useCallback(async () => {
				setState({ phase: "loading", data: null, error: null });
				try {
					const value = await call("kb/document.preview", { libraryId: library.id, documentId: docInfo.id });
					if (alive.current) setState({ phase: "ready", data: value || null, error: null });
				} catch (err) {
					if (alive.current) setState({ phase: "error", data: null, error: errorMessage(err) });
				}
			}, [call, alive, library.id, docInfo.id]);
			useEffect(() => { void load(); }, [load]);
			const data = state.data;
			const chunks = data && Array.isArray(data.chunks) ? data.chunks : [];
			const total = data && Number.isFinite(Number(data.totalChunks)) ? Number(data.totalChunks) : chunks.length;
			return h(Modal, { open: true, onClose, labelledBy: titleId, className: "kb-modal-lg" },
				h("div", { className: "kb-modal-body" },
					h("h2", { id: titleId, className: "kb-modal-title" }, t("preview.title")),
					h("p", { className: "kb-modal-text" },
						(docInfo.name || t("file.unnamed")) + " · " + formatBytes(docInfo.size || 0) + " · "
						+ t("doc.chars", { count: docInfo.chars || 0 }) + " · " + t("doc.chunks", { count: docInfo.chunks || 0 })),
					h("p", { className: "kb-field-hint" }, t("preview.subtitle")),
					state.phase === "loading" ? h("p", { className: "kb-muted kb-status-line", role: "status" },
						h(Spinner, null), t("preview.loading")) : null,
					state.phase === "error" ? h("div", { className: "kb-alert", role: "alert" },
						t("preview.failed", { message: state.error || "" })) : null,
					state.phase === "error" ? h("div", null,
						h("button", { type: "button", className: "kb-btn kb-btn-outline", onClick: () => void load() }, t("action.retry"))) : null,
					state.phase === "ready" && data ? h("div", { className: "kb-preview-list" },
						data.truncated ? h("p", { className: "kb-field-hint" },
							t("preview.truncated", { shown: chunks.length, total })) : null,
						chunks.length === 0 ? h("p", { className: "kb-muted" }, t("preview.empty")) : null,
						chunks.map((chunk) => h("section", { key: chunk.seq, className: "kb-preview-chunk" },
							h("h3", { className: "kb-preview-chunk-title" }, t("preview.chunk", { number: (Number(chunk.seq) || 0) + 1 })),
							h("div", { className: "kb-preview-text" }, chunk.text)))) : null,
					h("div", { className: "kb-modal-foot" },
						h("button", { type: "button", className: "kb-btn kb-btn-outline", onClick: onClose }, t("action.close")))));
		}

		function Field(props) {
			const { label, htmlFor, error, hint, children } = props;
			return h("div", { className: "kb-field" },
				h("label", { className: "kb-field-label", htmlFor }, label),
				children,
				hint ? h("p", { className: "kb-field-hint" }, hint) : null,
				error ? h("p", { className: "kb-field-error", role: "alert", id: htmlFor + "-error" }, error) : null);
		}
		//#endregion

		//#region create/edit dialog
		function initialDraft(mode, library, catalog) {
			if (mode === "edit" && library) {
				return {
					name: library.name || "",
					provider: library.provider || "",
					parser: library.parser && ["mineru", "hybrid", "pagevision"].includes(library.parser.type) ? library.parser.type : "default",
					embeddingId: library.embedding ? library.embedding.id : "",
					rerankId: library.rerank ? library.rerank.id : "",
					vision: library.vision ? { provider: library.vision.provider, model: library.vision.model } : null
				};
			}
			const providers = catalog.providers;
			const provider = catalog.defaultProvider || (providers[0] && providers[0].id) || "";
			let vision = null;
			if (catalog.defaultVision && catalog.defaultVision.provider === provider) {
				vision = { provider: catalog.defaultVision.provider, model: catalog.defaultVision.model };
			}
			const embeddings = catalog.embeddingModels;
			const firstAvailable = embeddings.find((m) => m && m.available) || embeddings[0];
			return {
				name: "",
				provider,
				parser: "default",
				embeddingId: firstAvailable ? firstAvailable.id : "",
				rerankId: "",
				vision
			};
		}

		/** Catalog entries plus a synthetic entry when an edited library references a model no longer listed. */
		function modelOptions(entries, currentId, currentLabel) {
			const list = Array.isArray(entries) ? entries.slice() : [];
			if (currentId && !list.some((m) => m && m.id === currentId)) {
				list.unshift({ id: currentId, label: currentLabel || currentId, available: true, synthetic: true });
			}
			return list;
		}

		function cloudFormFromPreset(kind, preset) {
			if (!preset) {
				return {
					presetId: "custom",
					baseURL: "",
					model: "",
					dims: "",
					maxBatchItems: "16",
					providerName: "自定义",
					displayName: "",
					apiKey: ""
				};
			}
			return {
				presetId: preset.id,
				baseURL: preset.baseURL || "",
				model: preset.model || "",
				dims: kind === "embedding" && preset.dims ? String(preset.dims) : "",
				maxBatchItems: kind === "embedding" && preset.maxBatchItems ? String(preset.maxBatchItems) : "16",
				providerName: preset.providerName || "",
				displayName: preset.label || "",
				apiKey: ""
			};
		}

		function CloudModelsDialog(props) {
			const { t, call } = useKb();
			const { kind, catalog, onClose, onCatalogChange, onSelected, onRemoved } = props;
			const alive = useAlive();
			const presets = (catalog.cloudPresets && catalog.cloudPresets[kind]) || [];
			const [form, setForm] = useState(() => cloudFormFromPreset(kind, null));
			const [test, setTest] = useState({ busy: false, result: null, error: null });
			const [saving, setSaving] = useState(false);
			const [saveError, setSaveError] = useState(null);
			const [removingId, setRemovingId] = useState("");
			const [removeError, setRemoveError] = useState(null);
			const titleId = useRef(nextId("kb-cloud-title")).current;
			const idPrefix = useRef(nextId("kb-cloud")).current;
			const presetId = idPrefix + "-preset";
			const displayNameId = idPrefix + "-display-name";
			const apiKeyId = idPrefix + "-key";
			const baseId = idPrefix + "-base";
			const modelId = idPrefix + "-model";
			const dimsId = idPrefix + "-dims";
			const batchId = idPrefix + "-batch";
			const activePreset = presets.find((p) => p && p.id === form.presetId) || null;
			const savedModels = (kind === "embedding" ? catalog.embeddingModels : catalog.rerankModels)
				.filter((m) => m && m.source === "cloud");
			const isEmbedding = kind === "embedding";

			const clearFeedback = () => {
				setTest({ busy: false, result: null, error: null });
				setSaveError(null);
				setRemoveError(null);
			};
			const patchForm = (patch) => {
				setForm((previous) => ({ ...previous, ...patch }));
				clearFeedback();
			};
			const choosePreset = (id) => {
				const preset = presets.find((p) => p && p.id === id) || null;
				setForm(cloudFormFromPreset(kind, preset));
				clearFeedback();
			};

			const buildPayload = () => ({
				kind,
				presetId: form.presetId === "custom" ? null : form.presetId,
				providerName: form.presetId === "custom" ? "自定义" : (form.providerName || ""),
				displayName: form.displayName.trim(),
				baseURL: form.baseURL.trim(),
				model: form.model.trim(),
				dims: isEmbedding && form.dims !== "" ? Number(form.dims) : undefined,
				maxBatchItems: isEmbedding ? Number(form.maxBatchItems || "16") : undefined,
				apiKey: form.apiKey.trim()
			});

			const validationError = () => {
				if (!form.baseURL.trim()) return t("cloud.requiredBase");
				if (!form.model.trim()) return t("cloud.requiredModel");
				if (isEmbedding && form.dims !== "" && !(Number.isInteger(Number(form.dims)) && Number(form.dims) > 0)) return t("cloud.badDims");
				return null;
			};

			const runTest = async () => {
				const invalid = validationError();
				if (invalid) {
					setTest({ busy: false, result: null, error: invalid });
					return;
				}
				setTest({ busy: true, result: null, error: null });
				setSaveError(null);
				try {
					const value = await call("kb/cloud.test", buildPayload());
					if (!alive.current) return;
					if (value && value.ok && isEmbedding && value.dims && !form.dims) {
						setForm((previous) => ({ ...previous, dims: String(value.dims) }));
					}
					setTest({ busy: false, result: value || { ok: false, message: "" }, error: null });
				} catch (err) {
					if (alive.current) setTest({ busy: false, result: null, error: errorMessage(err) });
				}
			};

			const runSave = async () => {
				const invalid = validationError();
				if (invalid) {
					setSaveError(invalid);
					return;
				}
				setSaving(true);
				setSaveError(null);
				setTest({ busy: false, result: null, error: null });
				try {
					const value = await call("kb/cloud.save", buildPayload());
					if (!alive.current) return;
					if (!value || !value.model || !value.catalog) throw new Error("服务端没有返回已保存的模型");
					setSaving(false);
					onCatalogChange(value.catalog);
					onSelected(kind, value.model.id);
				} catch (err) {
					if (!alive.current) return;
					setSaving(false);
					setSaveError(t("cloud.saveFail", { message: errorMessage(err) }));
				}
			};

			const removeModel = async (model) => {
				if (removingId) return;
				setRemovingId(model.id);
				setRemoveError(null);
				try {
					const value = await call("kb/cloud.remove", { kind, id: model.id });
					if (!alive.current) return;
					onCatalogChange(value.catalog);
					onRemoved(kind, model.id);
				} catch (err) {
					if (alive.current) setRemoveError(t("cloud.removeFailed", { message: errorMessage(err) }));
				} finally {
					if (alive.current) setRemovingId("");
				}
			};

			return h(Modal, { open: true, onClose: saving ? () => {} : onClose, labelledBy: titleId, className: "kb-modal-lg" },
				h("div", { className: "kb-modal-body" },
					h("h2", { id: titleId, className: "kb-modal-title" }, t(isEmbedding ? "cloud.embeddingTitle" : "cloud.rerankTitle")),
					h("fieldset", { className: "kb-fieldset", disabled: saving || test.busy },
						h(Field, { label: t("cloud.preset"), htmlFor: presetId, hint: t("cloud.presetHint") },
							h("select", {
								id: presetId, className: "kb-select", value: form.presetId,
								onChange: (e) => choosePreset(e.target.value)
							},
								h("option", { value: "custom" }, t("cloud.custom")),
								presets.map((preset) => h("option", { key: preset.id, value: preset.id }, preset.label || preset.id))),
							activePreset && activePreset.consoleUrl
								? h("p", { className: "kb-field-hint" },
									h("a", { className: "kb-cloud-link", href: activePreset.consoleUrl, target: "_blank", rel: "noreferrer" }, t("cloud.console")))
								: null),
						h(Field, { label: t("cloud.displayName"), htmlFor: displayNameId, hint: t("cloud.displayNameHint") },
							h("input", {
								id: displayNameId, className: "kb-input", type: "text", value: form.displayName,
								placeholder: t("cloud.displayNamePlaceholder"), maxLength: 160,
								onChange: (e) => patchForm({ displayName: e.target.value })
							})),
						h(Field, { label: t("cloud.apiKey"), htmlFor: apiKeyId, hint: t("cloud.apiKeyHint") },
							h("input", {
								id: apiKeyId, className: "kb-input", type: "password", value: form.apiKey,
								autoComplete: "off", spellCheck: false, placeholder: "sk-…",
								onChange: (e) => patchForm({ apiKey: e.target.value })
							})),
						h("p", { className: "kb-field-label" }, t("cloud.advanced")),
						h("div", { className: "kb-cloud-grid" },
							h(Field, { label: t("cloud.baseURL"), htmlFor: baseId, hint: t("cloud.baseURLHint") },
								h("input", {
									id: baseId, className: "kb-input", type: "url", value: form.baseURL,
									spellCheck: false, onChange: (e) => patchForm({ baseURL: e.target.value })
								})),
							h(Field, { label: t("cloud.model"), htmlFor: modelId },
								h("input", {
									id: modelId, className: "kb-input", type: "text", value: form.model,
									spellCheck: false, onChange: (e) => patchForm({ model: e.target.value })
								})),
							isEmbedding ? h(Field, { label: t("cloud.dims"), htmlFor: dimsId, hint: t("cloud.dimsHint") },
								h("input", {
									id: dimsId, className: "kb-input", type: "number", min: 1, step: 1,
									value: form.dims, onChange: (e) => patchForm({ dims: e.target.value })
								})) : null,
							isEmbedding ? h(Field, { label: t("cloud.batch"), htmlFor: batchId },
								h("input", {
									id: batchId, className: "kb-input", type: "number", min: 1, max: 64, step: 1,
									value: form.maxBatchItems, onChange: (e) => patchForm({ maxBatchItems: e.target.value })
								})) : null),
						test.result ? h("p", {
							className: "kb-test-result " + (test.result.ok ? "kb-ok" : "kb-bad"), role: "status"
						}, test.result.message || "") : null,
						test.error ? h("p", { className: "kb-test-result kb-bad", role: "alert" }, test.error) : null,
						saveError ? h("p", { className: "kb-alert", role: "alert" }, saveError) : null,
						h("div", { className: "kb-cloud-actions" },
							h("button", { type: "button", className: "kb-btn kb-btn-outline", disabled: test.busy || saving, onClick: () => void runTest() },
								test.busy ? h(Spinner, null) : null, test.busy ? t("cloud.testing") : t("cloud.test")),
							h("button", { type: "button", className: "kb-btn kb-btn-primary", disabled: test.busy || saving, onClick: () => void runSave() },
								saving ? h(Spinner, null) : null, saving ? t("cloud.saving") : t("cloud.save"))),
						h("div", { className: "kb-cloud-saved" },
							h("p", { className: "kb-field-label" }, t("cloud.savedModels")),
							savedModels.length === 0 ? h("p", { className: "kb-field-hint" }, t("cloud.noSaved")) : null,
							removeError ? h("p", { className: "kb-alert", role: "alert" }, removeError) : null,
							savedModels.map((model) => h("div", { key: model.id, className: "kb-cloud-row" },
								h("div", { className: "kb-cloud-row-text" },
									h("span", { className: "kb-cloud-row-name" }, model.label || model.id),
									h("span", { className: "kb-field-hint" }, (model.baseURL || "") + " · " + (model.model || "")),
									model.warning ? h("span", { className: "kb-field-hint kb-warn" }, model.warning) : null),
								h("button", {
									type: "button", className: "kb-btn kb-btn-ghost kb-btn-danger kb-btn-xs",
									disabled: saving || test.busy || Boolean(removingId),
									onClick: () => void removeModel(model)
								}, removingId === model.id ? h(Spinner, null) : null, removingId === model.id ? t("cloud.removeBusy") : t("cloud.remove")))))),
					h("div", { className: "kb-modal-foot" },
						h("button", { type: "button", className: "kb-btn kb-btn-outline", disabled: saving, onClick: onClose }, t("action.close")))));
		}

		function EditorDialog(props) {
			const { t, call } = useKb();
			const { mode, library, catalog, onClose, onSubmit, onCatalogChange } = props;
			const alive = useAlive();
			const [draft, setDraft] = useState(() => initialDraft(mode, library, catalog));
			const [errors, setErrors] = useState({});
			const [busy, setBusy] = useState(false);
			const [submitError, setSubmitError] = useState(null);
			const [test, setTest] = useState({ busy: false, result: null, error: null });
			const [cloudDialog, setCloudDialog] = useState(null);
			const titleId = useRef(nextId("kb-editor")).current;
			const nameId = useRef(nextId("kb-name")).current;
			const parserId = useRef(nextId("kb-parser")).current;
			const embeddingId = useRef(nextId("kb-embedding")).current;
			const rerankId = useRef(nextId("kb-rerank")).current;
			const visionId = useRef(nextId("kb-vision")).current;

			const mineru = catalog.mineru;
			const embeddings = modelOptions(catalog.embeddingModels, library && library.embedding && library.embedding.id, library && library.embedding && library.embedding.label);
			const reranks = modelOptions(catalog.rerankModels, library && library.rerank && library.rerank.id, library && library.rerank && library.rerank.label);
			// Show image-capable models from every configured provider. Picking one
			// also records its provider internally so the vision call uses the right
			// DSH route; the user never has to choose a provider separately.
			const visionEntries = catalog.visionModels.slice();
			const visionValue = draft.vision ? visionKey(draft.vision.provider, draft.vision.model) : "";
			const visionListed = visionEntries.some((m) => visionKey(m.provider, m.model) === visionValue);
			if (draft.vision && !visionListed && library && library.vision
				&& library.vision.provider === draft.vision.provider && library.vision.model === draft.vision.model) {
				visionEntries.push({
					provider: library.vision.provider,
					model: library.vision.model,
					name: library.vision.label || library.vision.model,
					synthetic: true
				});
			}
			const selectedEmbedding = embeddings.find((m) => m && m.id === draft.embeddingId) || null;
			const selectedRerank = reranks.find((m) => m && m.id === draft.rerankId) || null;
			const visionOptionLabel = (m) => (m.providerName ? m.providerName + " · " : "") + (m.name || m.model);

			const setVision = (key) => {
				setErrors((prev) => {
					if (!prev.vision) return prev;
					const next = { ...prev };
					delete next.vision;
					return next;
				});
				if (!key) {
					setDraft((d) => ({ ...d, vision: null }));
					return;
				}
				const entry = visionEntries.find((m) => visionKey(m.provider, m.model) === key);
				if (!entry) return;
				// The provider is routing metadata for the chosen vision model, not
				// a separate user-facing "chat model" choice.
				setDraft((d) => ({ ...d, provider: entry.provider, vision: { provider: entry.provider, model: entry.model } }));
			};

			const runTest = async () => {
				setTest({ busy: true, result: null, error: null });
				try {
					const value = await call("kb/mineru.test", {});
					if (alive.current) setTest({ busy: false, result: value || { ok: false, message: "" }, error: null });
				} catch (err) {
					if (alive.current) setTest({ busy: false, result: null, error: errorMessage(err) });
				}
			};

			const acceptCloudCatalog = (nextCatalog) => {
				if (typeof onCatalogChange === "function") onCatalogChange(nextCatalog);
			};
			const acceptCloudSelection = (kind, modelId) => {
				if (kind === "embedding") setDraft((d) => ({ ...d, embeddingId: modelId }));
				else setDraft((d) => ({ ...d, rerankId: modelId }));
				setCloudDialog(null);
			};
			const acceptCloudRemoval = (kind, modelId) => {
				setDraft((d) => {
					if (kind === "embedding" && d.embeddingId === modelId) return { ...d, embeddingId: "" };
					if (kind === "rerank" && d.rerankId === modelId) return { ...d, rerankId: "" };
					return d;
				});
			};

			const handleSubmit = async (event) => {
				event.preventDefault();
				const nextErrors = {};
				if (!draft.name.trim()) nextErrors.name = t("editor.nameRequired");
				if (!draft.embeddingId) nextErrors.embedding = t("editor.embeddingRequired");
				if (draft.parser === "hybrid" && !draft.vision) nextErrors.vision = t("editor.hybridVisionRequired");
				if (draft.parser === "pagevision" && !draft.vision) nextErrors.vision = t("editor.pagevisionVisionRequired");
				setErrors(nextErrors);
				if (Object.keys(nextErrors).length > 0) return;
				setBusy(true);
				setSubmitError(null);
				try {
					await onSubmit({
						name: draft.name.trim(),
						provider: draft.provider,
						parser: draft.parser,
						embeddingId: draft.embeddingId,
						rerankId: draft.rerankId || null,
						vision: draft.vision ? { provider: draft.vision.provider, model: draft.vision.model } : null
					});
					// Success unmounts this dialog from the parent.
				} catch (err) {
					if (alive.current) {
						setSubmitError(t("editor.submitFailed", { message: errorMessage(err) }));
						setBusy(false);
					}
				}
			};

			const mineruInfo = [];
			if (mineru.protocol) mineruInfo.push([t("editor.mineruProtocol"), mineru.protocol]);
			if (mineru.baseURL) mineruInfo.push([t("editor.mineruBaseURL"), mineru.baseURL]);
			if (mineru.defaultModel) mineruInfo.push([t("editor.mineruModel"), mineru.defaultModel]);

			return h(Modal, { open: true, onClose: busy ? () => {} : onClose, labelledBy: titleId },
				h("form", { className: "kb-modal-body", onSubmit: handleSubmit, noValidate: true },
					h("h2", { id: titleId, className: "kb-modal-title" }, mode === "create" ? t("editor.createTitle") : t("editor.editTitle")),
					h("fieldset", { className: "kb-fieldset", disabled: busy },
						h(Field, { label: t("editor.name"), htmlFor: nameId, error: errors.name },
							h("input", {
								id: nameId, className: "kb-input", type: "text", value: draft.name,
								placeholder: t("editor.namePlaceholder"), maxLength: 120, autoComplete: "off",
								"aria-required": true, "aria-invalid": errors.name ? true : undefined,
								"aria-describedby": errors.name ? nameId + "-error" : undefined,
								onChange: (e) => setDraft((d) => ({ ...d, name: e.target.value }))
							})),
						h(Field, { label: t("editor.parser"), htmlFor: parserId },
							h("select", {
								id: parserId, className: "kb-select", value: draft.parser,
								onChange: (e) => setDraft((d) => ({
									...d,
									parser: ["mineru", "hybrid", "pagevision"].includes(e.target.value) ? e.target.value : "default"
								}))
							},
								h("option", { value: "default" }, t("editor.parserDefault")),
								h("option", { value: "hybrid" }, t("editor.parserHybrid")),
								h("option", { value: "pagevision" }, t("editor.parserPagevision")),
								h("option", { value: "mineru" }, (mineru.label || t("editor.parserMineru")) + (mineru.available ? "" : t("editor.modelUnavailable"))))),
						h("p", { className: "kb-field-hint" },
							draft.parser === "hybrid" ? t("editor.parserHybridHint")
								: draft.parser === "pagevision" ? t("editor.parserPagevisionHint")
								: draft.parser === "default" ? t("editor.parserDefaultHint") : null),
						draft.parser === "mineru" ? h("div", { className: "kb-mineru" },
							mineruInfo.map((pair) => h("p", { key: pair[0], className: "kb-mineru-row" },
								h("span", { className: "kb-mineru-label" }, pair[0]),
								h("span", { className: "kb-mineru-value" }, pair[1]))),
							h("p", { className: "kb-mineru-row" },
								h("span", { className: "kb-mineru-label" }, t("editor.mineruCredential")),
								h("span", { className: "kb-mineru-value" }, mineru.hasCredential ? t("editor.mineruCredentialSaved") : t("editor.mineruCredentialMissing"))),
							mineru.message ? h("p", { className: "kb-field-hint" }, mineru.message) : null,
							!mineru.available ? h("p", { className: "kb-field-hint kb-warn" }, t("editor.mineruUnavailable")) : null,
							h("p", { className: "kb-field-hint" }, t("editor.mineruNote")),
							h("p", { className: "kb-field-hint kb-warn" }, t("editor.mineruCaution")),
							h("div", { className: "kb-mineru-test" },
								h("button", {
									type: "button", className: "kb-btn kb-btn-outline",
									onClick: runTest, disabled: test.busy || !mineru.available
								}, test.busy ? h(Spinner, null) : null, test.busy ? t("editor.testing") : t("editor.test")),
								test.result ? h("span", {
									className: "kb-test-result " + (test.result.ok ? "kb-ok" : "kb-bad"), role: "status"
								}, (test.result.ok ? t("editor.testOk") : t("editor.testFailed")) + (test.result.message ? "：" + test.result.message : ""),
									test.result.detail ? h("span", { className: "kb-test-detail" }, test.result.detail) : null) : null,
								test.error ? h("span", { className: "kb-test-result kb-bad", role: "alert" }, test.error) : null)) : null,
						h(Field, {
							label: t("editor.embedding"), htmlFor: embeddingId, error: errors.embedding,
							hint: embeddings.length === 0 ? t("editor.embeddingNone")
								: selectedEmbedding && (!selectedEmbedding.available || selectedEmbedding.warning)
									? (selectedEmbedding.warning || t("editor.modelUnavailableHint")) : null
						},
							h("select", {
								id: embeddingId, className: "kb-select", value: draft.embeddingId,
								"aria-required": true, "aria-invalid": errors.embedding ? true : undefined,
								"aria-describedby": errors.embedding ? embeddingId + "-error" : undefined,
								onChange: (e) => setDraft((d) => ({ ...d, embeddingId: e.target.value }))
							},
								h("option", { value: "" }, "—"),
								embeddings.map((m) => h("option", {
									key: m.id, value: m.id,
									disabled: !m.available && m.id !== draft.embeddingId
								}, (m.label || m.id) + (m.available ? "" : t("editor.modelUnavailable"))))),
							h("button", {
								type: "button", className: "kb-btn kb-btn-outline kb-btn-xs kb-cloud-button",
								onClick: () => setCloudDialog("embedding")
							}, "＋ " + t("cloud.addEmbedding"))),
						h(Field, {
							label: t("editor.rerank"), htmlFor: rerankId,
							hint: reranks.length === 0 ? t("editor.rerankNoneHint")
								: selectedRerank && (!selectedRerank.available || selectedRerank.warning)
									? (selectedRerank.warning || t("editor.modelUnavailableHint")) : null
						},
							h("select", {
								id: rerankId, className: "kb-select", value: draft.rerankId,
								onChange: (e) => setDraft((d) => ({ ...d, rerankId: e.target.value }))
							},
								h("option", { value: "" }, t("editor.rerankNone")),
								reranks.map((m) => h("option", {
									key: m.id, value: m.id,
									disabled: !m.available && m.id !== draft.rerankId
								}, (m.label || m.id) + (m.available ? "" : t("editor.modelUnavailable"))))),
							h("button", {
								type: "button", className: "kb-btn kb-btn-outline kb-btn-xs kb-cloud-button",
								onClick: () => setCloudDialog("rerank")
							}, "＋ " + t("cloud.addRerank"))),
						h(Field, {
							label: t("editor.vision"), htmlFor: visionId,
							hint: visionEntries.length === 0 ? t("editor.visionEmpty") : t("editor.visionHint"),
							error: errors.vision
						},
							h("select", {
								id: visionId, className: "kb-select", value: visionValue,
								"aria-invalid": errors.vision ? true : undefined,
								"aria-describedby": errors.vision ? visionId + "-error" : undefined,
								onChange: (e) => setVision(e.target.value)
							},
								h("option", { value: "" }, t("editor.visionNone")),
								visionEntries.map((m) => h("option", {
									key: visionKey(m.provider, m.model), value: visionKey(m.provider, m.model)
								}, visionOptionLabel(m)))))),
					submitError ? h("p", { className: "kb-alert", role: "alert" }, submitError) : null,
					h("div", { className: "kb-modal-foot" },
						h("button", { type: "button", className: "kb-btn kb-btn-outline", onClick: onClose, disabled: busy }, t("action.cancel")),
						h("button", { type: "submit", className: "kb-btn kb-btn-primary", disabled: busy || embeddings.length === 0 },
							busy ? h(Spinner, null) : null,
							busy ? t("action.working") : mode === "create" ? t("action.createSubmit") : t("action.save"))
					)
				),
				cloudDialog ? h(CloudModelsDialog, {
					key: cloudDialog,
					kind: cloudDialog,
					catalog,
					onClose: () => setCloudDialog(null),
					onCatalogChange: acceptCloudCatalog,
					onSelected: acceptCloudSelection,
					onRemoved: acceptCloudRemoval
				}) : null);
		}
		//#endregion

		//#region library card
		function LibraryCard(props) {
			const { t } = useKb();
			const { library, adding, error, onEdit, onAddFiles, onDeleteLibrary, onDeleteDocument, onPreview } = props;
			const docs = Array.isArray(library.docs) ? library.docs : [];
			const [expanded, setExpanded] = useState(docs.length > 0);
			useEffect(() => {
				// A newly added / finished document should be visible without an
				// extra click. A manual collapse is left alone until docs change.
				if (docs.length > 0) setExpanded(true);
			}, [docs.length]);
			const processing = docs.some((d) => d && d.status === "processing");
			const summary = [
				[t("card.parser"), library.parser ? library.parser.label : t("editor.parserDefault")],
				[t("card.embedding"), library.embedding ? library.embedding.label : "—"],
				[t("card.rerank"), library.rerank ? library.rerank.label : t("card.rerankNone")],
				[t("card.vision"), library.vision ? library.vision.label : t("card.visionNone")],
				[t("card.chatModel"), t("card.chatModelFollow")]
			];
			return h("article", { className: "kb-card" },
				h("div", { className: "kb-card-head" },
					h("div", { className: "kb-card-title" },
						h("h3", { className: "kb-card-name" }, library.name || "—"),
						h("span", { className: "kb-card-count" },
							processing ? h(Spinner, null) : null,
							t("card.docs", { count: docs.length }),
							library.origin === "dsh-library" ? h("span", { className: "kb-origin" }, t("card.originLegacy")) : null))),
				h("dl", { className: "kb-summary" },
					summary.map((pair) => h("div", { key: pair[0], className: "kb-summary-item" },
						h("dt", { className: "kb-summary-label" }, pair[0] + "："),
						h("dd", { className: "kb-summary-value" }, pair[1])))),
				error ? h("p", { className: "kb-alert", role: "alert" }, error) : null,
				h("div", { className: "kb-card-actions" },
					h("button", { type: "button", className: "kb-btn kb-btn-outline", onClick: () => onEdit(library) }, t("action.edit")),
					h("button", {
						type: "button", className: "kb-btn kb-btn-outline",
						onClick: () => onAddFiles(library), disabled: adding
					}, adding ? h(Spinner, null) : null, adding ? t("card.adding") : "＋ " + t("action.addFiles")),
					h("button", {
						type: "button", className: "kb-btn kb-btn-ghost",
						"aria-expanded": expanded, "aria-controls": "kb-docs-" + library.id,
						onClick: () => setExpanded((v) => !v)
					}, t("card.docsList", { count: docs.length })),
					h("button", { type: "button", className: "kb-btn kb-btn-ghost kb-btn-danger", onClick: () => onDeleteLibrary(library) }, t("card.deleteLib"))),
				expanded ? h("div", { className: "kb-docs", id: "kb-docs-" + library.id },
					docs.length === 0 ? h("p", { className: "kb-muted" }, t("card.noDocs")) : null,
					docs.map((doc) => {
						if (!doc) return null;
						const name = doc.name || t("file.unnamed");
						const meta = formatBytes(doc.size) + " · " + t("doc.chars", { count: doc.chars || 0 }) + " · " + t("doc.chunks", { count: doc.chunks || 0 });
						return h("div", { key: doc.id, className: "kb-doc" },
							h("span", { className: "kb-doc-name", title: name }, name),
							h("span", { className: "kb-doc-meta" }, meta),
							h("span", { className: "kb-doc-status " + (doc.status === "error" ? "kb-bad" : doc.status === "ready" ? "kb-ok" : "kb-busy") },
							doc.status === "processing" ? h(Spinner, null) : null,
							doc.stage || (doc.status === "processing" ? t("doc.processing") : doc.status === "ready" ? t("doc.ready") : t("doc.error"))),
							doc.status === "ready" ? h("button", {
								type: "button", className: "kb-btn kb-btn-outline kb-btn-xs",
								"aria-label": t("doc.previewAria", { name }),
								onClick: () => onPreview(library, doc)
							}, t("doc.preview")) : null,
							h("button", {
								type: "button", className: "kb-btn kb-btn-ghost kb-btn-danger kb-btn-xs",
								"aria-label": t("card.deleteDocAria", { name }),
								onClick: () => onDeleteDocument(library, doc)
							}, t("action.delete")),
							doc.status === "error" && doc.error ? h("p", { className: "kb-doc-error", role: "alert" }, doc.error) : null);
					})) : null);
		}
		//#endregion

		//#region settings page
		function SettingsPage(props) {
			const { t, call } = props;
			const alive = useAlive();
			const [state, setState] = useState({ phase: "loading", libraries: [], catalog: null, legacy: null, error: null });
			const [query, setQuery] = useState("");
			const [editor, setEditor] = useState(null);
			const [confirm, setConfirm] = useState(null);
			const [preview, setPreview] = useState(null);
			const [confirmBusy, setConfirmBusy] = useState(false);
			const [confirmError, setConfirmError] = useState(null);
			const [addingId, setAddingId] = useState(null);
			const [cardErrors, setCardErrors] = useState({});
			const [legacyBusy, setLegacyBusy] = useState(false);
			const [legacyMsg, setLegacyMsg] = useState(null);
			const fileInputRef = useRef(null);
			const addTargetRef = useRef(null);
			const searchId = useRef(nextId("kb-search")).current;

			const load = useCallback(async () => {
				setState((s) => ({ ...s, phase: s.phase === "ready" ? "ready" : "loading", error: null }));
				try {
					const value = await call("kb/list", {});
					if (!alive.current) return;
					setState({
						phase: "ready",
						libraries: (value && Array.isArray(value.libraries)) ? value.libraries : [],
						catalog: normCatalog(value && value.catalog),
						legacy: (value && value.legacy) || null,
						error: null
					});
				} catch (err) {
					if (!alive.current) return;
					setState((s) => ({ ...s, phase: "error", error: errorMessage(err) }));
				}
			}, [call, alive]);
			useEffect(() => { void load(); }, [load]);

			const applyLibrary = useCallback((library) => {
				if (!library || !library.id) return;
				setState((s) => ({ ...s, libraries: s.libraries.map((x) => (x.id === library.id ? library : x)) }));
			}, []);

			// Poll every library that still has a processing document; stops when none do or on unmount.
			const processingIds = state.libraries
				.filter((lib) => lib && Array.isArray(lib.docs) && lib.docs.some((d) => d && d.status === "processing"))
				.map((lib) => lib.id).sort().join(",");
			useEffect(() => {
				if (!processingIds) return undefined;
				const ids = processingIds.split(",");
				let cancelled = false;
				let timer = null;
				const tick = async () => {
					const updates = [];
					for (const id of ids) {
						try {
							const value = await call("kb/library.get", { id });
							if (value && value.library) updates.push(value.library);
						} catch (err) { /* library may be gone; drop it from the next pass */ }
						if (cancelled) return;
					}
					if (cancelled) return;
					if (updates.length > 0) {
						setState((s) => ({
							...s,
							libraries: s.libraries.map((lib) => {
								const next = updates.find((u) => u.id === lib.id);
								if (!next) return lib;
								// Never let a stale poll overwrite a newer mutation result.
								return (next.updatedAt || 0) >= (lib.updatedAt || 0) ? next : lib;
							})
						}));
					}
					if (!cancelled) timer = setTimeout(tick, LIBRARY_POLL_MS);
				};
				timer = setTimeout(tick, LIBRARY_POLL_MS);
				return () => {
					cancelled = true;
					if (timer) clearTimeout(timer);
				};
			}, [processingIds, call]);

			const submitDraft = async (draft) => {
				if (!editor) return;
				if (editor.mode === "create") {
					const value = await call("kb/library.create", { draft });
					const library = value && value.library;
					if (library && alive.current) {
						setState((s) => ({ ...s, libraries: [...s.libraries.filter((x) => x.id !== library.id), library] }));
					}
				} else {
					const value = await call("kb/library.update", { id: editor.library.id, draft });
					if (value && value.library && alive.current) applyLibrary(value.library);
				}
				if (alive.current) setEditor(null);
			};

			const runConfirm = async () => {
				if (!confirm || confirmBusy) return;
				setConfirmBusy(true);
				setConfirmError(null);
				try {
					if (confirm.kind === "library") {
						await call("kb/library.delete", { id: confirm.library.id });
						if (alive.current) {
							setState((s) => ({ ...s, libraries: s.libraries.filter((x) => x.id !== confirm.library.id) }));
						}
					} else {
						const value = await call("kb/document.delete", { libraryId: confirm.libraryId, documentId: confirm.document.id });
						if (value && value.library && alive.current) applyLibrary(value.library);
					}
					if (alive.current) setConfirm(null);
				} catch (err) {
					if (alive.current) setConfirmError(errorMessage(err));
				}
				if (alive.current) setConfirmBusy(false);
			};

			const handleFiles = async (fileList) => {
				const libraryId = addTargetRef.current;
				addTargetRef.current = null;
				const files = Array.from(fileList || []);
				if (!libraryId || files.length === 0) return;
				setAddingId(libraryId);
				setCardErrors((e) => ({ ...e, [libraryId]: null }));
				let lastLibrary = null;
				const failures = [];
				for (const file of files) {
					const name = (file && file.name) || t("file.unnamed");
					try {
						const dataBase64 = await readFileBase64(file);
						const value = await call("kb/document.add", {
							libraryId,
							name,
							mime: (file && file.type) || "application/octet-stream",
							dataBase64
						});
						if (value && value.library) lastLibrary = value.library;
					} catch (err) {
						failures.push(t("file.itemError", { name, message: errorMessage(err) }));
					}
					if (!alive.current) return;
				}
				setAddingId(null);
				if (lastLibrary) applyLibrary(lastLibrary);
				else if (failures.length === 0) void load();
				if (failures.length > 0) {
					setCardErrors((e) => ({ ...e, [libraryId]: failures.join("\n") }));
				}
			};

			const onFilesChosen = (event) => {
				// FileList is live and tied to the input. Snapshot it before
				// clearing the native value, otherwise the list becomes empty.
				const files = Array.from(event.target.files || []);
				event.target.value = "";
				void handleFiles(files);
			};

			const importLegacy = async () => {
				setLegacyBusy(true);
				setLegacyMsg(null);
				try {
					const value = await call("kb/legacy.import", {});
					if (!alive.current) return;
					const report = value && value.legacy;
					setState((s) => ({
						...s,
						libraries: (value && Array.isArray(value.libraries)) ? value.libraries : s.libraries,
						legacy: report || s.legacy
					}));
					setLegacyMsg({
						text: t("legacy.done", {
							libraries: report ? report.importedLibraries || 0 : 0,
							documents: report ? report.importedDocuments || 0 : 0
						})
					});
					// Refresh the catalog too: a newly imported legacy library may
					// introduce an embedding candidate not present before the scan.
					void load();
				} catch (err) {
					if (alive.current) setLegacyMsg({ text: errorMessage(err), error: true });
				}
				if (alive.current) setLegacyBusy(false);
			};

			const ctxValue = { t, call };

			if (state.phase === "loading") {
				return h(KbContext.Provider, { value: ctxValue },
					h("div", { className: "kb-page" },
						h("p", { className: "kb-muted kb-status-line", role: "status" }, h(Spinner, null), t("page.loading"))));
			}
			if (state.phase === "error") {
				return h(KbContext.Provider, { value: ctxValue },
					h("div", { className: "kb-page" },
						h("div", { className: "kb-alert", role: "alert" }, t("page.loadFailed", { message: state.error || "" })),
						h("div", null,
							h("button", { type: "button", className: "kb-btn kb-btn-outline", onClick: () => void load() }, t("action.retry")))));
			}

			const catalog = state.catalog || normCatalog(null);
			const visible = state.libraries.filter((lib) => lib && libraryMatchesQuery(lib, query));
			const legacy = state.legacy;

			return h(KbContext.Provider, { value: ctxValue },
				h("div", { className: "kb-page" },
					h("div", { className: "kb-head" },
						h("div", { className: "kb-head-text" },
							h("h2", { className: "kb-title" }, t("page.title")),
							h("p", { className: "kb-desc" }, t("page.desc"))),
						h("div", { className: "kb-toolbar" },
							h("button", { type: "button", className: "kb-btn kb-btn-ghost", onClick: () => void load(), "aria-label": t("action.refresh") }, t("action.refresh")),
							h("button", { type: "button", className: "kb-btn kb-btn-primary", onClick: () => setEditor({ mode: "create", library: null }) }, "＋ " + t("action.create")))),
					legacy && legacy.available ? h("div", { className: "kb-legacy" },
						h("div", { className: "kb-legacy-text" },
							h("p", { className: "kb-legacy-title" }, t("legacy.title")),
							legacy.message ? h("p", { className: "kb-field-hint" }, legacy.message) : null),
						h("button", { type: "button", className: "kb-btn kb-btn-outline", onClick: () => void importLegacy(), disabled: legacyBusy },
							legacyBusy ? h(Spinner, null) : null,
							legacyBusy ? t("legacy.importing")
								: (legacy.importedLibraries > 0 ? t("legacy.rescan") : t("legacy.import")))) : null,
					legacyMsg ? h("p", { className: legacyMsg.error ? "kb-alert" : "kb-muted", role: legacyMsg.error ? "alert" : "status" }, legacyMsg.text) : null,
					h("div", { className: "kb-search-row" },
						h("input", {
							id: searchId, className: "kb-input kb-search", type: "search", value: query,
							placeholder: t("search.placeholder"), "aria-label": t("search.label"),
							onChange: (e) => setQuery(e.target.value)
						})),
					state.libraries.length === 0
						? h("div", { className: "kb-empty" },
							h(BookIcon, { size: 28 }),
							h("p", { className: "kb-empty-title" }, t("empty.title")),
							h("p", { className: "kb-muted" }, t("empty.desc")),
							h("button", { type: "button", className: "kb-btn kb-btn-primary", onClick: () => setEditor({ mode: "create", library: null }) }, "＋ " + t("action.create")))
						: visible.length === 0
							? h("p", { className: "kb-muted", role: "status" }, t("search.empty", { query }))
							: h("div", { className: "kb-list" },
								visible.map((library) => h(LibraryCard, {
									key: library.id,
									library,
									adding: addingId === library.id,
									error: cardErrors[library.id] || null,
									onEdit: (lib) => setEditor({ mode: "edit", library: lib }),
									onAddFiles: (lib) => {
										addTargetRef.current = lib.id;
										if (fileInputRef.current) fileInputRef.current.click();
									},
									onDeleteLibrary: (lib) => {
										setConfirmError(null);
										setConfirm({ kind: "library", library: lib });
									},
									onDeleteDocument: (lib, doc) => {
										setConfirmError(null);
										setConfirm({ kind: "document", libraryId: lib.id, libraryName: lib.name, document: doc });
									},
									onPreview: (lib, doc) => setPreview({ library: lib, document: doc })
								}))),
					h("input", {
						ref: fileInputRef, type: "file", multiple: true, accept: FILE_ACCEPT,
						className: "kb-hidden-input", tabIndex: -1, "aria-hidden": true,
						onChange: onFilesChosen
					}),
					editor ? h(EditorDialog, {
						key: editor.mode + ":" + (editor.library ? editor.library.id : "new"),
						mode: editor.mode,
						library: editor.library,
						catalog,
						onClose: () => setEditor(null),
						onCatalogChange: (nextCatalog) => {
							if (alive.current) setState((s) => ({ ...s, catalog: normCatalog(nextCatalog) }));
						},
						onSubmit: submitDraft
					}) : null,
					confirm ? h(ConfirmDialog, {
						title: confirm.kind === "library" ? t("confirm.deleteLib.title") : t("confirm.deleteDoc.title"),
						body: confirm.kind === "library"
							? t("confirm.deleteLib.body", { name: confirm.library.name || "—", count: (confirm.library.docs || []).length })
							: t("confirm.deleteDoc.body", { library: confirm.libraryName || "—", name: (confirm.document && confirm.document.name) || t("file.unnamed") }),
						confirmLabel: t("action.delete"),
						busy: confirmBusy,
						error: confirmError,
						onCancel: () => setConfirm(null),
						onConfirm: () => void runConfirm()
					}) : null,
					preview ? h(DocumentPreviewDialog, {
						key: preview.library.id + ":" + preview.document.id,
						library: preview.library,
						document: preview.document,
						onClose: () => setPreview(null)
					}) : null));
		}
		//#endregion

		//#region composer control
		function ComposerControl(props) {
			const { t, call, sessionId } = props;
			const alive = useAlive();
			const [session, setSession] = useState(null);
			const [libraries, setLibraries] = useState(null);
			const [libError, setLibError] = useState(null);
			const [open, setOpen] = useState(false);
			const [tab, setTab] = useState("default");
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState(null);
			const lastMutRef = useRef(0);
			const titleId = useRef(nextId("kb-picker")).current;
			const tabDefaultId = useRef(nextId("kb-tab")).current;
			const tabTempId = useRef(nextId("kb-tab")).current;
			const panelDefaultId = useRef(nextId("kb-panel")).current;
			const panelTempId = useRef(nextId("kb-panel")).current;

			// Cheap session poll: keeps the chip honest after the host clears pendingIds on send.
			useEffect(() => {
				if (!sessionId) return undefined;
				// Switching conversations must not show the previous session's
				// selection while the first state request is in flight.
				setSession(null);
				let cancelled = false;
				let timer = null;
				const tick = async () => {
					const started = Date.now();
					try {
						const value = await call("kb/session.get", { sessionId });
						if (!cancelled && value && value.session && started >= lastMutRef.current) {
							setSession(value.session);
						}
					} catch (err) { /* keep the last known state */ }
					if (!cancelled) timer = setTimeout(tick, SESSION_POLL_MS);
				};
				void tick();
				return () => {
					cancelled = true;
					if (timer) clearTimeout(timer);
				};
			}, [sessionId, call]);

			const loadLibraries = useCallback(async () => {
				try {
					const value = await call("kb/list", {});
					if (!alive.current) return;
					setLibraries((value && Array.isArray(value.libraries)) ? value.libraries : []);
					setLibError(null);
				} catch (err) {
					if (!alive.current) return;
					setLibraries((prev) => prev || []);
					setLibError(errorMessage(err));
				}
			}, [call, alive]);
			useEffect(() => { void loadLibraries(); }, [loadLibraries]);
			useEffect(() => {
				if (open) {
					setError(null);
					void loadLibraries();
				}
			}, [open, loadLibraries]);

			const defaultIds = (session && Array.isArray(session.defaultIds)) ? session.defaultIds : [];
			const pendingIds = session && session.pendingIds !== null && session.pendingIds !== undefined ? session.pendingIds : null;
			const hasPending = pendingIds !== null;
			const tempIds = hasPending ? pendingIds : defaultIds;
			const activeIds = hasPending ? pendingIds : defaultIds;
			const count = activeIds.length;

			const mutate = async (endpoint, ids) => {
				if (!sessionId || busy) return;
				setBusy(true);
				setError(null);
				lastMutRef.current = Date.now();
				try {
					const value = await call(endpoint, { sessionId, ids });
					if (alive.current && value && value.session) setSession(value.session);
				} catch (err) {
					if (alive.current) setError(errorMessage(err));
				}
				if (alive.current) setBusy(false);
			};

			const toggle = (id) => {
				if (tab === "default") {
					const next = defaultIds.includes(id) ? defaultIds.filter((x) => x !== id) : [...defaultIds, id];
					void mutate("kb/session.setDefault", next);
				} else {
					const next = tempIds.includes(id) ? tempIds.filter((x) => x !== id) : [...tempIds, id];
					void mutate("kb/session.setPending", next);
				}
			};

			const badge = session === null ? null
				: hasPending ? t("composer.tempBadge") + " · " + count
					: count > 0 ? String(count) : null;
			const ariaLabel = hasPending
				? t("composer.triggerAriaTemp", { count })
				: t("composer.triggerAria", { count });

			const renderList = (ids) => {
				if (libraries === null) {
					return h("p", { className: "kb-muted kb-status-line", role: "status" }, h(Spinner, null), t("composer.loading"));
				}
				if (libError) {
					return h("div", null,
						h("p", { className: "kb-alert", role: "alert" }, t("composer.loadFailed", { message: libError })),
						h("button", { type: "button", className: "kb-btn kb-btn-outline", onClick: () => void loadLibraries() }, t("action.retry")));
				}
				if (libraries.length === 0) {
					return h("p", { className: "kb-muted" }, t("composer.empty"));
				}
				return h("div", { className: "kb-check-list", role: "group", "aria-label": t("composer.title") },
					libraries.map((lib) => {
						if (!lib) return null;
						const docs = Array.isArray(lib.docs) ? lib.docs : [];
						return h("label", { key: lib.id, className: "kb-check" },
							h("input", {
								type: "checkbox", checked: ids.includes(lib.id), disabled: busy,
								"aria-label": lib.name || "—",
								onChange: () => toggle(lib.id)
							}),
							h("span", { className: "kb-check-name" }, lib.name || "—"),
							h("span", { className: "kb-check-meta" }, t("card.docs", { count: docs.length })));
					}));
			};

			return h(KbContext.Provider, { value: { t, call } },
				h("button", {
					type: "button",
					className: "kb-chip" + (hasPending ? " kb-chip-temp" : ""),
					"aria-haspopup": "dialog",
					"aria-expanded": open,
					"aria-label": ariaLabel,
					title: ariaLabel,
					disabled: !sessionId,
					onClick: () => setOpen(true)
				},
					h(BookIcon, { size: 14 }),
					h("span", { className: "kb-chip-label" }, t("composer.trigger")),
					badge !== null ? h("span", { className: "kb-chip-badge" + (hasPending ? " kb-chip-badge-temp" : "") }, badge) : null),
				h(Modal, { open, onClose: () => setOpen(false), labelledBy: titleId, className: "kb-modal-sm" },
					h("div", { className: "kb-modal-body" },
						h("h2", { id: titleId, className: "kb-modal-title" }, t("composer.title")),
						h("div", { className: "kb-tabs", role: "tablist", "aria-label": t("composer.title") },
							h("button", {
								type: "button", role: "tab", id: tabDefaultId, className: "kb-tab",
								"aria-selected": tab === "default", "aria-controls": panelDefaultId,
								onClick: () => setTab("default")
							}, t("composer.tabDefault")),
							h("button", {
								type: "button", role: "tab", id: tabTempId, className: "kb-tab",
								"aria-selected": tab === "temp", "aria-controls": panelTempId,
								onClick: () => setTab("temp")
							}, t("composer.tabTemp"))),
						tab === "default"
							? h("div", { role: "tabpanel", id: panelDefaultId, "aria-labelledby": tabDefaultId, className: "kb-panel" },
								h("p", { className: "kb-field-hint" }, t("composer.defaultHint")),
								renderList(defaultIds),
								h("p", { className: "kb-muted", role: "status" },
									defaultIds.length > 0 ? t("composer.count", { count: defaultIds.length }) : t("composer.none")))
							: h("div", { role: "tabpanel", id: panelTempId, "aria-labelledby": tabTempId, className: "kb-panel" },
								h("p", { className: "kb-field-hint" }, t("composer.tempHint")),
								renderList(tempIds),
								h("div", { className: "kb-temp-foot" },
									h("p", { className: "kb-muted", role: "status" },
										hasPending
											? (count === 0 ? t("composer.tempZero") : t("composer.count", { count }))
											: t("composer.usingDefault")),
									h("button", {
										type: "button", className: "kb-btn kb-btn-outline",
										disabled: busy || !hasPending,
										onClick: () => void mutate("kb/session.setPending", null)
									}, t("composer.useDefault")))),
						error ? h("p", { className: "kb-alert", role: "alert" }, error) : null,
						h("div", { className: "kb-modal-foot" },
							h("button", { type: "button", className: "kb-btn kb-btn-outline", onClick: () => setOpen(false) }, t("action.close"))))));
		}
		//#endregion

		//#region styles (theme tokens only)
		const CSS = `
.kb-page{display:flex;flex-direction:column;gap:14px;width:100%;min-width:0}
.kb-head{display:flex;flex-wrap:wrap;align-items:flex-start;justify-content:space-between;gap:10px 16px}
.kb-head-text{min-width:0;flex:1 1 260px}
.kb-title{margin:0;font-size:24px;font-weight:600;line-height:32px;color:var(--dsw-alias-label-primary)}
.kb-desc{margin:4px 0 0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary);max-width:64ch;overflow-wrap:anywhere}
.kb-toolbar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;flex:none}
.kb-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;height:30px;padding:0 12px;border:none;border-radius:var(--dsw-radius-md,8px);font-size:13px;line-height:18px;font-family:inherit;cursor:pointer;color:var(--dsw-alias-label-primary);background:transparent;white-space:nowrap}
.kb-btn:disabled{opacity:.45;cursor:not-allowed}
.kb-btn-xs{height:24px;padding:0 8px;font-size:12px}
.kb-btn-primary{background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}
.kb-btn-primary:hover:not(:disabled){background:var(--dsw-alias-button-primary-hover)}
.kb-btn-outline{box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l3)}
.kb-btn-outline:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.kb-btn-ghost:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.kb-btn-danger{color:var(--dsw-alias-state-error-primary)}
.kb-btn-danger:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger)}
.kb-btn-danger-solid{background:var(--dsw-alias-state-error-primary);color:var(--dsw-alias-label-primary-foreground)}
.kb-btn-danger-solid:hover:not(:disabled){background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 85%,var(--dsw-alias-label-primary))}
.kb-btn:focus-visible,.kb-chip:focus-visible,.kb-tab:focus-visible,.kb-input:focus-visible,.kb-select:focus-visible{outline:2px solid color-mix(in srgb,var(--dsw-alias-brand-primary) 55%,transparent);outline-offset:1px}
.kb-input,.kb-select{box-sizing:border-box;width:100%;height:32px;padding:0 10px;font-size:13px;font-family:inherit;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md,8px)}
.kb-input::placeholder{color:var(--dsw-alias-label-tertiary)}
.kb-search-row{display:flex}
.kb-search{flex:1 1 220px;min-width:0}
.kb-list{display:flex;flex-direction:column;gap:12px;overflow-y:auto;min-height:0;max-height:min(58vh,540px);padding:2px}
.kb-card{display:flex;flex-direction:column;gap:10px;min-width:0;padding:14px 16px;border:.5px solid var(--dsw-alias-settings-card-stroke,var(--dsw-alias-border-l2));border-radius:var(--dsw-radius-xl,12px);background:var(--dsw-alias-settings-card-fill,var(--dsw-alias-bg-layer-1))}
.kb-card-head{display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center;justify-content:space-between}
.kb-card-title{display:flex;flex-wrap:wrap;align-items:baseline;gap:6px 10px;min-width:0}
.kb-card-name{margin:0;font-size:15px;font-weight:600;line-height:22px;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere;min-width:0}
.kb-card-count{display:inline-flex;align-items:center;gap:6px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.kb-origin{padding:0 6px;border-radius:999px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary);background:color-mix(in srgb,var(--dsw-alias-label-primary) 8%,transparent)}
.kb-summary{display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:4px 16px;margin:0}
.kb-summary-item{display:flex;gap:4px;min-width:0;font-size:12px;line-height:18px}
.kb-summary-label{flex:none;color:var(--dsw-alias-label-tertiary)}
.kb-summary-value{margin:0;min-width:0;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.kb-card-actions{display:flex;flex-wrap:wrap;gap:6px}
.kb-docs{display:flex;flex-direction:column;gap:6px;padding-top:8px;border-top:.5px solid var(--dsw-alias-border-l2)}
.kb-doc{display:flex;flex-wrap:wrap;align-items:center;gap:4px 10px;padding:6px 8px;border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 55%,transparent)}
.kb-doc-name{flex:1 1 160px;min-width:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.kb-doc-meta{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.kb-doc-status{display:inline-flex;align-items:center;gap:6px;font-size:12px;line-height:18px}
.kb-doc-error{flex-basis:100%;margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary);overflow-wrap:anywhere}
.kb-preview-list{display:flex;flex-direction:column;gap:10px;min-width:0}
.kb-preview-chunk{display:flex;flex-direction:column;gap:4px;min-width:0;padding:10px 12px;border:.5px solid var(--dsw-alias-border-l2);border-radius:10px;background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 62%,transparent)}
.kb-preview-chunk-title{margin:0;font-size:12px;font-weight:500;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.kb-preview-text{white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;line-height:21px;color:var(--dsw-alias-label-primary);max-height:300px;overflow-y:auto}
.kb-ok{color:var(--dsw-alias-state-success-primary)}
.kb-bad{color:var(--dsw-alias-state-error-primary)}
.kb-busy{color:var(--dsw-alias-label-secondary)}
.kb-warn{color:var(--dsw-alias-state-warn-label)}
.kb-alert{margin:0;padding:8px 10px;border-radius:8px;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 8%,transparent);overflow-wrap:anywhere;white-space:pre-line}
.kb-muted{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}
.kb-status-line{display:flex;align-items:center;gap:8px}
.kb-empty{display:flex;flex-direction:column;align-items:center;gap:8px;padding:32px 16px;text-align:center;border:.5px dashed var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xl,12px);color:var(--dsw-alias-label-tertiary)}
.kb-empty-title{margin:0;font-size:15px;font-weight:600;color:var(--dsw-alias-label-primary)}
.kb-legacy{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px 16px;padding:10px 14px;border:.5px solid var(--dsw-alias-border-l2);border-radius:var(--dsw-radius-lg,10px);background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 55%,transparent)}
.kb-legacy-text{min-width:0;flex:1 1 220px}
.kb-legacy-title{margin:0;font-size:13px;font-weight:500;line-height:20px;color:var(--dsw-alias-label-primary)}
.kb-spinner{display:inline-block;flex:none;width:12px;height:12px;border-radius:50%;border:2px solid color-mix(in srgb,var(--dsw-alias-label-tertiary) 35%,transparent);border-top-color:var(--dsw-alias-label-secondary);animation:kb-spin .8s linear infinite}
@keyframes kb-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion:reduce){.kb-spinner{animation-duration:1.6s}}
.kb-hidden-input{display:none}
dialog.kb-modal{padding:0;border:.5px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-xl,14px);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);width:min(560px,calc(100vw - 32px));max-height:min(84vh,720px);box-shadow:var(--dsw-elevation-prominent,0 12px 40px color-mix(in srgb,var(--dsw-alias-label-primary) 18%,transparent))}
dialog.kb-modal[open]{display:flex;flex-direction:column}
dialog.kb-modal::backdrop{background:var(--dsw-alias-bg-mask-1,transparent);backdrop-filter:var(--dsw-mask-blur,none)}
dialog.kb-modal-sm{width:min(430px,calc(100vw - 32px))}
dialog.kb-modal-lg{width:min(860px,calc(100vw - 32px))}
.kb-modal-body{display:flex;flex-direction:column;gap:12px;padding:18px 20px;overflow-y:auto;min-height:0;margin:0}
.kb-modal-title{margin:0;font-size:16px;font-weight:600;line-height:24px;color:var(--dsw-alias-label-primary)}
.kb-modal-text{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.kb-modal-foot{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;margin-top:4px}
.kb-fieldset{display:flex;flex-direction:column;gap:12px;margin:0;padding:0;border:0;min-width:0}
.kb-field{display:flex;flex-direction:column;gap:4px;min-width:0}
		.kb-field-label{margin:0;font-size:13px;font-weight:500;line-height:20px;color:var(--dsw-alias-label-primary)}
.kb-field-hint{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);overflow-wrap:anywhere}
.kb-field-error{margin:0;font-size:12px;line-height:18px;color:var(--dsw-alias-state-error-primary)}
.kb-mineru{display:flex;flex-direction:column;gap:6px;padding:10px 12px;border:.5px solid var(--dsw-alias-border-l2);border-radius:10px;background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 55%,transparent)}
.kb-mineru-row{display:flex;gap:8px;margin:0;font-size:12px;line-height:18px;min-width:0}
.kb-mineru-label{flex:none;color:var(--dsw-alias-label-tertiary)}
.kb-mineru-value{min-width:0;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.kb-mineru-test{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
		.kb-test-result{margin:0;font-size:12px;line-height:18px;overflow-wrap:anywhere;min-width:0}
		.kb-test-detail{margin-left:6px;color:var(--dsw-alias-label-tertiary)}
		.kb-cloud-button{align-self:flex-start;margin-top:2px;white-space:normal}
		.kb-cloud-link{color:var(--dsw-alias-brand-primary);overflow-wrap:anywhere}
		.kb-cloud-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:10px 12px}
		.kb-cloud-actions{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
		.kb-cloud-saved{display:flex;flex-direction:column;gap:6px;padding-top:10px;border-top:.5px solid var(--dsw-alias-border-l2)}
		.kb-cloud-row{display:flex;align-items:center;gap:8px;padding:8px 10px;border-radius:8px;background:color-mix(in srgb,var(--dsw-alias-bg-layer-2) 55%,transparent)}
		.kb-cloud-row-text{display:flex;flex:1 1 auto;min-width:0;flex-direction:column;gap:2px}
		.kb-cloud-row-name{font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.kb-tabs{display:flex;gap:4px;padding:3px;border-radius:10px;background:color-mix(in srgb,var(--dsw-alias-interactive-bg-hover) 60%,transparent)}
.kb-tab{flex:1;height:28px;border:none;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:12px;font-family:inherit;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.kb-tab[aria-selected="true"]{background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font-weight:500;box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l2)}
.kb-panel{display:flex;flex-direction:column;gap:8px;min-width:0}
.kb-check-list{display:flex;flex-direction:column;gap:2px;max-height:min(46vh,360px);overflow-y:auto;min-width:0}
.kb-check{display:flex;align-items:center;gap:8px;padding:7px 8px;border-radius:8px;cursor:pointer;min-width:0}
.kb-check:hover{background:var(--dsw-alias-interactive-bg-hover)}
.kb-check input{flex:none;width:15px;height:15px;margin:0;accent-color:var(--dsw-alias-button-primary-fill);cursor:pointer}
.kb-check-name{flex:1 1 auto;min-width:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.kb-check-meta{flex:none;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.kb-temp-foot{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px}
.kb-chip{display:inline-flex;align-items:center;gap:5px;height:28px;max-width:190px;padding:0 9px;border:none;border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-secondary);font-size:12px;font-family:inherit;cursor:pointer}
.kb-chip:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.kb-chip:disabled{opacity:.45;cursor:not-allowed}
.kb-chip-label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.kb-chip-badge{flex:none;padding:0 6px;border-radius:999px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-primary);background:color-mix(in srgb,var(--dsw-alias-label-primary) 10%,transparent);font-variant-numeric:tabular-nums}
.kb-chip-badge-temp{color:var(--dsw-alias-state-warn-label);background:color-mix(in srgb,var(--dsw-alias-state-warn-label) 16%,transparent)}
		@media (max-width:640px){.kb-summary{grid-template-columns:minmax(0,1fr)}.kb-head{flex-direction:column}.kb-toolbar{width:100%}.kb-cloud-grid{grid-template-columns:minmax(0,1fr)}}
`;
		//#endregion

		//#region module entry
		const inject = ["slots", "locale", "connection"];

		function apply(ctx) {
			ctx.effect(() => ctx.locale.register(NS, { zh, en }), "dsh-knowledge-base: dictionaries");
			ctx.effect(() => {
				const style = document.createElement("style");
				style.setAttribute("data-dsh-knowledge-base", "");
				style.textContent = CSS;
				document.head.appendChild(style);
				return () => {
					style.remove();
				};
			}, "dsh-knowledge-base: styles");
			const connection = ctx.get("connection");
			if (connection === undefined || connection === null || !connection.rpc) {
				throw new Error("dsh-knowledge-base: connection service is unavailable");
			}
			const call = makeCall(connection.rpc);
			const boundT = ctx.locale.bind(NS);
			const injected = () => ({ call });

			ctx.slots.inject("settings.section", () => ctx.slots.register({
				name: "settings.section",
				id: "knowledge-base",
				order: 30,
				label: () => boundT("nav.label"),
				locale: NS,
				inject: injected
			}, SettingsPage));

			ctx.slots.inject("settings.section.icon", () => ctx.slots.register({
				name: "settings.section.icon",
				id: "knowledge-base"
			}, SectionIcon));

			ctx.slots.inject("conversation.input.left", () => ctx.slots.register({
				name: "conversation.input.left",
				id: "knowledge-base",
				order: 20,
				locale: NS,
				inject: injected
			}, ComposerControl));
		}
		//#endregion

		return { inject, apply };
	}
});
