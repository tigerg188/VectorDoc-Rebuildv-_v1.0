import React from "react";
import type {
  DocPage,
  DocxExportVariant,
  TableCellNode,
  TextBlock,
  VectorShape,
} from "../engine/types";
import { computeFittedFontSize } from "../engine/textFit";

export type SelectedNodeRef =
  | { type: "shape"; id: string }
  | { type: "cell"; tableId: string; id: string }
  | { type: "text"; id: string }
  | null;

interface ReconstructedSvgCanvasProps {
  page: DocPage;
  displayVariant: DocxExportVariant;
  selected: SelectedNodeRef;
  onSelect: (ref: SelectedNodeRef) => void;
  showBoundingGuides?: boolean;
}

function getDisplayText(
  sourceText: string,
  translatedText: string | undefined,
  variant: DocxExportVariant
): string {
  if (variant === "source") return sourceText;
  if (variant === "translated") return translatedText?.trim() || sourceText;
  if (!translatedText?.trim() || translatedText.trim() === sourceText.trim()) {
    return sourceText;
  }
  return `${sourceText}\n${translatedText}`;
}

function renderDiamondPoints(s: VectorShape): string {
  const cx = s.x + s.w / 2;
  const cy = s.y + s.h / 2;
  return `${cx},${s.y} ${s.x + s.w},${cy} ${cx},${s.y + s.h} ${s.x},${cy}`;
}

