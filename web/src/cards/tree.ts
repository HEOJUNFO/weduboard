// 题目扩展树的纯逻辑（不依赖 DOM / 存储，可在 Node 下验证）。
// - 关系只存「子 → 父」（card.parentId），孩子由索引反查；兄弟各自独立，互不覆盖
// - 全部遍历都是迭代 + visited 集合，任意深度不爆栈，脏数据里的环也不会死循环
// - 读取时修复：自环、环、指向不存在题卡的 parentId 一律断开为根（记录 detachedFrom），不删除任何题卡

export interface TreeCard {
  id: string;
  parentId?: string;
  detachedFrom?: string;
  createdAt?: number;
  /** 在白板上收起：隐藏它的全部子孙题卡（及连线）。只对有子题的节点生效 */
  collapsed?: boolean;
  /**
   * 综合题的其他来源题（多父）。树形（展开/收起、深度、整理布局）只按主父题 parentId；
   * alsoFrom 用于连线（多条入线汇合）、谱系强调与删除时的改挂。
   */
  alsoFrom?: string[];
}

export interface TreeIndex<C extends TreeCard> {
  byId: Map<string, C>;
  /** parentId → 子题 id（按创建时间） */
  children: Map<string, string[]>;
  roots: string[];
}

export function buildIndex<C extends TreeCard>(cards: readonly C[]): TreeIndex<C> {
  const byId = new Map<string, C>();
  for (const c of cards) if (!byId.has(c.id)) byId.set(c.id, c);
  const children = new Map<string, string[]>();
  const roots: string[] = [];
  for (const c of byId.values()) {
    const p = c.parentId;
    if (p && p !== c.id && byId.has(p)) {
      const arr = children.get(p);
      if (arr) arr.push(c.id);
      else children.set(p, [c.id]);
    } else roots.push(c.id);
  }
  const t = (id: string) => byId.get(id)?.createdAt ?? 0;
  for (const arr of children.values()) arr.sort((a, b) => t(a) - t(b));
  return { byId, children, roots };
}

/** 祖先链（从父到根）。遇到环立即停止。 */
export function ancestors<C extends TreeCard>(idx: TreeIndex<C>, id: string): C[] {
  const out: C[] = [];
  const seen = new Set<string>([id]);
  let cur = idx.byId.get(id)?.parentId;
  while (cur && !seen.has(cur)) {
    const c = idx.byId.get(cur);
    if (!c) break;
    out.push(c);
    seen.add(cur);
    cur = c.parentId;
  }
  return out;
}

export function depthOf<C extends TreeCard>(idx: TreeIndex<C>, id: string): number {
  return ancestors(idx, id).length;
}

export function rootOf<C extends TreeCard>(idx: TreeIndex<C>, id: string): C | undefined {
  const a = ancestors(idx, id);
  return a.length ? a[a.length - 1] : idx.byId.get(id);
}

/** 全部子孙（不含自身），迭代深度优先。 */
export function descendants<C extends TreeCard>(idx: TreeIndex<C>, id: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>([id]);
  const stack = [...(idx.children.get(id) ?? [])].reverse();
  while (stack.length) {
    const cur = stack.pop()!;
    if (seen.has(cur)) continue;
    seen.add(cur);
    out.push(cur);
    const ch = idx.children.get(cur);
    if (ch) for (let i = ch.length - 1; i >= 0; i--) stack.push(ch[i]);
  }
  return out;
}

/** 把 child 挂到 parent 下是否会形成环（含自环）。 */
export function wouldCycle<C extends TreeCard>(idx: TreeIndex<C>, childId: string, parentId: string): boolean {
  return childId === parentId || ancestors(idx, parentId).some((a) => a.id === childId);
}

/**
 * 修复树关系（读取旧数据/备份时）：自环、环、悬空父引用都断开为根，并记录 detachedFrom。
 * 不删除、不重排任何题卡。返回新数组（无改动时元素引用保持不变）。
 */
