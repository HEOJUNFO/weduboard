// 分段控件 / 选项卡的统一外壳：选中的指示块（胶囊或下划线）从一个选项滑到另一个选项。
// - 指示块按当前选中按钮（.is-on / aria-checked / aria-selected）的实际位置和大小摆放，
//   选项宽度不同、容器缩放、选项增删都会重新测量（ResizeObserver + MutationObserver）；
// - 第一次摆放不带动画，之后约 220 ms 滑动；prefers-reduced-motion 时不滑动（controls.css）；
// - 键盘：单选组 / 选项卡里方向键、Home、End 在选项间移动并选中；多选组（multi）不画指示块，按钮各自高亮。
// 调用方照常渲染 <button>（role、aria-checked / aria-selected、is-on 都由调用方给），这里只管外壳与动画。
// check:tabs 验证：所有 className 含 seg / *-tabs 的分段控件都经过这里。
import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';

type Props = {
  children: ReactNode;
  /** 额外的类名（如 seg-sm、ws-tabs） */
  className?: string;
  /** 基础类名：默认 seg（胶囊）；选项卡用自己的类（如 insp-tabs） */
  base?: string;
  /** pill：白色胶囊；underline：底部 2px 下划线 */
  variant?: 'pill' | 'underline';
  /** 多选组：不画滑动指示块 */
  multi?: boolean;
  as?: 'span' | 'div';
  role?: 'radiogroup' | 'tablist' | 'group';
  'aria-label'?: string;
  title?: string;
};

const ACTIVE = ':scope > button.is-on, :scope > button[aria-checked="true"], :scope > button[aria-selected="true"]';

export function SegGroup({ children, className = '', base = 'seg', variant = 'pill', multi, as: Tag = 'span', role, title, ...aria }: Props) {
  const ref = useRef<HTMLElement>(null);
  const thumb = useRef<HTMLSpanElement>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    const th = thumb.current;
    if (multi || !el || !th) return;
    let raf = 0;
    const place = () => {
      const on = el.querySelector<HTMLElement>(ACTIVE);
      if (!on || on.offsetWidth === 0) {
        th.style.opacity = '0';
        return;
      }
      const h = variant === 'underline' ? 2 : on.offsetHeight;
      const y = variant === 'underline' ? on.offsetTop + on.offsetHeight - 2 : on.offsetTop;
      th.style.opacity = '1';
      th.style.width = `${on.offsetWidth}px`;
      th.style.height = `${h}px`;
      th.style.transform = `translate3d(${on.offsetLeft}px, ${y}px, 0)`;
      if (!el.classList.contains('seg-ready')) raf = requestAnimationFrame(() => el.classList.add('seg-ready'));
    };
    const ro = new ResizeObserver(() => place());
    const watch = () => {
      ro.disconnect();
      ro.observe(el);
      el.querySelectorAll<HTMLElement>(':scope > button').forEach((b) => ro.observe(b));
    };
    const mo = new MutationObserver((recs) => {
      if (recs.some((r) => r.type === 'childList')) watch();
      place();
    });
    place();
    watch();
    mo.observe(el, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class', 'aria-checked', 'aria-selected', 'hidden', 'disabled'] });
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
      mo.disconnect();
    };
  }, [multi, variant]);

  /** 单选组与选项卡：方向键 / Home / End 移到相邻选项并选中（与原生单选按钮一致） */
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (multi || (role !== 'radiogroup' && role !== 'tablist')) return;
    const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
    if (!keys.includes(e.key)) return;
    const btns = [...(ref.current?.querySelectorAll<HTMLButtonElement>(':scope > button:not(:disabled)') ?? [])];
    const i = btns.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0 || !btns.length) return;
    e.preventDefault();
    const n = btns.length;
    const j = e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : (i + (e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1) + n) % n;
    btns[j].focus();
    btns[j].click();
  };

  return (
    <Tag ref={ref as never} className={`${base} ${multi ? 'is-multi' : 'has-thumb'} ${className}`.trim()} role={role} title={title} onKeyDown={onKeyDown} {...aria}>
      {!multi && <span ref={thumb} className={`seg-thumb is-${variant}`} aria-hidden="true" />}
      {children}
    </Tag>
  );
}
