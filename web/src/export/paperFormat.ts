// 试卷纸张规格与版面几何（纯函数，可在 Node 下验证）。
// 单位：页面几何一律用 CSS px（96 dpi，1 mm = 96/25.4 px）；PDF 按毫米写入真实纸张尺寸。
// - 双栏：每一栏是一个「逻辑页」——按栏分页、每栏底部各有页码（对折/裁开后就是一页）
// - 密封线（装订线）：只用于学生版。左侧留出装订区，画虚线与「密 封 线」字样，第一张的装订区内竖排学生填写栏
// - A4 竖版的页边距与旧版完全一致（64/56/64 px），升级前后的 A4 试卷排版不变

export type PaperSizeId = 'a4-portrait' | 'a4-landscape-2' | 'a3-landscape-2' | 'b4-portrait' | 'b4-landscape-2' | 'k8-landscape-2' | 'k16-portrait' | 'b5-portrait';

export interface PaperSize {
  id: PaperSizeId;
  /** 纸张名（A4 / A3 / B4 / 8开 / 16开 / B5） */
  name: string;
  label: string;
  /** 页面尺寸（mm，已按方向给出：宽 × 高） */
  w: number;
  h: number;
  columns: 1 | 2;
  /** 学生版默认是否带密封线 */
  sealDefault: boolean;
  /** 适用场景说明 */
  hint: string;
  /** 页边距（mm） */
  margin: { top: number; bottom: number; side: number };
  /** 双栏栏间距（mm） */
  gutter: number;
}

const STD = { top: 14.8, bottom: 16.9, side: 16.9 }; // = A4 旧版 56/64/64 px
const WIDE = { top: 14, bottom: 16, side: 15 };
const SMALL = { top: 12, bottom: 14, side: 13 };

export const PAPER_SIZES: readonly PaperSize[] = [
  { id: 'a4-portrait', name: 'A4', label: 'A4 竖版 · 单栏', w: 210, h: 297, columns: 1, sealDefault: false, hint: '最常用：随堂练习、作业、普通打印机', margin: STD, gutter: 0 },
  { id: 'a4-landscape-2', name: 'A4', label: 'A4 横版 · 双栏', w: 297, h: 210, columns: 2, sealDefault: false, hint: '小测验，一张纸排两栏，省纸', margin: WIDE, gutter: 12 },
  { id: 'a3-landscape-2', name: 'A3', label: 'A3 横版 · 双栏（考试卷）', w: 420, h: 297, columns: 2, sealDefault: true, hint: '正式考试最常用：每栏相当于一页 A4，可对折', margin: WIDE, gutter: 16 },
  { id: 'b4-portrait', name: 'B4', label: 'B4 竖版 · 单栏', w: 257, h: 364, columns: 1, sealDefault: false, hint: '单元测试、比 A4 字距更宽松', margin: STD, gutter: 0 },
  { id: 'b4-landscape-2', name: 'B4', label: 'B4 横版 · 双栏', w: 364, h: 257, columns: 2, sealDefault: true, hint: '月考、期中期末常用的 B4 试卷', margin: WIDE, gutter: 14 },
  { id: 'k8-landscape-2', name: '8开', label: '8开 横版 · 双栏', w: 368, h: 260, columns: 2, sealDefault: true, hint: '正度 8 开（368×260 mm），学校文印室油印/速印常用', margin: WIDE, gutter: 14 },
  { id: 'k16-portrait', name: '16开', label: '16开 竖版 · 单栏', w: 184, h: 260, columns: 1, sealDefault: false, hint: '正度 16 开（184×260 mm），练习册、讲义', margin: SMALL, gutter: 0 },
  { id: 'b5-portrait', name: 'B5', label: 'B5 竖版 · 单栏', w: 182, h: 257, columns: 1, sealDefault: false, hint: '小开本讲义、课时练', margin: SMALL, gutter: 0 },
];

export const DEFAULT_PAPER_SIZE: PaperSizeId = 'a4-portrait';

export function paperSize(id: unknown): PaperSize {
  return PAPER_SIZES.find((s) => s.id === id) ?? PAPER_SIZES[0];
}

export interface PaperLayoutSetting {
  size: PaperSizeId;
  /** 学生版是否带密封线（教师版从不带） */
  sealLine: boolean;
}

export function defaultLayout(size: PaperSizeId = DEFAULT_PAPER_SIZE): PaperLayoutSetting {
  return { size, sealLine: paperSize(size).sealDefault };
}