export function repairTree<C extends TreeCard>(cards: readonly C[]): C[] {
  const ids = new Set(cards.map((c) => c.id));
  // 第一遍：自环与悬空
  let out = cards.map((c) => {
    if (c.parentId === undefined) return c;
    if (typeof c.parentId !== 'string' || c.parentId === c.id || !ids.has(c.parentId)) {
      const { parentId, ...rest } = c;
      return { ...rest, detachedFrom: typeof parentId === 'string' ? parentId : undefined } as C;
    }
    return c;
  });
  // 第二遍：环——沿父链走，若回到起点所在的链则在当前节点断开
  const byId = new Map(out.map((c) => [c.id, c]));
  const state = new Map<string, 1 | 2>(); // 1 = 正在走，2 = 已确认无环
  const cut = new Set<string>();
  for (const c of out) {
    if (state.get(c.id) === 2) continue;
    const path: string[] = [];
    let cur: string | undefined = c.id;
    while (cur && !state.has(cur)) {
      state.set(cur, 1);
      path.push(cur);
      const nx: string | undefined = byId.get(cur)?.parentId;
      if (nx && state.get(nx) === 1) {
        cut.add(cur); // cur → nx 这条边闭合了环
        break;
      }
      cur = nx;
    }
    for (const p of path) state.set(p, 2);
  }
  if (cut.size)
    out = out.map((c) => {
      if (!cut.has(c.id)) return c;
      const { parentId, ...rest } = c;
      return { ...rest, detachedFrom: parentId } as C;
    });
  // 第三遍：多父（综合题）——只保留存在的、不是自己/主父题、不会成环（不是自己的子孙）的，去重，最多 6 个
  if (out.some((c) => c.alsoFrom !== undefined)) {
    const idx = buildIndex(out);
    out = out.map((c) => {
      if (c.alsoFrom === undefined) return c;
      const desc = new Set(descendants(idx, c.id));
      const list = Array.isArray(c.alsoFrom) ? c.alsoFrom : [];
      const keep = [...new Set(list.filter((p) => typeof p === 'string' && p !== c.id && p !== c.parentId && idx.byId.has(p) && !desc.has(p)))].slice(0, 6);
      if (keep.length === list.length && keep.every((v, i) => v === list[i])) return c;
      const { alsoFrom: _a, ...rest } = c;
      void _a;
      return (keep.length ? { ...rest, alsoFrom: keep } : rest) as C;
    });
  }
  return out;
}

/** 一张题卡的全部父题：主父题在前，综合题的其他来源在后（只含存在的）。 */
export function parentsOf<C extends TreeCard>(idx: TreeIndex<C>, id: string): string[] {
  const c = idx.byId.get(id);
  if (!c) return [];
  const out: string[] = [];
  if (c.parentId && idx.byId.has(c.parentId)) out.push(c.parentId);
  for (const p of c.alsoFrom ?? []) if (p !== id && idx.byId.has(p) && !out.includes(p)) out.push(p);
  return out;
}

/** 以某题为「其他来源」的综合题（反查 alsoFrom）。 */
export function alsoChildren<C extends TreeCard>(cards: readonly C[]): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const c of cards) for (const p of c.alsoFrom ?? []) m.set(p, [...(m.get(p) ?? []), c.id]);
  return m;
}

/** 多父谱系：自身 + 沿全部父题向上的祖先 + 沿主子题与综合题向下的子孙（防环）。 */
export function lineageMulti<C extends TreeCard>(idx: TreeIndex<C>, id: string, also: ReadonlyMap<string, readonly string[]> = new Map()): Set<string> {
  const out = new Set<string>([id]);
  const up = [...parentsOf(idx, id)];
  while (up.length) {
    const p = up.pop()!;
    if (out.has(p)) continue;
    out.add(p);
    up.push(...parentsOf(idx, p));
  }
  const down = [...(idx.children.get(id) ?? []), ...(also.get(id) ?? [])];
  while (down.length) {
    const c = down.pop()!;
    if (out.has(c)) continue;
    out.add(c);
    down.push(...(idx.children.get(c) ?? []), ...(also.get(c) ?? []));
  }
  return out;
}

export type DeleteMode = 'keep-children' | 'cascade';

