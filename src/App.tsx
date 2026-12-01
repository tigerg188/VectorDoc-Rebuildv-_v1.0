import React, { useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Eye,
  FileText,
  Languages,
  Layers,
  RefreshCw,
  ScanLine,
  Upload,
} from "lucide-react";
import type {
  DocDocument,
  DocPage,
  DocxExportVariant,
  GlossaryEntry,
  PipelineStrategy,
} from "./engine/types";
import {
  processUploadedDocument,
  reprocessPageWithStrategy,
  translateDocumentToChinese,
} from "./engine/pdfPipeline";
import { exportDocumentToDocx } from "./engine/docxExporter";
import {
  ReconstructedSvgCanvas,
  type SelectedNodeRef,
} from "./components/ReconstructedSvgCanvas";
import { NodeInspectorPanel } from "./components/NodeInspectorPanel";
import { TranslationPanel } from "./components/TranslationPanel";

type ActiveTab = "workspace" | "diagnostics" | "translation";

const MODE_LABELS: Record<DocPage["analysis"]["mode"], string> = {
  VECTOR_NATIVE: "纯矢量算法解析",
  VECTOR_HYBRID: "矢量骨架 + OCR 文本修复",
  RASTER_SCAN: "光学扫描 CV + OCR 重建",
};

const OCR_LABELS: Record<DocPage["analysis"]["ocrEngine"], string> = {
  none: "未调用 OCR",
  tesseract_local: "本地 Tesseract",
  vision_ocr: "高精度视觉 OCR",
  hybrid_fallback: "Tesseract + 视觉升级",
};

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export default function App() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [activeTab, setActiveTab] = useState<ActiveTab>("workspace");
  const [strategy, setStrategy] = useState<PipelineStrategy>("auto");
  const [displayVariant, setDisplayVariant] = useState<DocxExportVariant>("source");
  const [showOverlayOnOriginal, setShowOverlayOnOriginal] = useState(true);
  const [showGuidesOnSvg, setShowGuidesOnSvg] = useState(false);

  const [doc, setDoc] = useState<DocDocument | null>(null);
  const [currentPageIdx, setCurrentPageIdx] = useState(0);
  const [selectedNode, setSelectedNode] = useState<SelectedNodeRef>(null);
  const [glossary, setGlossary] = useState<GlossaryEntry[]>([]);

  const [isProcessing, setIsProcessing] = useState(false);
  const [isTranslating, setIsTranslating] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string>("");
  const [errorMessage, setErrorMessage] = useState<string>("");
  const [isDragging, setIsDragging] = useState(false);

  const currentPage = doc?.pages[currentPageIdx] ?? null;

  const handleFile = async (file: File) => {
    setErrorMessage("");
    setIsProcessing(true);
    setSelectedNode(null);
    setCurrentPageIdx(0);
    setDisplayVariant("source");

    try {
      const processed = await processUploadedDocument(file, strategy, (msg) => {
        setStatusMessage(msg);
      });
      setDoc(processed);
      setStatusMessage("");
    } catch (err: unknown) {
      setErrorMessage(
        err instanceof Error ? err.message : "文档解析失败，请检查文件格式。"
      );
    } finally {
      setIsProcessing(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) handleFile(f);
    e.target.value = "";
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const f = e.dataTransfer.files?.[0];
    if (f) handleFile(f);
  };

  const updateCurrentPage = (updater: (prev: DocPage) => DocPage) => {
    if (!doc) return;
    setDoc((prevDoc) => {
      if (!prevDoc) return prevDoc;
      const nextPages = [...prevDoc.pages];
      nextPages[currentPageIdx] = updater(nextPages[currentPageIdx]);
      return { ...prevDoc, pages: nextPages };
    });
  };

  const handleReprocessPage = async (targetStrategy: PipelineStrategy) => {
    if (!doc || !currentPage) return;
    setErrorMessage("");
    setIsProcessing(true);
    try {
      const updated = await reprocessPageWithStrategy(
        currentPage,
        targetStrategy,
        (msg) => setStatusMessage(msg)
      );
      updateCurrentPage(() => updated);
      setStatusMessage("");
    } catch (err: unknown) {
      setErrorMessage(
        err instanceof Error ? err.message : "OCR 重新识别失败，请稍后重试。"
      );
    } finally {
      setIsProcessing(false);
    }
  };

  const handleTranslateAll = async () => {
    if (!doc) return;
    setErrorMessage("");
    setIsTranslating(true);
    try {
      const translatedDoc = await translateDocumentToChinese(doc, glossary, (msg) =>
        setStatusMessage(msg)
      );
      setDoc(translatedDoc);
      setDisplayVariant("translated");
      setStatusMessage("");
    } catch (err: unknown) {
      setErrorMessage(
        err instanceof Error ? err.message : "中文翻译请求失败，请检查服务配置。"
      );
    } finally {
      setIsTranslating(false);
    }
  };

  const handleExportDocx = async (variant: DocxExportVariant) => {
    if (!doc) return;
    setErrorMessage("");
    setIsExporting(true);
    try {
      const blob = await exportDocumentToDocx(doc, variant);
      const baseName = doc.fileName.replace(/\.[^.]+$/, "");
      const suffix =
        variant === "source"
          ? "rebuilt"
          : variant === "translated"
            ? "zh-CN"
            : "bilingual";
      downloadBlob(blob, `${baseName}_${suffix}.docx`);
    } catch (err: unknown) {
      setErrorMessage(
        err instanceof Error ? err.message : "生成 Word (.docx) 文件失败。"
      );
    } finally {
      setIsExporting(false);
    }
  };

  const handleUpdateNodeTranslation = (
    pageIndex: number,
    kind: "shape" | "cell" | "text",
    id: string,
    translatedText: string,
    tableId?: string
  ) => {
    setDoc((prevDoc) => {
      if (!prevDoc) return prevDoc;
      const next: DocDocument = JSON.parse(JSON.stringify(prevDoc));
      const pg = next.pages[pageIndex];
      if (!pg) return prevDoc;
      if (kind === "shape") {
        const s = pg.shapes.find((item) => item.id === id);
        if (s) s.translatedText = translatedText;
      } else if (kind === "cell" && tableId) {
        const t = pg.tables.find((item) => item.id === tableId);
        const c = t?.cells.find((item) => item.id === id);
        if (c) c.translatedText = translatedText;
      } else if (kind === "text") {
        const tb = pg.textBlocks.find((item) => item.id === id);
        if (tb) tb.translatedText = translatedText;
      }
      return next;
    });
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      <input
        ref={fileInputRef}
        type="file"
        accept=".pdf,application/pdf,image/png,image/jpeg,image/webp"
        onChange={handleFileChange}
        className="hidden"
      />

      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="bg-white border-b border-slate-200 px-6 h-14 flex items-center justify-between gap-8 shrink-0">
        <a
          href="/"
          onClick={(e) => {
            e.preventDefault();
            setActiveTab("workspace");
          }}
          className="text-base font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 font-display"
        >
          VectorDoc Rebuild
        </a>

        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
          <button
            onClick={() => setActiveTab("workspace")}
            className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
              activeTab === "workspace"
                ? "border-blue-600 text-slate-900"
                : "border-transparent hover:text-slate-900"
            }`}
          >
            重建工作台
          </button>
          <button
            onClick={() => setActiveTab("diagnostics")}
            className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
              activeTab === "diagnostics"
                ? "border-blue-600 text-slate-900"
                : "border-transparent hover:text-slate-900"
            }`}
          >
            结构与诊断
          </button>
          <button
            onClick={() => setActiveTab("translation")}
            className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
              activeTab === "translation"
                ? "border-blue-600 text-slate-900"
                : "border-transparent hover:text-slate-900"
            }`}
          >
            中文翻译与术语
          </button>
        </nav>

        <div className="flex items-center gap-3 shrink-0">
          <button
            onClick={() => fileInputRef.current?.click()}
            disabled={isProcessing}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Upload className="w-3.5 h-3.5" />
            上传 PDF / 扫描件
          </button>
        </div>
      </header>

      {/* Workspace Control Bar */}
      <div className="bg-white border-b border-slate-200 px-6 py-2.5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-slate-600 whitespace-nowrap">
              解析路由策略
            </span>
            <select
              value={strategy}
              onChange={(e) => setStrategy(e.target.value as PipelineStrategy)}
              className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 focus:outline-none focus:border-blue-600"
            >
              <option value="auto">智能路由（算法优先 → 自动 OCR 兜底）</option>
              <option value="local_only">纯本地算法 + Tesseract（零大模型）</option>
              <option value="vision_scan">高精度扫描 OCR 模式</option>
            </select>
          </div>

          {doc && (
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {(
                [
                  ["source", "原文视图"],
                  ["translated", "中文译文"],
                  ["bilingual", "双语对照"],
                ] as const
              ).map(([val, label]) => (
                <button
                  key={val}
                  onClick={() => setDisplayVariant(val)}
                  className={`px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    displayVariant === val
                      ? "bg-white text-slate-900 shadow-sm"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>

        {doc && (
          <div className="flex flex-wrap items-center gap-2">
            {currentPage && (
              <button
                onClick={() => handleReprocessPage("vision_scan")}
                disabled={isProcessing}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <ScanLine className="w-3.5 h-3.5" />
                视觉 OCR 复核本页
              </button>
            )}

            <button
              onClick={handleTranslateAll}
              disabled={isTranslating || isProcessing}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-blue-200 bg-blue-50 text-xs font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Languages className="w-3.5 h-3.5" />
              {isTranslating ? "翻译中..." : "翻译为中文"}
            </button>

            <div className="h-4 w-px bg-slate-200 mx-1" />

            <button
              onClick={() => handleExportDocx("source")}
              disabled={isExporting}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 text-white text-xs font-medium hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              导出原文 .docx
            </button>

            <button
              onClick={() => handleExportDocx("translated")}
              disabled={isExporting}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              导出中文 .docx
            </button>

            <button
              onClick={() => handleExportDocx("bilingual")}
              disabled={isExporting}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              导出双语 .docx
            </button>
          </div>
        )}
      </div>

      {/* Inline Feedback Banners */}
      {(isProcessing || isTranslating || statusMessage) && (
        <div className="bg-blue-50 border-b border-blue-200 px-6 py-2.5 flex items-center gap-2.5 text-xs text-blue-800">
          <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" />
          <span>{statusMessage || "正在处理文档..."}</span>
        </div>
      )}

      {errorMessage && (
        <div className="bg-red-50 border-b border-red-200 px-6 py-2.5 flex items-center justify-between gap-3 text-xs text-red-700">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0" />
            <span>{errorMessage}</span>
          </div>
          <button
            onClick={() => setErrorMessage("")}
            className="text-red-700 underline shrink-0"
          >
            关闭
          </button>
        </div>
      )}

      {/* Main Content */}
      <main className="flex-1">
        {!doc ? (
          /* Generic Empty State */
          <div className="max-w-5xl mx-auto px-6 py-12">
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={handleDrop}
              className={`bg-white border-2 border-dashed rounded-2xl p-12 text-center transition-colors ${
                isDragging
                  ? "border-blue-600 bg-blue-50/40"
                  : "border-slate-300 hover:border-slate-400"
              }`}
            >
              <div className="w-12 h-12 rounded-xl bg-slate-100 text-slate-700 flex items-center justify-center mx-auto">
                <FileText className="w-6 h-6" />
              </div>
              <h1 className="mt-5 text-2xl font-bold text-slate-900 tracking-tight font-display">
                高精度文档数字化重建与流程图还原工作台
              </h1>
              <p className="mt-2.5 text-sm text-slate-600 max-w-2xl mx-auto leading-relaxed">
                支持任意语言的矢量 PDF、含异常字库映射的 PDF 以及光学扫描图片。系统优先使用确定性算法提取矢量几何与文本流，自动检测编码完整性并在需要时调度 OCR 层，最终生成原生可编辑 Word (.docx) 文档与中文译文。
              </p>

              <div className="mt-7 flex items-center justify-center gap-3">
                <button
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isProcessing}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-slate-900 text-white text-sm font-medium hover:bg-slate-800 transition-colors"
                >
                  <Upload className="w-4 h-4" />
                  选择本地 PDF 或扫描图片
                </button>
              </div>
              <p className="mt-3 text-xs text-slate-400">
                支持格式：.pdf · .png · .jpg · .webp（可拖拽文件至此区域）
              </p>
            </div>

            <div className="mt-8 grid grid-cols-1 md:grid-cols-4 gap-4">
              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <div className="text-xs font-semibold text-slate-900">
                  01. 自动文档路由
                </div>
                <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
                  解析页面算子流、位图占比与字符 Unicode 完整度，自动判别纯矢量、混合修复或光学扫描。
                </p>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <div className="text-xs font-semibold text-slate-900">
                  02. 矢量几何重建
                </div>
                <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
                  算法识别矩形、圆角框、菱形决策框、网格表格与折线箭头，100% 锁定坐标与配色。
                </p>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <div className="text-xs font-semibold text-slate-900">
                  03. 分级 OCR 修复层
                </div>
                <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
                  本地 CV 框线提取与 Tesseract 优先执行；低置信度区域与复杂扫描件自动升级视觉 OCR。
                </p>
              </div>
              <div className="bg-white border border-slate-200 rounded-xl p-4">
                <div className="text-xs font-semibold text-slate-900">
                  04. 原生 OOXML 与中文翻译
                </div>
                <p className="mt-1.5 text-xs text-slate-600 leading-relaxed">
                  直接生成 Word 原生 DrawingML 图形与表格，支持按框体容积自适应字号导出中文与双语版。
                </p>
              </div>
            </div>
          </div>
        ) : activeTab === "translation" ? (
          <TranslationPanel
            doc={doc}
            glossary={glossary}
            onChangeGlossary={setGlossary}
            onTranslateAll={handleTranslateAll}
            isTranslating={isTranslating}
            onUpdateNodeTranslation={handleUpdateNodeTranslation}
          />
        ) : activeTab === "diagnostics" ? (
          <div className="max-w-6xl mx-auto px-6 py-6 space-y-6">
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    逐页解析诊断与算法路由报告
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    文件：{doc.fileName} · 共 {doc.totalPages} 页
                  </p>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-medium text-slate-500">
                      <th className="py-2.5 px-4">页码</th>
                      <th className="py-2.5 px-4">路由模式</th>
                      <th className="py-2.5 px-4">OCR 引擎</th>
                      <th className="py-2.5 px-4 text-right">矢量路径</th>
                      <th className="py-2.5 px-4 text-right">文本完整度</th>
                      <th className="py-2.5 px-4 text-right">图形/表/线</th>
                      <th className="py-2.5 px-4 text-right">大模型调用</th>
                      <th className="py-2.5 px-4 text-right">耗时</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 text-xs">
                    {doc.pages.map((pg) => (
                      <tr key={pg.pageNumber} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4 font-mono-tabular font-medium">
                          第 {pg.pageNumber} 页
                        </td>
                        <td className="py-3 px-4 text-slate-800">
                          {MODE_LABELS[pg.analysis.mode]}
                        </td>
                        <td className="py-3 px-4 text-slate-600">
                          {OCR_LABELS[pg.analysis.ocrEngine]}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-tabular">
                          {pg.analysis.vectorPathCount}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-tabular">
                          {Math.round(pg.analysis.textIntegrityScore * 100)}%
                        </td>
                        <td className="py-3 px-4 text-right font-mono-tabular">
                          {pg.shapes.length} / {pg.tables.length} / {pg.connectors.length}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-tabular">
                          {pg.analysis.llmCallsUsed}
                        </td>
                        <td className="py-3 px-4 text-right font-mono-tabular text-slate-500">
                          {pg.analysis.processingMs} ms
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {currentPage && currentPage.analysis.anomalies.length > 0 && (
              <div className="bg-white border border-slate-200 rounded-xl p-5">
                <h3 className="text-sm font-semibold text-slate-900">
                  第 {currentPage.pageNumber} 页检测到的编码/版面特征
                </h3>
                <ul className="mt-2.5 space-y-1.5 text-xs text-slate-600 list-disc pl-5">
                  {currentPage.analysis.anomalies.map((a, idx) => (
                    <li key={idx}>{a}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        ) : (
          /* Workspace Split Workbench */
          <div className="max-w-[1440px] mx-auto px-6 py-4 space-y-3">
            {/* Compact Page Telemetry & Pagination Bar */}
            {currentPage && (
              <div className="bg-white border border-slate-200 rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-4">
                <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
                  <span className="font-medium text-slate-900 truncate max-w-[220px]">
                    {doc.fileName}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="inline-flex items-center gap-1.5 font-medium text-slate-800">
                    {currentPage.analysis.mode === "VECTOR_NATIVE" ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                    ) : (
                      <Layers className="w-3.5 h-3.5 text-blue-600" />
                    )}
                    {MODE_LABELS[currentPage.analysis.mode]}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular">
                    完整度 {Math.round(currentPage.analysis.textIntegrityScore * 100)}%
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular">
                    形状 {currentPage.shapes.length} / 表格 {currentPage.tables.length} /
                    箭头 {currentPage.connectors.length} / 文本块{" "}
                    {currentPage.textBlocks.length}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular">
                    OCR: {OCR_LABELS[currentPage.analysis.ocrEngine]}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono-tabular">
                    大模型调用 {currentPage.analysis.llmCallsUsed} 次
                  </span>
                </div>

                <div className="flex items-center gap-3">
                  <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={showOverlayOnOriginal}
                      onChange={(e) => setShowOverlayOnOriginal(e.target.checked)}
                      className="rounded border-slate-300 text-blue-600"
                    />
                    <Eye className="w-3.5 h-3.5" />
                    <span>原图检测框叠层</span>
                  </label>

                  <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={showGuidesOnSvg}
                      onChange={(e) => setShowGuidesOnSvg(e.target.checked)}
                      className="rounded border-slate-300 text-blue-600"
                    />
                    <span>文本边界线</span>
                  </label>

                  {doc.totalPages > 1 && (
                    <div className="flex items-center gap-1.5 text-xs font-mono-tabular">
                      <button
                        disabled={currentPageIdx === 0}
                        onClick={() => {
                          setCurrentPageIdx((i) => Math.max(0, i - 1));
                          setSelectedNode(null);
                        }}
                        className="px-2 py-1 rounded border border-slate-200 disabled:opacity-40"
                      >
                        上一页
                      </button>
                      <span>
                        {currentPageIdx + 1} / {doc.totalPages}
                      </span>
                      <button
                        disabled={currentPageIdx >= doc.totalPages - 1}
                        onClick={() => {
                          setCurrentPageIdx((i) => Math.min(doc.totalPages - 1, i + 1));
                          setSelectedNode(null);
                        }}
                        className="px-2 py-1 rounded border border-slate-200 disabled:opacity-40"
                      >
                        下一页
                      </button>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* 3-Column Comparison & Inspector Grid */}
            {currentPage && (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
                {/* Left: Original Page Render + Optional Algorithmic Bounding Overlay */}
                <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-slate-200 flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-900">
                      源文件渲染对照
                    </span>
                    <span className="text-[11px] text-slate-500 font-mono-tabular">
                      {Math.round(currentPage.widthPt)} × {Math.round(currentPage.heightPt)} pt
                    </span>
                  </div>
                  <div className="p-3 bg-slate-100">
                    <div className="relative bg-white shadow-sm border border-slate-200">
                      <img
                        src={currentPage.previewImageDataUrl}
                        alt="源文件页面"
                        className="w-full h-auto block"
                      />
                      {showOverlayOnOriginal && (
                        <svg
                          viewBox={`0 0 ${currentPage.widthPt} ${currentPage.heightPt}`}
                          className="absolute inset-0 w-full h-full pointer-events-none"
                        >
                          {currentPage.shapes.map((s) => (
                            <rect
                              key={s.id}
                              x={s.x}
                              y={s.y}
                              width={s.w}
                              height={s.h}
                              fill="rgba(37, 99, 235, 0.06)"
                              stroke="#2563EB"
                              strokeWidth={1}
                              strokeDasharray="3 2"
                            />
                          ))}
                          {currentPage.tables.map((t) => (
                            <rect
                              key={t.id}
                              x={t.x}
                              y={t.y}
                              width={t.w}
                              height={t.h}
                              fill="rgba(22, 163, 74, 0.05)"
                              stroke="#16A34A"
                              strokeWidth={1.2}
                            />
                          ))}
                        </svg>
                      )}
                    </div>
                  </div>
                </div>

                {/* Center: 1:1 Reconstructed Editable Vector Preview */}
                <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-slate-200 flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-900">
                      矢量重建预览 (点击元素可编辑)
                    </span>
                    <span className="text-[11px] text-slate-500">
                      {displayVariant === "source"
                        ? "原文重建"
                        : displayVariant === "translated"
                          ? "中文译文"
                          : "双语对照"}
                    </span>
                  </div>
                  <div className="p-3 bg-slate-100">
                    <div className="shadow-sm border border-slate-200 bg-white">
                      <ReconstructedSvgCanvas
                        page={currentPage}
                        displayVariant={displayVariant}
                        selected={selectedNode}
                        onSelect={setSelectedNode}
                        showBoundingGuides={showGuidesOnSvg}
                      />
                    </div>
                  </div>
                </div>

                {/* Right: Node Inspector & Editor */}
                <div className="lg:col-span-3 bg-white border border-slate-200 rounded-xl overflow-hidden h-[720px]">
                  <NodeInspectorPanel
                    page={currentPage}
                    selected={selectedNode}
                    onSelect={setSelectedNode}
                    onUpdatePage={updateCurrentPage}
                  />
                </div>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
