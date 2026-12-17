import { useSyncExternalStore } from 'react';
import { store, type BoardStore } from './store';

/** 订阅 store 并按 selector 取值。selector 应返回稳定引用（store 内部对象是不可变更新的）。 */
export function useStore<T>(selector: (s: BoardStore) => T): T {
  return useSyncExternalStore(store.subscribe, () => selector(store));
}
