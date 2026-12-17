// 题目树收起/展开 与 试卷纸张规格的纯逻辑验证（Node；不启动浏览器、不调用模型、不联网）。
// 用法：npm run check:collapse-paper
import assert from 'node:assert/strict';

const src = (p: string) => new URL(`../web/src/${p}`, import.meta.url).href;
let n = 0;
const ok = (name: string) => console.log(`✔ ${++n}. ${name}`);

const tree = await import(src('cards/tree.ts'));
const { normalizeCards } = await import(src('cards/normalize.ts'));

type T = { id: string; parentId?: string; collapsed?: boolean; createdAt?: number };
const T = (id: string, parentId?: string, extra: Partial<T> = {}): T => ({ id, ...(parentId ? { parentId } : {}), createdAt: Number(id.replace(/\D/g, '') || 0), ...extra });

// ====================== 收起 / 展开 ======================
{
  // r ─ a ─ a1 ─ a2
  //   └ b
  const fam = [T('r'), T('a', 'r'), T('b', 'r'), T('a1', 'a'), T('a2', 'a1')];
  const none = tree.collapseInfo(tree.buildIndex(fam));
  assert.equal(none.hidden.size, 0);
  assert.equal(none.hiddenCount.size, 0);

  const ca = tree.setCollapsedIn(fam, new Set(['a']), true);
  const ia = tree.collapseInfo(tree.buildIndex(ca));
  assert.deepEqual([...ia.hidden].sort(), ['a1', 'a2']);
  assert.equal(ia.hiddenCount.get('a'), 2);

  // 嵌套：r 也收起 → 全部子孙隐藏；a 仍记着自己隐藏 2 道（展开 r 后 a 仍是收起的）
  const cra = tree.setCollapsedIn(ca, new Set(['r']), true);
  const ira = tree.collapseInfo(tree.buildIndex(cra));
  assert.deepEqual([...ira.hidden].sort(), ['a', 'a1', 'a2', 'b']);
  assert.equal(ira.hiddenCount.get('r'), 4);
  assert.equal(ira.hiddenCount.get('a'), 2);
  assert.deepEqual(tree.collapsedAncestors(tree.buildIndex(cra), 'a2'), ['a', 'r']);
  const reopened = tree.collapseInfo(tree.buildIndex(tree.setCollapsedIn(cra, new Set(['r']), false)));
  assert.deepEqual([...reopened.hidden].sort(), ['a1', 'a2'], '展开父节点不会顺带展开里面另行收起的分支');

  // 没有子题的节点收起不起作用；false 时字段被删除，未改动元素引用不变
  const leaf = tree.collapseInfo(tree.buildIndex(tree.setCollapsedIn(fam, new Set(['b']), true)));
  assert.equal(leaf.hidden.size, 0);
  assert.equal(leaf.hiddenCount.has('b'), false);
  const back = tree.setCollapsedIn(ca, new Set(['a']), false);
  assert.equal('collapsed' in back.find((c: T) => c.id === 'a'), false);
  assert.equal(back[0], ca[0]);
  ok('收起：隐藏全部子孙并计数；嵌套收起互不覆盖（展开外层，里层仍收起）；叶子收起无效；展开时删除字段、未改动的题卡引用不变');

  // 侧栏与白板同步：侧栏展开集合由 collapsed 推出，可见行不含被收起的子孙
  const idx = tree.buildIndex(ca);
  const rows = tree.visibleRows(idx, tree.expandedFromCollapse(idx)).map((r: { id: string; expanded: boolean }) => [r.id, r.expanded]);
  assert.deepEqual(rows, [['r', true], ['a', false], ['b', true]].map(([id, e]) => [id, id === 'b' ? false : e]));
  assert.deepEqual(tree.nodesWithChildren(idx).sort(), ['a', 'a1', 'r']);
  ok('侧栏与白板同一状态：侧栏的展开集合 = 有子题且未收起的节点，侧栏可见行与白板一致');

  // 10 万层链：迭代、不爆栈
  const N = 100_000;
  const deep = Array.from({ length: N }, (_, i) => T(`n${i}`, i ? `n${i - 1}` : undefined, i === 0 ? { collapsed: true } : {}));
  const di = tree.collapseInfo(tree.buildIndex(deep));
  assert.equal(di.hidden.size, N - 1);
  assert.equal(di.hiddenCount.get('n0'), N - 1);
  ok('10 万层链收起：O(n) 迭代计算隐藏集合与计数，不爆栈');

  // 持久化：只认 true；备份 JSON 往返保留
  const q = { type: '解答', stem: '题', options: [], answer: '略', explanation: '略', sourceRegionIds: [], checks: [], knowledgePoints: [] };
  const card = (id: string, parentId?: string, collapsed?: unknown) => ({ id, x: 0, y: 0, w: 380, question: q, reviewed: false, demo: false, versions: [], createdAt: 1, updatedAt: 1, ...(parentId ? { parentId } : {}), ...(collapsed !== undefined ? { collapsed } : {}) });
  const norm = normalizeCards([card('p', undefined, true), card('c', 'p', 'yes'), card('d', 'p', false)]);
  assert.equal(norm[0].collapsed, true);
  assert.equal('collapsed' in norm[1], false);
  assert.equal('collapsed' in norm[2], false);
  const round = normalizeCards(JSON.parse(JSON.stringify(norm)));
  assert.equal(round[0].collapsed, true);
  // 读取时修复环：被断开的节点照样可以保持收起
  const cyc = normalizeCards([card('x', 'y', true), card('y', 'x')]);
  assert.ok(cyc.every((c: { id: string }) => tree.ancestors(tree.buildIndex(cyc), c.id).length < 2));
  ok('持久化：collapsed 只认 true（旧数据/脏数据视为展开），备份 JSON 往返保留；与环修复兼容');

  // 删除：保留子题 → 收起随被删节点消失，子题重新显示且保持各自的收起；整枝删除不留残余
  const fam2 = tree.setCollapsedIn(tree.setCollapsedIn(fam, new Set(['a']), true), new Set(['a1']), true);
  const kept = tree.removeFromTree(fam2, 'a', 'keep-children').cards;
  const ik = tree.collapseInfo(tree.buildIndex(kept));
  assert.equal(ik.hidden.has('a1'), false, 'a1 改挂到 r 下，重新可见');
  assert.equal(ik.hidden.has('a2'), true, 'a1 自己的收起保留');
  const cas = tree.removeFromTree(fam2, 'a', 'cascade').cards;
  assert.deepEqual(cas.map((c: T) => c.id).sort(), ['b', 'r']);
  assert.equal(tree.collapseInfo(tree.buildIndex(cas)).hidden.size, 0);
  ok('删除收起的节点：保留子题时子题重新显示（各自的收起状态保留）；整枝删除时连同隐藏的子孙一起删除');

  // 操作层（board store）：新子题挂到收起节点下会被展开；定位隐藏题卡会展开祖先；重生成保留收起状态
  const { store } = await import(src('board/store.ts'));
  const collapse = await import(src('cards/collapse.ts'));
  const { setCardQuestion } = await import(src('cards/cardOps.ts'));
  store.replaceCards(normalizeCards([card('p'), card('c', 'p'), card('g', 'c')]));
  collapse.toggleCollapsed('p');
  assert.equal(store.getCard('p').collapsed, true);
  assert.deepEqual([...collapse.hiddenCardIds()].sort(), ['c', 'g']);
  setCardQuestion('p', { ...q, stem: '重生成后的题' }, '重生成', false);
  assert.equal(store.getCard('p').collapsed, true, '重生成换内容，不改变收起状态');
  collapse.toggleCollapsed('c');
  assert.equal(collapse.revealCard('g'), 2, '定位 g：展开 c 与 p');
  assert.equal(collapse.hiddenCardIds().size, 0);
  collapse.collapseAll();
  assert.deepEqual([...collapse.hiddenCardIds()].sort(), ['c', 'g']);
  collapse.expandAll();
  assert.equal(store.board.cards.some((c: { collapsed?: boolean }) => c.collapsed), false);
  const before = store.board.cards;
  collapse.setCollapsed(['g'], false);
  assert.equal(store.board.cards, before, '无变化时不写存储（不触发自动保存）');
  ok('操作：收起/展开写入题卡并触发保存；定位隐藏题卡会展开已收起的祖先；全部收起/展开；重生成保留收起状态；无变化不写存储');
}

