// 顶部工具标签：图解工程包 / 手染线预览。
// 两个工具互不影响：切换只是显示 / 隐藏，图解那边的工程和手染线那边的照片、框选都留在原处。
// 手染线预览第一次打开时才加载（iframe），不拖慢 Studio 首次打开。
import { $ } from './ui.js';

const TOOLS = ['chart', 'yarn'];

export function currentTool() { return document.body.dataset.tool || 'chart'; }

export function setupTabs({ yarnUrl = './yarn.html' } = {}) {
  const pane = $('#yarn-pane');
  let frame = null;

  function show(tool, { push = true } = {}) {
    if (!TOOLS.includes(tool)) tool = 'chart';
    document.body.dataset.tool = tool;
    for (const b of document.querySelectorAll('.tool-tabs [role=tab]')) {
      const on = b.dataset.tool === tool;
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.tabIndex = on ? 0 : -1;
    }
    $('#layout').hidden = tool !== 'chart';
    pane.hidden = tool !== 'yarn';
    if (tool === 'yarn' && !frame) {
      frame = document.createElement('iframe');
      frame.id = 'yarn-frame';
      frame.title = '手染线预览';
      frame.src = yarnUrl;
      pane.appendChild(frame);
    }
    if (push) history.replaceState(null, '', tool === 'yarn' ? '#yarn' : location.pathname + location.search);
  }

  for (const b of document.querySelectorAll('.tool-tabs [role=tab]')) {
    b.addEventListener('click', () => show(b.dataset.tool));
    b.addEventListener('keydown', e => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      const i = TOOLS.indexOf(b.dataset.tool), next = TOOLS[(i + (e.key === 'ArrowRight' ? 1 : TOOLS.length - 1)) % TOOLS.length];
      show(next); document.querySelector(`.tool-tabs [data-tool=${next}]`).focus();
    });
  }
  show(location.hash === '#yarn' ? 'yarn' : 'chart', { push: false });
  window.addEventListener('hashchange', () => show(location.hash === '#yarn' ? 'yarn' : 'chart', { push: false }));
  return { show, frame: () => frame };
}
