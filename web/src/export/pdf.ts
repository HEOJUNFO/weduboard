// 题目 PDF：学生版（无答案/解析）与教师版（含答案解析、待审核标注）。
// 用 jsPDF 生成标准 A4 PDF；题目内容（含中文与 KaTeX 公式）先由 html2canvas 栅格化再嵌入页面，
// 因为在前端嵌入完整中文字体体积过大。代价：PDF 中文字不可选中复制（见 README）。
import { store } from '../board/store';
import type { QuestionCard } from '../cards/types';
import { questionBlock, offscreen, fontsReady, imagesReady } from './questionHtml';
import { exportFigureIds, figureIssues, type FigureIssue } from '../figures/model';
import { loadFigureUrls } from '../figures/figureAssets';
import { downloadBlob, safeName, stamp } from './download';

const PAGE_W = 794; // A4 @96dpi（CSS px）
const PAGE_H = 1123;
const MARGIN_X = 64;
const MARGIN_Y = 56;

export type PdfKind = 'student' | 'teacher';

/** 读取导出需要的题图（学生版不读解析图），列出缺图的题卡（按 cards 下标）。 */
export async function prepareCardFigures(cards: QuestionCard[], kind: PdfKind): Promise<{ urls: Map<string, string>; issues: FigureIssue[] }> {
  const { urls, failed } = await loadFigureUrls(cards.flatMap((c) => exportFigureIds(c.question, kind)));
  return { urls, issues: figureIssues(cards.map((c) => c.question), new Set(failed)) };
}

export async function exportPdf(kind: PdfKind, cards: QuestionCard[] = store.board.cards, figures?: ReadonlyMap<string, string>) {
  if (!cards.length) throw new Error('白板上还没有题卡');
  const [{ jsPDF }, { default: html2canvas }] = await Promise.all([import('jspdf'), import('html2canvas')]);
  await fontsReady();
  const contentW = PAGE_W - MARGIN_X * 2;
  const contentH = PAGE_H - MARGIN_Y * 2;
  const { root, dispose } = offscreen(contentW);
  try {
    const title = store.board.title || '课堂练习';
    const header = document.createElement('div');
    header.style.cssText = 'font-family:"PingFang SC","Microsoft YaHei",sans-serif;padding-bottom:12px;border-bottom:1px solid #ddd;margin-bottom:8px;';
    const d = new Date();
    header.innerHTML =
      `<div style="font-size:22px;font-weight:600;text-align:center;color:#1d1d1f">${title.replace(/[<>&]/g, '')}</div>` +
      `<div style="font-size:13px;color:#666;text-align:center;margin-top:4px">${kind === 'teacher' ? '教师版（含答案与解析）' : '学生版'} · ${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日</div>` +
      (kind === 'student' ? '<div style="font-size:14px;color:#333;margin-top:14px">班级 ________　　姓名 ________　　学号 ________</div>' : '');
    root.append(header);
    const blocks: HTMLElement[] = [header];
    cards.forEach((c, i) => {
      const b = questionBlock(c.question, { index: i, withAnswer: kind === 'teacher', knowledge: kind === 'teacher', pendingMark: kind === 'teacher' && !c.reviewed, demo: c.demo, tutorial: c.tutorial, figures });
      root.append(b);
      blocks.push(b);
    });
    if (kind === 'teacher' && cards.some((c) => !c.reviewed)) {
      const note = document.createElement('div');
      note.style.cssText = 'font-family:sans-serif;font-size:12px;color:#a35a00;margin-top:8px';
      note.textContent = '注：标有「待审核」的题目尚未经老师核对答案，模型生成内容可能有误。';
      root.append(note);
      blocks.push(note);
    }

    await imagesReady(root);
    const totalH = root.scrollHeight;
    let scale = 2;
    if (totalH * scale > 30000) scale = Math.max(1, 30000 / totalH);
    const big = await html2canvas(root, { scale, backgroundColor: '#ffffff', logging: false, windowWidth: contentW });
    const rootTop = root.getBoundingClientRect().top;
    const bounds = blocks.map((b) => {
      const r = b.getBoundingClientRect();
      return { top: r.top - rootTop, bottom: r.bottom - rootTop };
    });

    // 在题目边界处分页；单题超过一页时硬切
    const pages: [number, number][] = [];
    let start = 0;
    while (start < totalH - 1) {
      const limit = start + contentH;
      let end = limit;
      if (limit < totalH) {
        const fits = bounds.filter((b) => b.bottom <= limit && b.bottom > start + 1);
        if (fits.length) end = Math.max(...fits.map((b) => b.bottom));
      } else end = totalH;
      pages.push([start, end]);
      const next = bounds.find((b) => b.top >= end - 1);
      start = end >= totalH ? totalH : next && next.top < end + 40 ? next.top : end;
    }

    const pdf = new jsPDF({ unit: 'pt', format: 'a4', compress: true });
    const ptW = pdf.internal.pageSize.getWidth();
    const k = ptW / PAGE_W; // css px → pt
    pages.forEach(([s, e], i) => {
      if (i > 0) pdf.addPage();
      const slice = document.createElement('canvas');
      slice.width = big.width;
      slice.height = Math.max(1, Math.round((e - s) * scale));
      slice.getContext('2d')!.drawImage(big, 0, Math.round(s * scale), big.width, slice.height, 0, 0, big.width, slice.height);
      pdf.addImage(slice.toDataURL('image/jpeg', 0.92), 'JPEG', MARGIN_X * k, MARGIN_Y * k, contentW * k, (e - s) * k);
      pdf.setFontSize(9);
      pdf.setTextColor(150);
      pdf.text(`${i + 1} / ${pages.length}`, ptW / 2, (PAGE_H - 28) * k, { align: 'center' });
    });
    pdf.setProperties({ title, creator: 'WeduBoard' });
    downloadBlob(pdf.output('blob'), `${safeName(title)}-${kind === 'teacher' ? '教师版' : '学生版'}-${stamp()}.pdf`);
  } finally {
    dispose();
  }
}