export const ReconstructedSvgCanvas: React.FC<ReconstructedSvgCanvasProps> = ({
  page,
  displayVariant,
  selected,
  onSelect,
  showBoundingGuides = false,
}) => {
  // Collect unique stroke colors for SVG arrow markers
  const arrowColors = Array.from(
    new Set(page.connectors.map((c) => c.strokeColor || "#000000"))
  );

  const markerId = (color: string) =>
    `arrow_${color.replace(/[^a-zA-Z0-9]/g, "") || "000"}`;

  return (
    <svg
      viewBox={`0 0 ${page.widthPt} ${page.heightPt}`}
      className="w-full h-auto bg-white select-none"
      onClick={() => onSelect(null)}
    >
      <defs>
        {arrowColors.map((col) => (
          <marker
            key={col}
            id={markerId(col)}
            viewBox="0 0 10 10"
            refX="8.5"
            refY="5"
            markerWidth="6.5"
            markerHeight="6.5"
            orient="auto-start-reverse"
          >
            <path d="M 0 1.2 L 9 5 L 0 8.8 z" fill={col} />
          </marker>
        ))}
      </defs>

      {/* Connectors Layer */}
      <g>
        {page.connectors.map((conn) => {
          const ptsStr = conn.points.map((p) => `${p.x},${p.y}`).join(" ");
          const col = conn.strokeColor || "#000000";
          const mId = markerId(col);
          return (
            <polyline
              key={conn.id}
              points={ptsStr}
              fill="none"
              stroke={col}
              strokeWidth={Math.max(0.75, conn.strokeWidth)}
              strokeDasharray={conn.dashed ? "4 3" : undefined}
              markerStart={conn.startArrow ? `url(#${mId})` : undefined}
              markerEnd={conn.endArrow ? `url(#${mId})` : undefined}
            />
          );
        })}
      </g>

      {/* Shapes Layer */}
      <g>
        {page.shapes.map((shape: VectorShape) => {
          const isSel = selected?.type === "shape" && selected.id === shape.id;
          const textToShow = getDisplayText(
            shape.text,
            shape.translatedText,
            displayVariant
          );
          const strokeCol = isSel
            ? "#2563EB"
            : shape.strokeColor === "transparent"
              ? "none"
              : shape.strokeColor;

          return (
            <g
              key={shape.id}
              className="cursor-pointer"
              onClick={(e) => {
                e.stopPropagation();
                onSelect({ type: "shape", id: shape.id });
              }}
            >
              {shape.kind === "diamond" ? (
                <polygon
                  points={renderDiamondPoints(shape)}
                  fill={shape.fillColor === "transparent" ? "none" : shape.fillColor}
                  stroke={strokeCol}
                  strokeWidth={isSel ? Math.max(1.8, shape.strokeWidth) : shape.strokeWidth}
                />
              ) : shape.kind === "ellipse" ? (
                <ellipse
                  cx={shape.x + shape.w / 2}
                  cy={shape.y + shape.h / 2}
                  rx={shape.w / 2}
                  ry={shape.h / 2}
                  fill={shape.fillColor === "transparent" ? "none" : shape.fillColor}
                  stroke={strokeCol}
                  strokeWidth={isSel ? Math.max(1.8, shape.strokeWidth) : shape.strokeWidth}
                />
              ) : (
                <rect
                  x={shape.x}
                  y={shape.y}
                  width={shape.w}
                  height={shape.h}
                  rx={shape.kind === "roundRect" ? shape.cornerRadius ?? 8 : 0}
                  ry={shape.kind === "roundRect" ? shape.cornerRadius ?? 8 : 0}
                  fill={shape.fillColor === "transparent" ? "none" : shape.fillColor}
                  stroke={strokeCol}
                  strokeWidth={isSel ? Math.max(1.8, shape.strokeWidth) : shape.strokeWidth}
                />
              )}

              {textToShow && (() => {
                const fittedPt = computeFittedFontSize({
                  text: textToShow,
                  baseFontPt: shape.fontSize,
                  boxW: shape.w,
                  boxH: shape.h,
                  kind: shape.kind,
                  paddingH: shape.kind === "diamond" ? 2 : 6,
                  paddingV: shape.kind === "diamond" ? 2 : 4,
                  lineHeight: 1.24,
                  minFontPt: 4.5,
                });
                const foX =
                  shape.kind === "diamond" ? shape.x + shape.w * 0.25 : shape.x + 3;
                const foY =
                  shape.kind === "diamond" ? shape.y + shape.h * 0.25 : shape.y + 2;
                const foW = Math.max(
                  8,
                  shape.kind === "diamond" ? shape.w * 0.5 : shape.w - 6
                );
                const foH = Math.max(
                  8,
                  shape.kind === "diamond" ? shape.h * 0.5 : shape.h - 4
                );
                const alignItems =
                  shape.valign === "top"
                    ? "flex-start"
                    : shape.valign === "bottom"
                      ? "flex-end"
                      : "center";
                return (
                  <foreignObject x={foX} y={foY} width={foW} height={foH}>
                    <div
                      style={{
                        width: "100%",
                        height: "100%",
                        overflow: "hidden",
                        display: "flex",
                        alignItems,
                        justifyContent:
                          shape.align === "left"
                            ? "flex-start"
                            : shape.align === "right"
                              ? "flex-end"
                              : "center",
                        textAlign: shape.align,
                        fontSize: `${fittedPt}px`,
                        lineHeight: 1.22,
                        fontWeight: shape.bold ? 700 : 400,
                        color: shape.textColor || "#000000",
                        whiteSpace: "pre-wrap",
                        wordBreak: "break-word",
                        fontFamily:
                          '"Phetsarath OT", "Noto Sans Lao", "Noto Sans SC", sans-serif',
                      }}
                    >
                      {textToShow}
                    </div>
                  </foreignObject>
                );
              })()}
            </g>
          );
        })}
      </g>

      {/* Tables Layer */}
      <g>
        {page.tables.map((table) => (
          <g key={table.id}>
            {table.cells.map((cell: TableCellNode) => {
              const isSel = selected?.type === "cell" && selected.id === cell.id;
              const textToShow = getDisplayText(
                cell.text,
                cell.translatedText,
                displayVariant
              );
              return (
                <g
                  key={cell.id}
                  className="cursor-pointer"
                  onClick={(e) => {
                    e.stopPropagation();
                    onSelect({ type: "cell", tableId: table.id, id: cell.id });
                  }}
                >
                  <rect
                    x={cell.x}
                    y={cell.y}
                    width={cell.w}
                    height={cell.h}
                    fill={
                      isSel
                        ? "rgba(37, 99, 235, 0.06)"
                        : cell.fillColor === "transparent"
                          ? "none"
                          : cell.fillColor
                    }
                    stroke={isSel ? "#2563EB" : table.strokeColor || "#000000"}
                    strokeWidth={isSel ? 1.8 : table.strokeWidth || 0.8}
                  />
                  {textToShow && (() => {
                    const fittedCellPt = computeFittedFontSize({
                      text: textToShow,
                      baseFontPt: cell.fontSize,
                      boxW: cell.w,
                      boxH: cell.h,
                      kind: "rect",
                      paddingH: 5,
                      paddingV: 3,
                      lineHeight: 1.24,
                      minFontPt: 4.5,
                    });
                    return (
                      <foreignObject
                        x={cell.x + 2.5}
                        y={cell.y + 1.5}
                        width={Math.max(6, cell.w - 5)}
                        height={Math.max(6, cell.h - 3)}
                      >
                        <div
                          style={{
                            width: "100%",
                            height: "100%",
                            overflow: "hidden",
                            display: "flex",
                            alignItems: "center",
                            justifyContent:
                              cell.align === "left"
                                ? "flex-start"
                                : cell.align === "right"
                                  ? "flex-end"
                                  : "center",
                            textAlign: cell.align,
                            fontSize: `${fittedCellPt}px`,
                            lineHeight: 1.22,
                            fontWeight: cell.bold ? 700 : 400,
                            color: cell.textColor || "#000000",
                            whiteSpace: "pre-wrap",
                            wordBreak: "break-word",
                            fontFamily:
                              '"Phetsarath OT", "Noto Sans Lao", "Noto Sans SC", sans-serif',
                          }}
                        >
                          {textToShow}
                        </div>
                      </foreignObject>
                    );
                  })()}
                </g>
              );
            })}
          </g>
        ))}
      </g>

      {/* Free Text Blocks Layer */}
      <g>
        {page.textBlocks.map((tb: TextBlock) => {
          const isSel = selected?.type === "text" && selected.id === tb.id;
          const textToShow = getDisplayText(
            tb.text,
            tb.translatedText,
            displayVariant
          );
          return (
            <g
              key={tb.id}
              className="cursor-pointer"
              onClick={(e) => {
                e.stopPropagation();
                onSelect({ type: "text", id: tb.id });
              }}
            >
              {(showBoundingGuides || isSel) && (
                <rect
                  x={tb.x - 1}
                  y={tb.y - 1}
                  width={tb.w + 4}
                  height={tb.h + 4}
                  fill={isSel ? "rgba(37, 99, 235, 0.05)" : "none"}
                  stroke={isSel ? "#2563EB" : "#94A3B8"}
                  strokeWidth={isSel ? 1.2 : 0.6}
                  strokeDasharray={isSel ? undefined : "2 2"}
                />
              )}
              <foreignObject
                x={tb.x - 1}
                y={tb.y - 1}
                width={Math.max(16, tb.w + 14)}
                height={Math.max(14, tb.h + 18)}
              >
                <div
                  style={{
                    width: "100%",
                    height: "100%",
                    textAlign: tb.align,
                    fontSize: `${Math.max(6.5, tb.fontSize * (displayVariant === "bilingual" ? 0.85 : 0.96))}px`,
                    lineHeight: 1.24,
                    fontWeight: tb.bold ? 700 : 400,
                    color: tb.textColor || "#000000",
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                    fontFamily:
                      '"Phetsarath OT", "Noto Sans Lao", "Noto Sans SC", sans-serif',
                  }}
                >
                  {textToShow}
                </div>
              </foreignObject>
            </g>
          );
        })}
      </g>
    </svg>
  );
};