/**
 * 删除一张题卡。
 * - keep-children：子题改挂到被删题的父题（没有则成为根），记录 detachedFrom；子孙树形保持
 * - cascade：连同全部子孙一起删除
 */
export function removeFromTree<C extends TreeCard>(cards: readonly C[], id: string, mode: DeleteMode): { cards: C[]; removed: string[] } {
  const idx = buildIndex(cards);
  const target = idx.byId.get(id);
  if (!target) return { cards: [...cards], removed: [] };
  // 别的题把被删的题当作「其他来源」：去掉这一项
  const dropAlso = (c: C, gone: ReadonlySet<string>): C => {
    if (!c.alsoFrom?.some((p) => gone.has(p))) return c;
    const keep = c.alsoFrom.filter((p) => !gone.has(p));
    const { alsoFrom: _a, ...rest } = c;
    void _a;
    return (keep.length ? { ...rest, alsoFrom: keep } : rest) as C;
  };
  // 主父题被删、但还有别的来源题：把第一个其他来源升为主父题（它仍然有真实的父题）
  const promote = (c: C, gone: ReadonlySet<string>): C | null => {
    const others = (c.alsoFrom ?? []).filter((p) => !gone.has(p) && idx.byId.has(p));
    if (!others.length) return null;
    const { alsoFrom: _a, ...rest } = c;
    void _a;
    const [first, ...more] = others;
    return { ...rest, parentId: first, detachedFrom: c.parentId, ...(more.length ? { alsoFrom: more } : {}) } as C;
  };
  if (mode === 'cascade') {
    const gone = new Set([id, ...descendants(idx, id)]);
    // 综合题若还有不在删除范围内的来源：保留它（及它的子孙），改挂到那个来源
    let changed = true;
    while (changed) {
      changed = false;
      for (const g of [...gone]) {
        if (g === id) continue;
        const c = idx.byId.get(g)!;
        if (gone.has(c.parentId ?? '') && (c.alsoFrom ?? []).some((p) => !gone.has(p) && idx.byId.has(p))) {
          for (const x of [g, ...descendants(idx, g)]) gone.delete(x);
          changed = true;
        }
      }
    }
    const out = cards.filter((c) => !gone.has(c.id)).map((c) => {
      if (c.parentId && gone.has(c.parentId)) return promote(c, gone) ?? dropAlso(c, gone);
      return dropAlso(c, gone);
    });
    return { cards: out, removed: [...gone] };
  }
  const gone = new Set([id]);
  const newParent = target.parentId && idx.byId.has(target.parentId) && target.parentId !== id ? target.parentId : undefined;
  const out = cards
    .filter((c) => c.id !== id)
    .map((c) => {
      if (c.parentId !== id) return dropAlso(c, gone);
      const p = promote(c, gone);
      if (p) return p;
      const { parentId: _p, ...rest } = c;
      void _p;
      return dropAlso((newParent ? { ...rest, parentId: newParent, detachedFrom: id } : { ...rest, detachedFrom: id }) as C, gone);
    });
  return { cards: out, removed: [id] };
}

export interface TreeRow {
  id: string;
  depth: number;
  childCount: number;
  expanded: boolean;
}

/**
 * 懒展开的可见行：只遍历已展开节点的孩子（迭代），长树也只渲染看得见的部分。
 * rootIds 缺省为全部根。
 */
export function visibleRows<C extends TreeCard>(idx: TreeIndex<C>, expanded: ReadonlySet<string>, rootIds: readonly string[] = idx.roots, limit = 2000): TreeRow[] {
  const rows: TreeRow[] = [];
  const seen = new Set<string>();
  const stack: { id: string; depth: number }[] = [];
  for (let i = rootIds.length - 1; i >= 0; i--) stack.push({ id: rootIds[i], depth: 0 });
  while (stack.length && rows.length < limit) {
    const { id, depth } = stack.pop()!;
    if (seen.has(id) || !idx.byId.has(id)) continue;
    seen.add(id);
    const ch = idx.children.get(id) ?? [];
    const open = expanded.has(id);
    rows.push({ id, depth, childCount: ch.length, expanded: open });
    if (open) for (let i = ch.length - 1; i >= 0; i--) stack.push({ id: ch[i], depth: depth + 1 });
  }
  return rows;
}

