import JSZip from "jszip";
import type {
  DocDocument,
  DocPage,
  DocxExportVariant,
  TableCellNode,
  TableNode,
  TextAlign,
  TextBlock,
  VectorConnector,
  VectorShape,
} from "./types";
import { computeFittedFontSize } from "./textFit";

const PT_TO_EMU = 12700;
const PT_TO_TWIPS = 20;

function escXml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function hex6(color: string, fallback = "000000"): string {
  if (!color || color === "transparent") return fallback;
  const clean = color.replace("#", "").trim();
  if (/^[0-9a-fA-F]{6}$/.test(clean)) return clean.toUpperCase();
  return fallback;
}

function mapAlign(align: TextAlign): string {
  if (align === "right") return "right";
  if (align === "left") return "left";
  return "center";
}

function resolveNodeText(
  sourceText: string,
  translatedText: string | undefined,
  variant: DocxExportVariant
): string {
  const src = sourceText ?? "";
  const tr = translatedText?.trim() ?? "";
  if (variant === "source") return src;
  if (variant === "translated") return tr || src;
  if (!tr || tr === src) return src;
  if (!src) return tr;
  return `${src}\n${tr}`;
}

function buildParagraphsXml(
  text: string,
  fontPt: number,
  bold: boolean,
  colorHex: string,
  align: TextAlign,
  lineSpacingScale = 1.12
): string {
  const szHalfPt = Math.max(9, Math.round(fontPt * 2));
  const lineTwips = Math.max(95, Math.round(fontPt * lineSpacingScale * PT_TO_TWIPS));
  const lines = (text || "").split(/\r?\n/);

  return lines
    .map((line) => {
      const rPr =
        `<w:rPr>` +
        `<w:rFonts w:ascii="Phetsarath OT" w:hAnsi="Phetsarath OT" w:eastAsia="Microsoft YaHei" w:cs="Phetsarath OT"/>` +
        (bold ? `<w:b/><w:bCs/>` : "") +
        `<w:color w:val="${colorHex}"/>` +
        `<w:sz w:val="${szHalfPt}"/><w:szCs w:val="${szHalfPt}"/>` +
        `</w:rPr>`;
      const pPr =
        `<w:pPr>` +
        `<w:spacing w:before="0" w:after="0" w:line="${lineTwips}" w:lineRule="atLeast"/>` +
        `<w:jc w:val="${mapAlign(align)}"/>` +
        `</w:pPr>`;
      return `<w:p>${pPr}<w:r>${rPr}<w:t xml:space="preserve">${escXml(line)}</w:t></w:r></w:p>`;
    })
    .join("");
}

