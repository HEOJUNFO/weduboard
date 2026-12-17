// 知识图谱共享定义与确定性布局引擎（无外部依赖，前后端共用）：
// - 四类教研语义关系：prerequisite（前置基础）、contains（包含细分）、related（关联综合）、contrast（易混辨析）
// - 分专题（cluster）+ 拓扑分层（前置→后续）确定性布局，防环、防重叠，并尊重老师手动拖拽锁定的位置（pinnedPos）
// - 增量落位：新知识点加入图谱时自动落在关联邻居或所属专题附近，不扰动已有节点布局

export const KG_RELATIONS = ['prerequisite', 'contains', 'related', 'contrast'] as const;
export type KgRelation = (typeof KG_RELATIONS)[number];

export type KgNodeStatus = 'pending' | 'linked';
export type KgEdgeOrigin = 'ai' | 'manual';

export const KG_RELATION_META: Record<
  KgRelation,
  { label: string; short: string; desc: string; directed: boolean; color: string; dashed?: boolean }
> = {
  prerequisite: {
    label: '前置基础',
    short: '前置',
    desc: '先掌握起点，再学习终点（知识进阶顺序）',
    directed: true,
    color: '#2563eb',
  },
  contains: {
    label: '包含细分',
    short: '包含',
    desc: '起点涵盖终点（总括概念 → 子知识点）',
    directed: true,
    color: '#059669',
  },
  related: {
    label: '关联综合',
    short: '关联',
    desc: '常在综合题中联用或解题方法互通',
    directed: false,
    color: '#6366f1',
    dashed: true,
  },
  contrast: {
    label: '易混辨析',
    short: '易混',
    desc: '概念相近、学生易混淆，适合对比辨析',
    directed: false,
    color: '#d97706',
    dashed: true,
  },
};

export interface KnowledgeGraphNode {
  id: string;
  point: string;
  subject: string;
  grade: string;
  source: string;
  note: string;
  pinned: boolean;
  usageCount: number;
  cardCount: number;
  bankCount: number;
  boardCount: number;
  cluster: string;
  x: number | null;
  y: number | null;
  pinnedPos: boolean;
  status: KgNodeStatus;
  createdAt: number;
  updatedAt: number;
}

export interface KnowledgeGraphEdge {
  id: string;
  subject: string;
  fromId: string;
  toId: string;
  relation: KgRelation;
  label: string;
  weight: number;
  origin: KgEdgeOrigin;
  createdAt: number;
  updatedAt: number;
}

export interface KnowledgeGraphSnapshot {
  subject: string;
  nodes: KnowledgeGraphNode[];
  edges: KnowledgeGraphEdge[];
  clusters: string[];
  stats: {
    nodeCount: number;
    edgeCount: number;
    pendingCount: number;
    manualEdgeCount: number;
  };
  weaving: boolean;
  subjectCounts: Record<string, number>;
}

export const KG_NODE_W = 164;
export const KG_NODE_H = 54;
const COL_GAP = 236;
const ROW_GAP = 86;
const CLUSTER_PAD_X = 56;
const CLUSTER_PAD_Y = 58;
const CLUSTER_GAP_X = 96;
const CLUSTER_GAP_Y = 84;

export interface LayoutInputNode {
  id: string;
  point: string;
  cluster: string;
  x: number | null;
  y: number | null;
  pinnedPos: boolean;
}

export interface LayoutInputEdge {
  fromId: string;
  toId: string;
  relation: KgRelation;
}

/** 专题内拓扑分层（仅依据 prerequisite / contains 有向边；带环安全兜底）。 */
function computeClusterLayers(
  ids: readonly string[],
  edges: readonly LayoutInputEdge[],
  nameMap: Map<string, string>,
): Map<string, number> {
  const idSet = new Set(ids);
  const adj = new Map<string, string[]>();
  const indeg = new Map<string, number>();
  for (const id of ids) {
    adj.set(id, []);
    indeg.set(id, 0);
  }
  for (const e of edges) {
    if (e.relation !== 'prerequisite' && e.relation !== 'contains') continue;
    if (e.fromId === e.toId || !idSet.has(e.fromId) || !idSet.has(e.toId)) continue;
    adj.get(e.fromId)!.push(e.toId);
    indeg.set(e.toId, (indeg.get(e.toId) ?? 0) + 1);
  }

  const layer = new Map<string, number>();
  const queue = ids
    .filter((id) => (indeg.get(id) ?? 0) === 0)
    .sort((a, b) => (nameMap.get(a) ?? '').localeCompare(nameMap.get(b) ?? '', 'zh'));
  const visited = new Set<string>();

  while (visited.size < ids.length) {
    if (queue.length === 0) {
      // 存在环路：挑剩余节点中入度最小的打破环
      const rest = ids
        .filter((id) => !visited.has(id))
        .sort((a, b) => (indeg.get(a) ?? 0) - (indeg.get(b) ?? 0) || (nameMap.get(a) ?? '').localeCompare(nameMap.get(b) ?? '', 'zh'));
      queue.push(rest[0]);
    }
    const u = queue.shift()!;
    if (visited.has(u)) continue;
    visited.add(u);
    const lu = layer.get(u) ?? 0;
    layer.set(u, lu);
    for (const v of adj.get(u) ?? []) {
      if (!visited.has(v)) {
        layer.set(v, Math.max(layer.get(v) ?? 0, lu + 1));
        const nextIn = (indeg.get(v) ?? 1) - 1;
        indeg.set(v, nextIn);
        if (nextIn <= 0) queue.push(v);
      }
    }
  }

  return layer;
}

