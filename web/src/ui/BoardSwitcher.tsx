import { useEffect, useRef, useState } from 'react';
import { useStore } from '../board/useStore';
import { createBoard, switchToBoard } from '../persistence/autosave';
import { db, type BoardSummary } from '../persistence/storage';
import { SUBJECT_IDS, SUBJECTS, subjectOf, type SubjectId } from '../subjects/subjects';
import { SearchField } from './controls';
import { Icon } from './icons';
import { SegGroup } from './Segmented';

interface Props {
  tourActive: boolean;
  notify: (msg: string, kind?: 'info' | 'error') => void;
}

function fmt(t: number) {
  const d = new Date(t);
  return `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function BoardSwitcher({ tourActive, notify }: Props) {
  const boardId = useStore((s) => s.board.id);
  const boardTitle = useStore((s) => s.board.title);
  const boardSubject = useStore((s) => s.board.subject);

  const [open, setOpen] = useState(false);
  const [boards, setBoards] = useState<BoardSummary[]>([]);
  const [query, setQuery] = useState('');
  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newSubject, setNewSubject] = useState<SubjectId>(boardSubject);
  const [busy, setBusy] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const titleInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    db.listBoards()
      .then(setBoards)
      .catch(() => setBoards([]));
    setNewSubject(boardSubject);
  }, [open, boardId, boardSubject]);

  useEffect(() => {
    if (creating) titleInputRef.current?.focus();
  }, [creating]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
        setCreating(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (creating) setCreating(false);
        else setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey);
    };
  }, [open, creating]);

  const toggle = () => {
    if (tourActive) {
      notify('演示教程进行中：退出教程后再切换或新建板书');
      return;
    }
    setOpen((v) => !v);
    setCreating(false);
    setQuery('');
  };

  const handleCreate = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const title = newTitle.trim();
      await createBoard(title || undefined, newSubject);
      notify(`已新建板书「${title || '未命名板书'}」`);
      setNewTitle('');
      setCreating(false);
      setOpen(false);
    } catch (e) {
      notify(`新建板书失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSwitch = async (id: string) => {
    if (id === boardId) {
      setOpen(false);
      return;
    }
    setBusy(true);
    try {
      await switchToBoard(id);
      setOpen(false);
    } catch (e) {
      notify(`切换板书失败：${e instanceof Error ? e.message : String(e)}`, 'error');
    } finally {
      setBusy(false);
    }
  };

  const kw = query.trim().toLowerCase();
  const filtered = kw ? boards.filter((b) => (b.title || '未命名板书').toLowerCase().includes(kw)) : boards;

  return (
    <div ref={rootRef} className="board-switcher">
      <button
        type="button"
        className={`board-switcher-btn ${open ? 'is-open' : ''}`}
        title={`当前板书：${boardTitle || '未命名板书'}（点击切换或新建）`}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={toggle}
      >
        <span className="bs-subj" data-subject={boardSubject}>
          {SUBJECTS[boardSubject].label}
        </span>
        <span className="bs-title">{boardTitle || '未命名板书'}</span>
        <Icon name="chevron" size={14} />
      </button>

      {open && (
        <div className="board-switcher-pop" role="dialog" aria-label="切换或新建板书">
          <div className="bs-head">
            {creating ? (
              <form
                className="bs-new-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleCreate();
                }}
              >
                <div className="bs-new-title">新建板书</div>
                <input
                  ref={titleInputRef}
                  className="field"
                  value={newTitle}
                  maxLength={60}
                  placeholder="输入板书名称，如：八年级勾股定理"
                  onChange={(e) => setNewTitle(e.target.value)}
                />
                <SegGroup className="seg-sm bs-new-subj" as="div" role="radiogroup" aria-label="学科">
                  {SUBJECT_IDS.map((id) => (
                    <button key={id} type="button" role="radio" aria-checked={newSubject === id} className={newSubject === id ? 'is-on' : ''} onClick={() => setNewSubject(id)}>
                      {SUBJECTS[id].label}
                    </button>
                  ))}
                </SegGroup>
                <div className="bs-new-actions">
                  <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => setCreating(false)}>
                    取消
                  </button>
                  <button type="submit" className="btn-primary btn-sm" disabled={busy}>
                    {busy ? '创建中…' : '创建'}
                  </button>
                </div>
              </form>
            ) : (
              <button
                type="button"
                className="btn-primary btn-sm bs-new-btn"
                onClick={() => {
                  setNewTitle('');
                  setNewSubject(boardSubject);
                  setCreating(true);
                }}
              >
                <Icon name="plus" size={14} /> 新建板书
              </button>
            )}
          </div>

          {boards.length >= 6 && (
            <div className="bs-search">
              <SearchField value={query} onChange={setQuery} placeholder="搜索板书名称…" ariaLabel="搜索板书" />
            </div>
          )}

          <div className="bs-list">
            {!filtered.length ? (
              <div className="muted small" style={{ padding: '14px 8px', textAlign: 'center' }}>
                {boards.length ? '没有匹配的板书' : '暂无其他板书'}
              </div>
            ) : (
              filtered.map((b) => {
                const sub = subjectOf(b.subject);
                const cur = b.id === boardId;
                return (
                  <button key={b.id} type="button" className={`bs-item ${cur ? 'is-cur' : ''}`} disabled={busy} onClick={() => void handleSwitch(b.id)}>
                    <span className="bs-subj" data-subject={sub}>
                      {SUBJECTS[sub].label}
                    </span>
                    <span className="bs-item-main">
                      <b>{b.title || '未命名板书'}</b>
                      <small>
                        {b.cardCount} 题 · {fmt(b.updatedAt)}
                      </small>
                    </span>
                    {cur && <Icon name="check" size={14} />}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