function buildAnchoredShapeXml(
  idNum: number,
  name: string,
  shape: VectorShape,
  variant: DocxExportVariant,
  behindDoc = false,
  isBorderlessTextBox = false
): string {
  const xEmu = Math.round(shape.x * PT_TO_EMU);
  const yEmu = Math.round(shape.y * PT_TO_EMU);
  const wEmu = Math.max(PT_TO_EMU * 4, Math.round(shape.w * PT_TO_EMU));
  const hEmu = Math.max(PT_TO_EMU * 4, Math.round(shape.h * PT_TO_EMU));

  const prst =
    shape.kind === "roundRect"
      ? "roundRect"
      : shape.kind === "diamond"
        ? "diamond"
        : shape.kind === "ellipse"
          ? "ellipse"
          : "rect";

  const hasStroke = shape.strokeColor !== "transparent";
  const strokeHex = hex6(shape.strokeColor);
  const strokeEmu = Math.max(6350, Math.round(shape.strokeWidth * PT_TO_EMU));

  const hasFill = shape.fillColor !== "transparent";
  const fillHex = hex6(shape.fillColor, "FFFFFF");

  const finalText = resolveNodeText(shape.text, shape.translatedText, variant);
  const fittedSize = isBorderlessTextBox
    ? computeFittedFontSize({
        text: finalText,
        baseFontPt: shape.fontSize,
        boxW: shape.w,
        boxH: shape.h * 1.25,
        kind: "rect",
        paddingH: 2,
        paddingV: 2,
        lineHeight: 1.22,
        minFontPt: 5.5,
      })
    : computeFittedFontSize({
        text: finalText,
        baseFontPt: shape.fontSize,
        boxW: shape.w,
        boxH: shape.h,
        kind: shape.kind,
        paddingH: shape.kind === "diamond" ? 2 : 6,
        paddingV: shape.kind === "diamond" ? 2 : 4,
        lineHeight: 1.28,
        minFontPt: 4.5,
      });

  const txbxXml = finalText
    ? `<wps:txbx><w:txbxContent>${buildParagraphsXml(
        finalText,
        fittedSize,
        shape.bold,
        hex6(shape.textColor),
        shape.align,
        isBorderlessTextBox ? 1.12 : 1.08
      )}</w:txbxContent></wps:txbx>`
    : "";

  const avLstXml =
    shape.kind === "roundRect"
      ? `<a:avLst><a:gd name="adj" fmla="val 16667"/></a:avLst>`
      : `<a:avLst/>`;

  const fillXml = hasFill
    ? `<a:solidFill><a:srgbClr val="${fillHex}"/></a:solidFill>`
    : `<a:noFill/>`;
  const lnXml = hasStroke
    ? `<a:ln w="${strokeEmu}"><a:solidFill><a:srgbClr val="${strokeHex}"/></a:solidFill></a:ln>`
    : `<a:ln><a:noFill/></a:ln>`;

  const anchorVal =
    shape.valign === "top" ? "t" : shape.valign === "bottom" ? "b" : "ctr";

  // Body margins & autofit tailored to shape geometry (normAutofit prevents Word overflow)
  const bodyPrXml = isBorderlessTextBox
    ? `<wps:bodyPr rot="0" vert="horz" wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="t" anchorCtr="0"><a:spAutoFit/></wps:bodyPr>`
    : shape.kind === "diamond"
      ? `<wps:bodyPr rot="0" vert="horz" wrap="square" lIns="6350" tIns="6350" rIns="6350" bIns="6350" anchor="${anchorVal}" anchorCtr="0"><a:normAutofit/></wps:bodyPr>`
      : `<wps:bodyPr rot="0" vert="horz" wrap="square" lIns="31750" tIns="19050" rIns="31750" bIns="19050" anchor="${anchorVal}" anchorCtr="0"><a:normAutofit/></wps:bodyPr>`;

  // VML fallback geometry
  const vmlTag =
    shape.kind === "roundRect"
      ? "v:roundrect"
      : shape.kind === "ellipse"
        ? "v:oval"
        : shape.kind === "diamond"
          ? "v:shape"
          : "v:rect";
  const vmlExtra =
    shape.kind === "roundRect"
      ? ` arcsize="0.16"`
      : shape.kind === "diamond"
        ? ` coordsize="1000,1000" path="m 500,0 l 1000,500 500,1000 0,500 x e"`
        : "";
  const vmlStyle = `position:absolute;margin-left:${shape.x.toFixed(1)}pt;margin-top:${shape.y.toFixed(
    1
  )}pt;width:${shape.w.toFixed(1)}pt;height:${shape.h.toFixed(1)}pt;z-index:${idNum}`;
  const vmlFill = hasFill ? `fillcolor="#${fillHex}"` : `filled="f"`;
  const vmlStroke = hasStroke
    ? `strokecolor="#${strokeHex}" strokeweight="${shape.strokeWidth.toFixed(2)}pt"`
    : `stroked="f"`;
  const vmlInset = isBorderlessTextBox ? "0pt,0pt,0pt,0pt" : "2pt,2pt,2pt,2pt";
  const vmlTextBox = finalText
    ? `<v:textbox inset="${vmlInset}"><w:txbxContent>${buildParagraphsXml(
        finalText,
        fittedSize,
        shape.bold,
        hex6(shape.textColor),
        shape.align,
        isBorderlessTextBox ? 1.12 : 1.06
      )}</w:txbxContent></v:textbox>`
    : "";

  return `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="${
    251658240 + idNum
  }" behindDoc="${behindDoc ? 1 : 0}" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>${xEmu}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>${yEmu}</wp:posOffset></wp:positionV><wp:extent cx="${wEmu}" cy="${hEmu}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/><wp:docPr id="${idNum}" name="${escXml(
    name
  )}"/><wp:cNvGraphicFramePr/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:cNvSpPr${
    txbxXml ? ' txBox="1"' : ""
  }/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${wEmu}" cy="${hEmu}"/></a:xfrm><a:prstGeom prst="${prst}">${avLstXml}</a:prstGeom>${fillXml}${lnXml}</wps:spPr>${txbxXml}${bodyPrXml}</wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict><${vmlTag} id="vml_${idNum}" style="${vmlStyle}" ${vmlFill} ${vmlStroke}${vmlExtra}>${vmlTextBox}</${vmlTag}></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>`;
}

