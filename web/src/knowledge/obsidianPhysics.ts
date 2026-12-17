// Obsidian 风格力导向知识图谱物理引擎与高 DPI Canvas 2D 渲染器：
// - 每一帧通过 ctx.clearRect 完整重绘，彻底根除 macOS WKWebView / Safari 下 SVG filter 缩放残影；
// - 实时力导向模拟（向心力 + 斥力防重叠 + 弹簧连线 + 同专题引力 + 轻度前置流向），拖拽任意节点可弹性带动关联邻域；
// - 节点半径随连接度与关联题数自然缩放，悬停/选中时 1-hop 星链高亮与关系标签浮现，远缩时非枢纽文字平滑淡出；
// - 支持「深邃星图（Obsidian 暗色）」与「明亮教研（浅色）」双主题。
import {
  KG_RELATION_META,
  type KgRelation,
  type KnowledgeGraphEdge,
  type KnowledgeGraphNode,
} from './api';

export type KgTheme = 'dark' | 'light';

export interface ForceSettings {
  /** 向心力（0.05 ~ 1.0），越大星图越聚拢 */
  centerForce: number;
  /** 节点斥力（0.2 ~ 2.0），越大节点间距越开阔 */
  repelForce: number;
  /** 弹簧连线拉力（0.1 ~ 1.5） */
  linkForce: number;
  /** 理想连线长度（70 ~ 240 px） */
  linkDistance: number;
  /** 专题聚类引力（0 ~ 1.0） */
  clusterForce: number;
}

export interface DisplaySettings {
  theme: KgTheme;
  showArrows: boolean;
  showAllEdgeLabels: boolean;
  showClusterGlow: boolean;
  nodeScale: number;
  /** 低于此缩放比时，普通小节点文字逐渐淡出（枢纽节点仍保持可见） */
  labelFadeThreshold: number;
}

export const DEFAULT_FORCE_SETTINGS: ForceSettings = {
  centerForce: 0.32,
  repelForce: 1.0,
  linkForce: 0.58,
  linkDistance: 138,
  clusterForce: 0.42,
};

export const DEFAULT_DISPLAY_SETTINGS: DisplaySettings = {
  theme: 'light',
  showArrows: true,
  showAllEdgeLabels: false,
  showClusterGlow: true,
  nodeScale: 1.0,
  labelFadeThreshold: 0.56,
};

export interface SimNode {
  id: string;
  point: string;
  cluster: string;
  grade: string;
  status: 'pending' | 'linked';
  pinnedPos: boolean;
  cardCount: number;
  bankCount: number;
  degree: number;
  radius: number;
  colorIdx: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** 拖拽时临时钉住坐标 */
  fx: number | null;
  fy: number | null;
}

export interface SimView {
  x: number;
  y: number;
  zoom: number;
}

export const DARK_CLUSTER_COLORS = [
  '#60a5fa', // 天蓝
  '#34d399', // 翡翠
  '#a78bfa', // 紫罗兰
  '#fbbf24', // 琥珀
  '#fb7185', // 珊瑚粉
  '#2dd4bf', // 青碧
  '#38bdf8', // 湖蓝
  '#f472b6', // 霓虹粉
] as const;

export const LIGHT_CLUSTER_COLORS = [
  '#2563eb',
  '#059669',
  '#6366f1',
  '#d97706',
  '#e11d48',
  '#0d9488',
  '#0284c7',
  '#9333ea',
] as const;

const DARK_EDGE_COLORS: Record<KgRelation, string> = {
  prerequisite: '#60a5fa',
  contains: '#34d399',
  related: '#a78bfa',
  contrast: '#fbbf24',
};

const LIGHT_EDGE_COLORS: Record<KgRelation, string> = {
  prerequisite: '#2563eb',
  contains: '#059669',
  related: '#6366f1',
  contrast: '#d97706',
};

export function clusterHashIndex(name: string): number {
  const s = name.trim();
  if (!s) return -1;
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h) % DARK_CLUSTER_COLORS.length;
}

export function clusterColor(name: string, theme: KgTheme): string {
  const idx = clusterHashIndex(name);
  if (idx < 0) return theme === 'dark' ? '#94a3b8' : '#64748b';
  return theme === 'dark' ? DARK_CLUSTER_COLORS[idx] : LIGHT_CLUSTER_COLORS[idx];
}