/**
 * 计算整张知识图谱的清晰分专题 + 拓扑分层布局。
 * - respectPinned=true 时，保留用户手动拖拽定位的节点坐标；
 * - respectPinned=false 时（如点击「自动整理布局」），全部节点重新排列成整齐的专题网格。
 */
export function computeKnowledgeGraphLayout(
  nodes: readonly LayoutInputNode[],
  edges: readonly LayoutInputEdge[],
  opts: { respectPinned?: boolean } = {},
): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>();
  if (!nodes.length) return out;

  const respectPinned = Boolean(opts.respectPinned);
  const nameMap = new Map(nodes.map((n) => [n.id, n.point]));
  const groups = new Map<string, LayoutInputNode[]>();

  for (const n of nodes) {
    if (respectPinned && n.pinnedPos && n.x !== null && n.y !== null) {
      out.set(n.id, { x: n.x, y: n.y });
      continue;
    }
    const key = n.cluster.trim() || '未归类';
    const arr = groups.get(key) ?? [];
    arr.push(n);
    groups.set(key, arr);
  }

  const clusterNames = [...groups.keys()].sort((a, b) => {
    if (a === '未归类') return 1;
    if (b === '未归类') return -1;
    const diff = (groups.get(b)?.length ?? 0) - (groups.get(a)?.length ?? 0);
    return diff !== 0 ? diff : a.localeCompare(b, 'zh');
  });

  // 逐个专题计算局部坐标盒
  interface ClusterBox {
    name: string;
    width: number;
    height: number;
    localPos: Map<string, { x: number; y: number }>;
  }
  const boxes: ClusterBox[] = [];

  for (const cname of clusterNames) {
    const list = groups.get(cname)!;
    const ids = list.map((n) => n.id);
    const layers = computeClusterLayers(ids, edges, nameMap);

    // 若专题内全部无分层边且节点较多（如未归类或纯并列专题），按最多 3 列整齐换行
    const maxLayer = Math.max(0, ...ids.map((id) => layers.get(id) ?? 0));
    const cols = new Map<number, string[]>();
    if (maxLayer === 0 && ids.length > 4) {
      const sorted = [...ids].sort((a, b) => (nameMap.get(a) ?? '').localeCompare(nameMap.get(b) ?? '', 'zh'));
      const numCols = Math.min(3, Math.ceil(Math.sqrt(sorted.length)));
      sorted.forEach((id, i) => {
        const col = i % numCols;
        const arr = cols.get(col) ?? [];
        arr.push(id);
        cols.set(col, arr);
      });
    } else {
      for (const id of ids) {
        const l = layers.get(id) ?? 0;
        const arr = cols.get(l) ?? [];
        arr.push(id);
        cols.set(l, arr);
      }
      for (const arr of cols.values()) {
        arr.sort((a, b) => (nameMap.get(a) ?? '').localeCompare(nameMap.get(b) ?? '', 'zh'));
      }
    }

    const colKeys = [...cols.keys()].sort((a, b) => a - b);
    const maxRows = Math.max(1, ...colKeys.map((k) => cols.get(k)!.length));
    const innerW = Math.max(1, colKeys.length - 1) * COL_GAP + KG_NODE_W;
    const innerH = Math.max(1, maxRows - 1) * ROW_GAP + KG_NODE_H;
    const localPos = new Map<string, { x: number; y: number }>();

    colKeys.forEach((ck, colIdx) => {
      const colIds = cols.get(ck)!;
      const colH = Math.max(0, colIds.length - 1) * ROW_GAP;
      const startY = CLUSTER_PAD_Y + (innerH - KG_NODE_H - colH) / 2 + KG_NODE_H / 2;
      const cx = CLUSTER_PAD_X + colIdx * COL_GAP + KG_NODE_W / 2;
      colIds.forEach((id, rowIdx) => {
        localPos.set(id, { x: Math.round(cx), y: Math.round(startY + rowIdx * ROW_GAP) });
      });
    });

    boxes.push({
      name: cname,
      width: innerW + CLUSTER_PAD_X * 2,
      height: innerH + CLUSTER_PAD_Y * 2,
      localPos,
    });
  }

  // 把专题盒排成清爽的 2D 网格（每行最多 2 个大专题，宽度超 1350px 换行）
  const MAX_ROW_W = 1320;
  let curX = 60;
  let curY = 60;
  let rowH = 0;

  for (const box of boxes) {
    if (curX > 60 && curX + box.width > MAX_ROW_W) {
      curX = 60;
      curY += rowH + CLUSTER_GAP_Y;
      rowH = 0;
    }
    for (const [id, pt] of box.localPos) {
      out.set(id, { x: Math.round(curX + pt.x), y: Math.round(curY + pt.y) });
    }
    curX += box.width + CLUSTER_GAP_X;
    rowH = Math.max(rowH, box.height);
  }

  // 若 respectPinned=true，为新排的节点避开已锁定节点，避免叠在上面
  if (respectPinned) {
    const fixed: { x: number; y: number }[] = [];
    for (const n of nodes) {
      if (n.pinnedPos && n.x !== null && n.y !== null) fixed.push({ x: n.x, y: n.y });
    }
    if (fixed.length > 0) {
      for (const n of nodes) {
        if (n.pinnedPos && n.x !== null && n.y !== null) continue;
        const pos = out.get(n.id);
        if (!pos) continue;
        const free = findNonOverlappingPos(pos.x, pos.y, fixed);
        out.set(n.id, free);
        fixed.push(free);
      }
    }
  }

  return out;
}

