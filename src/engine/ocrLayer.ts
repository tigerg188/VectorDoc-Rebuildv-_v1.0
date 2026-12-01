import { createWorker } from "tesseract.js";
import type {
  DocPage,
  PipelineStrategy,
  ShapeKind,
  TableNode,
  TextAlign,
  TextBlock,
  VectorConnector,
  VectorShape,
} from "./types";
import { normalizeScriptUnicode } from "./unicodeNormalizer";
import { analyzeRasterImageCv } from "./rasterCvAnalyzer";

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = dataUrl;
  });
}

async function cropRegionToBase64(
  img: HTMLImageElement,
  pageW: number,
  pageH: number,
  box: { x: number; y: number; w: number; h: number },
  padPt = 4,
  insetBorderMask = false,
  maskBoxes: Array<{ x: number; y: number; w: number; h: number }> = []
): Promise<{ mimeType: string; base64: string }> {
  const scaleX = img.width / pageW;
  const scaleY = img.height / pageH;

  // For bordered shapes and table cells, shrink inward slightly if box is large enough
  // so black border strokes stay outside the crop and cannot be misread as '|' or '_'.
  const effectivePad = insetBorderMask
    ? box.w > 18 && box.h > 14
      ? -0.9
      : 0
    : padPt;

  const cropXPt = Math.max(0, box.x - effectivePad);
  const cropYPt = Math.max(0, box.y - effectivePad);
  const sx = Math.floor(cropXPt * scaleX);
  const sy = Math.floor(cropYPt * scaleY);
  const sw = Math.max(
    4,
    Math.min(img.width - sx, Math.ceil((box.w + effectivePad * 2) * scaleX))
  );
  const sh = Math.max(
    4,
    Math.min(img.height - sy, Math.ceil((box.h + effectivePad * 2) * scaleY))
  );

  const canvas = document.createElement("canvas");
  const upscale = sw < 120 || sh < 45 ? 2 : 1;
  const rawW = Math.max(16, sw * upscale);
  const rawH = Math.max(16, sh * upscale);
  const capScale = Math.min(1, 960 / Math.max(rawW, rawH));
  canvas.width = Math.max(16, Math.round(rawW * capScale));
  canvas.height = Math.max(16, Math.round(rawH * capScale));
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);

  // Paint white over any enclosed child shapes/tables so container OCR only reads container's own text
  if (maskBoxes.length > 0) {
    const pxPerPtX = (canvas.width / sw) * scaleX;
    const pxPerPtY = (canvas.height / sh) * scaleY;
    ctx.fillStyle = "#ffffff";
    for (const mb of maskBoxes) {
      const mx = Math.floor((mb.x - 1.5 - cropXPt) * pxPerPtX);
      const my = Math.floor((mb.y - 1.5 - cropYPt) * pxPerPtY);
      const mw = Math.ceil((mb.w + 3) * pxPerPtX);
      const mh = Math.ceil((mb.h + 3) * pxPerPtY);
      ctx.fillRect(mx, my, mw, mh);
    }
  }

  if (insetBorderMask && canvas.width > 12 && canvas.height > 12) {
    // Mask a thin 1px strip along the cropped edges to erase any residual border pixels
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, 1);
    ctx.fillRect(0, canvas.height - 1, canvas.width, 1);
    ctx.fillRect(0, 0, 1, canvas.height);
    ctx.fillRect(canvas.width - 1, 0, 1, canvas.height);
  }

  const dataUrl = canvas.toDataURL("image/jpeg", 0.84);
  return { mimeType: "image/jpeg", base64: dataUrl.split(",")[1] ?? "" };
}

async function compressFullPageForOcr(
  dataUrl: string,
  maxDim = 1280
): Promise<{ mimeType: string; base64: string }> {
  const img = await loadImage(dataUrl);
  const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(32, Math.round(img.width * scale));
  canvas.height = Math.max(32, Math.round(img.height * scale));
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const out = canvas.toDataURL("image/jpeg", 0.84);
  return { mimeType: "image/jpeg", base64: out.split(",")[1] ?? "" };
}

function dataUrlToBase64(dataUrl: string): { mimeType: string; base64: string } {
  const [header, base64] = dataUrl.split(",");
  const mimeMatch = header?.match(/data:([^;]+)/);
  return {
    mimeType: mimeMatch?.[1] ?? "image/png",
    base64: base64 ?? "",
  };
}