function buildStraightConnectorXml(
  idNum: number,
  p0: { x: number; y: number },
  p1: { x: number; y: number },
  strokeHex: string,
  strokeEmu: number,
  strokeWidthPt: number,
  dashed: boolean | undefined,
  startArrow: boolean,
  endArrow: boolean
): string {
  const minX = Math.min(p0.x, p1.x);
  const minY = Math.min(p0.y, p1.y);
  const dx = Math.abs(p1.x - p0.x);
  const dy = Math.abs(p1.y - p0.y);

  const xEmu = Math.round(minX * PT_TO_EMU);
  const yEmu = Math.round(minY * PT_TO_EMU);
  const wEmu = Math.round(dx * PT_TO_EMU);
  const hEmu = Math.round(dy * PT_TO_EMU);

  const flipH = p1.x < p0.x ? ' flipH="1"' : "";
  const flipV = p1.y < p0.y ? ' flipV="1"' : "";

  const dashXml = dashed ? `<a:prstDash val="dash"/>` : "";
  const headXml = startArrow
    ? `<a:headEnd type="triangle" w="med" len="med"/>`
    : `<a:headEnd type="none"/>`;
  const tailXml = endArrow
    ? `<a:tailEnd type="triangle" w="med" len="med"/>`
    : `<a:tailEnd type="none"/>`;

  const vmlArrows = [
    startArrow ? 'startarrow="block"' : "",
    endArrow ? 'endarrow="block"' : "",
    dashed ? 'dashstyle="dash"' : "",
  ]
    .filter(Boolean)
    .join(" ");

  return `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="${
    251658240 + idNum
  }" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>${xEmu}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>${yEmu}</wp:posOffset></wp:positionV><wp:extent cx="${wEmu}" cy="${hEmu}"/><wp:effectExtent l="38100" t="38100" r="38100" b="38100"/><wp:wrapNone/><wp:docPr id="${idNum}" name="Connector ${idNum}"/><wp:cNvGraphicFramePr/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:cNvSpPr/><wps:spPr><a:xfrm${flipH}${flipV}><a:off x="0" y="0"/><a:ext cx="${wEmu}" cy="${hEmu}"/></a:xfrm><a:prstGeom prst="straightConnector1"><a:avLst/></a:prstGeom><a:noFill/><a:ln w="${strokeEmu}"><a:solidFill><a:srgbClr val="${strokeHex}"/></a:solidFill>${dashXml}${headXml}${tailXml}</a:ln></wps:spPr><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict><v:line id="vml_conn_${idNum}" style="position:absolute;z-index:${idNum}" from="${p0.x.toFixed(
    1
  )}pt,${p0.y.toFixed(1)}pt" to="${p1.x.toFixed(1)}pt,${p1.y.toFixed(
    1
  )}pt" strokecolor="#${strokeHex}" strokeweight="${strokeWidthPt.toFixed(
    2
  )}pt"><v:stroke ${vmlArrows}/></v:line></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>`;
}

