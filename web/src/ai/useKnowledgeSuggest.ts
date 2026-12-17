// 知识点建议的数据源：本板题卡 + 服务器上全部白板的知识点索引（SQLite knowledge_points 表）+ 内置目录。
import { useEffect, useMemo, useState } from 'react';
import { useStore } from '../board/useStore';
import { getJson } from '../persistence/api';
import { boardKnowledge, catalogFor, suggestKnowledge } from './knowledge';

let cache: { at: number; points: string[] } | null = null;
let inflight: Promise<string[]> | null = null;
const indexListeners = new Set<() => void>();

export function invalidateKnowledgeIndex() {
  cache = null;
  for (const l of indexListeners) l();
}

/** 全部白板与知识点库的知识点（按使用次数，失败或离线时为空；60 秒缓存）。 */
export function loadKnowledgeIndex(): Promise<string[]> {
  if (cache && Date.now() - cache.at < 60_000) return Promise.resolve(cache.points);
  inflight ??= getJson<{ points: { point: string; count: number }[] }>('/knowledge')
    .then((r) => r.points.flatMap((p) => Array<string>(Math.min(5, Math.max(1, p.count))).fill(p.point)))
    .catch(() => [] as string[])
    .then((pts) => {
      cache = { at: Date.now(), points: pts };
      inflight = null;
      return pts;
    });
  return inflight;
}

export function useKnowledgeSuggest(query: string, exclude: readonly string[], opts: { subject?: string; grade?: string; limit?: number } = {}) {
  const cards = useStore((s) => s.board.cards);
  const [remote, setRemote] = useState<string[]>(cache?.points ?? []);
  const [rev, setRev] = useState(0);
  useEffect(() => {
    const bump = () => setRev((v) => v + 1);
    indexListeners.add(bump);
    return () => {
      indexListeners.delete(bump);
    };
  }, []);
  useEffect(() => {
    let alive = true;
    void loadKnowledgeIndex().then((p) => alive && setRemote(p));
    return () => {
      alive = false;
    };
  }, [rev]);
  const board = useMemo(() => boardKnowledge(cards), [cards]);
  const catalog = useMemo(() => catalogFor(opts.subject ?? '数学', opts.grade), [opts.subject, opts.grade]);
  // 本板的权重高于其他白板：本板的每个知识点计 3 次
  const pool = useMemo(() => [...board, ...board, ...board, ...remote], [board, remote]);
  return useMemo(() => suggestKnowledge(query, pool, catalog, exclude, opts.limit ?? 12), [query, pool, catalog, exclude, opts.limit]);
}
