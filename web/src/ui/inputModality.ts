// 记录最近一次输入方式（pointer / keyboard），写在 <html data-input>。
// 少数浏览器在鼠标点击按钮后也会命中 :focus-visible；样式里据此只在键盘操作时显示焦点描边。
export function installInputModality(doc: Document = document) {
  const root = doc.documentElement;
  const set = (v: 'pointer' | 'keyboard') => {
    if (root.dataset.input !== v) root.dataset.input = v;
  };
  doc.addEventListener('pointerdown', () => set('pointer'), true);
  doc.addEventListener(
    'keydown',
    (e) => {
      if (!e.metaKey && !e.ctrlKey && !e.altKey) set('keyboard');
    },
    true,
  );
}