function buildCustPolylineXml(
  idNum: number,
  points: Array<{ x: number; y: number }>,
  strokeHex: string,
  strokeEmu: number,
  strokeWidthPt: number,
  dashed: boolean | undefined
): string {
  const minX = Math.min(...points.map((p) => p.x));
  const minY = Math.min(...points.map((p) => p.y));
  const maxX = Math.max(...points.map((p) => p.x));
  const maxY = Math.max(...points.map((p) => p.y));

  const wEmu = Math.max(PT_TO_EMU, Math.round((maxX - minX) * PT_TO_EMU));
  const hEmu = Math.max(PT_TO_EMU, Math.round((maxY - minY) * PT_TO_EMU));
  const xEmu = Math.round(minX * PT_TO_EMU);
  const yEmu = Math.round(minY * PT_TO_EMU);

  const pathCmds = points
    .map((p, idx) => {
      const lx = Math.round((p.x - minX) * PT_TO_EMU);
      const ly = Math.round((p.y - minY) * PT_TO_EMU);
      return idx === 0
        ? `<a:moveTo><a:pt x="${lx}" y="${ly}"/></a:moveTo>`
        : `<a:lnTo><a:pt x="${lx}" y="${ly}"/></a:lnTo>`;
    })
    .join("");

  const dashXml = dashed ? `<a:prstDash val="dash"/>` : "";
  const vmlPoints = points
    .map((p) => `${p.x.toFixed(1)}pt,${p.y.toFixed(1)}pt`)
    .join(" ");
  const vmlDash = dashed ? 'dashstyle="dash"' : "";

  return `<w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="${
    251658240 + idNum
  }" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>${xEmu}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>${yEmu}</wp:posOffset></wp:positionV><wp:extent cx="${wEmu}" cy="${hEmu}"/><wp:effectExtent l="38100" t="38100" r="38100" b="38100"/><wp:wrapNone/><wp:docPr id="${idNum}" name="ConnectorStem ${idNum}"/><wp:cNvGraphicFramePr/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:cNvSpPr/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${wEmu}" cy="${hEmu}"/></a:xfrm><a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="${wEmu}" b="${hEmu}"/><a:pathLst><a:path w="${wEmu}" h="${hEmu}" fill="none">${pathCmds}</a:path></a:pathLst></a:custGeom><a:noFill/><a:ln w="${strokeEmu}"><a:solidFill><a:srgbClr val="${strokeHex}"/></a:solidFill>${dashXml}<a:headEnd type="none"/><a:tailEnd type="none"/></a:ln></wps:spPr><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict><v:polyline id="vml_conn_${idNum}" style="position:absolute;z-index:${idNum}" points="${vmlPoints}" filled="f" strokecolor="#${strokeHex}" strokeweight="${strokeWidthPt.toFixed(
    2
  )}pt"><v:stroke ${vmlDash}/></v:polyline></w:pict></mc:Fallback></mc:AlternateContent></w:r></w:p>`;
}