/** 读取旧数据：没有 layout 的试卷 = A4 竖版、无密封线（与升级前一致）。 */
export function normalizeLayout(raw: unknown): PaperLayoutSetting {
  const r = raw as Partial<PaperLayoutSetting> | null;
  if (!r || typeof r !== 'object') return { size: DEFAULT_PAPER_SIZE, sealLine: false };
  const size = paperSize(r.size).id;
  return { size, sealLine: typeof r.sealLine === 'boolean' ? r.sealLine : paperSize(size).sealDefault };
}

export const PX_PER_MM = 96 / 25.4;
const px = (mm: number) => Math.round(mm * PX_PER_MM);

/** 装订区宽度（mm）：虚线在其中，学生填写栏竖排在虚线外侧 */
export const SEAL_STRIP_MM = 24;

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SheetGeometry {
  size: PaperSize;
  pageW: number;
  pageH: number;
  /** 每张纸上的栏（px），所有栏等宽等高 */
  columns: Rect[];
  colW: number;
  colH: number;
  /** 页脚基线（px） */
  footerY: number;
  /** 密封线：虚线 x、填写栏文字中心 x、上下端（px） */
  seal: { lineX: number; textX: number; top: number; bottom: number } | null;
  /** 题图最大显示高度（px），随栏宽缩放 */
  figureMaxH: number;
  /** 解析图最大显示高度（px） */
  explanationFigureMaxH: number;
  /** 选择题选项排几列 */
  optionColumns: 1 | 2;
}

export function sheetGeometry(layout: PaperLayoutSetting, kind: 'student' | 'teacher'): SheetGeometry {
  const size = paperSize(layout.size);
  const pageW = px(size.w);
  const pageH = px(size.h);
  const seal = kind === 'student' && layout.sealLine;
  const top = px(size.margin.top);
  const bottom = px(size.margin.bottom);
  const side = px(size.margin.side);
  const left = seal ? px(SEAL_STRIP_MM) + px(6) : side;
  const gutter = px(size.gutter);
  const usable = pageW - left - side;
  const colW = Math.floor((usable - gutter * (size.columns - 1)) / size.columns);
  const colH = pageH - top - bottom;
  const columns: Rect[] = Array.from({ length: size.columns }, (_, i) => ({ x: left + i * (colW + gutter), y: top, w: colW, h: colH }));
  // A4 竖版单栏：题图 300 px、解析图 260 px（与旧版一致）；栏越窄图越矮，保证一栏里放得下题干与图
  const k = Math.min(1, colW / px(176));
  return {
    size,
    pageW,
    pageH,
    columns,
    colW,
    colH,
    footerY: pageH - Math.round(bottom * 0.47),
    seal: seal ? { lineX: px(SEAL_STRIP_MM - 4), textX: px(9), top, bottom: pageH - bottom } : null,
    figureMaxH: Math.round(Math.max(180, 300 * k)),
    explanationFigureMaxH: Math.round(Math.max(160, 260 * k)),
    optionColumns: colW >= 420 ? 2 : 1,
  };
}

/** 把按栏分好的逻辑页编排到纸张上：每张纸放 columns 个逻辑页。 */
export function groupIntoSheets<T>(logicalPages: T[], columns: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < logicalPages.length; i += columns) out.push(logicalPages.slice(i, i + columns));
  return out.length ? out : [[]];
}

/** 页脚文字：单栏「标题 · 第 x 页 / 共 y 页」；双栏每栏「标题 第 x 页（共 y 页）」。 */
export function footerText(title: string, teacher: boolean, page: number, total: number, columns: number): string {
  const t = Array.from(title).slice(0, columns > 1 ? 20 : 30).join('');
  const tag = teacher ? ' · 教师版' : '';
  return columns > 1 ? `${t}${tag}　第 ${page} 页（共 ${total} 页）` : `${t}${tag}　第 ${page} 页 / 共 ${total} 页`;
}

/** 密封区里竖排的学生填写栏（来自试卷的「学生填写栏」设置）。 */
export function sealFields(fieldsText: string, enabled: boolean): string[] {
  if (!enabled) return [];
  return fieldsText
    .split(/[\s,，、;；]+/)
    .map((s) => s.trim().slice(0, 12))
    .filter(Boolean)
    .slice(0, 6);
}

/** jsPDF 参数：真实纸张尺寸（mm）与方向。 */
export function pdfFormat(size: PaperSize): { unit: 'mm'; format: [number, number]; orientation: 'portrait' | 'landscape' } {
  return { unit: 'mm', format: [size.w, size.h], orientation: size.w > size.h ? 'landscape' : 'portrait' };
}
