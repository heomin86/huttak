// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BAR_HEIGHT_PX,
  PageOverlay,
  topChromeOffset,
  uiShadow,
  type OverlayLabels,
  type TopChromeMetrics,
} from '@/dom/overlay';

const labels: OverlayLabels = {
  original: '원문',
  chromeNote: 'Chrome',
  machine: '기계 번역',
  selectionPending: '번역 중',
  selectionFailed: '실패',
  selectionTitle: '선택',
  selectionIcon: '선택 번역',
  close: '닫기',
  bilingualOn: '대역',
  replaceOn: '치환',
  barLabel: '번역 상태',
  barProgress: (done, total) => `${String(done)} / ${String(total)}`,
  barRate: (tokens, segments) => `${tokens} 토큰/초 · ${segments} 구간/초`,
  barDone: '게시글만 번역했습니다.',
  barPartial: (blocks) => `${String(blocks)}`,
  barOriginal: '원문으로 되돌리기',
  barAlways: '이 사이트를 항상 번역합니다',
  barAlwaysOn: '이 사이트는 항상 번역합니다.',
};

function metrics(overrides: Partial<TopChromeMetrics> = {}): TopChromeMetrics {
  return {
    ours: false,
    ancestorPinned: false,
    position: 'fixed',
    topPx: 0,
    bottomPx: null,
    rectTop: 0,
    rectWidth: 720,
    rectHeight: 53,
    viewportWidth: 1280,
    viewportHeight: 800,
    tag: 'header',
    role: 'banner',
    ...overrides,
  };
}

interface ChromeBox {
  position: string;
  top: string;
  bottom: string;
  rect: DOMRect;
}

function installChromeLayout(boxes: Map<HTMLElement, ChromeBox>): () => void {
  const view = document.defaultView;
  if (!view) throw new Error('missing window');
  const realStyle = view.getComputedStyle.bind(view);
  const realRect = HTMLElement.prototype.getBoundingClientRect;
  const styleSpy = vi.spyOn(view, 'getComputedStyle').mockImplementation((element) => {
    const box = element instanceof HTMLElement ? boxes.get(element) : undefined;
    if (!box) return realStyle(element);
    return {
      position: box.position,
      top: box.top,
      bottom: box.bottom,
      paddingTop: '0px',
    } as CSSStyleDeclaration;
  });
  const rectSpy = vi
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockImplementation(function (this: HTMLElement) {
      return boxes.get(this)?.rect ?? realRect.call(this);
    });
  return () => {
    styleSpy.mockRestore();
    rectSpy.mockRestore();
  };
}

function show(overlay: PageOverlay): void {
  overlay.showBar({
    text: '게시글만 번역했습니다. · 102.3 토큰/초 · 4.7 구간/초',
    original: '원문으로 되돌리기',
    always: '이 사이트는 항상 번역합니다.',
    alwaysEnabled: true,
  });
}

describe('topChromeOffset', () => {
  it('places a fixed top menu just below the translate bar', () => {
    expect(topChromeOffset(metrics())).toEqual({ topPx: BAR_HEIGHT_PX });
  });

  it('places x.com column tabs below the bar without resizing them', () => {
    expect(
      topChromeOffset(
        metrics({
          tag: 'div',
          role: null,
          position: 'sticky',
          rectTop: 0,
          rectWidth: 600,
          rectHeight: 53,
        }),
      ),
    ).toEqual({ topPx: BAR_HEIGHT_PX });
  });

  it('shrinks a fixed sidebar that fills the viewport', () => {
    expect(
      topChromeOffset(
        metrics({
          rectWidth: 275,
          rectHeight: 800,
          bottomPx: null,
        }),
      ),
    ).toEqual({ topPx: BAR_HEIGHT_PX, heightPx: 760 });
  });

  it('keeps a top-and-bottom fixed shell sized by its bottom edge', () => {
    expect(
      topChromeOffset(
        metrics({
          tag: 'div',
          role: null,
          rectWidth: 1280,
          rectHeight: 800,
          bottomPx: 0,
        }),
      ),
    ).toEqual({ topPx: BAR_HEIGHT_PX });
  });

  it('leaves nested chrome, extension UI, and boxes that are not on the top edge', () => {
    expect(topChromeOffset(metrics({ ancestorPinned: true }))).toBeNull();
    expect(topChromeOffset(metrics({ ours: true }))).toBeNull();
    expect(topChromeOffset(metrics({ position: 'absolute' }))).toBeNull();
    expect(topChromeOffset(metrics({ topPx: 12 }))).toBeNull();
    expect(topChromeOffset(metrics({ rectTop: 80 }))).toBeNull();
    expect(
      topChromeOffset(
        metrics({
          tag: 'button',
          role: null,
          rectWidth: 26,
          rectHeight: 26,
        }),
      ),
    ).toBeNull();
  });

  it('treats a one-pixel negative sticky offset as pinned to the top', () => {
    expect(topChromeOffset(metrics({ position: 'sticky', topPx: -1 }))).toEqual({
      topPx: BAR_HEIGHT_PX,
    });
  });
});

