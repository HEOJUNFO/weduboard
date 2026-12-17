// 插入图片：文件选择、拖放、粘贴三种入口共用。
import { store } from '../board/store';
import type { ImageEl, Vec } from '../board/types';
import { visibleWorld } from '../board/camera';
import { uid } from '../lib/id';
import { persistAllowed } from '../persistence/autosave';
import { forgetAsset, persistAsset, registerAsset } from './assets';
import { ImageImportError, MAX_FILES_PER_INSERT, placeSize } from './imageFormat';
import { prepareImage } from './importImage';

export interface InsertResult {
  inserted: number;
  errors: string[];
  /** 已插入但只在内存（临时画布）——数据库恢复后另存板书时一并写入 */
  memoryOnly: boolean;
}

/**
 * 处理并插入图片。所有图片作为一次操作加入（撤销一次即可撤回本次插入）。
 * @param at 放置中心（世界坐标）；缺省为当前视口中心
 */
export async function insertImageFiles(files: File[], at?: Vec): Promise<InsertResult> {
  const errors: string[] = [];
  if (store.board.tutorial) return { inserted: 0, errors: ['演示教程的临时白板不支持插入图片（避免把图片存进你的真实板书库）。退出教程后再插入。'], memoryOnly: false };
  let list = files;
  if (list.length > MAX_FILES_PER_INSERT) {
    errors.push(`一次最多插入 ${MAX_FILES_PER_INSERT} 张图片，其余 ${list.length - MAX_FILES_PER_INSERT} 张已忽略。`);
    list = list.slice(0, MAX_FILES_PER_INSERT);
  }
  const boardId = store.board.id;
  const vp = store.board.viewport;
  const cssW = window.innerWidth;
  const cssH = window.innerHeight;
  const view = visibleWorld(vp, cssW, cssH);
  const center = at ?? { x: (view.minX + view.maxX) / 2, y: (view.minY + view.maxY) / 2 };
  const persist = persistAllowed();
  const els: ImageEl[] = [];
  const created: string[] = [];

  for (const f of list) {
    try {
      const prep = await prepareImage(f);
      registerAsset(prep.record, prep.canvas);
      created.push(prep.record.id);
      if (persist) {
        try {
          await persistAsset(prep.record.id);
        } catch (e) {
          forgetAsset(prep.record.id);
          created.pop();
          errors.push(`「${f.name || '图片'}」：${e instanceof Error ? e.message : String(e)}`);
          continue;
        }
      }
      const size = placeSize({ width: prep.record.width, height: prep.record.height }, { w: view.maxX - view.minX, h: view.maxY - view.minY }, window.devicePixelRatio || 1);
      const k = els.length * (24 / vp.zoom);
      els.push({
        id: uid('i_'),
        kind: 'image',
        x: center.x - size.w / 2 + k,
        y: center.y - size.h / 2 + k,
        w: size.w,
        h: size.h,
        assetId: prep.record.id,
        naturalW: prep.record.width,
        naturalH: prep.record.height,
        createdAt: Date.now(),
      });
    } catch (e) {
      errors.push(e instanceof ImageImportError ? e.message : `「${f.name || '图片'}」处理失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }
  // 处理期间老师切换了板书 / 进入了教程：不把图插到别的板上
  if (store.board.id !== boardId || store.board.tutorial) {
    for (const id of created) forgetAsset(id);
    return { inserted: 0, errors: ['处理图片期间切换了板书，本次插入已取消。'], memoryOnly: false };
  }
  if (els.length) {
    store.commitAdd(els);
    store.setSelection(els.map((e) => e.id));
  }
  return { inserted: els.length, errors, memoryOnly: !persist && els.length > 0 };
}