function buildConnectorXml(
  idCounter: { next: number },
  conn: VectorConnector
): string {
  if (conn.points.length < 2) return "";
  const strokeHex = hex6(conn.strokeColor);
  const strokeEmu = Math.max(6350, Math.round(conn.strokeWidth * PT_TO_EMU));

  // Single straight connector -> native straightConnector1 (100% Word arrowhead fidelity)
  if (conn.points.length === 2) {
    return buildStraightConnectorXml(
      idCounter.next++,
      conn.points[0],
      conn.points[1],
      strokeHex,
      strokeEmu,
      conn.strokeWidth,
      conn.dashed,
      conn.startArrow,
      conn.endArrow
    );
  }

  // Multi-point bent connector: Word 2019 reliably renders arrowheads on straightConnector1
  // whereas <a:tailEnd> on <a:custGeom> can be dropped. Split terminal arrow-bearing leg(s)
  // cleanly into native straightConnector1 without overlapping strokes.
  const pts = conn.points;
  const parts: string[] = [];

  let stemStart = 0;
  let stemEnd = pts.length; // exclusive index in pts

  if (conn.startArrow) {
    parts.push(
      buildStraightConnectorXml(
        idCounter.next++,
        pts[0],
        pts[1],
        strokeHex,
        strokeEmu,
        conn.strokeWidth,
        conn.dashed,
        true,
        false
      )
    );
    stemStart = 1;
  }

  let tailLegXml = "";
  if (conn.endArrow && stemEnd - stemStart >= 2) {
    tailLegXml = buildStraightConnectorXml(
      idCounter.next++,
      pts[pts.length - 2],
      pts[pts.length - 1],
      strokeHex,
      strokeEmu,
      conn.strokeWidth,
      conn.dashed,
      false,
      true
    );
    stemEnd = pts.length - 1;
  }

  const stemPts = pts.slice(stemStart, stemEnd);
  if (stemPts.length === 2) {
    parts.push(
      buildStraightConnectorXml(
        idCounter.next++,
        stemPts[0],
        stemPts[1],
        strokeHex,
        strokeEmu,
        conn.strokeWidth,
        conn.dashed,
        false,
        false
      )
    );
  } else if (stemPts.length >= 3) {
    parts.push(
      buildCustPolylineXml(
        idCounter.next++,
        stemPts,
        strokeHex,
        strokeEmu,
        conn.strokeWidth,
        conn.dashed
      )
    );
  }

  if (tailLegXml) {
    parts.push(tailLegXml);
  }

  return parts.join("");
}

function buildTextBoxXml(
  idNum: number,
  tb: TextBlock,
  variant: DocxExportVariant
): string {
  // Add safe margin for borderless text so descenders and last-line glyphs never slice in Word
  const transparentShape: VectorShape = {
    id: tb.id,
    kind: "rect",
    x: Math.max(0, tb.x - 4),
    y: Math.max(0, tb.y - 3),
    w: tb.w + 18,
    h: Math.max(tb.h + 14, tb.h * 1.38),
    strokeColor: "transparent",
    strokeWidth: 0,
    fillColor: "transparent",
    text: tb.text,
    translatedText: tb.translatedText,
    fontSize: tb.fontSize,
    bold: tb.bold,
    textColor: tb.textColor,
    align: tb.align,
    textSource: tb.textSource,
  };
  return buildAnchoredShapeXml(
    idNum,
    `TextBlock ${idNum}`,
    transparentShape,
    variant,
    false,
    true
  );
}