async function safeFetchJson<T>(url: string, payload: unknown): Promise<T> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const resp = await fetch(url, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
    });
    const rawText = await resp.text();
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 800));
        continue;
      }
      const isHtml = /^\s*</.test(rawText);
      const trimmed = rawText.trim().slice(0, 120);
      throw new Error(
        isHtml
          ? `预览网关拦截了 ${url} 请求并返回了 HTML 页面 (HTTP ${resp.status})，请刷新当前页面重新建立会话后重试。`
          : `服务端接口 ${url} 返回了非 JSON 响应 (HTTP ${resp.status}) (${trimmed})`
      );
    }
    if (!resp.ok) {
      if ((resp.status === 502 || resp.status === 503 || resp.status === 504) && attempt === 0) {
        await new Promise((r) => setTimeout(r, 800));
        continue;
      }
      const errMsg =
        (parsed as { error?: string })?.error || `HTTP ${resp.status} error`;
      throw new Error(errMsg);
    }
    return parsed as T;
  }
  throw new Error(`服务端接口 ${url} 请求失败，请重试。`);
}

async function runTesseractOnImages(
  images: Array<{ id: string; mimeType: string; base64: string }>,
  onProgress?: (msg: string) => void
): Promise<{
  results: Map<string, { text: string; confidence: number }>;
  avgConfidence: number;
}> {
  onProgress?.("正在初始化本地 Tesseract 多语种 OCR 引擎 (lao+eng)...");
  const worker = await createWorker(["lao", "eng"]);
  const results = new Map<string, { text: string; confidence: number }>();
  let confSum = 0;

  try {
    for (let i = 0; i < images.length; i++) {
      onProgress?.(`本地 OCR 识别区块 ${i + 1} / ${images.length}...`);
      const dataUri = `data:${images[i].mimeType};base64,${images[i].base64}`;
      const ret = await worker.recognize(dataUri);
      const clean = normalizeScriptUnicode(ret.data.text ?? "");
      const conf = Number((ret.data.confidence ?? 0).toFixed(1));
      results.set(images[i].id, { text: clean, confidence: conf });
      confSum += conf;
    }
  } finally {
    await worker.terminate();
  }

  return {
    results,
    avgConfidence: images.length > 0 ? confSum / images.length : 0,
  };
}

async function callRegionChunkWithSplitRetry(
  chunk: Array<{ id: string; mimeType: string; imageBase64: string }>,
  map: Map<string, string>
): Promise<number> {
  try {
    const json = await safeFetchJson<{
      results?: Array<{ id?: string; text?: string }>;
    }>("/api/ocr", { mode: "regions", regions: chunk });
    for (const row of json.results ?? []) {
      if (row && typeof row.id === "string" && typeof row.text === "string") {
        map.set(row.id, normalizeScriptUnicode(row.text));
      }
    }
    return 1;
  } catch (err) {
    if (chunk.length <= 1) {
      throw err;
    }
    const mid = Math.ceil(chunk.length / 2);
    const leftCalls = await callRegionChunkWithSplitRetry(chunk.slice(0, mid), map);
    const rightCalls = await callRegionChunkWithSplitRetry(chunk.slice(mid), map);
    return leftCalls + rightCalls;
  }
}

async function callServerRegionOcr(
  regions: Array<{ id: string; mimeType: string; imageBase64: string }>,
  onProgress?: (msg: string) => void
): Promise<{ map: Map<string, string>; calls: number }> {
  const map = new Map<string, string>();
  const batchSize = 6;
  const totalBatches = Math.ceil(regions.length / batchSize);
  let calls = 0;

  for (let i = 0; i < regions.length; i += batchSize) {
    const batchNum = Math.floor(i / batchSize) + 1;
    onProgress?.(`正在调用高精度视觉 OCR 校对第 ${batchNum} / ${totalBatches} 批区域...`);
    const chunk = regions.slice(i, i + batchSize);
    calls += await callRegionChunkWithSplitRetry(chunk, map);
  }
  return { map, calls };
}