// ====================== 纸张规格 ======================
{
  const fmt = await import(src('export/paperFormat.ts'));
  const { layoutPages } = await import(src('export/paperLayout.ts'));
  const { normalizePaper } = await import(src('exam/paperOps.ts'));

  // A4 竖版与旧版常量完全一致（升级后 A4 试卷排版不变）
  const a4 = fmt.sheetGeometry(fmt.defaultLayout(), 'student');
  assert.deepEqual([a4.pageW, a4.pageH, a4.colW, a4.colH, a4.columns[0].x, a4.columns[0].y, a4.footerY], [794, 1123, 666, 1003, 64, 56, 1093]);
  assert.deepEqual([a4.figureMaxH, a4.explanationFigureMaxH, a4.optionColumns, a4.seal], [300, 260, 2, null]);
  ok('A4 竖版：页面 794×1123、内容区 666×1003、边距 64/56、页脚、题图 300/解析图 260 与升级前完全相同');

  const ids = fmt.PAPER_SIZES.map((s: { id: string }) => s.id);
  assert.ok(['a4-portrait', 'a4-landscape-2', 'a3-landscape-2', 'b4-portrait', 'b4-landscape-2', 'k8-landscape-2', 'k16-portrait', 'b5-portrait'].every((id) => ids.includes(id)));
  for (const s of fmt.PAPER_SIZES) {
    for (const kind of ['student', 'teacher'] as const) {
      for (const sealLine of [false, true]) {
        const g = fmt.sheetGeometry({ size: s.id, sealLine }, kind);
        assert.equal(g.columns.length, s.columns, s.id);
        for (const c of g.columns) {
          assert.ok(c.x >= 0 && c.x + c.w <= g.pageW && c.y + c.h <= g.pageH, `${s.id} 栏在纸内`);
          assert.equal(c.w, g.colW);
        }
        if (s.columns === 2) assert.ok(g.columns[1].x - (g.columns[0].x + g.colW) >= 40, `${s.id} 栏间距`);
        assert.ok(g.colW >= 440 && g.colH >= 600, `${s.id} 栏不过窄/过矮：${g.colW}×${g.colH}`);
        assert.ok(g.figureMaxH >= 180 && g.figureMaxH <= 300 && g.figureMaxH < g.colH / 2);
        assert.ok(g.footerY > g.columns[0].y + g.colH && g.footerY < g.pageH);
        // 密封线只在学生版；装订线在栏的左边
        if (kind === 'teacher' || !sealLine) assert.equal(g.seal, null);
        else {
          assert.ok(g.seal.lineX < g.columns[0].x - 10 && g.seal.textX < g.seal.lineX);
          assert.ok(g.columns[0].x > fmt.sheetGeometry({ size: s.id, sealLine: false }, kind).columns[0].x, '带密封线时内容右移');
        }
      }
    }
    // 方向：横版宽 > 高，PDF 用真实毫米尺寸
    const pf = fmt.pdfFormat(s);
    assert.deepEqual(pf.format, [s.w, s.h]);
    assert.equal(pf.orientation, s.w > s.h ? 'landscape' : 'portrait');
  }
  // A3 横版双栏：每栏约等于 A4 竖版内容宽（考试卷对折后就是两页 A4）
  const a3 = fmt.sheetGeometry({ size: 'a3-landscape-2', sealLine: true }, 'student');
  assert.ok(Math.abs(a3.colW - 666) / 666 < 0.12, `A3 栏宽 ${a3.colW}`);
  ok('全部 8 种规格 × 学生/教师 × 有无密封线：栏在纸内且等宽、栏距、题图随栏宽缩放、页脚位置、密封线只在学生版且在栏左侧；PDF 真实毫米尺寸与方向；A3 双栏每栏≈A4 内容宽');

  // 双栏分页：按栏分逻辑页，每张纸两栏
  const g = fmt.sheetGeometry({ size: 'b4-landscape-2', sealLine: false }, 'teacher');
  const blocks = Array.from({ length: 9 }, () => ({ h: g.colH * 0.4 }));
  const logical = layoutPages(blocks, g.colH, () => -1);
  assert.equal(logical.length, 5, '每栏放 2 题');
  const sheets = fmt.groupIntoSheets(logical, 2);
  assert.deepEqual(sheets.map((s: unknown[]) => s.length), [2, 2, 1]);
  assert.equal(fmt.footerText('期中考试', false, 3, 5, 2), '期中考试　第 3 页（共 5 页）');
  assert.equal(fmt.footerText('期中考试', true, 1, 2, 1), '期中考试 · 教师版　第 1 页 / 共 2 页');
  assert.deepEqual(fmt.sealFields('学校 班级，姓名、考号', true), ['学校', '班级', '姓名', '考号']);
  assert.deepEqual(fmt.sealFields('班级 姓名', false), []);
  ok('双栏分页：题目按栏排、放不下整题移到下一栏，每张纸两栏；每栏单独编页码；密封区填写栏来自「学生填写栏」');

  // 随试卷保存：旧试卷 → A4 无密封线；保存的选择原样读回；脏值回落
  const old = normalizePaper({ id: 'p1', title: '旧卷', items: [] });
  assert.deepEqual(old.layout, { size: 'a4-portrait', sealLine: false });
  assert.deepEqual(normalizePaper({ id: 'p2', items: [], layout: { size: 'a3-landscape-2', sealLine: false } }).layout, { size: 'a3-landscape-2', sealLine: false });
  assert.deepEqual(normalizePaper({ id: 'p3', items: [], layout: { size: 'k8-landscape-2' } }).layout, { size: 'k8-landscape-2', sealLine: true });
  assert.deepEqual(normalizePaper({ id: 'p4', items: [], layout: { size: 'letter', sealLine: 'x' } }).layout, { size: 'a4-portrait', sealLine: false });
  assert.deepEqual(normalizePaper(JSON.parse(JSON.stringify(normalizePaper({ id: 'p5', items: [], layout: { size: 'b5-portrait', sealLine: true } })))).layout, { size: 'b5-portrait', sealLine: true });
  ok('纸张选择随试卷保存：旧试卷读作 A4 竖版无密封线（与升级前一致）；未知规格/脏值回落；JSON 往返保留');
}

console.log(`\n全部 ${n} 项通过。`);
