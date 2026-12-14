import { setTimeout as pause } from 'node:timers/promises';

// 只检查当前渲染的元素。虚拟表格在滚动时可能暂时禁止整片表身接收点击。
function visiblePoint(element, center) {
  if (center) element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
  const box = element.getBoundingClientRect();
  if (!box.width || !box.height || !element.isConnected ||
      element.closest(':disabled,[aria-disabled="true"],[inert]')) return null;
  if (box.bottom <= 0 || box.top >= innerHeight || box.right <= 0 || box.left >= innerWidth) {
    element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' });
    return null;
  }
  // 固定列可能只挡住按钮中心。偏移量相对 Playwright 使用的内边距框。
  for (const fraction of [0.5, 0.25, 0.75, 0.1, 0.9]) {
    const x = box.width * fraction;
    const y = box.height / 2;
    if (!element.contains(document.elementFromPoint(box.left + x, box.top + y))) continue;
    return {
      bounds: [box.left, box.top, box.width, box.height],
      position: fraction === 0.5 ? undefined : { x: x - element.clientLeft, y: y - element.clientTop },
    };
  }
  return null;
}

export class ReadTargetTimeout extends Error {}

// 只在点击前重试。分页请求可能已经送达，不能因等待响应超时再次翻页。
export async function clickWhenStable(locator, { timeout = 8000, center = false } = {}) {
  const deadline = performance.now() + timeout;
  const remaining = () => Math.ceil(deadline - performance.now());
  let previous;
  let repositioned = false;
  while (remaining() > 0) {
    let point;
    try {
      point = await locator.evaluate(visiblePoint, center, { timeout: Math.max(1, remaining()) });
    } catch (error) {
      if (error.name !== 'TimeoutError') throw error;
      break;
    }
    center = false;
    if (!point && !repositioned && remaining() < timeout - 500) {
      center = true;
      repositioned = true;
    }
    const signature = point && JSON.stringify(point);
    if (signature && signature === previous && remaining() > 0) {
      await locator.click({ position: point.position, timeout: Math.max(1, remaining()) });
      return;
    }
    previous = signature;
    await pause(Math.min(120, Math.max(0, remaining())));
  }
  throw new ReadTargetTimeout('等待只读按钮位置稳定且可点击超时，未发出点击');
}