export function edgeColor(rel: KgRelation, theme: KgTheme): string {
  return theme === 'dark' ? DARK_EDGE_COLORS[rel] : LIGHT_EDGE_COLORS[rel];
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function hexToRgba(hex: string, alpha: number): string {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/** 根据度数和题数计算节点视觉基础半径（枢纽概念更醒目）。 */
export function computeNodeRadius(degree: number, refs: number): number {
  return clamp(7 + Math.sqrt(Math.max(0, degree)) * 3.1 + Math.min(3.5, refs * 0.65), 7, 19);
}

/**
 * 将后端图谱快照同步进物理模拟节点数组：
 * - 尽量保留已有节点的实时位置与速度（不跳变）；
 * - 首次打开若全部节点都在原点或未锁定，按黄金角螺旋在中心散开以便力导向丝滑展开；
 * - 对教师手动锁定的节点严格沿用其持久化坐标。
 */
export function syncSimNodes(
  prevNodes: readonly SimNode[],
  apiNodes: readonly KnowledgeGraphNode[],
  edges: readonly KnowledgeGraphEdge[],
  opts: { preserveExistingPos?: boolean; forceOrganicInit?: boolean } = {},
): SimNode[] {
  const preserveExisting = opts.preserveExistingPos !== false;
  const prevMap = new Map(prevNodes.map((n) => [n.id, n]));
  const degreeMap = new Map<string, number>();
  for (const e of edges) {
    degreeMap.set(e.fromId, (degreeMap.get(e.fromId) ?? 0) + 1);
    degreeMap.set(e.toId, (degreeMap.get(e.toId) ?? 0) + 1);
  }

  // 计算已有坐标均值，让整张图居中在 (0, 0) 附近
  const positioned = apiNodes.filter((n) => n.x !== null && n.y !== null);
  const meanX = positioned.length ? positioned.reduce((s, n) => s + (n.x as number), 0) / positioned.length : 0;
  const meanY = positioned.length ? positioned.reduce((s, n) => s + (n.y as number), 0) / positioned.length : 0;
  const golden = Math.PI * (3 - Math.sqrt(5));

  return apiNodes.map((n, idx) => {
    const prev = preserveExisting ? prevMap.get(n.id) : undefined;
    const deg = degreeMap.get(n.id) ?? 0;
    const radius = computeNodeRadius(deg, n.cardCount + n.bankCount);
    const colorIdx = clusterHashIndex(n.cluster);

    let x: number;
    let y: number;
    let vx = 0;
    let vy = 0;

    if (prev) {
      x = n.pinnedPos && n.x !== null && prev.fx === null ? n.x : prev.x;
      y = n.pinnedPos && n.y !== null && prev.fy === null ? n.y : prev.y;
      vx = prev.vx;
      vy = prev.vy;
    } else if (n.pinnedPos && n.x !== null && n.y !== null) {
      x = n.x;
      y = n.y;
    } else if (!opts.forceOrganicInit && n.x !== null && n.y !== null && positioned.length > 1) {
      // 从数据库已有位置出发并轻微居中，让过渡自然不炸屏
      x = n.x - meanX;
      y = n.y - meanY;
    } else {
      // 新入网节点或重置散开：按黄金角螺旋排在画布中心附近
      const r = 42 + Math.sqrt(idx + 1) * 34;
      const a = idx * golden;
      x = Math.cos(a) * r;
      y = Math.sin(a) * r;
    }

    return {
      id: n.id,
      point: n.point,
      cluster: n.cluster,
      grade: n.grade,
      status: n.status,
      pinnedPos: n.pinnedPos,
      cardCount: n.cardCount,
      bankCount: n.bankCount,
      degree: deg,
      radius,
      colorIdx,
      x,
      y,
      vx,
      vy,
      fx: prev?.fx ?? null,
      fy: prev?.fy ?? null,
    };
  });
}

/**
 * 执行一帧力导向物理模拟步进。返回衰减后的新 alpha。
 */
export function stepForceSimulation(
  nodes: SimNode[],
  edges: readonly KnowledgeGraphEdge[],
  settings: ForceSettings,
  alpha: number,
): number {
  const n = nodes.length;
  if (n === 0 || alpha <= 0.001) return 0;

  const byId = new Map<string, SimNode>();
  for (let i = 0; i < n; i++) byId.set(nodes[i].id, nodes[i]);

  const dt = clamp(alpha, 0.02, 1);

  // 1. 节点间斥力 + 碰撞防重叠
  const chargeStrength = 4200 * settings.repelForce;
  for (let i = 0; i < n; i++) {
    const a = nodes[i];
    for (let j = i + 1; j < n; j++) {
      const b = nodes[j];
      let dx = b.x - a.x;
      let dy = b.y - a.y;
      let distSq = dx * dx + dy * dy;
      if (distSq < 1) {
        dx = ((i % 7) - 3) * 0.7 + 0.35;
        dy = ((j % 5) - 2) * 0.7 + 0.25;
        distSq = dx * dx + dy * dy;
      }
      const dist = Math.sqrt(distSq);
      // 远距离截断以稳定性能并防止弱连接集群飞太远
      if (dist < 620) {
        const rep = (chargeStrength / (distSq + 180)) * dt;
        const ux = dx / dist;
        const uy = dy / dist;
        if (!isFixed(a)) {
          a.vx -= ux * rep;
          a.vy -= uy * rep;
        }
        if (!isFixed(b)) {
          b.vx += ux * rep;
          b.vy += uy * rep;
        }
      }
      // 硬碰撞缓冲（包含文字标签的空间）
      const minDist = a.radius + b.radius + 46;
      if (dist < minDist) {
        const push = ((minDist - dist) / dist) * 0.42;
        const px = dx * push;
        const py = dy * push;
        if (!isFixed(a)) {
          a.vx -= px;
          a.vy -= py;
        }
        if (!isFixed(b)) {
          b.vx += px;
          b.vy += py;
        }
      }
    }
  }

  // 2. 弹簧连线力 + 轻微前置方向流
  for (const e of edges) {
    const src = byId.get(e.fromId);
    const dst = byId.get(e.toId);
    if (!src || !dst || src === dst) continue;
    const dx = dst.x - src.x;
    const dy = dst.y - src.y;
    const dist = Math.hypot(dx, dy) || 0.01;
    const sameCluster = src.cluster.trim() && src.cluster.trim() === dst.cluster.trim();
    const ideal =
      settings.linkDistance *
      (e.relation === 'contains' ? 0.85 : sameCluster ? 0.96 : 1.24);
    const stretch = dist - ideal;
    const k = 0.048 * settings.linkForce * Math.min(1.5, Math.max(0.5, e.weight || 1)) * dt;
    const fx = (dx / dist) * stretch * k;
    const fy = (dy / dist) * stretch * k;
    if (!isFixed(src)) {
      src.vx += fx;
      src.vy += fy;
    }
    if (!isFixed(dst)) {
      dst.vx -= fx;
      dst.vy -= fy;
    }

    // 极轻度的前置左→右方向提示，使知识脉络舒展但不死板
    if (e.relation === 'prerequisite' && dx < ideal * 0.35) {
      const bias = 0.45 * dt;
      if (!isFixed(src)) src.vx -= bias;
      if (!isFixed(dst)) dst.vx += bias;
    }
  }

  // 3. 专题聚类引力（同专题节点自然聚成星团）
  if (settings.clusterForce > 0.01) {
    const centroids = new Map<string, { sx: number; sy: number; c: number }>();
    for (const node of nodes) {
      const key = node.cluster.trim();
      if (!key) continue;
      const cur = centroids.get(key) ?? { sx: 0, sy: 0, c: 0 };
      cur.sx += node.x;
      cur.sy += node.y;
      cur.c++;
      centroids.set(key, cur);
    }
    const cf = 0.018 * settings.clusterForce * dt;
    for (const node of nodes) {
      if (isFixed(node)) continue;
      const key = node.cluster.trim();
      if (!key) continue;
      const cent = centroids.get(key);
      if (!cent || cent.c < 2) continue;
      const cx = cent.sx / cent.c;
      const cy = cent.sy / cent.c;
      node.vx += (cx - node.x) * cf;
      node.vy += (cy - node.y) * cf;
    }
  }

  // 4. 向心力（整体保持在画布中央）
  const grav = 0.016 * settings.centerForce * dt;
  for (const node of nodes) {
    if (isFixed(node)) continue;
    node.vx += -node.x * grav;
    node.vy += -node.y * grav;
  }

  // 5. 速度阻尼积分
  const damping = 0.82;
  const maxSpeed = 34;
  for (const node of nodes) {
    if (node.fx !== null && node.fy !== null) {
      node.x = node.fx;
      node.y = node.fy;
      node.vx = 0;
      node.vy = 0;
      continue;
    }
    if (node.pinnedPos) {
      node.vx = 0;
      node.vy = 0;
      continue;
    }
    node.vx *= damping;
    node.vy *= damping;
    const sp = Math.hypot(node.vx, node.vy);
    if (sp > maxSpeed) {
      node.vx = (node.vx / sp) * maxSpeed;
      node.vy = (node.vy / sp) * maxSpeed;
    }
    node.x += node.vx;
    node.y += node.vy;
  }

  return alpha * 0.985;
}

function isFixed(node: SimNode): boolean {
  return node.pinnedPos || (node.fx !== null && node.fy !== null);
}

/** 计算二次贝塞尔曲线控制点（同向双边不重合，平滑弧度）。 */
export function edgeControlPoint(
  src: { x: number; y: number },
  dst: { x: number; y: number },
): { cpx: number; cpy: number; midX: number; midY: number } {
  const dx = dst.x - src.x;
  const dy = dst.y - src.y;
  const dist = Math.hypot(dx, dy) || 1;
  const nx = -dy / dist;
  const ny = dx / dist;
  const bend = Math.min(18, dist * 0.09);
  const cpx = (src.x + dst.x) / 2 + nx * bend;
  const cpy = (src.y + dst.y) / 2 + ny * bend;
  return {
    cpx,
    cpy,
    midX: 0.25 * src.x + 0.5 * cpx + 0.25 * dst.x,
    midY: 0.25 * src.y + 0.5 * cpy + 0.25 * dst.y,
  };
}

/** 命中检测：优先返回被点击/悬停的最上层节点。 */
export function hitTestNode(
  nodes: readonly SimNode[],
  wx: number,
  wy: number,
  zoom: number,
  nodeScale: number,
): SimNode | null {
  const extraPad = 6 / Math.max(0.4, zoom);
  for (let i = nodes.length - 1; i >= 0; i--) {
    const n = nodes[i];
    const hitR = n.radius * nodeScale + extraPad;
    const dx = wx - n.x;
    const dy = wy - n.y;
    if (dx * dx + dy * dy <= hitR * hitR) return n;
  }
  return null;
}

/** 命中检测：点到二次贝塞尔曲线的近似最短距离。 */
export function hitTestEdge(
  nodes: readonly SimNode[],
  edges: readonly KnowledgeGraphEdge[],
  wx: number,
  wy: number,
  zoom: number,
): KnowledgeGraphEdge | null {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const threshold = 9 / Math.max(0.35, zoom);
  const thrSq = threshold * threshold;
  let best: KnowledgeGraphEdge | null = null;
  let bestDistSq = thrSq;

  for (const e of edges) {
    const src = byId.get(e.fromId);
    const dst = byId.get(e.toId);
    if (!src || !dst) continue;
    const { cpx, cpy } = edgeControlPoint(src, dst);
    // 沿曲线采样 10 段，足够精确且极快
    let prevX = src.x;
    let prevY = src.y;
    for (let s = 1; s <= 10; s++) {
      const t = s / 10;
      const mt = 1 - t;
      const px = mt * mt * src.x + 2 * mt * t * cpx + t * t * dst.x;
      const py = mt * mt * src.y + 2 * mt * t * cpy + t * t * dst.y;
      const dSq = distToSegmentSq(wx, wy, prevX, prevY, px, py);
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = e;
      }
      prevX = px;
      prevY = py;
    }
  }
  return best;
}

function distToSegmentSq(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const vx = x2 - x1;
  const vy = y2 - y1;
  const lenSq = vx * vx + vy * vy;
  if (lenSq < 0.0001) return (px - x1) ** 2 + (py - y1) ** 2;
  const t = clamp(((px - x1) * vx + (py - y1) * vy) / lenSq, 0, 1);
  const projX = x1 + t * vx;
  const projY = y1 + t * vy;
  return (px - projX) ** 2 + (py - projY) ** 2;
}

export interface RenderState {
  width: number;
  height: number;
  dpr: number;
  view: SimView;
  nodes: readonly SimNode[];
  edges: readonly KnowledgeGraphEdge[];
  display: DisplaySettings;
  selectedNodeId: string | null;
  selectedEdgeId: string | null;
  hoveredNodeId: string | null;
  hoveredEdgeId: string | null;
  focusCluster: string | null;
  searchQuery: string;
  linkMode: boolean;
  linkRelation: KgRelation;
  linkSourceId: string | null;
  cursorWorld: { x: number; y: number } | null;
  nowMs: number;
}

/**
 * 渲染一整帧 Obsidian 风格知识星图到高 DPI Canvas 2D。
 * 每帧完整清空画布，绝不产生任何缩放残影。
 */
export function renderObsidianGraph(ctx: CanvasRenderingContext2D, st: RenderState) {
  const { width, height, dpr, view, nodes, edges, display } = st;
  const isDark = display.theme === 'dark';

  ctx.save();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  ctx.clearRect(0, 0, width, height);
  if (isDark) {
    // 固定种子星尘，随平移产生轻微视差，静止时无需动画。
    let seed = 71;
    const random = () => (seed = Math.imul(seed, 16807) >>> 0) / 4294967296;
    ctx.save();
    ctx.fillStyle = '#c1ddff';
    for (let i = 0; i < width * height / 1750; i++) {
      const depth = random();
      const x = ((random() * width + view.x * depth * 0.08) % width + width) % width;
      const y = ((random() * height + view.y * depth * 0.08) % height + height) % height;
      ctx.globalAlpha = 0.14 + depth ** 4 * 0.58;
      ctx.beginPath();
      ctx.arc(x, y, 0.45 + depth ** 4 * 0.65, 0, Math.PI * 2);
      ctx.fill();
      if (depth > 0.975) {
        ctx.globalAlpha = 0.25;
        ctx.fillRect(x - 3, y - 0.4, 6, 0.8);
        ctx.fillRect(x - 0.4, y - 3, 0.8, 6);
      }
    }
    ctx.restore();
  } else {
    const step = 32 * view.zoom;
    ctx.fillStyle = 'rgba(100, 116, 139, 0.16)';
    if (step >= 12) {
      for (let x = view.x % step; x < width; x += step) {
        for (let y = view.y % step; y < height; y += step) {
          ctx.fillRect(x - 0.75, y - 0.75, 1.5, 1.5);
        }
      }
    }
  }

  // 进入世界坐标系
  ctx.translate(view.x, view.y);
  ctx.scale(view.zoom, view.zoom);

  const byId = new Map(nodes.map((n) => [n.id, n]));

  // 计算聚焦高亮集（搜索 / 专题聚焦 / 选中，悬停只增强局部亮度）
  const q = st.searchQuery.trim().toLowerCase();
  let focusActive = false;
  const hiNodes = new Set<string>();
  const hiEdges = new Set<string>();

  if (q) {
    focusActive = true;
    for (const n of nodes) {
      if (
        n.point.toLowerCase().includes(q) ||
        n.cluster.toLowerCase().includes(q) ||
        n.grade.toLowerCase().includes(q)
      ) {
        hiNodes.add(n.id);
      }
    }
    for (const e of edges) {
      if (hiNodes.has(e.fromId) && hiNodes.has(e.toId)) hiEdges.add(e.id);
    }
  } else if (st.focusCluster) {
    focusActive = true;
    for (const n of nodes) {
      if (n.cluster.trim() === st.focusCluster) hiNodes.add(n.id);
    }
    for (const e of edges) {
      if (hiNodes.has(e.fromId) && hiNodes.has(e.toId)) hiEdges.add(e.id);
    }
  } else {
    const anchorId = st.selectedNodeId;
    if (anchorId) {
      focusActive = true;
      hiNodes.add(anchorId);
      for (const e of edges) {
        if (e.fromId === anchorId || e.toId === anchorId) {
          hiEdges.add(e.id);
          hiNodes.add(e.fromId);
          hiNodes.add(e.toId);
        }
      }
    } else if (st.selectedEdgeId) {
      const eid = st.selectedEdgeId;
      const targetEdge = edges.find((e) => e.id === eid);
      if (targetEdge) {
        focusActive = true;
        hiEdges.add(targetEdge.id);
        hiNodes.add(targetEdge.fromId);
        hiNodes.add(targetEdge.toId);
      }
    }
  }

  // 世界坐标下预留节点与标签区域，避免长标题互相遮挡。
  const occupied = nodes.map(n => {
    const radius = n.radius * display.nodeScale + 4;
    return { x: n.x, y: n.y, halfW: radius, halfH: radius };
  });
  const overlaps = (x: number, y: number, halfW: number, halfH: number) =>
    occupied.some(box => Math.abs(box.x - x) < box.halfW + halfW && Math.abs(box.y - y) < box.halfH + halfH);

  // 3. 专题星云光晕（柔和径向辉光 + 淡淡的专题名称，取代硬邦邦的虚线矩形框）
  if (display.showClusterGlow && nodes.length > 0) {
    const clusters = new Map<string, SimNode[]>();
    for (const n of nodes) {
      const key = n.cluster.trim();
      if (!key) continue;
      const arr = clusters.get(key) ?? [];
      arr.push(n);
      clusters.set(key, arr);
    }
    for (const [cname, list] of clusters) {
      if (list.length === 0) continue;
      const cx = list.reduce((s, n) => s + n.x, 0) / list.length;
      const cy = list.reduce((s, n) => s + n.y, 0) / list.length;
      let maxR = 68;
      for (const n of list) {
        const d = Math.hypot(n.x - cx, n.y - cy) + n.radius * display.nodeScale + 44;
        if (d > maxR) maxR = d;
      }
      const col = clusterColor(cname, display.theme);
      const dimmed = focusActive && !list.some((n) => hiNodes.has(n.id));
      const baseAlpha = dimmed ? 0.025 : isDark ? 0.11 : 0.08;
      const grad = ctx.createRadialGradient(cx, cy, maxR * 0.08, cx, cy, maxR);
      grad.addColorStop(0, hexToRgba(col, baseAlpha));
      grad.addColorStop(0.68, hexToRgba(col, baseAlpha * 0.42));
      grad.addColorStop(1, hexToRgba(col, 0));
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, maxR, 0, Math.PI * 2);
      ctx.fill();

      // 专题星团标题（放在星团最上方）
      if (view.zoom >= 0.34) {
        let topY = Infinity;
        for (const n of list) topY = Math.min(topY, n.y - n.radius * display.nodeScale);
        ctx.save();
        ctx.font = '600 11.5px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const title = `${cname} · ${list.length}`;
        const halfW = ctx.measureText(title).width / 2 + 11;
        const y = topY - 26;
        if (!overlaps(cx, y, halfW, 11)) {
          occupied.push({ x: cx, y, halfW, halfH: 11 });
          ctx.globalAlpha = dimmed ? 0.22 : 1;
          ctx.fillStyle = hexToRgba(col, 0.1);
          ctx.strokeStyle = hexToRgba(col, 0.36);
          roundRectPath(ctx, cx - halfW, y - 11, halfW * 2, 22, 11);
          ctx.fill();
          ctx.stroke();
          ctx.fillStyle = col;
          ctx.fillText(title, cx, y);
        }
        ctx.restore();
      }
    }
  }

  // 4. 关系连线层（先画暗边，再画高亮边，保证高亮关系清晰浮在最上）
  const edgeLabelsToDraw: { positions: { x: number; y: number }[]; text: string; color: string; strong: boolean }[] = [];

  const neighbors = new Set<string>();
  const hoverDegree = st.hoveredNodeId ? byId.get(st.hoveredNodeId)?.degree ?? 0 : 0;
  for (const pass of ['dim', 'hi'] as const) {
    for (const e of edges) {
      const src = byId.get(e.fromId);
      const dst = byId.get(e.toId);
      if (!src || !dst) continue;
      const isSel = st.selectedEdgeId === e.id;
      const isHov = st.hoveredEdgeId === e.id;
      const hoveredPath = isHov || st.hoveredNodeId === src.id || st.hoveredNodeId === dst.id;
      const isHi = !focusActive || hiEdges.has(e.id) || isSel || hoveredPath;
      if ((pass === 'dim' && isHi) || (pass === 'hi' && !isHi)) continue;
      if (hoveredPath) {
        neighbors.add(src.id);
        neighbors.add(dst.id);
      }

      const meta = KG_RELATION_META[e.relation];
      const col = edgeColor(e.relation, display.theme);
      const { cpx, cpy } = edgeControlPoint(src, dst);
      const rSrc = src.radius * display.nodeScale;
      const rDst = dst.radius * display.nodeScale;

      // 计算与起点/终点圆周的精确交点
      const a1 = Math.atan2(cpy - src.y, cpx - src.x);
      const a2 = Math.atan2(cpy - dst.y, cpx - dst.x);
      const sx = src.x + Math.cos(a1) * (rSrc + 2);
      const sy = src.y + Math.sin(a1) * (rSrc + 2);
      const ex = dst.x + Math.cos(a2) * (rDst + (display.showArrows && meta.directed ? 5 : 2));
      const ey = dst.y + Math.sin(a2) * (rDst + (display.showArrows && meta.directed ? 5 : 2));

      const pointAt = (t: number) => {
        const u = 1 - t;
        return {
          x: u * u * sx + 2 * u * t * cpx + t * t * ex,
          y: u * u * sy + 2 * u * t * cpy + t * t * ey,
        };
      };
      ctx.save();
      const strong = isSel || hoveredPath || (focusActive && hiEdges.has(e.id));
      const lineAlpha = !isHi ? 0.09 : strong ? 0.98 : isDark ? 0.65 : 0.55;
      ctx.strokeStyle = hexToRgba(col, lineAlpha);
      ctx.lineWidth = (isSel ? 2.4 : isHov ? 2.1 : strong ? 1.8 : e.origin === 'manual' ? 1.45 : 1.15) / Math.max(0.65, Math.min(1.25, view.zoom));
      if (meta.dashed) ctx.setLineDash([5, 4]);

      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.quadraticCurveTo(cpx, cpy, ex, ey);
      ctx.stroke();
      ctx.setLineDash([]);

      // 仅在悬停时沿有向曲线传递光点，无向关系不暗示学习顺序。
      if (st.nowMs && meta.directed && hoveredPath) {
        const { x, y } = pointAt((st.nowMs % 2100) / 2100);
        ctx.save();
        ctx.shadowColor = col;
        ctx.shadowBlur = 8 * dpr;
        ctx.fillStyle = isDark ? '#fff' : col;
        ctx.beginPath();
        ctx.arc(x, y, 2.3, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // 精致方向箭头
      if (display.showArrows && meta.directed && (isHi || view.zoom >= 0.55)) {
        const ang = Math.atan2(ey - cpy, ex - cpx);
        const headLen = (strong ? 8.5 : 6.8) / Math.max(0.7, Math.min(1.2, view.zoom));
        ctx.fillStyle = hexToRgba(col, Math.min(1, lineAlpha + 0.12));
        ctx.beginPath();
        ctx.moveTo(ex, ey);
        ctx.lineTo(ex - headLen * Math.cos(ang - 0.42), ey - headLen * Math.sin(ang - 0.42));
        ctx.lineTo(ex - headLen * Math.cos(ang + 0.42), ey - headLen * Math.sin(ang + 0.42));
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();

      const labelText = e.label || meta.short;
      const wantLabel =
        isSel ||
        isHov ||
        (hoveredPath && hoverDegree <= 14) ||
        (focusActive && hiEdges.has(e.id) && hiEdges.size <= 14) ||
        (display.showAllEdgeLabels && isHi && view.zoom >= 0.65);
      if (wantLabel && labelText) {
        edgeLabelsToDraw.push({
          positions: [0.5, 0.64, 0.36, 0.76, 0.24].map(pointAt),
          text: labelText.length > 9 ? `${labelText.slice(0, 8)}…` : labelText,
          color: col,
          strong: isSel || isHov,
        });
      }
    }
  }

  // 5. 手动连线模式橡皮筋发光预览
  if (st.linkMode && st.linkSourceId && st.cursorWorld) {
    const src = byId.get(st.linkSourceId);
    if (src) {
      const col = edgeColor(st.linkRelation, display.theme);
      const target = st.hoveredNodeId && st.hoveredNodeId !== src.id ? byId.get(st.hoveredNodeId) : null;
      const tx = target ? target.x : st.cursorWorld.x;
      const ty = target ? target.y : st.cursorWorld.y;
      ctx.save();
      ctx.strokeStyle = col;
      ctx.lineWidth = 2.2 / Math.max(0.6, Math.min(1.2, view.zoom));
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(src.x, src.y);
      ctx.lineTo(tx, ty);
      ctx.stroke();
      ctx.setLineDash([]);
      if (KG_RELATION_META[st.linkRelation].directed) {
        const ang = Math.atan2(ty - src.y, tx - src.x);
        const endX = target ? tx - Math.cos(ang) * (target.radius * display.nodeScale + 5) : tx;
        const endY = target ? ty - Math.sin(ang) * (target.radius * display.nodeScale + 5) : ty;
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.moveTo(endX, endY);
        ctx.lineTo(endX - 9 * Math.cos(ang - 0.42), endY - 9 * Math.sin(ang - 0.42));
        ctx.lineTo(endX - 9 * Math.cos(ang + 0.42), endY - 9 * Math.sin(ang + 0.42));
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
    }
  }

  // 6. 发光星体节点层（先暗后亮）
  const pulse = 0.5 + 0.5 * Math.sin(st.nowMs / 450);

  for (const pass of ['dim', 'hi'] as const) {
    for (const node of nodes) {
      const isSel = st.selectedNodeId === node.id;
      const isHov = st.hoveredNodeId === node.id;
      const isLinkSrc = st.linkSourceId === node.id;
      const isHi = !focusActive || hiNodes.has(node.id) || neighbors.has(node.id) || isSel || isHov || isLinkSrc;
      if ((pass === 'dim' && isHi) || (pass === 'hi' && !isHi)) continue;

      const r = node.radius * display.nodeScale;
      const col = clusterColor(node.cluster, display.theme);
      const alpha = isHi ? 1 : isDark ? 0.16 : 0.2;

      ctx.save();
      ctx.globalAlpha = alpha;

      const active = isSel || isHov || isLinkSrc;
      const hub = node.degree >= 3;
      const nearby = neighbors.has(node.id);
      if (isHi && (active || nearby || hub || isDark)) {
        const haloR = r * (active ? 3.2 : nearby || hub ? 2.9 : 2);
        const grad = ctx.createRadialGradient(node.x, node.y, r * 0.55, node.x, node.y, haloR);
        grad.addColorStop(0, hexToRgba(col, active ? 0.54 : nearby || isDark ? 0.42 : 0.24));
        grad.addColorStop(0.55, hexToRgba(col, active ? 0.16 : 0.08));
        grad.addColorStop(1, hexToRgba(col, 0));
        ctx.fillStyle = grad;
        ctx.fillRect(node.x - haloR, node.y - haloR, haloR * 2, haloR * 2);
      }

      // 待 AI 入网的柔和呼吸外圈
      if (node.status === 'pending' && isHi) {
        ctx.strokeStyle = hexToRgba('#f59e0b', 0.42 + pulse * 0.36);
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(node.x, node.y, r + 3.8 + pulse * 1.6, 0, Math.PI * 2);
        ctx.stroke();
      }

      // 斜向受光的星体，枢纽多一条带卫星的轨道。
      const orbGrad = ctx.createRadialGradient(node.x - r * 0.36, node.y - r * 0.42, 0, node.x, node.y, r);
      orbGrad.addColorStop(0, '#ffffff');
      orbGrad.addColorStop(0.42, col);
      orbGrad.addColorStop(1, '#172554');
      ctx.fillStyle = orbGrad;
      ctx.beginPath();
      ctx.arc(node.x, node.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = isDark ? col : '#ffffff';
      ctx.lineWidth = 1;
      ctx.stroke();
      if (hub && view.zoom >= 0.55) {
        ctx.save();
        ctx.translate(node.x, node.y);
        ctx.rotate(-0.48);
        const orbit = r * 1.7;
        ctx.strokeStyle = hexToRgba(col, 0.85);
        ctx.beginPath();
        ctx.ellipse(0, 0, orbit, r * 0.55, 0, -0.88, Math.PI + 0.88);
        ctx.stroke();
        ctx.fillStyle = isDark ? '#ecfeff' : col;
        ctx.beginPath();
        ctx.arc(orbit, 0, 1.7, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      // 节点外框：选中/连线起点亮白圈；锁位节点双圈标记
      if (isSel || isHov || isLinkSrc) {
        ctx.strokeStyle = isDark ? '#f8fafc' : '#0f172a';
        ctx.lineWidth = isSel || isLinkSrc ? 2.2 : 1.6;
        ctx.beginPath();
        ctx.arc(node.x, node.y, r + 1.5, 0, Math.PI * 2);
        ctx.stroke();
      } else if (node.pinnedPos) {
        ctx.strokeStyle = isDark ? 'rgba(248, 250, 252, 0.6)' : 'rgba(15, 23, 42, 0.45)';
        ctx.lineWidth = 1.2;
        ctx.setLineDash([2.5, 2.5]);
        ctx.beginPath();
        ctx.arc(node.x, node.y, r + 3, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      }

      ctx.restore();
    }
  }

  // 7. 先排节点名称，悬停不改变排序、字重或占位，关系标签只使用剩余空间。
  const baseFontSize = clamp(12 / Math.pow(view.zoom, 0.22), 10.5, 14);
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const priority = (n: SimNode) => n.id === st.selectedNodeId || n.id === st.linkSourceId ? 3 : hiNodes.has(n.id) ? 2 : 1;
  const ordered = [...nodes].sort((a, b) => priority(b) - priority(a) || b.degree - a.degree);
  for (const node of ordered) {
    const isSel = st.selectedNodeId === node.id;
    const isHov = st.hoveredNodeId === node.id;
    const isLinkSrc = st.linkSourceId === node.id;
    // 常驻标签的可见性只由缩放与显式聚焦决定。
    const hubBonus = node.degree >= 3 ? 0.22 : node.degree >= 2 ? 0.1 : 0;
    const zoomAlpha = clamp((view.zoom + hubBonus - display.labelFadeThreshold) / 0.26, 0, 0.92);
    const reserve = focusActive || isSel || isLinkSrc || zoomAlpha >= 0.04;
    if (!reserve && !isHov) continue;
    const labelAlpha = isSel || isHov || isLinkSrc ? 1
      : !focusActive ? zoomAlpha
      : hiNodes.has(node.id) || neighbors.has(node.id) ? 0.96 : 0.1;

    const r = node.radius * display.nodeScale;

    const bold = isSel || node.degree >= 3;
    ctx.font = `${bold ? 600 : 500} ${baseFontSize.toFixed(1)}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;

    const halfW = ctx.measureText(node.point).width / 2 + 4;
    const halfH = baseFontSize / 2 + 3;
    const dy = r + halfH + 6;
    const dx = r + halfW + (node.degree >= 3 ? r * 0.65 : 6);
    const candidates = [[0, dy], [0, -dy], [dx, 0], [-dx, 0]];
    const placement = candidates.find(([x, y]) => !overlaps(node.x + x, node.y + y, halfW, halfH));
    if (!placement && !isHov && !isSel && !isLinkSrc) continue;
    const [ox, oy] = placement ?? candidates[0];
    const tx = node.x + ox;
    const ty = node.y + oy;
    if (reserve && (placement || isSel || isLinkSrc)) occupied.push({ x: tx, y: ty, halfW, halfH });

    // 极轻背景描边保证文字穿过细连线时依然清晰锐利
    ctx.lineWidth = 3.2;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = isDark ? `rgba(17, 20, 29, ${Math.min(0.9, labelAlpha * 0.95)})` : `rgba(246, 248, 252, ${Math.min(0.95, labelAlpha)})`;
    ctx.strokeText(node.point, tx, ty);

    ctx.fillStyle =
      isSel || isHov
        ? isDark
          ? '#ffffff'
          : '#0f172a'
        : isDark
          ? `rgba(226, 232, 240, ${labelAlpha})`
          : `rgba(30, 41, 59, ${labelAlpha})`;
    ctx.fillText(node.point, tx, ty);
  }
  ctx.restore();

  // 8. 浮动边标签（只绘制在高亮/选中边或用户主动开启时，置于节点上方清晰可读）
  if (edgeLabelsToDraw.length > 0) {
    ctx.save();
    ctx.font = '600 10.5px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    edgeLabelsToDraw.sort((a, b) => Number(b.strong) - Number(a.strong));
    for (const lb of edgeLabelsToDraw) {
      const w = ctx.measureText(lb.text).width + 12;
      const h = 18;
      const spot = lb.positions.find(p => !overlaps(p.x, p.y, w / 2 + 2, h / 2 + 2));
      if (!spot && !lb.strong && !display.showAllEdgeLabels) continue;
      const { x, y } = spot ?? lb.positions[0];
      occupied.push({ x, y, halfW: w / 2, halfH: h / 2 });
      ctx.fillStyle = lb.strong
        ? lb.color
        : isDark
          ? 'rgba(17, 20, 29, 0.88)'
          : 'rgba(255, 255, 255, 0.94)';
      ctx.strokeStyle = hexToRgba(lb.color, lb.strong ? 1 : 0.55);
      ctx.lineWidth = 1;
      roundRectPath(ctx, x - w / 2, y - h / 2, w, h, 9);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = lb.strong ? (isDark ? '#071126' : '#ffffff') : lb.color;
      ctx.fillText(lb.text, x, y + 0.5);
    }
    ctx.restore();
  }


  ctx.restore();
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}
