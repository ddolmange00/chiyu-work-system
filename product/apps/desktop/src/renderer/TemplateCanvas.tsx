import { useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Eye, EyeOff, GripVertical } from 'lucide-react';

/* ──────────────────────────────────────────────────────────────
   사건 양식 편집 캔버스 — 사건 화면과 같은 배치로 칸을 보여 주고 그 자리에서 고친다.

   · 칸 오른쪽 끝을 끌면 폭이 ¼ 단위로 붙는다(¼·½·¾·한 줄). 사건 화면 격자와 같은 4칸이다.
   · 여러 줄 칸은 아래 끝을 끌면 높이(줄 수)가 바뀐다.
   · 손잡이(⋮⋮)를 끌어 같은 묶음 안에서 순서를 바꾼다.
   · 이름을 누르면 바로 고친다. 눈 단추로 숨기고, 숨긴 칸은 묶음 아래에서 다시 꺼낸다.
   끌기 대신 키보드로도 된다 — 폭 손잡이는 ←→, 높이 손잡이는 ↑↓.
   ────────────────────────────────────────────────────────────── */

export type CanvasField = {
  fieldKey: string;
  defaultLabel: string;
  label: string;
  type: string;
  group: string;
  sourceHeader: string | null;
  width: number;
  rows?: number;
  hidden: boolean;
  addedByOffice: boolean;
  protectedField: boolean;
};