interface VisionFullPageResponse {
  shapes: Array<{
    kind: string;
    x: number;
    y: number;
    w: number;
    h: number;
    strokeColor?: string;
    fillColor?: string;
    text: string;
    bold?: boolean;
    textColor?: string;
    align?: string;
  }>;
  tables: Array<{
    x: number;
    y: number;
    w: number;
    h: number;
    rows: Array<{
      cells: Array<{
        colSpan?: number;
        rowSpan?: number;
        text: string;
        bold?: boolean;
        textColor?: string;
        align?: string;
      }>;
    }>;
  }>;
  connectors: Array<{
    points: Array<{ x: number; y: number }>;
    endArrow: boolean;
    startArrow?: boolean;
    strokeColor?: string;
  }>;
  textBlocks: Array<{
    x: number;
    y: number;
    w: number;
    h: number;
    text: string;
    bold?: boolean;
    textColor?: string;
    align?: string;
    role?: string;
  }>;
}

async function callServerFullPageOcr(
  imageDataUrl: string
): Promise<VisionFullPageResponse> {
  const { mimeType, base64 } = await compressFullPageForOcr(imageDataUrl, 1280);
  const json = await safeFetchJson<{ pageData: VisionFullPageResponse }>(
    "/api/ocr",
    {
      mode: "full_page",
      mimeType,
      imageBase64: base64,
    }
  );
  return json.pageData;
}

function normalizeShapeKind(k: string): ShapeKind {
  if (k === "roundRect" || k === "diamond" || k === "ellipse") return k;
  return "rect";
}

function normalizeAlign(a?: string): TextAlign {
  if (a === "left" || a === "right") return a;
  return "center";
}

/**
 * Automatically routes a parsed DocPage (or scanned image DocPage) through
 * the appropriate OCR layer if needed, while preserving deterministic vector geometry.
 */
