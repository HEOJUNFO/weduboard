// 表单控件设计系统：Select（自绘下拉，键盘可用）、ComboInput（可输入 + 建议列表，替代 datalist）、Switch（开关）、
// Checkbox（带标签的复选框）。样式与令牌见 controls.css；原生 input / textarea / checkbox 也由 controls.css 统一外观。
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { placeBelow } from './placement';

export interface SelectOption<V extends string = string> {
  value: V;
  label: string;
  /** 下拉列表里的第二行说明 */
  hint?: string;
  /** 触发器上显示的短标签（缺省用 label） */
  short?: string;
  disabled?: boolean;
}

type Size = 'sm' | 'md';

function usePopup(
  open: boolean,
  anchor: React.RefObject<HTMLElement | null>,
  pop: React.RefObject<HTMLElement | null>,
  minWidth?: number,
  maxMenuHeight?: number,
  measureKey?: number | string,
) {
  const [pos, setPos] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null);
  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    const measure = (e?: Event) => {
      if (e && e.type === 'scroll' && e.target instanceof Node && pop.current?.contains(e.target)) return;
      const a = anchor.current?.getBoundingClientRect();
      const p = pop.current;
      if (!a || !p) return;
      const width = Math.max(a.width, minWidth ?? 0, p.scrollWidth + 2);
      const scrollChild = p.querySelector<HTMLElement>('.ui-menu-list');
      const naturalH = scrollChild ? p.offsetHeight - scrollChild.offsetHeight + scrollChild.scrollHeight + 2 : p.scrollHeight + 2;
      const targetH = maxMenuHeight ? Math.min(naturalH, maxMenuHeight) : naturalH;
      const r = placeBelow({ left: a.left, top: a.top, width: a.width, height: a.height }, { width, height: targetH }, window.innerWidth, window.innerHeight);
      const capH = maxMenuHeight ? Math.min(r.maxHeight, maxMenuHeight) : r.maxHeight;
      setPos({ left: r.left, top: r.top, width: r.width, maxHeight: capH });
    };
    measure();
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [open, anchor, pop, minWidth, maxMenuHeight, measureKey]);
  return pos;
}

function useOutside(open: boolean, refs: React.RefObject<HTMLElement | null>[], close: () => void) {
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      if (refs.some((r) => r.current?.contains(e.target as Node))) return;
      close();
    };
    window.addEventListener('pointerdown', down, true);
    return () => window.removeEventListener('pointerdown', down, true);
  }, [open, refs, close]);
}

