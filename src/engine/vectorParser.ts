import { OPS } from "pdfjs-dist";
import type { PDFPageProxy } from "pdfjs-dist";
import type {
  DocPage,
  Point2D,
  ShapeKind,
  TableCellNode,
  TableNode,
  TextAlign,
  TextBlock,
  VectorConnector,
  VectorShape,
} from "./types";
import { analyzeTextIntegrity, normalizeScriptUnicode } from "./unicodeNormalizer";

type Matrix6 = [number, number, number, number, number, number];

const DrawOPS = {
  moveTo: 0,
  lineTo: 1,
  curveTo: 2,
  quadraticCurveTo: 3,
  closePath: 4,
} as const;

interface RawSubpath {
  points: Point2D[];
  closed: boolean;
  lineSegments: number;
  curveSegments: number;
  strokeColor: string | null;
  fillColor: string | null;
  strokeWidth: number;
  dashed: boolean;
}

interface ArrowheadCandidate {
  cx: number;
  cy: number;
  tip: Point2D;
  vertices: Point2D[];
  color: string;
}

interface RawTextSpan {
  x: number;
  y: number;
  w: number;
  h: number;
  fontSize: number;
  text: string;
  bold: boolean;
  color: string;
}

function mulMatrix(m1: Matrix6, m2: Matrix6): Matrix6 {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function applyMatrix(m: Matrix6, x: number, y: number): Point2D {
  return {
    x: m[0] * x + m[2] * y + m[4],
    y: m[1] * x + m[3] * y + m[5],
  };
}

function parseColorArg(arg: unknown): string {
  if (typeof arg === "string") {
    if (arg.startsWith("#")) return arg.toLowerCase();
    return arg;
  }
  if (Array.isArray(arg) || ArrayBuffer.isView(arg)) {
    const arr = Array.from(arg as ArrayLike<number>);
    if (arr.length >= 3) {
      const scale = arr.every((v) => v <= 1) ? 255 : 1;
      const toHex = (n: number) =>
        Math.max(0, Math.min(255, Math.round(n * scale)))
          .toString(16)
          .padStart(2, "0");
      return `#${toHex(arr[0])}${toHex(arr[1])}${toHex(arr[2])}`;
    }
    if (arr.length === 1) {
      const g = Math.max(0, Math.min(255, Math.round(arr[0] * (arr[0] <= 1 ? 255 : 1))))
        .toString(16)
        .padStart(2, "0");
      return `#${g}${g}${g}`;
    }
  }
  return "#000000";
}

function dist(a: Point2D, b: Point2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function dedupeVertices(pts: Point2D[], tol = 0.75): Point2D[] {
  const out: Point2D[] = [];
  for (const p of pts) {
    if (out.length === 0 || dist(out[out.length - 1], p) > tol) {
      out.push(p);
    }
  }
  if (out.length > 1 && dist(out[0], out[out.length - 1]) <= tol) {
    out.pop();
  }
  return out;
}

function bboxOfPoints(pts: Point2D[]): { x: number; y: number; w: number; h: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return {
    x: minX,
    y: minY,
    w: Math.max(0, maxX - minX),
    h: Math.max(0, maxY - minY),
  };
}

function classifyClosedShape(sub: RawSubpath): {
  kind: ShapeKind;
  cornerRadius?: number;
} | null {
  const verts = dedupeVertices(sub.points, 0.8);
  const box = bboxOfPoints(sub.points);
  if (box.w < 8 || box.h < 8) return null;

  if (sub.curveSegments >= 4 && sub.lineSegments >= 2 && sub.lineSegments <= 8) {
    return {
      kind: "roundRect",
      cornerRadius: Math.min(box.w, box.h) * 0.16,
    };
  }

  if (sub.curveSegments >= 4 && sub.lineSegments === 0) {
    return { kind: "ellipse" };
  }

  if (verts.length === 4) {
    const edges = [
      [verts[0], verts[1]],
      [verts[1], verts[2]],
      [verts[2], verts[3]],
      [verts[3], verts[0]],
    ];
    const axisAlignedCount = edges.filter(
      ([a, b]) => Math.abs(a.x - b.x) < 1.2 || Math.abs(a.y - b.y) < 1.2
    ).length;
    if (axisAlignedCount === 4) {
      return { kind: "rect" };
    }

    // Check diamond symmetry: 4 diagonal edges, top/bottom share ~X, left/right share ~Y
    const diagonalCount = edges.filter(
      ([a, b]) => Math.abs(a.x - b.x) > 3 && Math.abs(a.y - b.y) > 3
    ).length;
    if (diagonalCount === 4) {
      const sortedY = [...verts].sort((a, b) => a.y - b.y);
      const sortedX = [...verts].sort((a, b) => a.x - b.x);
      const top = sortedY[0];
      const bottom = sortedY[3];
      const left = sortedX[0];
      const right = sortedX[3];
      if (
        Math.abs(top.x - bottom.x) < box.w * 0.18 &&
        Math.abs(left.y - right.y) < box.h * 0.18
      ) {
        return { kind: "diamond" };
      }
    }
  }

  // Multi-point approximated rounded rect or orthogonal box
  if (verts.length >= 6 && verts.length <= 24) {
    let orthoLines = 0;
    for (let i = 0; i < verts.length; i++) {
      const a = verts[i];
      const b = verts[(i + 1) % verts.length];
      if (Math.abs(a.x - b.x) < 1.0 || Math.abs(a.y - b.y) < 1.0) {
        orthoLines++;
      }
    }
    if (orthoLines >= 4 && sub.curveSegments > 0) {
      return { kind: "roundRect", cornerRadius: Math.min(box.w, box.h) * 0.14 };
    }
  }

  return { kind: "rect" };
}

function pointToSegmentDist(p: Point2D, a: Point2D, b: Point2D): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return dist(p, a);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function clusterValues(vals: number[], tol = 2.0): number[] {
  const sorted = [...vals].sort((a, b) => a - b);
  const clusters: number[][] = [];
  for (const v of sorted) {
    const last = clusters[clusters.length - 1];
    if (!last || Math.abs(v - last[0]) > tol) {
      clusters.push([v]);
    } else {
      last.push(v);
    }
  }
  return clusters.map((c) => c.reduce((s, x) => s + x, 0) / c.length);
}

/**
 * Detects axis-aligned table grids formed by adjacent stroked rectangles
 * or intersecting horizontal/vertical lines. Consumes constituent rects/lines.
 */
function detectTablesFromPrimitives(
  rects: VectorShape[],
  openLines: VectorConnector[]
): {
  tables: TableNode[];
  consumedShapeIds: Set<string>;
  consumedLineIds: Set<string>;
} {
  const tables: TableNode[] = [];
  const consumedShapeIds = new Set<string>();
  const consumedLineIds = new Set<string>();

  // Strategy A: Clusters of touching axis-aligned rectangles forming a grid (>= 2 rects sharing edges)
  const rectAdj = new Map<string, Set<string>>();
  for (const r of rects) {
    if (r.kind !== "rect" || r.strokeColor === "transparent") continue;
    rectAdj.set(r.id, new Set());
  }
  const rectList = rects.filter((r) => rectAdj.has(r.id));
  for (let i = 0; i < rectList.length; i++) {
    for (let j = i + 1; j < rectList.length; j++) {
      const a = rectList[i];
      const b = rectList[j];
      // Do NOT merge enclosing container frames into child tables
      const aEnclosesB =
        a.x <= b.x + 2 &&
        a.y <= b.y + 2 &&
        a.x + a.w >= b.x + b.w - 2 &&
        a.y + a.h >= b.y + b.h - 2;
      const bEnclosesA =
        b.x <= a.x + 2 &&
        b.y <= a.y + 2 &&
        b.x + b.w >= a.x + a.w - 2 &&
        b.y + b.h >= a.y + a.h - 2;
      if (aEnclosesB || bEnclosesA) continue;

      const touchH =
        (Math.abs(a.x + a.w - b.x) <= 4.5 || Math.abs(b.x + b.w - a.x) <= 4.5) &&
        Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 8;
      const touchV =
        (Math.abs(a.y + a.h - b.y) <= 4.5 || Math.abs(b.y + b.h - a.y) <= 4.5) &&
        Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 8;
      if (touchH || touchV) {
        rectAdj.get(a.id)!.add(b.id);
        rectAdj.get(b.id)!.add(a.id);
      }
    }
  }

  const visited = new Set<string>();
  for (const r of rectList) {
    if (visited.has(r.id)) continue;
    const comp: VectorShape[] = [];
    const stack = [r];
    visited.add(r.id);
    while (stack.length > 0) {
      const curr = stack.pop()!;
      comp.push(curr);
      for (const nxtId of rectAdj.get(curr.id) ?? []) {
        if (!visited.has(nxtId)) {
          visited.add(nxtId);
          const nxt = rectList.find((x) => x.id === nxtId);
          if (nxt) stack.push(nxt);
        }
      }
    }

    if (comp.length >= 2) {
      const xs = clusterValues(
        comp.flatMap((c) => [c.x, c.x + c.w]),
        5.0
      );
      const ys = clusterValues(
        comp.flatMap((c) => [c.y, c.y + c.h]),
        5.0
      );
      if (xs.length >= 2 && ys.length >= 2 && (xs.length - 1) * (ys.length - 1) >= 2) {
        const colWidths = xs.slice(1).map((x, idx) => x - xs[idx]);
        const rowHeights = ys.slice(1).map((y, idx) => y - ys[idx]);
        const totalBoxW = xs[xs.length - 1] - xs[0];
        const totalBoxH = ys[ys.length - 1] - ys[0];
        const compArea = comp.reduce((s, c) => s + c.w * c.h, 0);
        const gridArea = Math.max(1, totalBoxW * totalBoxH);
        const validSizes =
          colWidths.every((w) => w >= 8) && rowHeights.every((h) => h >= 8);
        if (!validSizes || compArea / gridArea < 0.78) {
          continue;
        }
        const cells: TableCellNode[] = [];
        const occupied = new Set<string>();

        // Sort comp largest first or row/col order to map cells cleanly
        const findIndex = (arr: number[], val: number) => {
          let best = 0;
          let bestD = Infinity;
          arr.forEach((v, idx) => {
            const d = Math.abs(v - val);
            if (d < bestD) {
              bestD = d;
              best = idx;
            }
          });
          return best;
        };

        // Ignore outer wrapper rect if smaller inner rects cover it
        const innerComp = comp.filter((outer) => {
          const containsOthers = comp.filter(
            (inner) =>
              inner.id !== outer.id &&
              inner.x >= outer.x - 1.5 &&
              inner.y >= outer.y - 1.5 &&
              inner.x + inner.w <= outer.x + outer.w + 1.5 &&
              inner.y + inner.h <= outer.y + outer.h + 1.5
          );
          return containsOthers.length <= 1;
        });

        for (const cellRect of innerComp) {
          const c0 = findIndex(xs, cellRect.x);
          const c1 = Math.max(c0 + 1, findIndex(xs, cellRect.x + cellRect.w));
          const r0 = findIndex(ys, cellRect.y);
          const r1 = Math.max(r0 + 1, findIndex(ys, cellRect.y + cellRect.h));

          let overlap = false;
          for (let rr = r0; rr < r1; rr++) {
            for (let cc = c0; cc < c1; cc++) {
              if (occupied.has(`${rr}:${cc}`)) overlap = true;
            }
          }
          if (overlap) continue;
          for (let rr = r0; rr < r1; rr++) {
            for (let cc = c0; cc < c1; cc++) {
              occupied.add(`${rr}:${cc}`);
            }
          }
          cells.push({
            id: `cell_${tables.length}_${r0}_${c0}`,
            row: r0,
            col: c0,
            rowSpan: r1 - r0,
            colSpan: c1 - c0,
            x: xs[c0],
            y: ys[r0],
            w: xs[c1] - xs[c0],
            h: ys[r1] - ys[r0],
            text: "",
            fontSize: 10,
            bold: false,
            textColor: "#000000",
            align: "left",
            fillColor: cellRect.fillColor,
            textSource: "vector",
          });
        }

        if (cells.length >= 2) {
          // Fill any uncovered grid slots so OOXML table grid stays valid
          for (let rr = 0; rr < rowHeights.length; rr++) {
            for (let cc = 0; cc < colWidths.length; cc++) {
              if (!occupied.has(`${rr}:${cc}`)) {
                cells.push({
                  id: `cell_${tables.length}_${rr}_${cc}`,
                  row: rr,
                  col: cc,
                  rowSpan: 1,
                  colSpan: 1,
                  x: xs[cc],
                  y: ys[rr],
                  w: colWidths[cc],
                  h: rowHeights[rr],
                  text: "",
                  fontSize: 10,
                  bold: false,
                  textColor: "#000000",
                  align: "left",
                  fillColor: "transparent",
                  textSource: "vector",
                });
              }
            }
          }

          tables.push({
            id: `table_${tables.length}`,
            x: xs[0],
            y: ys[0],
            w: xs[xs.length - 1] - xs[0],
            h: ys[ys.length - 1] - ys[0],
            colWidths,
            rowHeights,
            strokeColor: comp[0].strokeColor,
            strokeWidth: comp[0].strokeWidth,
            cells: cells.sort((a, b) => a.row - b.row || a.col - b.col),
          });
          comp.forEach((c) => consumedShapeIds.add(c.id));
        }
      }
    }
  }

  // Strategy B: Intersecting horizontal & vertical line segments (tables drawn with lines, not rects)
  // Also absorb any open lines that sit directly on top of a Strategy A table border.
  for (const t of tables) {
    for (const line of openLines) {
      if (line.points.length !== 2) continue;
      const [p0, p1] = line.points;
      const inside =
        p0.x >= t.x - 3 &&
        p0.x <= t.x + t.w + 3 &&
        p1.x >= t.x - 3 &&
        p1.x <= t.x + t.w + 3 &&
        p0.y >= t.y - 3 &&
        p0.y <= t.y + t.h + 3 &&
        p1.y >= t.y - 3 &&
        p1.y <= t.y + t.h + 3;
      if (inside && !line.startArrow && !line.endArrow) {
        consumedLineIds.add(line.id);
      }
    }
  }

  return { tables, consumedShapeIds, consumedLineIds };
}

/**
 * Merges touching/collinear open line segments and binds arrowhead triangles.
 */
function buildConnectors(
  openSubpaths: RawSubpath[],
  arrowheads: ArrowheadCandidate[]
): VectorConnector[] {
  const segments: VectorConnector[] = [];

  for (let idx = 0; idx < openSubpaths.length; idx++) {
    const sub = openSubpaths[idx];
    if (sub.points.length < 2 || !sub.strokeColor || sub.strokeColor === "transparent") {
      continue;
    }
    const pts = dedupeVertices(sub.points, 0.5);
    if (pts.length < 2) continue;
    segments.push({
      id: `conn_raw_${idx}`,
      points: pts,
      strokeColor: sub.strokeColor,
      strokeWidth: sub.strokeWidth,
      startArrow: false,
      endArrow: false,
      dashed: sub.dashed,
    });
  }

  // Iteratively merge segments whose endpoints meet within 2.5pt with matching color
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < segments.length; i++) {
      for (let j = i + 1; j < segments.length; j++) {
        const a = segments[i];
        const b = segments[j];
        if (a.strokeColor !== b.strokeColor) continue;
        const aStart = a.points[0];
        const aEnd = a.points[a.points.length - 1];
        const bStart = b.points[0];
        const bEnd = b.points[b.points.length - 1];

        if (dist(aEnd, bStart) <= 3.5) {
          a.points = [...a.points, ...b.points.slice(1)];
          segments.splice(j, 1);
          merged = true;
          break outer;
        }
        if (dist(aEnd, bEnd) <= 3.5) {
          a.points = [...a.points, ...[...b.points].reverse().slice(1)];
          segments.splice(j, 1);
          merged = true;
          break outer;
        }
        if (dist(aStart, bEnd) <= 3.5) {
          a.points = [...b.points, ...a.points.slice(1)];
          segments.splice(j, 1);
          merged = true;
          break outer;
        }
        if (dist(aStart, bStart) <= 3.5) {
          a.points = [...[...b.points].reverse(), ...a.points.slice(1)];
          segments.splice(j, 1);
          merged = true;
          break outer;
        }
      }
    }
  }

  // Attach arrowheads to nearest connector endpoint
  for (const arrow of arrowheads) {
    let bestConn: VectorConnector | null = null;
    let bestEnd: "start" | "end" = "end";
    let bestD = 10.5;

    for (const c of segments) {
      const dStart = dist(c.points[0], { x: arrow.cx, y: arrow.cy });
      const dEnd = dist(c.points[c.points.length - 1], { x: arrow.cx, y: arrow.cy });
      if (dStart < bestD) {
        bestD = dStart;
        bestConn = c;
        bestEnd = "start";
      }
      if (dEnd < bestD) {
        bestD = dEnd;
        bestConn = c;
        bestEnd = "end";
      }
    }

    if (bestConn) {
      if (bestEnd === "end") {
        bestConn.endArrow = true;
        bestConn.points[bestConn.points.length - 1] = arrow.tip;
      } else {
        bestConn.startArrow = true;
        bestConn.points[0] = arrow.tip;
      }
    }
  }

  return segments.map((c, idx) => ({ ...c, id: `conn_${idx}` }));
}

