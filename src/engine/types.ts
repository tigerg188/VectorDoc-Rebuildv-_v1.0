export type PipelineStrategy = "auto" | "local_only" | "vision_scan";

export type PageProcessingMode =
  | "VECTOR_NATIVE"
  | "VECTOR_HYBRID"
  | "RASTER_SCAN";

export type OcrEngineUsed =
  | "none"
  | "tesseract_local"
  | "vision_ocr"
  | "hybrid_fallback";

export type ShapeKind = "rect" | "roundRect" | "diamond" | "ellipse";

export type TextAlign = "left" | "center" | "right";

export type ElementRole =
  | "shape"
  | "table_cell"
  | "connector_label"
  | "header"
  | "footer"
  | "paragraph";

export interface Point2D {
  x: number;
  y: number;
}

export interface VectorShape {
  id: string;
  kind: ShapeKind;
  x: number;
  y: number;
  w: number;
  h: number;
  cornerRadius?: number;
  strokeColor: string;
  strokeWidth: number;
  fillColor: string; // "transparent" or hex
  text: string;
  translatedText?: string;
  fontSize: number;
  bold: boolean;
  textColor: string;
  align: TextAlign;
  valign?: "top" | "center" | "bottom";
  textSource: "vector" | "tesseract" | "vision_ocr" | "manual";
  confidence?: number;
}

export interface TableCellNode {
  id: string;
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  translatedText?: string;
  fontSize: number;
  bold: boolean;
  textColor: string;
  align: TextAlign;
  fillColor: string;
  textSource: "vector" | "tesseract" | "vision_ocr" | "manual";
  confidence?: number;
}

export interface TableNode {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  colWidths: number[];
  rowHeights: number[];
  strokeColor: string;
  strokeWidth: number;
  cells: TableCellNode[];
}

export interface VectorConnector {
  id: string;
  points: Point2D[];
  strokeColor: string;
  strokeWidth: number;
  startArrow: boolean;
  endArrow: boolean;
  dashed?: boolean;
}

export interface TextBlock {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  text: string;
  translatedText?: string;
  fontSize: number;
  bold: boolean;
  textColor: string;
  align: TextAlign;
  role: ElementRole;
  textSource: "vector" | "tesseract" | "vision_ocr" | "manual";
  confidence?: number;
}

export interface PageAnalysis {
  mode: PageProcessingMode;
  ocrEngine: OcrEngineUsed;
  vectorPathCount: number;
  imageOpCount: number;
  rawTextItemCount: number;
  textIntegrityScore: number; // 0..1
  anomalies: string[];
  cvDetectedBoxes: number;
  processingMs: number;
  llmCallsUsed: number;
}

export interface DocPage {
  pageNumber: number;
  widthPt: number;
  heightPt: number;
  previewImageDataUrl: string;
  shapes: VectorShape[];
  tables: TableNode[];
  connectors: VectorConnector[];
  textBlocks: TextBlock[];
  analysis: PageAnalysis;
}

export interface DocDocument {
  id: string;
  fileName: string;
  fileType: "pdf" | "image";
  totalPages: number;
  pages: DocPage[];
  createdAt: number;
}

export interface GlossaryEntry {
  id: string;
  source: string;
  target: string;
}

export type DocxExportVariant = "source" | "translated" | "bilingual";
