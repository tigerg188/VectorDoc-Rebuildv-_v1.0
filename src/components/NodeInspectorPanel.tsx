import React from "react";
import type { DocPage, ShapeKind, TextAlign } from "../engine/types";
import type { SelectedNodeRef } from "./ReconstructedSvgCanvas";

interface NodeInspectorPanelProps {
  page: DocPage;
  selected: SelectedNodeRef;
  onSelect: (ref: SelectedNodeRef) => void;
  onUpdatePage: (updater: (prev: DocPage) => DocPage) => void;
}

const SOURCE_LABELS: Record<string, string> = {
  vector: "PDF 矢量流",
  tesseract: "本地 Tesseract OCR",
  vision_ocr: "高精度视觉 OCR",
  manual: "人工修订",
};

export const NodeInspectorPanel: React.FC<NodeInspectorPanelProps> = ({
  page,
  selected,
  onSelect,
  onUpdatePage,
}) => {
  if (!selected) {
    const totalNodes =
      page.shapes.length +
      page.tables.reduce((s, t) => s + t.cells.length, 0) +
      page.textBlocks.length;

    return (
      <div className="h-full flex flex-col">
        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">节点属性检查器</h3>
          <span className="text-xs text-slate-500 font-mono-tabular">
            共 {totalNodes} 个可编辑节点
          </span>
        </div>

        <div className="p-4 text-xs text-slate-600 border-b border-slate-200 bg-slate-50/70">
          点击右侧重建画布中的任意图形框、表格单元格或段落文本，可在此微调几何类型、文字内容与中文译文。
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
          {page.shapes.map((s) => (
            <button
              key={s.id}
              onClick={() => onSelect({ type: "shape", id: s.id })}
              className="w-full text-left px-4 py-2.5 hover:bg-slate-50 transition-colors flex items-start justify-between gap-3"
            >
              <div className="min-w-0">
                <div className="text-xs font-medium text-slate-900 truncate">
                  {s.text || "(空图形框)"}
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5 font-mono-tabular">
                  {s.kind} · {Math.round(s.w)}×{Math.round(s.h)}pt · {SOURCE_LABELS[s.textSource]}
                </div>
              </div>
              <span className="text-[11px] text-blue-600 shrink-0">编辑</span>
            </button>
          ))}

          {page.tables.map((t) =>
            t.cells
              .filter((c) => c.text.trim().length > 0)
              .map((c) => (
                <button
                  key={c.id}
                  onClick={() => onSelect({ type: "cell", tableId: t.id, id: c.id })}
                  className="w-full text-left px-4 py-2.5 hover:bg-slate-50 transition-colors flex items-start justify-between gap-3"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-slate-900 truncate">
                      {c.text}
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5 font-mono-tabular">
                      表格单元格 R{c.row + 1}C{c.col + 1} · {SOURCE_LABELS[c.textSource]}
                    </div>
                  </div>
                  <span className="text-[11px] text-blue-600 shrink-0">编辑</span>
                </button>
              ))
          )}

          {page.textBlocks.map((tb) => (
            <button
              key={tb.id}
              onClick={() => onSelect({ type: "text", id: tb.id })}
              className="w-full text-left px-4 py-2.5 hover:bg-slate-50 transition-colors flex items-start justify-between gap-3"
            >
              <div className="min-w-0">
                <div className="text-xs font-medium text-slate-900 truncate">
                  {tb.text}
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5 font-mono-tabular">
                  {tb.role} · {tb.fontSize}pt · {SOURCE_LABELS[tb.textSource]}
                </div>
              </div>
              <span className="text-[11px] text-blue-600 shrink-0">编辑</span>
            </button>
          ))}
        </div>
      </div>
    );
  }

  // Locate selected node
  const shapeNode =
    selected.type === "shape"
      ? page.shapes.find((s) => s.id === selected.id)
      : undefined;
  const cellNode =
    selected.type === "cell"
      ? page.tables
          .find((t) => t.id === selected.tableId)
          ?.cells.find((c) => c.id === selected.id)
      : undefined;
  const textNode =
    selected.type === "text"
      ? page.textBlocks.find((tb) => tb.id === selected.id)
      : undefined;

  const active = shapeNode ?? cellNode ?? textNode;
  if (!active) return null;

  const patchNode = (patch: Record<string, unknown>) => {
    onUpdatePage((prev) => {
      const next: DocPage = JSON.parse(JSON.stringify(prev));
      if (selected.type === "shape") {
        const target = next.shapes.find((s) => s.id === selected.id);
        if (target) Object.assign(target, patch);
      } else if (selected.type === "cell") {
        const tbl = next.tables.find((t) => t.id === selected.tableId);
        const target = tbl?.cells.find((c) => c.id === selected.id);
        if (target) Object.assign(target, patch);
      } else if (selected.type === "text") {
        const target = next.textBlocks.find((tb) => tb.id === selected.id);
        if (target) Object.assign(target, patch);
      }
      return next;
    });
  };

  return (
    <div className="h-full flex flex-col">
      <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-slate-900 truncate">
            {selected.type === "shape"
              ? `图形节点 (${shapeNode?.kind})`
              : selected.type === "cell"
                ? `表格单元格 R${(cellNode?.row ?? 0) + 1}C${(cellNode?.col ?? 0) + 1}`
                : `文本块 (${textNode?.role})`}
          </h3>
          <p className="text-[11px] text-slate-500 font-mono-tabular">
            X:{active.x.toFixed(1)} Y:{active.y.toFixed(1)} · W:{active.w.toFixed(1)} H:
            {active.h.toFixed(1)}pt
          </p>
        </div>
        <button
          onClick={() => onSelect(null)}
          className="px-2.5 py-1 text-xs font-medium text-slate-600 hover:text-slate-900 border border-slate-200 rounded-md whitespace-nowrap shrink-0"
        >
          返回列表
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        <div className="flex items-center justify-between text-xs text-slate-500 border-b border-slate-100 pb-2.5">
          <span>识别来源：{SOURCE_LABELS[active.textSource]}</span>
          {active.confidence !== undefined && (
            <span className="font-mono-tabular">置信度 {active.confidence}%</span>
          )}
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1.5">
            原文内容 (Unicode 可编辑)
          </label>
          <textarea
            rows={4}
            value={active.text}
            onChange={(e) =>
              patchNode({ text: e.target.value, textSource: "manual" })
            }
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
            style={{
              fontFamily: '"Phetsarath OT", "Noto Sans Lao", "Noto Sans SC", sans-serif',
            }}
          />
        </div>

        <div>
          <label className="block text-xs font-medium text-slate-700 mb-1.5">
            中文译文
          </label>
          <textarea
            rows={3}
            value={active.translatedText ?? ""}
            placeholder="点击顶部或翻译面板生成中文译文，或在此手工填写..."
            onChange={(e) => patchNode({ translatedText: e.target.value })}
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
          />
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              字号 (pt)
            </label>
            <input
              type="number"
              step="0.5"
              min="6"
              max="36"
              value={active.fontSize}
              onChange={(e) =>
                patchNode({ fontSize: Math.max(6, Number(e.target.value) || 10) })
              }
              className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-mono-tabular text-slate-900"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              对齐方式
            </label>
            <select
              value={active.align}
              onChange={(e) => patchNode({ align: e.target.value as TextAlign })}
              className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs text-slate-900 bg-white"
            >
              <option value="left">左对齐</option>
              <option value="center">居中</option>
              <option value="right">右对齐</option>
            </select>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              文字颜色
            </label>
            <div className="flex items-center gap-2">
              <input
                type="color"
                value={active.textColor.startsWith("#") ? active.textColor : "#000000"}
                onChange={(e) => patchNode({ textColor: e.target.value })}
                className="h-8 w-10 rounded border border-slate-200 cursor-pointer"
              />
              <span className="text-xs font-mono-tabular text-slate-600">
                {active.textColor}
              </span>
            </div>
          </div>

          <div className="flex items-end pb-1">
            <label className="flex items-center gap-2 text-xs font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={active.bold}
                onChange={(e) => patchNode({ bold: e.target.checked })}
                className="rounded border-slate-300 text-blue-600 focus:ring-blue-600"
              />
              <span>文字加粗 (Bold)</span>
            </label>
          </div>
        </div>

        {selected.type === "shape" && shapeNode && (
          <div className="pt-2 border-t border-slate-100">
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              矢量形状类型
            </label>
            <div className="grid grid-cols-4 gap-1.5">
              {(["rect", "roundRect", "diamond", "ellipse"] as ShapeKind[]).map((k) => (
                <button
                  key={k}
                  onClick={() => patchNode({ kind: k })}
                  className={`py-1.5 px-2 text-[11px] font-medium rounded-md border transition-colors ${
                    shapeNode.kind === k
                      ? "bg-slate-900 text-white border-slate-900"
                      : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"
                  }`}
                >
                  {k === "rect"
                    ? "矩形"
                    : k === "roundRect"
                      ? "圆角框"
                      : k === "diamond"
                        ? "菱形"
                        : "椭圆"}
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