function pointInShape(
  px: number,
  py: number,
  s: { x: number; y: number; w: number; h: number; kind?: ShapeKind }
): boolean {
  if (s.kind === "diamond" && s.w > 4 && s.h > 4) {
    const cx = s.x + s.w / 2;
    const cy = s.y + s.h / 2;
    return Math.abs(px - cx) / (s.w / 2) + Math.abs(py - cy) / (s.h / 2) <= 1.02;
  }
  return px >= s.x - 1.5 && px <= s.x + s.w + 1.5 && py >= s.y - 1.5 && py <= s.y + s.h + 1.5;
}

/**
 * Pure algorithmic parser for a single PDF page via pdfjs-dist operator list + text content.
 * Zero LLM calls and zero document-specific hardcoding.
 */
export async function parsePdfPageAlgorithmically(
  page: PDFPageProxy,
  pageNumber: number,
  previewScale = 2.5
): Promise<DocPage> {
  const startMs = performance.now();
  const viewport = page.getViewport({ scale: 1 });
  const widthPt = viewport.width;
  const heightPt = viewport.height;
  const [vx0, , , vy1] = page.view as [number, number, number, number];

  // 1. Render high-DPI preview canvas for visual comparison & potential OCR cropping
  const renderViewport = page.getViewport({ scale: previewScale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(renderViewport.width);
  canvas.height = Math.round(renderViewport.height);
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: renderViewport, canvas }).promise;
  const previewImageDataUrl = canvas.toDataURL("image/png");

  // 2. Parse PDF Operator List deterministically
  const opList = await page.getOperatorList();
  const fnArray = opList.fnArray;
  const argsArray = opList.argsArray;

  interface GState {
    ctm: Matrix6;
    strokeColor: string;
    fillColor: string;
    lineWidth: number;
    dashed: boolean;
  }

  const stateStack: GState[] = [];
  let state: GState = {
    ctm: [1, 0, 0, 1, 0, 0],
    strokeColor: "#000000",
    fillColor: "#000000",
    lineWidth: 1,
    dashed: false,
  };

  let vectorPathCount = 0;
  let imageOpCount = 0;

  const rawSubpaths: RawSubpath[] = [];
  const textFillColorsByPos: Array<{ x: number; y: number; color: string }> = [];
  let textMatrix: Matrix6 = [1, 0, 0, 1, 0, 0];
  let textLineMatrix: Matrix6 = [1, 0, 0, 1, 0, 0];
  let textLeading = 0;

  const toPagePoint = (px: number, py: number, ctm: Matrix6): Point2D => {
    const u = applyMatrix(ctm, px, py);
    return {
      x: u.x - vx0,
      y: vy1 - u.y,
    };
  };

  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i];
    const args = argsArray[i];

    switch (fn) {
      case OPS.save:
        stateStack.push({ ...state, ctm: [...state.ctm] as Matrix6 });
        break;
      case OPS.restore:
        if (stateStack.length > 0) {
          state = stateStack.pop()!;
        }
        break;
      case OPS.transform:
        if (Array.isArray(args) && args.length >= 6) {
          state.ctm = mulMatrix(state.ctm, args as Matrix6);
        }
        break;
      case OPS.paintFormXObjectBegin: {
        stateStack.push({ ...state, ctm: [...state.ctm] as Matrix6 });
        if (Array.isArray(args) && Array.isArray(args[0]) && args[0].length >= 6) {
          state.ctm = mulMatrix(state.ctm, args[0] as Matrix6);
        }
        break;
      }
      case OPS.paintFormXObjectEnd:
        if (stateStack.length > 0) {
          state = stateStack.pop()!;
        }
        break;
      case OPS.setLineWidth:
        if (typeof args?.[0] === "number") {
          state.lineWidth = Math.max(0.4, args[0]);
        }
        break;
      case OPS.setDash:
        state.dashed = Array.isArray(args?.[0]) && args[0].length > 0;
        break;
      case OPS.setStrokeRGBColor:
        state.strokeColor = parseColorArg(args?.[0] ?? args);
        break;
      case OPS.setFillRGBColor:
        state.fillColor = parseColorArg(args?.[0] ?? args);
        break;
      case OPS.setStrokeGray:
        state.strokeColor = parseColorArg([args?.[0] ?? 0]);
        break;
      case OPS.setFillGray:
        state.fillColor = parseColorArg([args?.[0] ?? 0]);
        break;
      case OPS.setStrokeTransparent:
        state.strokeColor = "transparent";
        break;
      case OPS.setFillTransparent:
        state.fillColor = "transparent";
        break;
      case OPS.paintImageXObject:
      case OPS.paintInlineImageXObject:
      case OPS.paintImageMaskXObject:
      case OPS.paintImageXObjectRepeat:
        imageOpCount++;
        break;
      case OPS.beginText:
        textMatrix = [1, 0, 0, 1, 0, 0];
        textLineMatrix = [1, 0, 0, 1, 0, 0];
        break;
      case OPS.setTextMatrix:
        if (Array.isArray(args) && args.length >= 6) {
          textMatrix = args as Matrix6;
          textLineMatrix = [...textMatrix] as Matrix6;
        }
        break;
      case OPS.moveText:
        if (Array.isArray(args) && args.length >= 2) {
          textLineMatrix = mulMatrix(textLineMatrix, [1, 0, 0, 1, args[0], args[1]]);
          textMatrix = [...textLineMatrix] as Matrix6;
        }
        break;
      case OPS.setLeadingMoveText:
        if (Array.isArray(args) && args.length >= 2) {
          textLeading = -args[1];
          textLineMatrix = mulMatrix(textLineMatrix, [1, 0, 0, 1, args[0], args[1]]);
          textMatrix = [...textLineMatrix] as Matrix6;
        }
        break;
      case OPS.nextLine:
        textLineMatrix = mulMatrix(textLineMatrix, [1, 0, 0, 1, 0, -textLeading]);
        textMatrix = [...textLineMatrix] as Matrix6;
        break;
      case OPS.showText:
      case OPS.showSpacedText:
      case OPS.nextLineShowText:
      case OPS.nextLineSetSpacingShowText: {
        const combined = mulMatrix(state.ctm, textMatrix);
        const pt = { x: combined[4] - vx0, y: vy1 - combined[5] };
        textFillColorsByPos.push({
          x: pt.x,
          y: pt.y,
          color: state.fillColor === "transparent" ? "#000000" : state.fillColor,
        });
        break;
      }
      case OPS.constructPath: {
        const paintOp = args?.[0] as number;
        const dataArr = args?.[1] as Array<Float32Array | number[]> | undefined;
        if (!dataArr || paintOp === OPS.endPath) break;

        const hasStroke =
          paintOp === OPS.stroke ||
          paintOp === OPS.closeStroke ||
          paintOp === OPS.fillStroke ||
          paintOp === OPS.eoFillStroke ||
          paintOp === OPS.closeFillStroke ||
          paintOp === OPS.closeEOFillStroke;
        const hasFill =
          paintOp === OPS.fill ||
          paintOp === OPS.eoFill ||
          paintOp === OPS.fillStroke ||
          paintOp === OPS.eoFillStroke ||
          paintOp === OPS.closeFillStroke ||
          paintOp === OPS.closeEOFillStroke;

        const forceClose =
          paintOp === OPS.closeStroke ||
          paintOp === OPS.closeFillStroke ||
          paintOp === OPS.closeEOFillStroke;

        for (const data of dataArr) {
          if (!data) continue;
          let currentSub: RawSubpath | null = null;
          const flushSub = () => {
            if (currentSub && currentSub.points.length >= 2) {
              if (forceClose) currentSub.closed = true;
              if (
                !currentSub.closed &&
                currentSub.points.length >= 3 &&
                dist(
                  currentSub.points[0],
                  currentSub.points[currentSub.points.length - 1]
                ) <= 1.5
              ) {
                currentSub.closed = true;
              }
              rawSubpaths.push(currentSub);
              vectorPathCount++;
            }
            currentSub = null;
          };

          for (let k = 0; k < data.length; ) {
            const cmd = data[k++];
            if (cmd === DrawOPS.moveTo) {
              flushSub();
              const pt = toPagePoint(data[k++], data[k++], state.ctm);
              currentSub = {
                points: [pt],
                closed: false,
                lineSegments: 0,
                curveSegments: 0,
                strokeColor: hasStroke ? state.strokeColor : "transparent",
                fillColor: hasFill ? state.fillColor : "transparent",
                strokeWidth: state.lineWidth,
                dashed: state.dashed,
              };
            } else if (cmd === DrawOPS.lineTo && currentSub) {
              const pt = toPagePoint(data[k++], data[k++], state.ctm);
              currentSub.points.push(pt);
              currentSub.lineSegments++;
            } else if (cmd === DrawOPS.curveTo && currentSub) {
              const p1 = toPagePoint(data[k++], data[k++], state.ctm);
              const p2 = toPagePoint(data[k++], data[k++], state.ctm);
              const p3 = toPagePoint(data[k++], data[k++], state.ctm);
              currentSub.points.push(p1, p2, p3);
              currentSub.curveSegments++;
            } else if (cmd === DrawOPS.quadraticCurveTo && currentSub) {
              const p1 = toPagePoint(data[k++], data[k++], state.ctm);
              const p2 = toPagePoint(data[k++], data[k++], state.ctm);
              currentSub.points.push(p1, p2);
              currentSub.curveSegments++;
            } else if (cmd === DrawOPS.closePath && currentSub) {
              currentSub.closed = true;
              flushSub();
            } else {
              break;
            }
          }
          flushSub();
        }
        break;
      }
      default:
        break;
    }
  }

  // 3. Separate raw subpaths into Shapes, Arrowheads, and Open Connectors
  const rawShapes: VectorShape[] = [];
  const arrowheads: ArrowheadCandidate[] = [];
  const openSubpaths: RawSubpath[] = [];

  for (const sub of rawSubpaths) {
    const box = bboxOfPoints(sub.points);

    // Ignore full-page background white fill rects
    if (
      box.w > widthPt * 0.9 &&
      box.h > heightPt * 0.9 &&
      (sub.fillColor === "#ffffff" || sub.fillColor === "transparent") &&
      sub.strokeColor === "transparent"
    ) {
      continue;
    }

    // Ignore zero-size degenerate points
    if (box.w < 0.3 && box.h < 0.3) continue;

    // Thin filled rectangle/quad (common in Word/PowerPoint PDF exports for line/arrow shafts)
    if (
      sub.closed &&
      sub.fillColor &&
      sub.fillColor !== "transparent" &&
      sub.fillColor !== "#ffffff" &&
      Math.min(box.w, box.h) <= 3.5 &&
      Math.max(box.w, box.h) >= 5
    ) {
      const cx = box.x + box.w / 2;
      const cy = box.y + box.h / 2;
      const p0: Point2D =
        box.w >= box.h ? { x: box.x, y: cy } : { x: cx, y: box.y };
      const p1: Point2D =
        box.w >= box.h
          ? { x: box.x + box.w, y: cy }
          : { x: cx, y: box.y + box.h };
      openSubpaths.push({
        points: [p0, p1],
        closed: false,
        lineSegments: 1,
        curveSegments: 0,
        strokeColor: sub.fillColor,
        fillColor: "transparent",
        strokeWidth: Math.max(0.75, Math.min(box.w, box.h)),
        dashed: sub.dashed,
      });
      continue;
    }

    // Tiny filled triangle/polygon => Arrowhead candidate
    const verts = dedupeVertices(sub.points, 0.4);
    if (
      sub.closed &&
      sub.fillColor &&
      sub.fillColor !== "transparent" &&
      sub.fillColor !== "#ffffff" &&
      box.w <= 20 &&
      box.h <= 20 &&
      Math.min(box.w, box.h) >= 2.0 &&
      verts.length >= 3 &&
      verts.length <= 6
    ) {
      const cx = verts.reduce((s, p) => s + p.x, 0) / verts.length;
      const cy = verts.reduce((s, p) => s + p.y, 0) / verts.length;
      let tip = verts[0];
      let maxD = -1;
      for (const v of verts) {
        const d = dist(v, { x: cx, y: cy });
        if (d > maxD) {
          maxD = d;
          tip = v;
        }
      }
      arrowheads.push({
        cx,
        cy,
        tip,
        vertices: verts,
        color: sub.fillColor,
      });
      continue;
    }

    if (sub.closed && box.w >= 8 && box.h >= 8) {
      // Ignore invisible white fill with no stroke if it overlaps nothing, or keep transparent stroke check
      if (sub.strokeColor === "transparent" && sub.fillColor === "#ffffff") {
        continue;
      }
      const cls = classifyClosedShape(sub);
      if (cls) {
        rawShapes.push({
          id: `shape_${rawShapes.length}`,
          kind: cls.kind,
          x: box.x,
          y: box.y,
          w: box.w,
          h: box.h,
          cornerRadius: cls.cornerRadius,
          strokeColor: sub.strokeColor ?? "#000000",
          strokeWidth: sub.strokeWidth,
          fillColor: sub.fillColor ?? "transparent",
          text: "",
          fontSize: 10,
          bold: false,
          textColor: "#000000",
          align: "center",
          textSource: "vector",
        });
        continue;
      }
    }

    // Open segment / polyline
    openSubpaths.push(sub);
  }

  // Deduplicate nearly identical overlapping shapes (e.g., separate stroke + fill passes in PDF)
  const dedupedShapes: VectorShape[] = [];
  for (const s of rawShapes) {
    const existing = dedupedShapes.find(
      (e) =>
        Math.abs(e.x - s.x) < 1.5 &&
        Math.abs(e.y - s.y) < 1.5 &&
        Math.abs(e.w - s.w) < 1.5 &&
        Math.abs(e.h - s.h) < 1.5
    );
    if (existing) {
      if (existing.strokeColor === "transparent" && s.strokeColor !== "transparent") {
        existing.strokeColor = s.strokeColor;
        existing.strokeWidth = s.strokeWidth;
      }
      if (existing.fillColor === "transparent" && s.fillColor !== "transparent") {
        existing.fillColor = s.fillColor;
      }
    } else {
      dedupedShapes.push(s);
    }
  }

  let connectors = buildConnectors(openSubpaths, arrowheads);

  // 4. Detect Tables from touching rects and absorb overlapping borders
  const { tables, consumedShapeIds, consumedLineIds } = detectTablesFromPrimitives(
    dedupedShapes,
    connectors
  );

  const shapes = dedupedShapes
    .filter((s) => !consumedShapeIds.has(s.id))
    .sort((a, b) => b.w * b.h - a.w * a.h)
    .map((s, idx) => ({ ...s, id: `shape_${idx}` }));
  connectors = connectors
    .filter((c) => !consumedLineIds.has(c.id))
    .map((c, idx) => ({ ...c, id: `conn_${idx}` }));

  // 5. Extract PDF Text Content & match color/boldness
  const textContent = await page.getTextContent();
  const rawSpans: RawTextSpan[] = [];
  const rawStringsForIntegrity: string[] = [];

  for (const item of textContent.items) {
    if (!("str" in item) || !item.str) continue;
    const str = item.str;
    if (!str.trim()) continue;
    rawStringsForIntegrity.push(str);

    const tx = item.transform as number[];
    const fontSize = Math.max(6, Math.hypot(tx[0], tx[1]) || item.height || 10);
    const xPt = tx[4] - vx0;
    const baselineY = vy1 - tx[5];
    const yPt = baselineY - fontSize * 0.85;
    const wPt = Math.max(2, item.width || fontSize * str.length * 0.5);
    const hPt = Math.max(fontSize * 1.15, item.height || fontSize * 1.15);

    const styleObj = textContent.styles?.[item.fontName];
    const fontFamilyHint = `${item.fontName ?? ""} ${styleObj?.fontFamily ?? ""}`.toLowerCase();
    let bold = fontFamilyHint.includes("bold");

    // Match closest textFillColor from operator stream
    let matchedColor = "#000000";
    let minD = 12;
    for (const tc of textFillColorsByPos) {
      const d = Math.hypot(tc.x - xPt, tc.y - baselineY);
      if (d < minD) {
        minD = d;
        matchedColor = tc.color;
      }
    }

    // Check font bold hint via commonObjs if available
    try {
      const fontObj = page.commonObjs.has(item.fontName)
        ? (page.commonObjs.get(item.fontName) as { name?: string; bold?: boolean } | null)
        : null;
      if (fontObj?.name && /bold|black|heavy/i.test(fontObj.name)) {
        bold = true;
      }
      if (fontObj?.bold) {
        bold = true;
      }
    } catch {
      // ignore if font not yet cached in commonObjs
    }

    rawSpans.push({
      x: xPt,
      y: yPt,
      w: wPt,
      h: hPt,
      fontSize,
      text: normalizeScriptUnicode(str),
      bold,
      color: matchedColor,
    });
  }

  const integrity = analyzeTextIntegrity(rawStringsForIntegrity);

  // Group spans into same-baseline lines
  rawSpans.sort((a, b) => a.y - b.y || a.x - b.x);
  const lines: RawTextSpan[] = [];
  for (const span of rawSpans) {
    const prev = lines[lines.length - 1];
    if (
      prev &&
      Math.abs(prev.y - span.y) <= Math.max(prev.fontSize, span.fontSize) * 0.45 &&
      span.x - (prev.x + prev.w) < Math.max(prev.fontSize, span.fontSize) * 2.2 &&
      span.x >= prev.x - 2
    ) {
      const gap = span.x - (prev.x + prev.w);
      const joiner = gap > prev.fontSize * 0.25 ? " " : "";
      prev.text = normalizeScriptUnicode(`${prev.text}${joiner}${span.text}`);
      prev.w = Math.max(prev.x + prev.w, span.x + span.w) - prev.x;
      prev.h = Math.max(prev.h, span.h);
      if (span.color !== "#000000" && prev.color === "#000000") {
        prev.color = span.color;
      }
      if (span.bold) prev.bold = true;
    } else {
      lines.push({ ...span });
    }
  }

  // 6. Bind lines to Table Cells, Shapes, or Standalone TextBlocks
  const looseLines: RawTextSpan[] = [];
  const shapeLineBuckets = new Map<string, RawTextSpan[]>();
  const cellLineBuckets = new Map<string, RawTextSpan[]>();

  for (const line of lines) {
    const cx = line.x + line.w / 2;
    const cy = line.y + line.h / 2;

    // Priority 1: Table cell containment
    let assignedCell: TableCellNode | null = null;
    for (const table of tables) {
      for (const cell of table.cells) {
        if (pointInShape(cx, cy, cell)) {
          assignedCell = cell;
          break;
        }
      }
      if (assignedCell) break;
    }
    if (assignedCell) {
      const arr = cellLineBuckets.get(assignedCell.id) ?? [];
      arr.push(line);
      cellLineBuckets.set(assignedCell.id, arr);
      continue;
    }

    // Priority 2: Smallest containing VectorShape
    let bestShape: VectorShape | null = null;
    let bestArea = Infinity;
    for (const shape of shapes) {
      if (pointInShape(cx, cy, shape)) {
        const area = shape.w * shape.h;
        if (area < bestArea) {
          bestArea = area;
          bestShape = shape;
        }
      }
    }
    if (bestShape) {
      const arr = shapeLineBuckets.get(bestShape.id) ?? [];
      arr.push(line);
      shapeLineBuckets.set(bestShape.id, arr);
      continue;
    }

    looseLines.push(line);
  }

  const inferAlign = (
    container: { x: number; w: number },
    lineGroup: RawTextSpan[]
  ): TextAlign => {
    if (lineGroup.length === 0) return "center";
    const avgCx =
      lineGroup.reduce((s, l) => s + (l.x + l.w / 2), 0) / lineGroup.length;
    const boxCx = container.x + container.w / 2;
    if (Math.abs(avgCx - boxCx) < Math.min(18, container.w * 0.15)) return "center";
    const leftOffset = Math.min(...lineGroup.map((l) => l.x)) - container.x;
    if (leftOffset < 14) return "left";
    return "center";
  };

  for (const table of tables) {
    for (const cell of table.cells) {
      const group = (cellLineBuckets.get(cell.id) ?? []).sort((a, b) => a.y - b.y);
      if (group.length > 0) {
        cell.text = group.map((g) => g.text).join("\n");
        cell.fontSize = Number(
          (group.reduce((s, g) => s + g.fontSize, 0) / group.length).toFixed(1)
        );
        cell.bold = group.some((g) => g.bold);
        cell.textColor = group.find((g) => g.color !== "#000000")?.color ?? group[0].color;
        cell.align = inferAlign(cell, group);
      }
    }
  }

  for (const shape of shapes) {
    const group = (shapeLineBuckets.get(shape.id) ?? []).sort((a, b) => a.y - b.y);
    const hasChildren =
      shapes.some(
        (other) =>
          other.id !== shape.id &&
          other.w * other.h < shape.w * shape.h * 0.88 &&
          other.x >= shape.x - 3 &&
          other.y >= shape.y - 3 &&
          other.x + other.w <= shape.x + shape.w + 3 &&
          other.y + other.h <= shape.y + shape.h + 3
      ) ||
      tables.some(
        (t) =>
          t.x >= shape.x - 3 &&
          t.y >= shape.y - 3 &&
          t.x + t.w <= shape.x + shape.w + 3 &&
          t.y + t.h <= shape.y + shape.h + 3
      );

    if (group.length > 0) {
      shape.text = group.map((g) => g.text).join("\n");
      shape.fontSize = Number(
        (group.reduce((s, g) => s + g.fontSize, 0) / group.length).toFixed(1)
      );
      shape.bold = group.some((g) => g.bold);
      shape.textColor = group.find((g) => g.color !== "#000000")?.color ?? group[0].color;
      shape.align = inferAlign(shape, group);
      const maxTextBottom = Math.max(...group.map((g) => g.y + g.h));
      shape.valign =
        hasChildren || (shape.h > 80 && maxTextBottom < shape.y + shape.h * 0.42)
          ? "top"
          : "center";
    } else {
      shape.valign = hasChildren ? "top" : "center";
    }
  }

  // Cluster loose lines into coherent paragraphs / labels
  const textBlocks: TextBlock[] = [];
  looseLines.sort((a, b) => a.y - b.y || a.x - b.x);
  const clusters: RawTextSpan[][] = [];

  for (const line of looseLines) {
    const lastCluster = clusters[clusters.length - 1];
    const prev = lastCluster?.[lastCluster.length - 1];
    const samePara =
      prev &&
      Math.abs(line.y - (prev.y + prev.h)) <= prev.fontSize * 0.85 &&
      Math.abs(line.fontSize - prev.fontSize) <= 1.2 &&
      (Math.abs(line.x - prev.x) <= 20 ||
        Math.abs(line.x + line.w / 2 - (prev.x + prev.w / 2)) <= 20);
    if (samePara) {
      lastCluster.push(line);
    } else {
      clusters.push([line]);
    }
  }

  for (let i = 0; i < clusters.length; i++) {
    const grp = clusters[i];
    const minX = Math.min(...grp.map((g) => g.x));
    const minY = Math.min(...grp.map((g) => g.y));
    const maxX = Math.max(...grp.map((g) => g.x + g.w));
    const maxY = Math.max(...grp.map((g) => g.y + g.h));
    const avgFont = Number(
      (grp.reduce((s, g) => s + g.fontSize, 0) / grp.length).toFixed(1)
    );
    const text = grp.map((g) => g.text).join("\n");
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;

    // Determine role algorithmically
    let nearConnector = false;
    if (text.length <= 40) {
      for (const conn of connectors) {
        for (let p = 0; p < conn.points.length - 1; p++) {
          if (pointToSegmentDist({ x: cx, y: cy }, conn.points[p], conn.points[p + 1]) < 22) {
            nearConnector = true;
            break;
          }
        }
        if (nearConnector) break;
      }
    }

    let role: TextBlock["role"] = "paragraph";
    if (nearConnector) role = "connector_label";
    else if (minY < heightPt * 0.1) role = "header";
    else if (minY > heightPt * 0.88) role = "footer";

    const centeredOnPage = Math.abs(cx - widthPt / 2) < 28;
    textBlocks.push({
      id: `tb_${i}`,
      x: minX,
      y: minY,
      w: Math.max(12, maxX - minX),
      h: Math.max(12, maxY - minY),
      text,
      fontSize: avgFont,
      bold: grp.some((g) => g.bold),
      textColor: grp.find((g) => g.color !== "#000000")?.color ?? grp[0].color,
      align: centeredOnPage && role !== "paragraph" ? "center" : "left",
      role,
      textSource: "vector",
    });
  }

  // Classify page mode purely from observed primitives
  const hasVectors = vectorPathCount >= 3 || shapes.length > 0 || tables.length > 0;
  const hasExtractableText = integrity.totalChars > 0;
  const isLikelyScanned =
    (imageOpCount > 0 && !hasExtractableText && vectorPathCount < 5) ||
    (!hasVectors && !hasExtractableText);

  const mode = isLikelyScanned
    ? "RASTER_SCAN"
    : integrity.score >= 0.9 && hasExtractableText
      ? "VECTOR_NATIVE"
      : "VECTOR_HYBRID";

  return {
    pageNumber,
    widthPt,
    heightPt,
    previewImageDataUrl,
    shapes,
    tables,
    connectors,
    textBlocks,
    analysis: {
      mode,
      ocrEngine: "none",
      vectorPathCount,
      imageOpCount,
      rawTextItemCount: rawSpans.length,
      textIntegrityScore: integrity.score,
      anomalies: integrity.anomalies,
      cvDetectedBoxes: 0,
      processingMs: Math.round(performance.now() - startMs),
      llmCallsUsed: 0,
    },
  };
}
