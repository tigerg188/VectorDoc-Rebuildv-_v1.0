import * as pdfjsLib from "pdfjs-dist";
import pdfWorkerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type {
  DocDocument,
  DocPage,
  GlossaryEntry,
  PipelineStrategy,
} from "./types";
import { parsePdfPageAlgorithmically } from "./vectorParser";
import { applyAutoOcrLayer, createRasterDocPage } from "./ocrLayer";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("Failed to read uploaded image file."));
    reader.readAsDataURL(file);
  });
}

/**
 * Main generic entry point for processing any uploaded PDF or raster scan image.
 */
export async function processUploadedDocument(
  file: File,
  strategy: PipelineStrategy,
  onProgress?: (msg: string) => void
): Promise<DocDocument> {
  const isPdf =
    file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");

  const pages: DocPage[] = [];

  if (isPdf) {
    onProgress?.(`正在读取 PDF 文档结构: ${file.name}`);
    const buffer = await file.arrayBuffer();
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(buffer),
      verbosity: 0,
    });
    const pdf = await loadingTask.promise;
    const totalPages = pdf.numPages;

    for (let p = 1; p <= totalPages; p++) {
      onProgress?.(`第 ${p} / ${totalPages} 页: 正在执行矢量指令流与文本完整性分析...`);
      const pdfPage = await pdf.getPage(p);
      const parsed = await parsePdfPageAlgorithmically(pdfPage, p, 2.5);
      const finalPage = await applyAutoOcrLayer(parsed, strategy, (subMsg) =>
        onProgress?.(`第 ${p} / ${totalPages} 页: ${subMsg}`)
      );
      pages.push(finalPage);
    }

    return {
      id: `doc_${Date.now()}`,
      fileName: file.name,
      fileType: "pdf",
      totalPages: pdf.numPages,
      pages,
      createdAt: Date.now(),
    };
  }

  // Raster image upload (PNG/JPG/WEBP)
  onProgress?.(`正在载入光学扫描图像: ${file.name}`);
  const dataUrl = await readFileAsDataUrl(file);
  const basePage = await createRasterDocPage(dataUrl, 1);
  const finalPage = await applyAutoOcrLayer(basePage, strategy, (subMsg) =>
    onProgress?.(subMsg)
  );
  pages.push(finalPage);

  return {
    id: `doc_${Date.now()}`,
    fileName: file.name,
    fileType: "image",
    totalPages: 1,
    pages,
    createdAt: Date.now(),
  };
}

/**
 * Re-runs OCR layer on a single existing DocPage (e.g. switching to Vision OCR manually).
 */
export async function reprocessPageWithStrategy(
  page: DocPage,
  strategy: PipelineStrategy,
  onProgress?: (msg: string) => void
): Promise<DocPage> {
  const cloned: DocPage = JSON.parse(JSON.stringify(page));
  if (cloned.analysis.mode === "VECTOR_NATIVE" && strategy === "vision_scan") {
    cloned.analysis.mode = "VECTOR_HYBRID";
  }
  return await applyAutoOcrLayer(cloned, strategy, onProgress);
}

/**
 * Translates all text-bearing nodes in a DocDocument into Simplified Chinese
 * via backend /api/translate, honoring user-configured glossary entries.
 */
export async function translateDocumentToChinese(
  doc: DocDocument,
  glossary: GlossaryEntry[],
  onProgress?: (msg: string) => void
): Promise<DocDocument> {
  const items: Array<{ id: string; role: string; text: string }> = [];

  doc.pages.forEach((page, pIdx) => {
    page.shapes.forEach((s) => {
      if (s.text.trim()) {
        items.push({ id: `p${pIdx}:${s.id}`, role: s.kind, text: s.text });
      }
    });
    page.tables.forEach((t) => {
      t.cells.forEach((c) => {
        if (c.text.trim()) {
          items.push({ id: `p${pIdx}:${c.id}`, role: "table_cell", text: c.text });
        }
      });
    });
    page.textBlocks.forEach((tb) => {
      if (tb.text.trim()) {
        items.push({ id: `p${pIdx}:${tb.id}`, role: tb.role, text: tb.text });
      }
    });
  });

  if (items.length === 0) {
    return doc;
  }

  const translationMap = new Map<string, string>();
  const batchSize = 30;

  const translateChunk = async (
    chunk: Array<{ id: string; role: string; text: string }>
  ): Promise<void> => {
    let lastErr: Error | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const resp = await fetch("/api/translate", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          items: chunk,
          glossary: glossary.map((g) => ({ source: g.source, target: g.target })),
          targetLanguage: "简体中文 (Simplified Chinese)",
        }),
      });
      const rawText = await resp.text();
      let json: {
        error?: string;
        translations?: Array<{ id?: string; translatedText?: string }>;
      };
      try {
        json = JSON.parse(rawText);
      } catch {
        const isHtml = /^\s*</.test(rawText);
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 800));
          continue;
        }
        lastErr = new Error(
          isHtml
            ? `预览网关拦截了翻译请求并返回了 HTML 页面 (HTTP ${resp.status})，通常是会话过期或服务刚重启导致，请刷新当前页面后重试。`
            : `翻译接口返回了非 JSON 响应 (HTTP ${resp.status}): ${rawText.trim().slice(0, 120)}`
        );
        break;
      }
      if (!resp.ok) {
        if ((resp.status === 502 || resp.status === 503 || resp.status === 504) && attempt === 0) {
          await new Promise((r) => setTimeout(r, 800));
          continue;
        }
        lastErr = new Error(json.error || `Translation API error (${resp.status})`);
        break;
      }
      for (const row of json.translations ?? []) {
        if (row && typeof row.id === "string" && typeof row.translatedText === "string") {
          translationMap.set(row.id, row.translatedText);
        }
      }
      return;
    }

    if (chunk.length > 1) {
      const mid = Math.ceil(chunk.length / 2);
      await translateChunk(chunk.slice(0, mid));
      await translateChunk(chunk.slice(mid));
      return;
    }
    throw lastErr ?? new Error("翻译请求失败，请刷新页面后重试。");
  };

  for (let i = 0; i < items.length; i += batchSize) {
    const chunk = items.slice(i, i + batchSize);
    onProgress?.(
      `正在翻译第 ${i + 1}–${Math.min(i + batchSize, items.length)} / ${
        items.length
      } 个文档节点...`
    );
    await translateChunk(chunk);
  }

  const nextDoc: DocDocument = JSON.parse(JSON.stringify(doc));
  nextDoc.pages.forEach((page, pIdx) => {
    page.shapes.forEach((s) => {
      const tr = translationMap.get(`p${pIdx}:${s.id}`);
      if (tr !== undefined) s.translatedText = tr;
    });
    page.tables.forEach((t) => {
      t.cells.forEach((c) => {
        const tr = translationMap.get(`p${pIdx}:${c.id}`);
        if (tr !== undefined) c.translatedText = tr;
      });
    });
    page.textBlocks.forEach((tb) => {
      const tr = translationMap.get(`p${pIdx}:${tb.id}`);
      if (tr !== undefined) tb.translatedText = tr;
    });
    page.analysis.llmCallsUsed += Math.ceil(items.length / batchSize);
  });

  return nextDoc;
}