function buildTableXml(table: TableNode, variant: DocxExportVariant): string {
  const xTwips = Math.round(table.x * PT_TO_TWIPS);
  const yTwips = Math.round(table.y * PT_TO_TWIPS);
  const wTwips = Math.round(table.w * PT_TO_TWIPS);
  const borderHex = hex6(table.strokeColor);
  const borderSz = Math.max(4, Math.round(table.strokeWidth * 8));

  const gridCols = table.colWidths
    .map((cw) => `<w:gridCol w:w="${Math.max(120, Math.round(cw * PT_TO_TWIPS))}"/>`)
    .join("");

  const tblPr =
    `<w:tblPr>` +
    `<w:tblpPr w:leftFromText="0" w:rightFromText="0" w:topFromText="0" w:bottomFromText="0" w:vertAnchor="page" w:horzAnchor="page" w:tblpX="${xTwips}" w:tblpY="${yTwips}"/>` +
    `<w:tblW w:w="${wTwips}" w:type="dxa"/>` +
    `<w:tblLayout w:type="fixed"/>` +
    `<w:tblBorders>` +
    `<w:top w:val="single" w:sz="${borderSz}" w:space="0" w:color="${borderHex}"/>` +
    `<w:left w:val="single" w:sz="${borderSz}" w:space="0" w:color="${borderHex}"/>` +
    `<w:bottom w:val="single" w:sz="${borderSz}" w:space="0" w:color="${borderHex}"/>` +
    `<w:right w:val="single" w:sz="${borderSz}" w:space="0" w:color="${borderHex}"/>` +
    `<w:insideH w:val="single" w:sz="${borderSz}" w:space="0" w:color="${borderHex}"/>` +
    `<w:insideV w:val="single" w:sz="${borderSz}" w:space="0" w:color="${borderHex}"/>` +
    `</w:tblBorders>` +
    `<w:tblCellMar><w:top w:w="25" w:type="dxa"/><w:left w:w="50" w:type="dxa"/><w:bottom w:w="25" w:type="dxa"/><w:right w:w="50" w:type="dxa"/></w:tblCellMar>` +
    `</w:tblPr>`;

  const numRows = table.rowHeights.length;
  const numCols = table.colWidths.length;

  const cellAt = new Map<string, TableCellNode>();
  const covered = new Set<string>();
  const vMergeContinue = new Map<string, number>();

  for (const c of table.cells) {
    cellAt.set(`${c.row}:${c.col}`, c);
    for (let rr = c.row; rr < c.row + c.rowSpan; rr++) {
      for (let cc = c.col; cc < c.col + c.colSpan; cc++) {
        if (rr !== c.row || cc !== c.col) {
          covered.add(`${rr}:${cc}`);
        }
      }
      if (rr > c.row) {
        vMergeContinue.set(`${rr}:${c.col}`, c.colSpan);
      }
    }
  }

  let rowsXml = "";
  for (let r = 0; r < numRows; r++) {
    const rTwips = Math.max(160, Math.round(table.rowHeights[r] * PT_TO_TWIPS));
    let cellsXml = "";
    for (let c = 0; c < numCols; c++) {
      const key = `${r}:${c}`;
      const cell = cellAt.get(key);
      if (cell) {
        const spanW = table.colWidths
          .slice(c, c + cell.colSpan)
          .reduce((s, w) => s + w, 0);
        const spanH = table.rowHeights
          .slice(r, r + cell.rowSpan)
          .reduce((s, h) => s + h, 0);
        const tcW = Math.max(120, Math.round(spanW * PT_TO_TWIPS));

        const finalText = resolveNodeText(cell.text, cell.translatedText, variant);
        const fittedSz = computeFittedFontSize({
          text: finalText,
          baseFontPt: cell.fontSize,
          boxW: spanW,
          boxH: spanH,
          kind: "rect",
          paddingH: 5,
          paddingV: 3,
          lineHeight: 1.26,
          minFontPt: 4.5,
        });
        const fillXml =
          cell.fillColor && cell.fillColor !== "transparent"
            ? `<w:shd w:val="clear" w:color="auto" w:fill="${hex6(cell.fillColor)}"/>`
            : "";

        const tcPr =
          `<w:tcPr>` +
          `<w:tcW w:w="${tcW}" w:type="dxa"/>` +
          (cell.colSpan > 1 ? `<w:gridSpan w:val="${cell.colSpan}"/>` : "") +
          (cell.rowSpan > 1 ? `<w:vMerge w:val="restart"/>` : "") +
          fillXml +
          `<w:vAlign w:val="center"/>` +
          `</w:tcPr>`;

        cellsXml += `<w:tc>${tcPr}${buildParagraphsXml(
          finalText,
          fittedSz,
          cell.bold,
          hex6(cell.textColor),
          cell.align,
          1.05
        )}</w:tc>`;
      } else if (vMergeContinue.has(key)) {
        const colSpan = vMergeContinue.get(key)!;
        const spanW = table.colWidths
          .slice(c, c + colSpan)
          .reduce((s, w) => s + w, 0);
        const tcW = Math.max(120, Math.round(spanW * PT_TO_TWIPS));
        cellsXml += `<w:tc><w:tcPr><w:tcW w:w="${tcW}" w:type="dxa"/>${
          colSpan > 1 ? `<w:gridSpan w:val="${colSpan}"/>` : ""
        }<w:vMerge/></w:tcPr><w:p/></w:tc>`;
      } else if (!covered.has(key)) {
        const tcW = Math.max(120, Math.round(table.colWidths[c] * PT_TO_TWIPS));
        cellsXml += `<w:tc><w:tcPr><w:tcW w:w="${tcW}" w:type="dxa"/></w:tcPr><w:p/></w:tc>`;
      }
    }
    rowsXml += `<w:tr><w:trPr><w:trHeight w:val="${rTwips}" w:hRule="exact"/></w:trPr>${cellsXml}</w:tr>`;
  }

  return `<w:tbl>${tblPr}<w:tblGrid>${gridCols}</w:tblGrid>${rowsXml}</w:tbl>`;
}