describe('translate bar placement', () => {
  const overlays: PageOverlay[] = [];
  let restoreLayout: (() => void) | null = null;

  afterEach(() => {
    restoreLayout?.();
    restoreLayout = null;
    for (const overlay of overlays) overlay.destroy();
    overlays.length = 0;
    document.body.innerHTML = '';
    document.documentElement.style.paddingTop = '';
  });

  it('keeps the bar on the top edge and pushes a fixed site header below it', () => {
    const header = document.createElement('header');
    header.setAttribute('role', 'banner');
    document.body.append(header);
    const viewportHeight = document.defaultView?.innerHeight || 800;
    restoreLayout = installChromeLayout(
      new Map([
        [
          header,
          {
            position: 'fixed',
            top: '0px',
            bottom: 'auto',
            rect: new DOMRect(0, 0, 720, 53),
          },
        ],
      ]),
    );
    const overlay = new PageOverlay(document, labels);
    overlays.push(overlay);

    show(overlay);

    const bar = document.querySelector('sakutto-bar');
    expect(bar).toBeInstanceOf(HTMLElement);
    expect((bar as HTMLElement).style.top).toBe('0px');
    expect((bar as HTMLElement).style.position).toBe('fixed');
    expect(uiShadow(bar)?.textContent).toContain('게시글만 번역했습니다.');
    expect(uiShadow(bar)?.textContent).toContain('102.3 토큰/초 · 4.7 구간/초');
    expect(uiShadow(bar)?.textContent).toContain('원문으로 되돌리기');
    expect(uiShadow(bar)?.textContent).toContain('이 사이트는 항상 번역합니다.');
    expect(header.style.getPropertyValue('top')).toBe(`${String(BAR_HEIGHT_PX)}px`);
    expect(header.style.getPropertyPriority('top')).toBe('important');
    expect(header.style.getPropertyValue('height')).toBe('');
    expect(document.documentElement.style.paddingTop).toBe(`${String(BAR_HEIGHT_PX)}px`);
    expect(viewportHeight).toBeGreaterThan(0);

    header.style.removeProperty('top');
    document.dispatchEvent(new Event('scroll', { bubbles: true }));
    expect(header.style.getPropertyValue('top')).toBe(`${String(BAR_HEIGHT_PX)}px`);

    overlay.hideBar();
    expect(header.style.getPropertyValue('top')).toBe('');
    expect(header.style.getPropertyPriority('top')).toBe('');
    expect(document.documentElement.style.paddingTop).toBe('');
    expect((bar as HTMLElement).hidden).toBe(true);
  });

  it('shifts a fixed rail and sticky tabs, but not a header inside an already shifted shell', () => {
    const shell = document.createElement('div');
    const header = document.createElement('header');
    header.setAttribute('role', 'banner');
    header.textContent = 'Home';
    shell.append(header);
    const rail = document.createElement('nav');
    const tabs = document.createElement('div');
    tabs.setAttribute('role', 'navigation');
    document.body.append(shell, rail, tabs);

    const view = document.defaultView;
    const viewportHeight = view?.innerHeight || 800;
    const viewportWidth = view?.innerWidth || 1280;
    restoreLayout = installChromeLayout(
      new Map([
        [
          shell,
          {
            position: 'fixed',
            top: '0px',
            bottom: '0px',
            rect: new DOMRect(0, 0, viewportWidth, viewportHeight),
          },
        ],
        [
          header,
          {
            position: 'sticky',
            top: '0px',
            bottom: 'auto',
            rect: new DOMRect(0, 0, viewportWidth, 53),
          },
        ],
        [
          rail,
          {
            position: 'fixed',
            top: '0px',
            bottom: 'auto',
            rect: new DOMRect(0, 0, 88, viewportHeight),
          },
        ],
        [
          tabs,
          {
            position: 'sticky',
            top: '0px',
            bottom: 'auto',
            rect: new DOMRect(300, 0, 600, 53),
          },
        ],
      ]),
    );
    const overlay = new PageOverlay(document, labels);
    overlays.push(overlay);

    show(overlay);

    expect(shell.style.getPropertyValue('top')).toBe(`${String(BAR_HEIGHT_PX)}px`);
    expect(shell.style.getPropertyValue('height')).toBe('');
    expect(header.style.getPropertyValue('top')).toBe('');
    expect(rail.style.getPropertyValue('top')).toBe(`${String(BAR_HEIGHT_PX)}px`);
    expect(rail.style.getPropertyValue('height')).toBe(
      `${String(viewportHeight - BAR_HEIGHT_PX)}px`,
    );
    expect(tabs.style.getPropertyValue('top')).toBe(`${String(BAR_HEIGHT_PX)}px`);
    expect(tabs.style.getPropertyValue('height')).toBe('');

    overlay.hideBar();
    expect(shell.style.getPropertyValue('top')).toBe('');
    expect(rail.style.getPropertyValue('top')).toBe('');
    expect(rail.style.getPropertyValue('height')).toBe('');
    expect(tabs.style.getPropertyValue('top')).toBe('');
  });

  it('keeps the shift after the site replaces or restyles the header', async () => {
    const header = document.createElement('header');
    header.setAttribute('role', 'banner');
    const menu = document.createElement('div');
    document.body.append(header, menu);
    const box = {
      position: 'fixed',
      top: '0px',
      bottom: 'auto',
      rect: new DOMRect(0, 0, 720, 53),
    };
    const menuBox: ChromeBox = {
      position: 'sticky',
      top: '0px',
      bottom: 'auto',
      rect: new DOMRect(300, 0, 600, 53),
    };
    const boxes = new Map<HTMLElement, ChromeBox>([
      [header, box],
      [menu, menuBox],
    ]);
    restoreLayout = installChromeLayout(boxes);
    const overlay = new PageOverlay(document, labels);
    overlays.push(overlay);
    const hit = { current: menu };
    const originalFromPoint = document.elementsFromPoint?.bind(document) ?? null;
    document.elementsFromPoint = () => [hit.current];

    try {
      show(overlay);
      expect(header.style.getPropertyValue('top')).toBe(`${String(BAR_HEIGHT_PX)}px`);
      expect(header.style.getPropertyPriority('top')).toBe('important');
      expect(menu.style.getPropertyValue('top')).toBe(`${String(BAR_HEIGHT_PX)}px`);

      // X rewrites the inline style on a later render. Nothing has scrolled.
      await Promise.resolve();
      header.setAttribute('style', 'top: 0px;');
      await Promise.resolve();
      expect(header.style.getPropertyValue('top')).toBe(`${String(BAR_HEIGHT_PX)}px`);
      expect(header.style.getPropertyPriority('top')).toBe('important');

      // X remounts the menu. The new node never received the first write.
      const replacement = document.createElement('header');
      replacement.setAttribute('role', 'banner');
      boxes.set(replacement, box);
      header.replaceWith(replacement);
      await Promise.resolve();
      expect(replacement.style.getPropertyValue('top')).toBe(`${String(BAR_HEIGHT_PX)}px`);
      expect(replacement.style.getPropertyPriority('top')).toBe('important');

      replacement.setAttribute('style', 'top: 0px;');
      await Promise.resolve();
      expect(replacement.style.getPropertyValue('top')).toBe(`${String(BAR_HEIGHT_PX)}px`);

      // Column tabs are a plain sticky div. Replacing that node has to land
      // under the bar too, not only a semantic header.
      const nextMenu = document.createElement('div');
      boxes.set(nextMenu, menuBox);
      hit.current = nextMenu;
      menu.replaceWith(nextMenu);
      await Promise.resolve();
      expect(nextMenu.style.getPropertyValue('top')).toBe(`${String(BAR_HEIGHT_PX)}px`);
      expect(nextMenu.style.getPropertyPriority('top')).toBe('important');

      overlay.hideBar();
      expect(replacement.style.getPropertyValue('top')).toBe('');
      expect(replacement.style.getPropertyPriority('top')).toBe('');
      expect(nextMenu.style.getPropertyValue('top')).toBe('');

      const later = document.createElement('header');
      later.setAttribute('role', 'banner');
      boxes.set(later, box);
      replacement.replaceWith(later);
      later.setAttribute('style', 'top: 0px;');
      await Promise.resolve();
      expect(later.style.getPropertyValue('top')).toBe('0px');
      expect(later.style.getPropertyPriority('top')).toBe('');
    } finally {
      if (originalFromPoint) document.elementsFromPoint = originalFromPoint;
      else Reflect.deleteProperty(document, 'elementsFromPoint');
    }
  });

  it('does not move an in-flow header or a small fixed control', () => {
    const header = document.createElement('header');
    const icon = document.createElement('button');
    document.body.append(header, icon);
    restoreLayout = installChromeLayout(
      new Map([
        [
          header,
          {
            position: 'static',
            top: 'auto',
            bottom: 'auto',
            rect: new DOMRect(0, 0, 720, 53),
          },
        ],
        [
          icon,
          {
            position: 'fixed',
            top: '0px',
            bottom: 'auto',
            rect: new DOMRect(1200, 0, 26, 26),
          },
        ],
      ]),
    );
    const overlay = new PageOverlay(document, labels);
    overlays.push(overlay);

    show(overlay);

    expect(header.style.getPropertyValue('top')).toBe('');
    expect(icon.style.getPropertyValue('top')).toBe('');
    expect(document.documentElement.style.paddingTop).toBe(`${String(BAR_HEIGHT_PX)}px`);
  });
});