export async function applyAutoOcrLayer(
  page: DocPage,
  strategy: PipelineStrategy,
  onProgress?: (msg: string) => void
): Promise<DocPage> {
  const startMs = performance.now();

  // 1. Clean Vector PDF -> 0 OCR, 0 LLM!
  if (page.analysis.mode === "VECTOR_NATIVE") {
    return page;
  }

  // 2. Vector PDF with intact geometry but corrupted font ToUnicode mapping ->
  //    Preserve 100% deterministic vector geometry; OCR ONLY text-bearing regions!
  if (page.analysis.mode === "VECTOR_HYBRID") {
    const img = await loadImage(page.previewImageDataUrl);

    interface RegionTarget {
      id: string;
      box: { x: number; y: number; w: number; h: number };
      isBordered: boolean;
      maskBoxes?: Array<{ x: number; y: number; w: number; h: number }>;
      apply: (txt: string, source: "tesseract" | "vision_ocr", conf?: number) => void;
    }

    const targets: RegionTarget[] = [];

    for (const shape of page.shapes) {
      if (shape.text.trim()) {
        const sArea = shape.w * shape.h;
        const childMasks: Array<{ x: number; y: number; w: number; h: number }> = [];
        for (const other of page.shapes) {
          if (other.id === shape.id) continue;
          if (
            other.w * other.h < sArea * 0.88 &&
            other.x >= shape.x - 3 &&
            other.y >= shape.y - 3 &&
            other.x + other.w <= shape.x + shape.w + 3 &&
            other.y + other.h <= shape.y + shape.h + 3
          ) {
            childMasks.push(other);
          }
        }
        for (const tbl of page.tables) {
          if (
            tbl.x >= shape.x - 3 &&
            tbl.y >= shape.y - 3 &&
            tbl.x + tbl.w <= shape.x + shape.w + 3 &&
            tbl.y + tbl.h <= shape.y + shape.h + 3
          ) {
            childMasks.push(tbl);
          }
        }
        targets.push({
          id: shape.id,
          box: shape,
          isBordered: shape.strokeColor !== "transparent",
          maskBoxes: childMasks,
          apply: (txt, source, conf) => {
            shape.text = txt;
            shape.textSource = source;
            shape.confidence = conf;
          },
        });
      }
    }

    for (const table of page.tables) {
      for (const cell of table.cells) {
        if (cell.text.trim()) {
          targets.push({
            id: cell.id,
            box: cell,
            isBordered: true,
            apply: (txt, source, conf) => {
              cell.text = txt;
              cell.textSource = source;
              cell.confidence = conf;
            },
          });
        }
      }
    }

    for (const tb of page.textBlocks) {
      if (tb.text.trim()) {
        targets.push({
          id: tb.id,
          box: tb,
          isBordered: false,
          apply: (txt, source, conf) => {
            tb.text = txt;
            tb.textSource = source;
            tb.confidence = conf;
          },
        });
      }
    }

    if (targets.length === 0) return page;

    onProgress?.(
      `检测到字体映射异常 (完整度 ${Math.round(
        page.analysis.textIntegrityScore * 100
      )}%)，保留 100% 矢量几何并裁切 ${targets.length} 个文本区域进入 OCR 修复...`
    );

    const croppedRegions = await Promise.all(
      targets.map(async (t) => {
        const crop = await cropRegionToBase64(
          img,
          page.widthPt,
          page.heightPt,
          t.box,
          t.isBordered ? 0 : 2.5,
          t.isBordered,
          t.maskBoxes
        );
        return {
          id: t.id,
          mimeType: crop.mimeType,
          imageBase64: crop.base64,
        };
      })
    );

    if (strategy === "vision_scan") {
      onProgress?.(`正在调用高精度视觉 OCR 批量校对 ${croppedRegions.length} 个区域...`);
      const { map, calls } = await callServerRegionOcr(croppedRegions, onProgress);
      for (const t of targets) {
        const resText = map.get(t.id);
        if (resText !== undefined && resText.length > 0) {
          t.apply(resText, "vision_ocr", 98);
        }
      }
      page.analysis.ocrEngine = "vision_ocr";
      page.analysis.llmCallsUsed += calls;
      page.analysis.processingMs += Math.round(performance.now() - startMs);
      return page;
    }

    // Algorithmic-first: run local Tesseract first
    const tess = await runTesseractOnImages(
      croppedRegions.map((r) => ({
        id: r.id,
        mimeType: r.mimeType,
        base64: r.imageBase64,
      })),
      onProgress
    );

    for (const t of targets) {
      const hit = tess.results.get(t.id);
      if (hit && hit.text.length > 0) {
        t.apply(hit.text, "tesseract", hit.confidence);
      }
    }

    // In 'auto' mode, escalate low-confidence or anomaly regions to Vision OCR
    if (strategy === "auto") {
      const weakTargets = targets.filter((t) => {
        const hit = tess.results.get(t.id);
        return !hit || hit.confidence < 80 || hit.text.length === 0;
      });
      if (weakTargets.length > 0) {
        onProgress?.(
          `Tesseract 平均置信度 ${Math.round(
            tess.avgConfidence
          )}%，自动将 ${weakTargets.length} 个低置信度区域升级至高精度视觉 OCR...`
        );
        const weakCrops = croppedRegions.filter((r) =>
          weakTargets.some((wt) => wt.id === r.id)
        );
        const { map, calls } = await callServerRegionOcr(weakCrops, onProgress);
        for (const wt of weakTargets) {
          const resText = map.get(wt.id);
          if (resText !== undefined && resText.length > 0) {
            wt.apply(resText, "vision_ocr", 97);
          }
        }
        page.analysis.ocrEngine = "hybrid_fallback";
        page.analysis.llmCallsUsed += calls;
        page.analysis.processingMs += Math.round(performance.now() - startMs);
        return page;
      }
    }

    page.analysis.ocrEngine = "tesseract_local";
    page.analysis.processingMs += Math.round(performance.now() - startMs);
    return page;
  }

  // 3. RASTER_SCAN (Optical Scan PDF or Uploaded Image)
  onProgress?.("正在运行纯算法 CV 结构线框与对比度分析...");
  const cv = await analyzeRasterImageCv(page.previewImageDataUrl);
  page.analysis.cvDetectedBoxes = cv.boxes.length;

  const { base64 } = dataUrlToBase64(page.previewImageDataUrl);

  const runVisionFullPage = async () => {
    onProgress?.("正在调用高精度视觉结构化 OCR 重建扫描件...");
    const data = await callServerFullPageOcr(page.previewImageDataUrl);
    const sx = page.widthPt / 1000;
    const sy = page.heightPt / 1000;

    page.shapes = (data.shapes ?? []).map((s, idx): VectorShape => ({
      id: `shape_${idx}`,
      kind: normalizeShapeKind(s.kind),
      x: s.x * sx,
      y: s.y * sy,
      w: Math.max(12, s.w * sx),
      h: Math.max(12, s.h * sy),
      cornerRadius: s.kind === "roundRect" ? Math.min(s.w * sx, s.h * sy) * 0.15 : undefined,
      strokeColor: s.strokeColor || "#000000",
      strokeWidth: 1,
      fillColor: s.fillColor || "transparent",
      text: normalizeScriptUnicode(s.text ?? ""),
      fontSize: 10,
      bold: Boolean(s.bold),
      textColor: s.textColor || "#000000",
      align: normalizeAlign(s.align),
      textSource: "vision_ocr",
      confidence: 96,
    }));

    page.tables = (data.tables ?? []).map((t, tIdx): TableNode => {
      const tx = t.x * sx;
      const ty = t.y * sy;
      const tw = Math.max(40, t.w * sx);
      const th = Math.max(24, t.h * sy);
      const rows = t.rows ?? [];
      const numRows = Math.max(1, rows.length);
      const numCols = Math.max(
        1,
        ...rows.map((r) =>
          (r.cells ?? []).reduce((s, c) => s + Math.max(1, c.colSpan ?? 1), 0)
        )
      );
      const colW = tw / numCols;
      const rowH = th / numRows;
      const colWidths = Array.from({ length: numCols }, () => colW);
      const rowHeights = Array.from({ length: numRows }, () => rowH);

      const cells: TableNode["cells"] = [];
      rows.forEach((r, rIdx) => {
        let cCursor = 0;
        (r.cells ?? []).forEach((c) => {
          const cSpan = Math.max(1, c.colSpan ?? 1);
          const rSpan = Math.max(1, c.rowSpan ?? 1);
          cells.push({
            id: `cell_${tIdx}_${rIdx}_${cCursor}`,
            row: rIdx,
            col: cCursor,
            rowSpan: rSpan,
            colSpan: cSpan,
            x: tx + cCursor * colW,
            y: ty + rIdx * rowH,
            w: colW * cSpan,
            h: rowH * rSpan,
            text: normalizeScriptUnicode(c.text ?? ""),
            fontSize: 10,
            bold: Boolean(c.bold),
            textColor: c.textColor || "#000000",
            align: normalizeAlign(c.align),
            fillColor: "transparent",
            textSource: "vision_ocr",
            confidence: 96,
          });
          cCursor += cSpan;
        });
      });

      return {
        id: `table_${tIdx}`,
        x: tx,
        y: ty,
        w: tw,
        h: th,
        colWidths,
        rowHeights,
        strokeColor: "#000000",
        strokeWidth: 1,
        cells,
      };
    });

    page.connectors = (data.connectors ?? []).map((c, idx): VectorConnector => ({
      id: `conn_${idx}`,
      points: (c.points ?? []).map((p) => ({ x: p.x * sx, y: p.y * sy })),
      strokeColor: c.strokeColor || "#000000",
      strokeWidth: 1,
      startArrow: Boolean(c.startArrow),
      endArrow: Boolean(c.endArrow),
    }));

    page.textBlocks = (data.textBlocks ?? []).map((tb, idx): TextBlock => ({
      id: `tb_${idx}`,
      x: tb.x * sx,
      y: tb.y * sy,
      w: Math.max(16, tb.w * sx),
      h: Math.max(12, tb.h * sy),
      text: normalizeScriptUnicode(tb.text ?? ""),
      fontSize: 10,
      bold: Boolean(tb.bold),
      textColor: tb.textColor || "#000000",
      align: normalizeAlign(tb.align),
      role:
        tb.role === "header" ||
        tb.role === "footer" ||
        tb.role === "connector_label"
          ? tb.role
          : "paragraph",
      textSource: "vision_ocr",
      confidence: 96,
    }));

    page.analysis.ocrEngine = "vision_ocr";
    page.analysis.llmCallsUsed += 1;
    page.analysis.processingMs += Math.round(performance.now() - startMs);
    return page;
  };

  if (strategy === "vision_scan") {
    return await runVisionFullPage();
  }

  // Local algorithmic CV boxes + Tesseract OCR
  onProgress?.("正在运行本地 Tesseract 光学字符识别...");
  const worker = await createWorker(["lao", "eng"]);
  try {
    const ret = await worker.recognize(`data:image/png;base64,${base64}`);
    const conf = Number((ret.data.confidence ?? 0).toFixed(1));

    // Escalate automatically if scan layout is complex or Tesseract confidence is below 78%
    if (strategy === "auto" && (conf < 78 || cv.boxes.length >= 3)) {
      await worker.terminate();
      return await runVisionFullPage();
    }

    // Build layout from CV boxes + Tesseract lines
    const img = await loadImage(page.previewImageDataUrl);
    const sx = page.widthPt / img.width;
    const sy = page.heightPt / img.height;

    const lines = (ret.data.blocks ?? [])
      .flatMap((b) => b.paragraphs ?? [])
      .flatMap((p) => p.lines ?? []);

    const shapes: VectorShape[] = cv.boxes.map((b, idx) => ({
      id: `shape_${idx}`,
      kind: "rect",
      x: b.x * page.widthPt,
      y: b.y * page.heightPt,
      w: b.w * page.widthPt,
      h: b.h * page.heightPt,
      strokeColor: "#000000",
      strokeWidth: 1,
      fillColor: "transparent",
      text: "",
      fontSize: 10,
      bold: false,
      textColor: "#000000",
      align: "center",
      textSource: "tesseract",
      confidence: conf,
    }));

    const textBlocks: TextBlock[] = [];
    for (let i = 0; i < lines.length; i++) {
      const ln = lines[i];
      const txt = normalizeScriptUnicode(ln.text ?? "");
      if (!txt) continue;
      const lx = ln.bbox.x0 * sx;
      const ly = ln.bbox.y0 * sy;
      const lw = Math.max(10, (ln.bbox.x1 - ln.bbox.x0) * sx);
      const lh = Math.max(10, (ln.bbox.y1 - ln.bbox.y0) * sy);
      const cx = lx + lw / 2;
      const cy = ly + lh / 2;

      const host = shapes.find(
        (s) => cx >= s.x && cx <= s.x + s.w && cy >= s.y && cy <= s.y + s.h
      );
      if (host) {
        host.text = host.text ? `${host.text}\n${txt}` : txt;
      } else {
        textBlocks.push({
          id: `tb_${textBlocks.length}`,
          x: lx,
          y: ly,
          w: lw,
          h: lh,
          text: txt,
          fontSize: Math.max(8, Math.min(18, lh * 0.78)),
          bold: false,
          textColor: "#000000",
          align: "left",
          role: "paragraph",
          textSource: "tesseract",
          confidence: ln.confidence,
        });
      }
    }

    // Fallback if line array was empty
    if (textBlocks.length === 0 && shapes.every((s) => !s.text) && ret.data.text?.trim()) {
      textBlocks.push({
        id: "tb_0",
        x: 48,
        y: 48,
        w: page.widthPt - 96,
        h: page.heightPt - 96,
        text: normalizeScriptUnicode(ret.data.text),
        fontSize: 10.5,
        bold: false,
        textColor: "#000000",
        align: "left",
        role: "paragraph",
        textSource: "tesseract",
        confidence: conf,
      });
    }

    page.shapes = shapes;
    page.textBlocks = textBlocks;
    page.analysis.ocrEngine = "tesseract_local";
    page.analysis.processingMs += Math.round(performance.now() - startMs);
    return page;
  } finally {
    try {
      await worker.terminate();
    } catch {
      // already terminated on escalation
    }
  }
}

/**
 * Wraps an uploaded raster image (PNG/JPG/WEBP) into a DocPage ready for CV + OCR.
 */
export async function createRasterDocPage(
  imageDataUrl: string,
  pageNumber = 1
): Promise<DocPage> {
  const img = await loadImage(imageDataUrl);
  // Fit onto standard A4 proportions while preserving exact image aspect ratio
  const aspect = img.height / Math.max(1, img.width);
  const widthPt = 595.28;
  const heightPt = Number((widthPt * aspect).toFixed(2));

  return {
    pageNumber,
    widthPt,
    heightPt,
    previewImageDataUrl: imageDataUrl,
    shapes: [],
    tables: [],
    connectors: [],
    textBlocks: [],
    analysis: {
      mode: "RASTER_SCAN",
      ocrEngine: "none",
      vectorPathCount: 0,
      imageOpCount: 1,
      rawTextItemCount: 0,
      textIntegrityScore: 0,
      anomalies: ["光学扫描图片，自动路由至 CV 框线检测与 OCR 引擎"],
      cvDetectedBoxes: 0,
      processingMs: 0,
      llmCallsUsed: 0,
    },
  };
}