const WIDTH_LABEL: Record<number, string> = { 1: '¼ 폭', 2: '½ 폭', 3: '¾ 폭', 4: '한 줄 전체' };
const TYPE_HINT: Record<string, string> = {
  short_text: '한 줄 글', long_text: '여러 줄 글', text: '한 줄 글', date: '날짜', integer: '숫자',
  money: '금액', boolean: '예·아니오', select: '고르기', code: '코드'
};
/** 사건 화면 textarea 한 줄 높이에 가깝게 */
const ROW_PX = 22;
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export function TemplateCanvas({
  fields,
  onPatch,
  onMove
}: {
  fields: CanvasField[];
  onPatch: (fieldKey: string, change: Partial<CanvasField>) => void;
  /** from 칸을 to 칸 자리로 옮긴다. 같은 묶음 안에서만 부른다 */
  onMove: (fromKey: string, toKey: string) => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const [dragKey, setDragKey] = useState<string | null>(null);
  const [overKey, setOverKey] = useState<string | null>(null);

  const groupName = (field: CanvasField) => field.group || '기타';
  const groups = [...new Set(fields.map(groupName))];
  const groupOfKey = (key: string) => {
    const found = fields.find((field) => field.fieldKey === key);
    return found ? groupName(found) : '';
  };

  /** 끌기를 한 손잡이에 붙잡아 두고, 놓으면 푼다 */
  const track = (handle: HTMLElement, pointerId: number, onMoveTo: (event: globalThis.PointerEvent) => void) => {
    handle.setPointerCapture(pointerId);
    const stop = () => {
      handle.removeEventListener('pointermove', onMoveTo);
      handle.removeEventListener('pointerup', stop);
      handle.removeEventListener('pointercancel', stop);
    };
    handle.addEventListener('pointermove', onMoveTo);
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
  };

  const resizeWidth = (event: PointerEvent<HTMLSpanElement>, field: CanvasField) => {
    event.preventDefault();
    event.stopPropagation();
    const handle = event.currentTarget;
    const cell = handle.parentElement;
    const grid = cell?.parentElement;
    if (!cell || !grid) return;
    const gap = parseFloat(getComputedStyle(grid).columnGap) || 0;
    const column = (grid.getBoundingClientRect().width - gap * 3) / 4;
    const startX = event.clientX;
    const startPx = cell.getBoundingClientRect().width;
    let last = field.width;
    track(handle, event.pointerId, (move) => {
      const next = clamp(Math.round((startPx + (move.clientX - startX) + gap) / (column + gap)), 1, 4);
      if (next !== last) { last = next; onPatch(field.fieldKey, { width: next }); }
    });
  };

  const resizeRows = (event: PointerEvent<HTMLSpanElement>, field: CanvasField) => {
    event.preventDefault();
    event.stopPropagation();
    const startY = event.clientY;
    const startRows = field.rows ?? 3;
    let last = startRows;
    track(event.currentTarget, event.pointerId, (move) => {
      const next = clamp(startRows + Math.round((move.clientY - startY) / ROW_PX), 2, 12);
      if (next !== last) { last = next; onPatch(field.fieldKey, { rows: next }); }
    });
  };

  const keyWidth = (event: KeyboardEvent<HTMLSpanElement>, field: CanvasField) => {
    const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    onPatch(field.fieldKey, { width: clamp(field.width + step, 1, 4) });
  };

  const keyRows = (event: KeyboardEvent<HTMLSpanElement>, field: CanvasField) => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (!step) return;
    event.preventDefault();
    onPatch(field.fieldKey, { rows: clamp((field.rows ?? 3) + step, 2, 12) });
  };

  const endDrag = () => { setDragKey(null); setOverKey(null); };

  return (
    <div className="tpl-canvas">
      {groups.map((group) => {
        const inGroup = fields.filter((field) => groupName(field) === group);
        const visible = inGroup.filter((field) => !field.hidden);
        const hidden = inGroup.filter((field) => field.hidden);
        return (
          <section className="tpl-group" key={group}>
            <header><b>{group}</b><small>보이는 칸 {visible.length} / {inGroup.length}</small></header>
            <div className="field-grid case-form-grid tpl-grid">
              {visible.map((field) => {
                const width = clamp(field.width || 1, 1, 4);
                const rows = field.rows ?? 3;
                const tall = field.type === 'long_text';
                return (
                  <div
                    key={field.fieldKey}
                    className={`tpl-cell field-w${width}${overKey === field.fieldKey ? ' drag-over' : ''}${dragKey === field.fieldKey ? ' dragging' : ''}`}
                    onDragOver={(event) => {
                      if (dragKey && dragKey !== field.fieldKey && groupOfKey(dragKey) === group) {
                        event.preventDefault();
                        setOverKey(field.fieldKey);
                      }
                    }}
                    onDragLeave={() => setOverKey((key) => (key === field.fieldKey ? null : key))}
                    onDrop={(event) => {
                      event.preventDefault();
                      if (dragKey && dragKey !== field.fieldKey && groupOfKey(dragKey) === group) onMove(dragKey, field.fieldKey);
                      endDrag();
                    }}
                  >
                    <div className="tpl-cell-head">
                      <span
                        className="tpl-grip"
                        draggable
                        title="끌어서 순서 바꾸기"
                        onDragStart={(event) => {
                          event.dataTransfer.effectAllowed = 'move';
                          event.dataTransfer.setData('text/plain', field.fieldKey);
                          setDragKey(field.fieldKey);
                        }}
                        onDragEnd={endDrag}
                      >
                        <GripVertical aria-hidden="true" />
                      </span>
                      {editing === field.fieldKey ? (
                        <input
                          className="tpl-label-input"
                          autoFocus
                          defaultValue={field.label}
                          maxLength={80}
                          aria-label={`${field.defaultLabel} 칸 이름`}
                          onBlur={(event) => {
                            const value = event.target.value.trim();
                            if (value && value !== field.label) onPatch(field.fieldKey, { label: value });
                            setEditing(null);
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter') event.currentTarget.blur();
                            if (event.key === 'Escape') setEditing(null);
                          }}
                        />
                      ) : (
                        <button
                          type="button"
                          className="tpl-label"
                          disabled={field.protectedField}
                          title={field.protectedField ? '보호 등급 칸이라 이름을 바꿀 수 없습니다' : '눌러서 이름 고치기'}
                          onClick={() => setEditing(field.fieldKey)}
                        >
                          {field.label}
                        </button>
                      )}
                      <button
                        type="button"
                        className="tpl-eye"
                        aria-label={`${field.label} 숨기기`}
                        title="숨기기"
                        onClick={() => onPatch(field.fieldKey, { hidden: true })}
                      >
                        <EyeOff aria-hidden="true" />
                      </button>
                    </div>
                    <div className={`tpl-sample${tall ? ' tall' : ''}`} style={tall ? { height: rows * ROW_PX } : undefined}>
                      {TYPE_HINT[field.type] ?? '입력'}
                    </div>
                    <span className="tpl-meta">
                      {WIDTH_LABEL[width]}
                      {tall ? ` · ${rows}줄` : ''}
                      {field.sourceHeader ? ` · 엑셀 「${field.sourceHeader}」` : ''}
                      {field.addedByOffice ? ' · 사무소 추가' : ''}
                      {!field.addedByOffice && field.label !== field.defaultLabel ? ` · 원래 「${field.defaultLabel}」` : ''}
                    </span>
                    <span
                      className="tpl-resize-x"
                      role="slider"
                      tabIndex={0}
                      aria-label={`${field.label} 폭`}
                      aria-valuemin={1}
                      aria-valuemax={4}
                      aria-valuenow={width}
                      aria-valuetext={WIDTH_LABEL[width]}
                      title="끌어서 폭 조정"
                      onPointerDown={(event) => resizeWidth(event, field)}
                      onKeyDown={(event) => keyWidth(event, field)}
                    />
                    {tall && (
                      <span
                        className="tpl-resize-y"
                        role="slider"
                        tabIndex={0}
                        aria-label={`${field.label} 높이`}
                        aria-valuemin={2}
                        aria-valuemax={12}
                        aria-valuenow={rows}
                        aria-valuetext={`${rows}줄`}
                        title="끌어서 높이 조정"
                        onPointerDown={(event) => resizeRows(event, field)}
                        onKeyDown={(event) => keyRows(event, field)}
                      />
                    )}
                  </div>
                );
              })}
              {visible.length === 0 && <p className="tpl-empty">이 묶음의 칸을 모두 숨겼습니다. 아래에서 다시 꺼낼 수 있습니다.</p>}
            </div>
            {hidden.length > 0 && (
              <div className="tpl-hidden">
                <span>숨긴 칸</span>
                {hidden.map((field) => (
                  <button type="button" key={field.fieldKey} title="눌러서 다시 보이기" onClick={() => onPatch(field.fieldKey, { hidden: false })}>
                    <Eye aria-hidden="true" />{field.label}
                  </button>
                ))}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}