const Chevron = () => (
  <svg className="ui-chevron" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
    <path d="M3 4.5l3 3 3-3" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** 自绘下拉选择：按钮 + 列表框（role=listbox），↑↓/Home/End/首字跳转/Enter/Esc；列表渲染在 body 上、始终在视口内。 */
export function Select<V extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  size = 'md',
  className = '',
  disabled,
  prefix,
  minMenuWidth,
  title,
  placeholder,
  searchable = false,
  searchPlaceholder = '搜索…',
  allowCustom = false,
  customLabel,
}: {
  value: V;
  options: readonly SelectOption<V>[];
  onChange: (v: V) => void;
  ariaLabel: string;
  size?: Size;
  className?: string;
  disabled?: boolean;
  /** 触发器左侧的小标签，如「纸张」 */
  prefix?: ReactNode;
  minMenuWidth?: number;
  title?: string;
  /** 选中值为空时的占位文本 */
  placeholder?: string;
  /** 开启下拉内搜索框（适合模型列表等长选项集） */
  searchable?: boolean;
  searchPlaceholder?: string;
  /** 与 searchable 联用：允许直接使用输入的自定义值 */
  allowCustom?: boolean;
  customLabel?: (v: string) => string;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [query, setQuery] = useState('');
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const id = useId();
  const cur = options.find((o) => o.value === value);

  const trimmedQuery = query.trim();
  const filteredOptions: SelectOption<V>[] = (() => {
    if (!searchable || !trimmedQuery) return [...options];
    const q = trimmedQuery.toLowerCase();
    const matched = options.filter(
      (o) =>
        o.label.toLowerCase().includes(q) ||
        o.value.toLowerCase().includes(q) ||
        (o.hint && o.hint.toLowerCase().includes(q)),
    );
    if (allowCustom && !options.some((o) => o.value === trimmedQuery)) {
      matched.push({
        value: trimmedQuery as V,
        label: customLabel ? customLabel(trimmedQuery) : `使用「${trimmedQuery}」`,
      });
    }
    return matched;
  })();

  const pos = usePopup(open, btn, list, minMenuWidth, searchable ? 340 : undefined, searchable ? filteredOptions.length : undefined);
  const close = () => {
    setOpen(false);
    setQuery('');
  };
  const closeAndCommit = () => {
    if (allowCustom && trimmedQuery && trimmedQuery !== value) {
      onChange(trimmedQuery as V);
    }
    close();
  };
  useOutside(open, [btn, list], closeAndCommit);

  const enabled = (i: number) => !!filteredOptions[i] && !filteredOptions[i].disabled;
  const step = (from: number, dir: 1 | -1) => {
    for (let k = 1; k <= filteredOptions.length; k++) {
      const i = from + dir * k;
      if (i < 0 || i >= filteredOptions.length) break;
      if (enabled(i)) return i;
    }
    return from;
  };
  const openList = () => {
    if (disabled) return;
    setQuery('');
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen(true);
  };
  const pick = (i: number) => {
    if (!enabled(i)) return;
    onChange(filteredOptions[i].value);
    close();
    btn.current?.focus();
  };
  const posReady = Boolean(pos);
  useEffect(() => {
    if (open && searchable && posReady) {
      requestAnimationFrame(() => searchInput.current?.focus());
    }
  }, [open, searchable, posReady]);
  useEffect(() => {
    if (open) list.current?.querySelector(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open, active]);
  useEffect(() => {
    if (!searchable) return;
    setActive((a) => (filteredOptions.length === 0 ? -1 : Math.min(Math.max(0, a), filteredOptions.length - 1)));
  }, [searchable, trimmedQuery, filteredOptions.length]);

  const stopEsc = (e: React.KeyboardEvent) => {
    close();
    btn.current?.focus();
    // 不让 Esc 继续关闭抽屉 / 工作台 / 弹窗
    e.stopPropagation();
    e.nativeEvent.stopPropagation();
    e.nativeEvent.stopImmediatePropagation();
  };

  const onKey = (e: React.KeyboardEvent) => {
    const k = e.key;
    if (!open) {
      if (k === 'ArrowDown' || k === 'ArrowUp' || k === 'Enter' || k === ' ') {
        e.preventDefault();
        openList();
      }
      return;
    }
    if (k === 'ArrowDown') setActive((a) => step(a, 1));
    else if (k === 'ArrowUp') setActive((a) => step(a, -1));
    else if (k === 'Home' && !searchable) setActive(step(-1, 1));
    else if (k === 'End' && !searchable) setActive(step(filteredOptions.length, -1));
    else if (k === 'Enter' || (k === ' ' && !searchable)) pick(active);
    else if (k === 'Escape') {
      stopEsc(e);
    } else if (k === 'Tab') {
      closeAndCommit();
      return;
    } else if (!searchable && !e.ctrlKey && !e.metaKey && !e.altKey && k.length === 1) {
      const c = k.toLowerCase();
      for (let n = 1; n <= filteredOptions.length; n++) {
        const i = (active + n) % filteredOptions.length;
        if (enabled(i) && filteredOptions[i].label.toLowerCase().startsWith(c)) {
          setActive(i);
          break;
        }
      }
    } else return;
    e.preventDefault();
  };

  const displayLabel = cur?.short ?? cur?.label ?? (value || placeholder || '—');
  const isPlaceholder = !cur && !value;

  const renderOptions = () =>
    filteredOptions.length === 0 ? (
      <div className="ui-menu-empty">未找到匹配项</div>
    ) : (
      filteredOptions.map((o, i) => (
        <div
          key={o.value}
          id={`${id}-${i}`}
          data-i={i}
          role="option"
          aria-selected={o.value === value}
          aria-disabled={o.disabled || undefined}
          className={`ui-option ${i === active ? 'is-active' : ''} ${o.value === value ? 'is-selected' : ''} ${o.disabled ? 'is-disabled' : ''}`}
          onPointerEnter={() => enabled(i) && setActive(i)}
          onClick={() => pick(i)}
        >
          <span className="ui-option-check" aria-hidden="true">
            {o.value === value ? '✓' : ''}
          </span>
          <span className="ui-option-text">
            {o.label}
            {o.hint && <small>{o.hint}</small>}
          </span>
        </div>
      ))
    );

  return (
    <>
      <button
        ref={btn}
        type="button"
        className={`ui-select size-${size} ${open ? 'is-open' : ''} ${isPlaceholder ? 'is-placeholder' : ''} ${className}`}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={ariaLabel}
        aria-activedescendant={open && active >= 0 ? `${id}-${active}` : undefined}
        title={title ?? cur?.label ?? (value || undefined)}
        disabled={disabled}
        onClick={() => (open ? closeAndCommit() : openList())}
        onKeyDown={onKey}
        onPaste={(e) => {
          if (!allowCustom || disabled) return;
          const pasted = e.clipboardData?.getData('text/plain')?.trim();
          if (!pasted) return;
          e.preventDefault();
          onChange(pasted as V);
          close();
        }}
      >
        {prefix && <span className="ui-select-prefix">{prefix}</span>}
        <span className="ui-select-value">{displayLabel}</span>
        <Chevron />
      </button>
      {open &&
        createPortal(
          <div
            ref={list}
            id={id}
            role={searchable ? undefined : 'listbox'}
            aria-label={ariaLabel}
            className={`ui-menu ${searchable ? 'is-searchable' : ''}`}
            style={{
              left: pos?.left ?? -9999,
              top: pos?.top ?? -9999,
              minWidth: pos?.width,
              maxHeight: pos?.maxHeight,
              visibility: pos ? 'visible' : 'hidden',
            }}
            onKeyDown={searchable ? undefined : onKey}
          >
            {searchable ? (
              <>
                <div className="ui-menu-search">
                  <svg width="13" height="13" viewBox="0 0 24 24" aria-hidden="true">
                    <path d="M11 18a7 7 0 100-14 7 7 0 000 14zM20 20l-4-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                  </svg>
                  <input
                    ref={searchInput}
                    type="text"
                    spellCheck={false}
                    autoComplete="off"
                    value={query}
                    placeholder={searchPlaceholder}
                    aria-label={searchPlaceholder}
                    onChange={(e) => {
                      setQuery(e.target.value);
                      setActive(0);
                    }}
                    onKeyDown={onKey}
                  />
                  {query && (
                    <button
                      type="button"
                      className="ui-menu-search-clear"
                      aria-label="清除搜索"
                      onClick={() => {
                        setQuery('');
                        setActive(0);
                        searchInput.current?.focus();
                      }}
                    >
                      ×
                    </button>
                  )}
                </div>
                <div className="ui-menu-list" role="listbox" aria-label={ariaLabel}>
                  {renderOptions()}
                </div>
              </>
            ) : (
              renderOptions()
            )}
          </div>,
          document.body,
        )}
    </>
  );
}

/** 可输入的组合框：自由输入 + 建议列表（替代原生 datalist，外观与 Select 一致）。 */
export function ComboInput({
  value,
  onChange,
  suggestions,
  ariaLabel,
  className = '',
  maxLength,
  placeholder,
  size = 'md',
  onSubmit,
}: {
  value: string;
  onChange: (v: string) => void;
  suggestions: readonly string[];
  ariaLabel: string;
  className?: string;
  maxLength?: number;
  placeholder?: string;
  size?: Size;
  /** 提交式（如添加知识点）：回车提交当前输入；点选建议直接提交该建议 */
  onSubmit?: (v: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const wrap = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  const pos = usePopup(open, wrap, list);
  useOutside(open, [wrap, list], () => setOpen(false));
  const items = suggestions.filter((s) => s !== value);
  const pick = (s: string) => {
    if (onSubmit) onSubmit(s);
    else onChange(s);
    setOpen(false);
    setActive(-1);
    input.current?.focus();
  };
  return (
    <div ref={wrap} className={`ui-combo size-${size} ${className}`}>
      <input
        ref={input}
        className="ui-input"
        value={value}
        maxLength={maxLength}
        placeholder={placeholder}
        aria-label={ariaLabel}
        role="combobox"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-autocomplete="list"
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          onChange(e.target.value);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            setOpen(true);
            setActive((a) => Math.min(items.length - 1, a + 1));
          } else if (e.key === 'ArrowUp') setActive((a) => Math.max(0, a - 1));
          else if (e.key === 'Enter' && open && active >= 0 && items[active]) pick(items[active]);
          else if (e.key === 'Enter' && onSubmit) {
            if (!value.trim()) return;
            onSubmit(value);
            setActive(-1);
          }
          else if (e.key === 'Escape' && open) {
            setOpen(false);
            e.stopPropagation();
            e.nativeEvent.stopImmediatePropagation();
          } else return;
          e.preventDefault();
        }}
      />
      <button type="button" className="ui-combo-btn" tabIndex={-1} aria-label="展开建议" onClick={() => (setOpen((v) => !v), input.current?.focus())}>
        <Chevron />
      </button>
      {open &&
        items.length > 0 &&
        createPortal(
          <div ref={list} id={id} role="listbox" className="ui-menu" style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, minWidth: pos?.width, maxHeight: pos?.maxHeight, visibility: pos ? 'visible' : 'hidden' }}>
            {items.map((s, i) => (
              <div key={s} role="option" aria-selected={false} className={`ui-option ${i === active ? 'is-active' : ''}`} onPointerEnter={() => setActive(i)} onPointerDown={(e) => e.preventDefault()} onClick={() => pick(s)}>
                <span className="ui-option-check" />
                <span className="ui-option-text">{s}</span>
              </div>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
}

/** 开关：用于「开 / 关」类设置（按题型分节、密封线…）。本质是 checkbox，键盘与读屏照常。 */
export function Switch({ checked, onChange, label, hint, disabled, title, size = 'md' }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; hint?: ReactNode; disabled?: boolean; title?: string; size?: Size }) {
  return (
    <label className={`ui-switch size-${size} ${disabled ? 'is-disabled' : ''}`} title={title}>
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="ui-switch-track" aria-hidden="true">
        <span className="ui-switch-thumb" />
      </span>
      <span className="ui-switch-text">
        {label}
        {hint && <small>{hint}</small>}
      </span>
    </label>
  );
}

/** 带标签的复选框（外观由 controls.css 统一）。 */
export function Checkbox({ checked, onChange, children, disabled, title, className = '' }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode; disabled?: boolean; title?: string; className?: string }) {
  return (
    <label className={`ui-check ${disabled ? 'is-disabled' : ''} ${className}`} title={title}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>{children}</span>
    </label>
  );
}

/** 搜索框：放大镜图标 + 清除按钮。 */
export function SearchField({ value, onChange, placeholder, ariaLabel }: { value: string; onChange: (v: string) => void; placeholder?: string; ariaLabel: string }) {
  return (
    <div className="ui-search">
      <svg width="14" height="14" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M11 18a7 7 0 100-14 7 7 0 000 14zM20 20l-4-4" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
      <input className="ui-input" type="search" value={value} placeholder={placeholder} aria-label={ariaLabel} onChange={(e) => onChange(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && value && (e.stopPropagation(), onChange(''))} />
      {value && (
        <button type="button" className="ui-search-clear" aria-label="清除" onClick={() => onChange('')}>
          ×
        </button>
      )}
    </div>
  );
}
