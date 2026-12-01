import React, { useState } from "react";
import { Languages, Plus, Trash2 } from "lucide-react";
import type { DocDocument, GlossaryEntry } from "../engine/types";

interface TranslationPanelProps {
  doc: DocDocument;
  glossary: GlossaryEntry[];
  onChangeGlossary: (next: GlossaryEntry[]) => void;
  onTranslateAll: () => void;
  isTranslating: boolean;
  onUpdateNodeTranslation: (
    pageIndex: number,
    kind: "shape" | "cell" | "text",
    id: string,
    translatedText: string,
    tableId?: string
  ) => void;
}

export const TranslationPanel: React.FC<TranslationPanelProps> = ({
  doc,
  glossary,
  onChangeGlossary,
  onTranslateAll,
  isTranslating,
  onUpdateNodeTranslation,
}) => {
  const [newSource, setNewSource] = useState("");
  const [newTarget, setNewTarget] = useState("");

  const addGlossaryItem = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newSource.trim() || !newTarget.trim()) return;
    onChangeGlossary([
      ...glossary,
      {
        id: `gl_${Date.now()}`,
        source: newSource.trim(),
        target: newTarget.trim(),
      },
    ]);
    setNewSource("");
    setNewTarget("");
  };

  // Collect all text-bearing rows across pages
  const rows: Array<{
    key: string;
    pageNumber: number;
    pageIndex: number;
    role: string;
    kind: "shape" | "cell" | "text";
    id: string;
    tableId?: string;
    sourceText: string;
    translatedText: string;
  }> = [];

  doc.pages.forEach((page, pIdx) => {
    page.shapes.forEach((s) => {
      if (s.text.trim()) {
        rows.push({
          key: `p${pIdx}_${s.id}`,
          pageNumber: page.pageNumber,
          pageIndex: pIdx,
          role: `图形 (${s.kind})`,
          kind: "shape",
          id: s.id,
          sourceText: s.text,
          translatedText: s.translatedText ?? "",
        });
      }
    });
    page.tables.forEach((t) => {
      t.cells.forEach((c) => {
        if (c.text.trim()) {
          rows.push({
            key: `p${pIdx}_${t.id}_${c.id}`,
            pageNumber: page.pageNumber,
            pageIndex: pIdx,
            role: `表格 R${c.row + 1}C${c.col + 1}`,
            kind: "cell",
            tableId: t.id,
            id: c.id,
            sourceText: c.text,
            translatedText: c.translatedText ?? "",
          });
        }
      });
    });
    page.textBlocks.forEach((tb) => {
      if (tb.text.trim()) {
        rows.push({
          key: `p${pIdx}_${tb.id}`,
          pageNumber: page.pageNumber,
          pageIndex: pIdx,
          role: tb.role,
          kind: "text",
          id: tb.id,
          sourceText: tb.text,
          translatedText: tb.translatedText ?? "",
        });
      }
    });
  });

  const translatedCount = rows.filter((r) => r.translatedText.trim().length > 0).length;

  return (
    <div className="max-w-7xl mx-auto px-6 py-6 grid grid-cols-1 lg:grid-cols-12 gap-6">
      {/* Left: User-defined custom terminology glossary */}
      <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-5 h-fit">
        <h2 className="text-base font-semibold text-slate-900">
          自定义术语词典 (可选)
        </h2>
        <p className="text-xs text-slate-500 mt-1 leading-relaxed">
          词典默认留空。你可以添加专业词汇对照表，翻译层在调用大模型时会强制遵循这些译法。
        </p>

        <form onSubmit={addGlossaryItem} className="mt-4 space-y-2.5">
          <input
            type="text"
            value={newSource}
            onChange={(e) => setNewSource(e.target.value)}
            placeholder="原文专有术语"
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-blue-600"
          />
          <input
            type="text"
            value={newTarget}
            onChange={(e) => setNewTarget(e.target.value)}
            placeholder="指定中文标准译法"
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs text-slate-900 focus:outline-none focus:border-blue-600"
          />
          <button
            type="submit"
            className="w-full inline-flex items-center justify-center gap-1.5 py-2 px-4 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            添加到词典
          </button>
        </form>

        <div className="mt-4 border-t border-slate-100 pt-3">
          {glossary.length === 0 ? (
            <p className="text-xs text-slate-400 py-2">暂无自定义术语规则</p>
          ) : (
            <ul className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
              {glossary.map((item) => (
                <li
                  key={item.id}
                  className="py-2 flex items-center justify-between gap-2 text-xs"
                >
                  <div className="min-w-0">
                    <div className="text-slate-900 font-medium truncate">
                      {item.source}
                    </div>
                    <div className="text-slate-500 truncate">→ {item.target}</div>
                  </div>
                  <button
                    onClick={() =>
                      onChangeGlossary(glossary.filter((g) => g.id !== item.id))
                    }
                    aria-label="删除术语"
                    className="p-1 text-slate-400 hover:text-red-600"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* Right: Structured nodes translation table */}
      <div className="lg:col-span-8 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              结构化文本与中文翻译工作台
            </h2>
            <p className="text-xs text-slate-500 mt-0.5 font-mono-tabular">
              已翻译 {translatedCount} / {rows.length} 个文本节点
            </p>
          </div>
          <button
            onClick={onTranslateAll}
            disabled={isTranslating || rows.length === 0}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            <Languages className="w-3.5 h-3.5" />
            {isTranslating ? "正在翻译为中文..." : "调用大模型翻译全文为中文"}
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-medium text-slate-500">
                <th className="py-2.5 px-4 w-28">页码 / 节点</th>
                <th className="py-2.5 px-4 w-1/2">原文 (已规范化)</th>
                <th className="py-2.5 px-4 w-1/2">简体中文译文 (可微调)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {rows.map((r) => (
                <tr key={r.key} className="align-top hover:bg-slate-50/50">
                  <td className="py-3 px-4 text-slate-500 font-mono-tabular whitespace-nowrap">
                    P{r.pageNumber} · {r.role}
                  </td>
                  <td
                    className="py-3 px-4 text-slate-900 whitespace-pre-wrap break-words"
                    style={{
                      fontFamily:
                        '"Phetsarath OT", "Noto Sans Lao", "Noto Sans SC", sans-serif',
                    }}
                  >
                    {r.sourceText}
                  </td>
                  <td className="py-2.5 px-4">
                    <textarea
                      rows={Math.max(2, Math.min(5, r.sourceText.split("\n").length))}
                      value={r.translatedText}
                      onChange={(e) =>
                        onUpdateNodeTranslation(
                          r.pageIndex,
                          r.kind,
                          r.id,
                          e.target.value,
                          r.tableId
                        )
                      }
                      placeholder="等待翻译或手动输入..."
                      className="w-full rounded-md border border-slate-200 px-2.5 py-1.5 text-xs text-slate-900 focus:outline-none focus:border-blue-600"
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
