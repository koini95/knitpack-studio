// 小控件：页面内对话框、分段按钮、转义。所有选择都用写明含义的按钮，不用浏览器自带的弹窗。
export const $ = sel => document.querySelector(sel);
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/**
 * 对话框。actions = [{ value, label, kind?:'primary'|'danger' }]，返回所选的 value；Esc 返回 null。
 */
export function dialog({ title, html = '', actions = [{ value: null, label: '关闭' }] }) {
  const d = $('#modal');
  if (d.open) d.close();
  d.innerHTML = `<h3>${esc(title)}</h3><div class="dlg-body">${html}</div>
    <menu>${actions.map((a, i) => `<button class="btn ${a.kind || ''}" data-act="${i}">${esc(a.label)}</button>`).join('')}</menu>`;
  d.showModal();
  return new Promise(resolve => {
    let value = null;
    d.querySelectorAll('[data-act]').forEach(b => b.onclick = () => { value = actions[b.dataset.act].value; d.close(); });
    d.addEventListener('close', () => resolve(value), { once: true });
  });
}

/** 分段按钮。options = [[value, label, title?]]。点击由 bindSegs 处理。 */
export function seg(name, options, value, label = '') {
  return `<div class="seg" role="radiogroup" aria-label="${esc(label || name)}" data-seg="${name}">${options.map(([v, text, title]) =>
    `<button type="button" role="radio" aria-checked="${v === value}" class="${v === value ? 'on' : ''}" data-v="${esc(v)}" ${title ? `title="${esc(title)}"` : ''}>${esc(text)}</button>`).join('')}</div>`;
}

/** handlers = { name: value => … }；没有 handler 的分段只切换显示，用 segValue 读。 */
export function bindSegs(root, handlers = {}) {
  root.querySelectorAll('[data-seg]').forEach(s => s.addEventListener('click', e => {
    const b = e.target.closest('[data-v]');
    if (!b) return;
    s.querySelectorAll('[data-v]').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', x === b); });
    handlers[s.dataset.seg]?.(b.dataset.v);
  }));
}
export const segValue = (root, name) => root.querySelector(`[data-seg="${name}"] .on`)?.dataset.v;

// ---------- 重画时保住焦点，也不吞掉正在进行的点击 ----------
let pointerDown = false, waiting = null;
window.addEventListener('pointerdown', () => { pointerDown = true; }, true);
const release = () => { pointerDown = false; if (waiting) setTimeout(() => { const f = waiting; waiting = null; f?.(); }, 0); };
window.addEventListener('pointerup', release, true);
window.addEventListener('pointercancel', release, true);

/** 输入框失焦触发的重画若落在按下和松开鼠标之间，会把按钮换掉、点击丢失：等松开再画。 */
export function whenIdle(fn) {
  if (!pointerDown) return fn();
  const prev = waiting;
  waiting = () => { prev?.(); fn(); };
}

export function keepFocus(root, fn) {
  const a = document.activeElement;
  let sel = null, pos = null;
  if (a && root.contains(a)) {
    if (a.id) sel = '#' + a.id;
    else {
      const attrs = [...a.attributes].filter(x => x.name.startsWith('data-')).map(x => `[${x.name}="${CSS.escape(x.value)}"]`).join('');
      const tr = a.closest('tr[data-i]');
      if (attrs) sel = (tr ? `tr[data-i="${tr.dataset.i}"] ` : '') + attrs;
    }
    try { pos = [a.selectionStart, a.selectionEnd]; } catch { /* 数字框没有光标位置 */ }
  }
  const top = root.scrollTop;
  fn();
  root.scrollTop = top;
  const b = sel && root.querySelector(sel);
  if (b) { b.focus({ preventScroll: true }); if (pos?.[0] != null) try { b.setSelectionRange(...pos); } catch { /* 同上 */ } }
}