function overlaps(x: number, y: number, others: readonly { x: number; y: number }[]): boolean {
  const minDx = KG_NODE_W + 26;
  const minDy = KG_NODE_H + 22;
  for (const o of others) {
    if (Math.abs(x - o.x) < minDx && Math.abs(y - o.y) < minDy) return true;
  }
  return false;
}

function findNonOverlappingPos(
  targetX: number,
  targetY: number,
  occupied: readonly { x: number; y: number }[],
): { x: number; y: number } {
  const tx = Math.round(targetX);
  const ty = Math.round(targetY);
  if (!overlaps(tx, ty, occupied)) return { x: tx, y: ty };

  for (let ring = 1; ring <= 14; ring++) {
    const candidates: [number, number][] = [
      [tx, ty + ring * ROW_GAP],
      [tx, ty - ring * ROW_GAP],
      [tx + ring * COL_GAP, ty],
      [tx - ring * COL_GAP, ty],
      [tx + ring * COL_GAP, ty + ring * ROW_GAP],
      [tx + ring * COL_GAP, ty - ring * ROW_GAP],
      [tx - ring * COL_GAP, ty + ring * ROW_GAP],
      [tx - ring * COL_GAP, ty - ring * ROW_GAP],
    ];
    for (const [cx, cy] of candidates) {
      if (!overlaps(cx, cy, occupied)) return { x: Math.round(cx), y: Math.round(cy) };
    }
  }
  const maxY = occupied.reduce((m, o) => Math.max(m, o.y), ty);
  return { x: tx, y: Math.round(maxY + ROW_GAP) };
}

/**
 * 增量落位：把一个尚未定位的新知识点放到关联邻居或所属专题附近，不移动任何已有节点。
 */
export function placeIncrementalNode(
  node: LayoutInputNode,
  positionedNodes: readonly { id: string; cluster: string; x: number; y: number }[],
  edges: readonly LayoutInputEdge[],
): { x: number; y: number } {
  if (!positionedNodes.length) return { x: 180, y: 140 };
  const byId = new Map(positionedNodes.map((n) => [n.id, n]));
  const occupied = positionedNodes.map((n) => ({ x: n.x, y: n.y }));

  // 1. 优先参照直接相连的邻居（前置在左、后续在右、关联在旁）
  const anchors: { x: number; y: number }[] = [];
  for (const e of edges) {
    if (e.toId === node.id && byId.has(e.fromId)) {
      const src = byId.get(e.fromId)!;
      const dx = e.relation === 'prerequisite' || e.relation === 'contains' ? COL_GAP : COL_GAP * 0.9;
      anchors.push({ x: src.x + dx, y: src.y });
    } else if (e.fromId === node.id && byId.has(e.toId)) {
      const dst = byId.get(e.toId)!;
      const dx = e.relation === 'prerequisite' || e.relation === 'contains' ? -COL_GAP : COL_GAP * 0.9;
      anchors.push({ x: dst.x + dx, y: dst.y });
    }
  }
  if (anchors.length > 0) {
    const avgX = anchors.reduce((s, a) => s + a.x, 0) / anchors.length;
    const avgY = anchors.reduce((s, a) => s + a.y, 0) / anchors.length;
    return findNonOverlappingPos(avgX, avgY, occupied);
  }

  // 2. 否则落在同专题已有节点下方
  const sameCluster = node.cluster.trim()
    ? positionedNodes.filter((n) => n.cluster.trim() === node.cluster.trim())
    : [];
  if (sameCluster.length > 0) {
    const avgX = sameCluster.reduce((s, n) => s + n.x, 0) / sameCluster.length;
    const maxY = sameCluster.reduce((m, n) => Math.max(m, n.y), -Infinity);
    return findNonOverlappingPos(avgX, maxY + ROW_GAP, occupied);
  }

  // 3. 兜底：落在当前画布下方空位
  const minX = positionedNodes.reduce((m, n) => Math.min(m, n.x), 180);
  const maxY = positionedNodes.reduce((m, n) => Math.max(m, n.y), 140);
  return findNonOverlappingPos(minX, maxY + ROW_GAP * 1.4, occupied);
}