function buildPageBodyXml(
  page: DocPage,
  variant: DocxExportVariant,
  idCounter: { next: number }
): string {
  const parts: string[] = [];

  // Painter's order: shapes (already sorted largest -> smallest) -> tables -> connectors -> free text labels
  for (const shape of page.shapes) {
    parts.push(
      buildAnchoredShapeXml(
        idCounter.next++,
        `Shape_${shape.id}`,
        shape,
        variant,
        false,
        false
      )
    );
  }

  for (const table of page.tables) {
    parts.push(buildTableXml(table, variant));
  }

  for (const conn of page.connectors) {
    parts.push(buildConnectorXml(idCounter, conn));
  }

  for (const tb of page.textBlocks) {
    parts.push(buildTextBoxXml(idCounter.next++, tb, variant));
  }

  // Ensure at least one paragraph exists per page
  if (parts.length === 0) {
    parts.push("<w:p/>");
  }

  return parts.join("");
}

/**
 * Generates a standards-compliant OOXML .docx Blob purely deterministically.
 */
export async function exportDocumentToDocx(
  doc: DocDocument,
  variant: DocxExportVariant
): Promise<Blob> {
  const zip = new JSZip();

  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/contenttypes">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`
  );

  zip.folder("_rels")!.file(
    ".rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`
  );

  zip.folder("word")!.folder("_rels")!.file(
    "document.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`
  );

  zip.folder("word")!.file(
    "styles.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="Phetsarath OT" w:hAnsi="Phetsarath OT" w:eastAsia="Microsoft YaHei" w:cs="Phetsarath OT"/>
        <w:sz w:val="20"/>
        <w:szCs w:val="20"/>
      </w:rPr>
    </w:rPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
  </w:style>
</w:styles>`
  );

  const idCounter = { next: 1 };
  const pageSections = doc.pages.map((page, idx) => {
    const body = buildPageBodyXml(page, variant, idCounter);
    const pgW = Math.round(page.widthPt * PT_TO_TWIPS);
    const pgH = Math.round(page.heightPt * PT_TO_TWIPS);
    const sectPr = `<w:sectPr><w:pgSz w:w="${pgW}" w:h="${pgH}"/><w:pgMar w:top="360" w:right="360" w:bottom="360" w:left="360" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr>`;
    if (idx < doc.pages.length - 1) {
      return `${body}<w:p><w:pPr>${sectPr}</w:pPr></w:p>`;
    }
    return `${body}${sectPr}`;
  });

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document
  xmlns:wpc="http://schemas.microsoft.com/office/word/2010/wordprocessingCanvas"
  xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"
  xmlns:o="urn:schemas-microsoft-com:office:office"
  xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"
  xmlns:v="urn:schemas-microsoft-com:vml"
  xmlns:wp14="http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing"
  xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
  xmlns:w10="urn:schemas-microsoft-com:office:word"
  xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"
  xmlns:wpg="http://schemas.microsoft.com/office/word/2010/wordprocessingGroup"
  xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"
  mc:Ignorable="w14 wp14">
  <w:body>
    ${pageSections.join("\n")}
  </w:body>
</w:document>`;

  zip.folder("word")!.file("document.xml", documentXml);

  return await zip.generateAsync({
    type: "blob",
    mimeType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  });
}