/** 让某节点可见所需展开的祖先 id。 */
export function pathToReveal<C extends TreeCard>(idx: TreeIndex<C>, id: string): string[] {
  return ancestors(idx, id).map((a) => a.id);
}

/** 一次性算出全部节点深度（从根向下迭代），供题卡层渲染时 O(n) 取用。 */
export function depthMap<C extends TreeCard>(idx: TreeIndex<C>): Map<string, number> {
  const out = new Map<string, number>();
  const stack: [string, number][] = idx.roots.map((id) => [id, 0]);
  while (stack.length) {
    const [id, d] = stack.pop()!;
    if (out.has(id)) continue;
    out.set(id, d);
    for (const ch of idx.children.get(id) ?? []) stack.push([ch, d + 1]);
  }
  return out;
}

// ---------------- 收起 / 展开（白板与题目树侧栏共用同一状态：card.collapsed） ----------------

export interface CollapseInfo {
  /** 因某个祖先被收起而在白板上隐藏的题卡 */
  hidden: Set<string>;
  /** 收起的节点 → 被它隐藏的子孙数（含更深层已收起分支里的） */
  hiddenCount: Map<string, number>;
}

/** 一次 O(n) 迭代算出隐藏集合与每个收起节点隐藏的子孙数。 */
export function collapseInfo<C extends TreeCard>(idx: TreeIndex<C>): CollapseInfo {
  const hidden = new Set<string>();
  const hiddenCount = new Map<string, number>();
  // 前序遍历（带「祖先已收起」标记），再逆序累加子树大小
  const order: string[] = [];
  const seen = new Set<string>();
  const stack: [string, boolean][] = [];
  for (let i = idx.roots.length - 1; i >= 0; i--) stack.push([idx.roots[i], false]);
  while (stack.length) {
    const [id, under] = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    order.push(id);
    if (under) hidden.add(id);
    const c = idx.byId.get(id);
    const ch = idx.children.get(id) ?? [];
    const nextUnder = under || !!(c?.collapsed && ch.length);
    for (let i = ch.length - 1; i >= 0; i--) stack.push([ch[i], nextUnder]);
  }
  const size = new Map<string, number>();
  for (let i = order.length - 1; i >= 0; i--) {
    const id = order[i];
    let n = 1;
    for (const ch of idx.children.get(id) ?? []) n += size.get(ch) ?? 0;
    size.set(id, n);
    const c = idx.byId.get(id);
    if (c?.collapsed && n > 1) hiddenCount.set(id, n - 1);
  }
  return { hidden, hiddenCount };
}

/** 让某题卡在白板上可见需要展开的祖先（已收起的那些）。 */
export function collapsedAncestors<C extends TreeCard>(idx: TreeIndex<C>, id: string): string[] {
  return ancestors(idx, id)
    .filter((a) => a.collapsed)
    .map((a) => a.id);
}

/** 批量设置收起状态（返回新数组；未改动的元素引用不变）。false 时删除字段，保持旧数据形状。 */
export function setCollapsedIn<C extends TreeCard>(cards: readonly C[], ids: ReadonlySet<string>, value: boolean): C[] {
  return cards.map((c) => {
    if (!ids.has(c.id) || !!c.collapsed === value) return c;
    if (value) return { ...c, collapsed: true };
    const { collapsed: _c, ...rest } = c;
    void _c;
    return rest as C;
  });
}

/** 有子题的节点 id（「全部收起」的对象）。 */
export function nodesWithChildren<C extends TreeCard>(idx: TreeIndex<C>): string[] {
  return [...idx.children.keys()];
}

/** 题目树侧栏的展开集合：有子题且未收起的节点（与白板一致）。 */
export function expandedFromCollapse<C extends TreeCard>(idx: TreeIndex<C>): Set<string> {
  const out = new Set<string>();
  for (const id of idx.children.keys()) if (!idx.byId.get(id)?.collapsed) out.add(id);
  return out;
}
