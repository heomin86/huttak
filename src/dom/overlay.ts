import type { EngineKind } from '@/engine/types';
import { MARK_BACKGROUND, MARK_PATHS } from './mark.generated';

export interface OverlayLabels {
  original: string;
  chromeNote: string;
  /** Footnote for a line written by the llama.cpp server on this computer. */
  localNote?: string | undefined;
  machine: string;
  selectionPending: string;
  selectionFailed: string;
  selectionTitle: string;
  selectionIcon: string;
  close: string;
  bilingualOn: string;
  replaceOn: string;
  barLabel: string;
  barProgress: (done: number, total: number) => string;
  barRate: (tokens: string, segments: string) => string;
  barDone: string;
  /** Shown when some source prose had no translatable segment. */
  barPartial: (blocks: number) => string;
  barPostProgress?: (done: number, total: number) => string;
  barPostDone?: string;
  barPostPartial?: (blocks: number) => string;
  postNotFound?: string;
  barOriginal: string;
  barAlways: string;
  barAlwaysOn: string;
}

/**
 * Replace mode rewrites the block's own text nodes, so the translation inherits the
 * page's own color and weight. Nothing here may lower contrast: an opacity on the
 * block would fade the page's text as well, and a `color-mix` on the translated run
 * would paint it a lighter gray than the original.
 *
 * Bilingual mode adds a second line under the original. It keeps the host color and
 * is only slightly smaller, so it reads as body copy instead of a caption.
 */
const PAGE_STYLE = `
sakutto-line {
  display: block;
  margin: 0.2em 0 0.35em;
  color: inherit;
  font: inherit;
  line-height: 1.55;
  white-space: pre-line;
}
/*
 * Older builds painted a "quick translation" badge next to Chrome drafts. Nothing renders
 * that badge any more, so there is no rule for it: translated text is never captioned.
 */
/*
 * [data-sakutto-pending="1"] has no rule on purpose. It used to fade the whole block to
 * 58% and shimmer down to 32%, so every block that PLaMo had not finished — and, because
 * the attribute could outlive a retried block, some that it had — read as pale gray
 * instead of Japanese. Progress is already shown by the status bar and by text that fills
 * in. It must not paint opacity 1 either: that would override a host that dims its own
 * text (disabled rows, carousel slides at opacity 0) and make content the page meant to
 * hide appear as soon as a block starts streaming.
 */
sakutto-status {
  position: fixed;
  z-index: 2147483646;
  left: 16px;
  bottom: 16px;
  max-width: min(360px, calc(100vw - 32px));
  padding: 8px 12px;
  border-radius: 10px;
  border: 1px solid #d5dde6;
  background: #ffffff;
  color: #18202d;
  font: 12px/1.45 "Segoe UI", "Hiragino Sans", "Noto Sans JP", sans-serif;
  box-shadow: 0 8px 24px rgb(15 23 32 / 16%);
}
@media (prefers-color-scheme: dark) {
  sakutto-status {
    border-color: #2d3947;
    background: #151b23;
    color: #edf1f6;
  }
}
`;

const BUBBLE_STYLE = `
:host { all: initial; }
.card {
  box-sizing: border-box;
  max-width: min(360px, 70vw);
  padding: 8px 10px;
  border-radius: 10px;
  border: 1px solid #d5dde6;
  background: #ffffff;
  color: #18202d;
  font: 12px/1.45 "Segoe UI", "Hiragino Sans", "Noto Sans JP", sans-serif;
  box-shadow: 0 8px 24px rgb(15 23 32 / 16%);
}
.kicker {
  margin: 0 0 4px;
  color: #5b6675;
  font-size: 10px;
  font-weight: 700;
  letter-spacing: 0.04em;
}
.body {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.note {
  margin: 6px 0 0;
  color: #5b6675;
  font-size: 10px;
}
button {
  margin-top: 8px;
  padding: 4px 8px;
  border: 0;
  border-radius: 6px;
  background: #0e7490;
  color: #ffffff;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}
button:focus-visible { outline: 2px solid #0e7490; outline-offset: 2px; }
@media (prefers-color-scheme: dark) {
  .card {
    border-color: #2d3947;
    background: #151b23;
    color: #edf1f6;
    box-shadow: 0 8px 24px rgb(0 0 0 / 35%);
  }
  .kicker, .note { color: #b7c2cf; }
  button { background: #67e8f9; color: #062a33; }
}
@media (prefers-reduced-motion: reduce) {
  .card { transition: none; }
}
`;

const ICON_STYLE = `
:host { all: initial; }
button {
  box-sizing: border-box;
  display: block;
  width: 26px;
  height: 26px;
  padding: 0;
  border: 1px solid rgb(255 255 255 / 88%);
  border-radius: 7px;
  background: #101828;
  box-shadow: 0 2px 8px rgb(15 23 32 / 28%);
  overflow: hidden;
  cursor: pointer;
  user-select: none;
}
button:hover,
button:focus-visible {
  border-color: #67e8f9;
}
button:focus-visible { outline: 2px solid #0e7490; outline-offset: 2px; }
svg { display: block; width: 26px; height: 26px; }
@media (prefers-reduced-motion: reduce) {
  button { transition: none; }
}
`;

/** Square control drawn beside a selection. Matches the shadow-DOM button. */
export const SELECTION_ICON_PX = 26;

/**
 * Puts the selection icon just outside the selection so the highlight stays readable.
 * The first choice is the end of the last line. A tight edge moves it below, then above.
 */
export function selectionIconBox(
  anchor: Pick<DOMRect, 'left' | 'top' | 'right' | 'bottom' | 'width' | 'height'>,
  viewport: { width: number; height: number },
): { left: number; top: number } {
  const size = SELECTION_ICON_PX;
  const gap = 6;
  const margin = 8;
  const width = Math.max(viewport.width, size + margin * 2);
  const height = Math.max(viewport.height, size + margin * 2);
  const overlaps = (left: number, top: number): boolean =>
    left < anchor.right &&
    left + size > anchor.left &&
    top < anchor.bottom &&
    top + size > anchor.top;

  let left = anchor.right + gap;
  let top = anchor.top + (anchor.height - size) / 2;

  if (left + size > width - margin || overlaps(left, top)) {
    left = anchor.right - size;
    top = anchor.bottom + gap;
  }
  if (top + size > height - margin) {
    const above = anchor.top - size - gap;
    top = above >= margin ? above : anchor.bottom + gap;
  }

  left = Math.min(Math.max(left, margin), width - size - margin);
  top = Math.min(Math.max(top, margin), height - size - margin);

  if (overlaps(left, top)) {
    const below = anchor.bottom + gap;
    const above = anchor.top - size - gap;
    if (below + size <= height - margin) top = below;
    else if (above >= margin) top = above;
    left = Math.min(Math.max(anchor.left, margin), width - size - margin);
    top = Math.min(Math.max(top, margin), height - size - margin);
  }

  return { left, top };
}

const SVG_NS = 'http://www.w3.org/2000/svg';

const uiShadows = new WeakMap<Element, ShadowRoot>();

/**
 * Shadow root of this extension's own UI.
 *
 * The root is closed. A page script can see the host element, and an open root would let
 * that script read it, rewrite the label, or click it. The content script keeps the root
 * here; the page's `shadowRoot` is null.
 */
export function uiShadow(host: Element | null | undefined): ShadowRoot | null {
  if (!host) return null;
  return uiShadows.get(host) ?? null;
}

function attachUiShadow(host: HTMLElement): ShadowRoot {
  const shadow = host.attachShadow({ mode: 'closed' });
  uiShadows.set(host, shadow);
  return shadow;
}

/**
 * Drawn with DOM constructors. `innerHTML` and `DOMParser.parseFromString` are
 * TrustedHTML sinks, so either one throws on pages that require Trusted Types
 * and the content script never attaches.
 */
function appendSelectionIcon(doc: Document, button: HTMLButtonElement): void {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 128 128');
  svg.setAttribute('aria-hidden', 'true');
  const rect = doc.createElementNS(SVG_NS, 'rect');
  rect.setAttribute('width', '128');
  rect.setAttribute('height', '128');
  rect.setAttribute('fill', MARK_BACKGROUND);
  svg.append(rect);
  for (const [d, fill] of MARK_PATHS) {
    const path = doc.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    path.setAttribute('fill', fill);
    path.setAttribute('fill-rule', 'evenodd');
    svg.append(path);
  }
  button.append(svg);
}

/** Height of the fixed translate bar. Site chrome pinned to the top is shifted by this. */
export const BAR_HEIGHT_PX = 40;

const BAR_STYLE = `
.bar {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  height: ${String(BAR_HEIGHT_PX)}px;
  padding: 0 12px;
  border-bottom: 1px solid #d5dde6;
  background: #ffffff;
  color: #18202d;
  font: 13px/1.4 "Segoe UI", "Hiragino Sans", "Noto Sans JP", sans-serif;
  box-shadow: 0 1px 0 rgb(15 23 32 / 8%);
}
.actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
button {
  border: 1px solid #c5d0dc;
  border-radius: 999px;
  background: #f7f9fb;
  color: inherit;
  font: inherit;
  padding: 2px 10px;
  cursor: pointer;
}
button:disabled {
  opacity: 0.7;
  cursor: default;
}
@media (prefers-color-scheme: dark) {
  .bar {
    border-bottom-color: #2d3947;
    background: #151b23;
    color: #edf1f6;
  }
  button {
    border-color: #3c4b5e;
    background: #1d2631;
  }
}
`;

export class PageOverlay {
  private readonly style: HTMLStyleElement;
  private readonly tipHost: HTMLElement;
  private readonly popHost: HTMLElement;
  private readonly iconHost: HTMLElement;
  private readonly iconButton: HTMLButtonElement;
  private readonly tipBody: HTMLElement;
  private readonly tipNote: HTMLElement;
  private readonly tipKicker: HTMLElement;
  private readonly popBody: HTMLElement;
  private readonly popNote: HTMLElement;
  private readonly popKicker: HTMLElement;
  private readonly popCard: HTMLElement;
  private readonly popButton: HTMLButtonElement;
  private readonly status: HTMLElement;
  private readonly bar: HTMLElement;
  private readonly barText: HTMLElement;
  private readonly barOriginal: HTMLButtonElement;
  private readonly barAlways: HTMLButtonElement;
  private labels: OverlayLabels;
  private returnFocus: HTMLElement | null = null;
  private onClose: (() => void) | null = null;
  private onSelectionIcon: (() => void) | null = null;
  private statusTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly doc: Document,
    labels: OverlayLabels,
  ) {
    this.labels = labels;
    this.style = doc.createElement('style');
    this.style.id = 'sakutto-style';
    this.style.textContent = PAGE_STYLE;
    (doc.head ?? doc.documentElement).append(this.style);

    this.tipHost = doc.createElement('sakutto-tip');
    this.popHost = doc.createElement('sakutto-pop');
    this.iconHost = doc.createElement('sakutto-select');
    for (const host of [this.tipHost, this.popHost, this.iconHost]) {
      host.setAttribute('translate', 'no');
      host.style.position = 'fixed';
      host.style.zIndex = '2147483646';
      host.hidden = true;
      host.style.display = 'none';
      doc.documentElement.append(host);
    }
    this.tipHost.style.pointerEvents = 'none';
    this.iconHost.style.width = `${String(SELECTION_ICON_PX)}px`;
    this.iconHost.style.height = `${String(SELECTION_ICON_PX)}px`;
    this.iconButton = this.mountSelectionIcon(this.iconHost);

    const tip = this.mountBubble(this.tipHost, false);
    const pop = this.mountBubble(this.popHost, true);
    this.tipBody = tip.body;
    this.tipNote = tip.note;
    this.tipKicker = tip.kicker;
    this.popBody = pop.body;
    this.popNote = pop.note;
    this.popKicker = pop.kicker;
    this.popCard = pop.card;
    this.popButton = pop.button;
    this.status = doc.createElement('sakutto-status');
    this.status.setAttribute('translate', 'no');
    this.status.setAttribute('role', 'status');
    this.status.hidden = true;
    doc.documentElement.append(this.status);

    this.bar = doc.createElement('sakutto-bar');
    this.bar.setAttribute('translate', 'no');
    this.bar.setAttribute('role', 'region');
    this.bar.setAttribute('aria-label', labels.barLabel);
    this.bar.hidden = true;
    this.bar.style.display = 'none';
    this.bar.style.position = 'fixed';
    this.bar.style.zIndex = '2147483646';
    // The bar stays on the top edge. Fixed and sticky site headers ignore padding on
    // <html>, so `holdTopChrome` moves that chrome down by the bar height instead of
    // letting this strip cover the page menu (x.com).
    this.bar.style.top = '0';
    this.bar.style.left = '0';
    this.bar.style.right = '0';
    this.bar.style.height = `${String(BAR_HEIGHT_PX)}px`;
    const shadow = attachUiShadow(this.bar);
    const style = doc.createElement('style');
    style.textContent = BAR_STYLE;
    const row = doc.createElement('div');
    row.className = 'bar';
    this.barText = doc.createElement('span');
    const actions = doc.createElement('span');
    actions.className = 'actions';
    this.barOriginal = doc.createElement('button');
    this.barOriginal.type = 'button';
    this.barOriginal.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.onOriginal();
    });
    this.barAlways = doc.createElement('button');
    this.barAlways.type = 'button';
    this.barAlways.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.onAlways();
    });
    actions.append(this.barOriginal, this.barAlways);
    row.append(this.barText, actions);
    shadow.append(style, row);
    doc.documentElement.append(this.bar);
  }

  private onOriginal: () => void = () => undefined;
  private onAlways: () => void = () => undefined;
  private pagePadding: string | null = null;
  private releaseChrome: (() => void) | null = null;

  private pageShift = 0;

  private reservePage(active: boolean): void {
    const root = this.doc.documentElement;
    const view = this.doc.defaultView;
    if (active) {
      if (this.pagePadding !== null) return;
      this.pagePadding = root.style.paddingTop;
      const before = readPadding(root);
      root.style.paddingTop = paddingWithBar(before);
      this.pageShift = Math.max(0, readPadding(root) - before);
      if (view && view.scrollY > 0 && this.pageShift > 0) view.scrollBy?.(0, this.pageShift);
      this.releaseChrome = holdTopChrome(this.doc);
      return;
    }
    this.releaseChrome?.();
    this.releaseChrome = null;
    if (this.pagePadding === null) return;
    const shift = this.pageShift;
    root.style.paddingTop = this.pagePadding;
    this.pagePadding = null;
    this.pageShift = 0;
    if (view && shift > 0 && view.scrollY > 0) view.scrollBy?.(0, -shift);
  }

  setBarActions(actions: { onOriginal: () => void; onAlways: () => void }): void {
    this.onOriginal = actions.onOriginal;
    this.onAlways = actions.onAlways;
  }

  setOnClose(handler: () => void): void {
    this.onClose = handler;
  }

  setOnSelectionIcon(handler: () => void): void {
    this.onSelectionIcon = handler;
  }

  setLabels(labels: OverlayLabels): void {
    this.labels = labels;
    this.tipKicker.textContent = labels.original;
    this.popKicker.textContent = labels.selectionTitle;
    this.popCard.setAttribute('aria-label', labels.selectionTitle);
    this.popButton.textContent = labels.close;
    this.iconButton.setAttribute('aria-label', labels.selectionIcon);
    this.iconButton.title = labels.selectionIcon;
    this.bar.setAttribute('aria-label', labels.barLabel);
  }

  showBar(state: { text: string; original: string; always: string; alwaysEnabled: boolean }): void {
    this.barText.textContent = state.text;
    this.barOriginal.textContent = state.original;
    this.barAlways.textContent = state.always;
    this.barAlways.disabled = !state.alwaysEnabled;
    this.bar.hidden = false;
    this.bar.style.display = 'block';
    this.reservePage(true);
  }

  hideBar(): void {
    this.bar.hidden = true;
    this.bar.style.display = 'none';
    this.reservePage(false);
  }

  showOriginal(
    anchor: Element,
    original: string,
    engine: EngineKind | null,
    point?: { x: number; y: number },
  ): void {
    this.tipBody.textContent = original;
    this.tipNote.textContent = this.noteFor(engine);
    const rect = point ? new DOMRect(point.x, point.y, 0, 0) : anchor.getBoundingClientRect();
    this.place(this.tipHost, rect, false);
  }

  private noteFor(engine: EngineKind | null): string {
    if (engine === 'chrome') return this.labels.chromeNote;
    if (engine === 'local') return this.labels.localNote ?? this.labels.machine;
    return this.labels.machine;
  }

  showStatus(text: string): void {
    this.status.textContent = text;
    this.status.hidden = false;
    if (this.statusTimer !== null) clearTimeout(this.statusTimer);
    this.statusTimer = setTimeout(() => {
      this.status.hidden = true;
      this.statusTimer = null;
    }, 2600);
  }

  hideOriginal(): void {
    this.tipHost.hidden = true;
    this.tipHost.style.display = 'none';
  }

  showSelection(
    anchor: DOMRect,
    text: string,
    engine: EngineKind | null,
    pending: boolean,
    lang?: string,
  ): void {
    const opening = this.popHost.hidden;
    this.popBody.textContent = pending ? this.labels.selectionPending : text;
    this.popBody.lang = lang ?? '';
    this.popNote.textContent = pending ? '' : this.noteFor(engine);
    this.place(this.popHost, anchor, true);
    if (!opening) return;
    const active = this.doc.activeElement;
    this.returnFocus = active instanceof HTMLElement ? active : null;
    this.popButton.focus();
  }

  hideSelection(): void {
    if (this.popHost.hidden && this.popHost.style.display === 'none') return;
    this.popHost.hidden = true;
    this.popHost.style.display = 'none';
    const back = this.returnFocus;
    this.returnFocus = null;
    back?.focus();
  }

  showSelectionIcon(anchor: DOMRect): void {
    this.iconButton.setAttribute('aria-label', this.labels.selectionIcon);
    this.iconButton.title = this.labels.selectionIcon;
    this.placeIcon(anchor);
  }

  moveSelectionIcon(anchor: DOMRect): void {
    if (!this.selectionIconVisible()) return;
    this.placeIcon(anchor);
  }

  hideSelectionIcon(): void {
    this.iconHost.hidden = true;
    this.iconHost.style.display = 'none';
  }

  selectionIconVisible(): boolean {
    return !this.iconHost.hidden && this.iconHost.style.display !== 'none';
  }

  moveSelection(anchor: DOMRect): void {
    if (this.popHost.hidden) return;
    this.place(this.popHost, anchor, true);
  }

  contains(node: Node): boolean {
    return (
      this.tipHost.contains(node) ||
      this.popHost.contains(node) ||
      this.iconHost.contains(node) ||
      this.bar === node ||
      this.bar.contains(node) ||
      uiShadow(this.tipHost)?.contains(node) === true ||
      uiShadow(this.popHost)?.contains(node) === true ||
      uiShadow(this.iconHost)?.contains(node) === true ||
      uiShadow(this.bar)?.contains(node) === true
    );
  }

  destroy(): void {
    if (this.statusTimer !== null) clearTimeout(this.statusTimer);
    this.style.remove();
    this.tipHost.remove();
    this.popHost.remove();
    this.iconHost.remove();
    this.status.remove();
    this.reservePage(false);
    this.bar.remove();
  }

  private mountSelectionIcon(host: HTMLElement): HTMLButtonElement {
    const shadow = attachUiShadow(host);
    const style = this.doc.createElement('style');
    style.textContent = ICON_STYLE;
    const button = this.doc.createElement('button');
    button.type = 'button';
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-label', this.labels.selectionIcon);
    button.title = this.labels.selectionIcon;
    appendSelectionIcon(this.doc, button);
    const keepSelection = (event: Event): void => {
      event.preventDefault();
      event.stopPropagation();
    };
    button.addEventListener('pointerdown', keepSelection);
    button.addEventListener('mousedown', keepSelection);
    button.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      this.onSelectionIcon?.();
    });
    shadow.append(style, button);
    return button;
  }

  private placeIcon(anchor: DOMRect): void {
    const view = this.doc.defaultView;
    const box = selectionIconBox(anchor, {
      width: view?.innerWidth ?? 800,
      height: view?.innerHeight ?? 600,
    });
    this.iconHost.hidden = false;
    this.iconHost.style.display = 'block';
    this.iconHost.style.left = `${String(Math.round(box.left))}px`;
    this.iconHost.style.top = `${String(Math.round(box.top))}px`;
  }

  private mountBubble(
    host: HTMLElement,
    selectable: boolean,
  ): {
    body: HTMLElement;
    note: HTMLElement;
    kicker: HTMLElement;
    card: HTMLElement;
    button: HTMLButtonElement;
  } {
    const shadow = attachUiShadow(host);
    const style = this.doc.createElement('style');
    style.textContent = BUBBLE_STYLE;
    const card = this.doc.createElement('div');
    card.className = 'card';
    card.setAttribute('role', selectable ? 'dialog' : 'tooltip');
    if (selectable) card.setAttribute('aria-label', this.labels.selectionTitle);

    const kicker = this.doc.createElement('p');
    kicker.className = 'kicker';
    kicker.textContent = selectable ? this.labels.selectionTitle : this.labels.original;

    const body = this.doc.createElement('p');
    body.className = 'body';
    if (selectable) body.setAttribute('aria-live', 'polite');
    const note = this.doc.createElement('p');
    note.className = 'note';
    card.append(kicker, body, note);

    const button = this.doc.createElement('button');
    button.type = 'button';
    button.textContent = this.labels.close;
    button.hidden = !selectable;
    if (selectable) {
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (this.onClose) this.onClose();
        else this.hideSelection();
      });
      card.append(button);
    }

    shadow.append(style, card);
    return { body, note, kicker, card, button };
  }

  private place(host: HTMLElement, rect: DOMRect, interactive: boolean): void {
    const view = this.doc.defaultView;
    const width = view?.innerWidth ?? 800;
    const height = view?.innerHeight ?? 600;
    host.style.pointerEvents = interactive ? 'auto' : 'none';
    host.style.display = 'block';
    host.hidden = false;
    const card = uiShadow(host)?.querySelector('.card');
    const cardWidth = card instanceof HTMLElement ? card.offsetWidth : 280;
    const cardHeight = card instanceof HTMLElement ? card.offsetHeight : 120;
    let left = rect.left;
    if (left + cardWidth > width - 8) left = width - cardWidth - 8;
    let top = rect.bottom + 16;
    if (top + cardHeight > height - 8) top = Math.max(8, rect.top - cardHeight - 16);
    host.style.left = `${Math.max(8, left)}px`;
    host.style.top = `${Math.max(8, top)}px`;
  }
}

export const PAGE_STYLE_ELEMENT_ID = 'sakutto-style';

/**
 * Rules that decide whether translated text keeps the page's contrast. Exported so a
 * test can assert them without a browser, since the fade was purely a stylesheet bug.
 */
export const TRANSLATION_STYLE_RULES = {
  /** The bilingual line inherits the host color instead of mixing in transparency. */
  line: /sakutto-line\s*\{[^}]*color:\s*inherit/iu,
  /** The pending marker paints nothing at all, so it cannot dim or un-dim a host block. */
  pending: /\[data-sakutto-pending="1"\]\s*\{[^}]*\}/iu,
  /** Any rule that lowers opacity, which is what used to fade translated text. */
  fadedOpacity: /opacity:\s*(?:0?\.\d+|0)\s*;/giu,
  /** Any rule that raises opacity, which would un-hide a block the host meant to hide. */
  forcedOpacity: /opacity:\s*1\s*;?/iu,
  shimmer: /@keyframes\s+sakutto-shimmer/iu,
  colorMix: /color-mix\(/iu,
} as const;

/** The part of the page stylesheet that paints translated text, without the status chip. */
function translationRules(css: string): string {
  const rules = css.split('sakutto-status')[0] ?? '';
  // Comments explain the history here, and they name the selectors and properties they
  // warn about, so they must not be scanned as if they were declarations.
  return rules.replace(/\/\*[\s\S]*?\*\//g, '');
}

/**
 * True when the injected page stylesheet leaves translated text at full contrast.
 * The status chip may dim its own chrome; the page's translated text may not.
 */
export function translationStyleKeepsContrast(css: string): boolean {
  const rules = translationRules(css);
  if (TRANSLATION_STYLE_RULES.shimmer.test(rules)) return false;
  if (TRANSLATION_STYLE_RULES.colorMix.test(rules)) return false;
  if (TRANSLATION_STYLE_RULES.pending.test(rules)) return false;
  if (TRANSLATION_STYLE_RULES.forcedOpacity.test(rules)) return false;
  TRANSLATION_STYLE_RULES.fadedOpacity.lastIndex = 0;
  return !TRANSLATION_STYLE_RULES.fadedOpacity.test(rules);
}

export function translationPageStyle(): string {
  return PAGE_STYLE;
}

/**
 * A box the translate bar would cover. Coordinates are CSS pixels in the layout viewport.
 * `ancestorPinned` is true when a fixed or sticky ancestor is already shifted by the bar.
 */
export interface TopChromeMetrics {
  ours: boolean;
  ancestorPinned: boolean;
  position: string;
  /** Computed `top`. Null when it is `auto` or not a length. */
  topPx: number | null;
  /** Computed `bottom`. Null when it is `auto` or not a length. */
  bottomPx: number | null;
  rectTop: number;
  rectWidth: number;
  rectHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  tag: string;
  role: string | null;
}

/** Inline geometry that places the box just under the translate bar. */
export interface TopChromeOffset {
  topPx: number;
  /**
   * Set for a fixed box that already fills the viewport and is not anchored to the
   * bottom. Moving only `top` would push it past the screen.
   */
  heightPx?: number;
}

/**
 * Shift that keeps a top-pinned site header visible under the translate bar.
 * Returns null when the box is not chrome sitting on the top edge.
 *
 * Padding on `<html>` moves in-flow content only. A fixed or sticky header with
 * `top: 0` stays on the viewport edge and slides under the bar, which is what hid
 * the x.com menu. The bar itself stays at the top; this offset is applied to the page.
 */
export function topChromeOffset(metrics: TopChromeMetrics): TopChromeOffset | null {
  if (metrics.ours || metrics.ancestorPinned) return null;
  if (metrics.position !== 'fixed' && metrics.position !== 'sticky') return null;
  if (metrics.topPx === null || metrics.topPx < -1 || metrics.topPx > 1) return null;
  if (metrics.rectTop < -8 || metrics.rectTop >= BAR_HEIGHT_PX - 1) return null;
  if (!isTopChromeBox(metrics)) return null;

  const offset: TopChromeOffset = {
    topPx: BAR_HEIGHT_PX + Math.max(0, metrics.topPx),
  };
  if (shouldShrinkFixedChrome(metrics)) {
    offset.heightPx = Math.max(0, Math.round(metrics.viewportHeight - BAR_HEIGHT_PX));
  }
  return offset;
}

function isTopChromeBox(metrics: TopChromeMetrics): boolean {
  if (metrics.rectWidth < 48 || metrics.rectHeight < 20) return false;
  const semantic = isSemanticChrome(metrics.tag, metrics.role);
  const strip = metrics.rectHeight <= 220 && metrics.rectWidth >= 160;
  const wide =
    metrics.viewportWidth > 0 &&
    metrics.rectWidth >= Math.min(metrics.viewportWidth * 0.6, 480) &&
    metrics.rectHeight >= 24;
  const tall =
    metrics.viewportHeight > 0 &&
    metrics.rectHeight >= metrics.viewportHeight * 0.45 &&
    metrics.rectWidth >= 48;
  if (semantic && (strip || tall || metrics.rectWidth >= 160)) return true;
  if (strip || wide || tall) return true;
  return false;
}

function isSemanticChrome(tag: string, role: string | null): boolean {
  return (
    tag === 'header' ||
    tag === 'nav' ||
    role === 'banner' ||
    role === 'navigation' ||
    role === 'menubar'
  );
}

function shouldShrinkFixedChrome(metrics: TopChromeMetrics): boolean {
  if (metrics.position !== 'fixed') return false;
  if (metrics.bottomPx !== null && metrics.bottomPx <= 1) return false;
  if (metrics.viewportHeight <= 0) return false;
  return (
    metrics.rectHeight >= metrics.viewportHeight - 4 &&
    metrics.rectHeight <= metrics.viewportHeight + 4
  );
}

const EXTENSION_HOSTS = new Set([
  'sakutto-bar',
  'sakutto-status',
  'sakutto-tip',
  'sakutto-pop',
  'sakutto-select',
  'sakutto-natural-status',
  'sakutto-perf',
]);

/** Semantic top chrome. A remount of one of these is worth measuring again. */
const CHROME_SELECTOR = 'header, nav, [role="banner"], [role="navigation"], [role="menubar"]';

interface SavedChromeStyle {
  top: string;
  topPriority: string;
  height: string;
  heightPriority: string;
  heightTouched: boolean;
  /** Computed `top` before this bar shifted the box. */
  baseTopPx: number;
  baseRectTop: number;
  baseRectHeight: number;
  /** The box filled the viewport, so a resize has to keep that relationship. */
  filledViewport: boolean;
}

/**
 * Moves top-pinned site chrome below the translate bar until `release`.
 * In-flow pages still use the document padding from `reservePage`. This only
 * catches boxes padding cannot move.
 *
 * The shift is an inline `top`. x.com remounts its menu and rewrites that
 * style, so a one-time write slides back under the bar. While the bar is open,
 * a rewrite on a box already held is put back, and a replaced menu is measured
 * again. `release` stops watching and restores the inline values.
 */
function holdTopChrome(doc: Document): () => void {
  const view = doc.defaultView;
  const saved = new Map<HTMLElement, SavedChromeStyle>();
  let disposed = false;
  let observer: MutationObserver | null = null;
  let applying = false;
  let lastSweep = Number.NEGATIVE_INFINITY;

  const sync = (hitTest: boolean): void => {
    if (disposed || applying) return;
    applying = true;
    try {
      for (const element of pinnedTopChrome(doc, hitTest)) {
        if (saved.has(element)) continue;
        const measured = measureChrome(element, doc);
        if (!measured) continue;
        rememberChrome(saved, element, measured.metrics, measured.offset);
        if (!chromeOffsetApplied(element, measured.offset)) {
          writeChromeOffset(element, measured.offset);
        }
      }
      for (const [element, prior] of saved) {
        if (!element.isConnected) {
          // A recycled node must not keep the bar's offset on its next use.
          restoreChrome(element, prior);
          saved.delete(element);
          continue;
        }
        const offset = offsetForHeldChrome(element, doc, prior);
        if (!offset || chromeOffsetApplied(element, offset)) continue;
        rememberChrome(saved, element, null, offset);
        writeChromeOffset(element, offset);
      }
    } finally {
      applying = false;
    }
  };

  const schedule = (hitTest: boolean): void => {
    if (disposed) return;
    const now = view?.performance.now() ?? 0;
    if (now - lastSweep < 150) return;
    lastSweep = now;
    sync(hitTest);
  };

  watchChrome();
  sync(true);
  const onResize = (): void => {
    schedule(true);
  };
  const onScroll = (): void => {
    // Hit-testing the viewport on every scroll forces layout. Headers already
    // shifted stay in `saved` and are re-applied here; a resize scans again.
    schedule(false);
  };
  view?.addEventListener('resize', onResize);
  doc.addEventListener('scroll', onScroll, true);

  return () => {
    if (disposed) return;
    disposed = true;
    observer?.disconnect();
    observer = null;
    view?.removeEventListener('resize', onResize);
    doc.removeEventListener('scroll', onScroll, true);
    for (const [element, prior] of saved) restoreChrome(element, prior);
    saved.clear();
  };

  function watchChrome(): void {
    if (disposed || typeof MutationObserver === 'undefined') return;
    const root = doc.documentElement;
    if (!root) return;
    // Watch the tree, not the shifted node. A remount is a new element, so an
    // observer on the old header never sees the menu that replaced it.
    observer = new MutationObserver((records) => {
      if (disposed) return;
      const change = classifyChromeMutation(records, saved);
      if (!change.restyle && !change.rescan) return;
      sync(change.hitTest);
    });
    observer.observe(root, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['style'],
    });
  }
}

interface ChromeMutation {
  /** Inline style changed on a box this bar is already holding down. */
  restyle: boolean;
  /** A menu node was added or removed, so the top edge has to be measured again. */
  rescan: boolean;
  /**
   * The held node itself was removed. Its replacement may be a plain sticky div
   * (x.com column tabs) that a semantic query will not find.
   */
  hitTest: boolean;
}

function classifyChromeMutation(
  records: MutationRecord[],
  saved: ReadonlyMap<HTMLElement, SavedChromeStyle>,
): ChromeMutation {
  let restyle = false;
  let rescan = false;
  let hitTest = false;
  for (const record of records) {
    if (record.type === 'attributes') {
      if (record.target instanceof HTMLElement && saved.has(record.target)) restyle = true;
      continue;
    }
    if (record.type !== 'childList') continue;
    for (const node of record.removedNodes) {
      if (!(node instanceof HTMLElement)) continue;
      if (saved.has(node)) hitTest = true;
      if (elementCarriesTopChrome(node)) rescan = true;
    }
    for (const node of record.addedNodes) {
      if (!(node instanceof Element)) continue;
      if (elementCarriesTopChrome(node)) rescan = true;
    }
  }
  if (hitTest) rescan = true;
  return { restyle, rescan, hitTest };
}

function elementCarriesTopChrome(node: Element): boolean {
  if (EXTENSION_HOSTS.has(node.localName)) return false;
  if (node.matches(CHROME_SELECTOR)) return true;
  if (node.childElementCount === 0) return false;
  return node.querySelector(CHROME_SELECTOR) !== null;
}

function pinnedTopChrome(doc: Document, hitTest: boolean): HTMLElement[] {
  const body = doc.body;
  if (!body) return [];
  const found = new Set<HTMLElement>();
  for (const node of body.querySelectorAll<HTMLElement>(CHROME_SELECTOR)) {
    found.add(node);
  }
  if (hitTest) {
    for (const node of elementsAlongTop(doc)) found.add(node);
  }

  const pinned = new Set<HTMLElement>();
  for (const node of found) {
    const outer = outermostPinned(node, doc);
    if (outer) pinned.add(outer);
  }
  return [...pinned].filter((element) => {
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      if (pinned.has(parent)) return false;
    }
    return true;
  });
}

function elementsAlongTop(doc: Document): HTMLElement[] {
  const view = doc.defaultView;
  if (!view || typeof doc.elementsFromPoint !== 'function') return [];
  const width = view.innerWidth || doc.documentElement.clientWidth || 0;
  if (width <= 0) return [];
  const hits: HTMLElement[] = [];
  const xs = [12, width * 0.2, width * 0.4, width * 0.6, width * 0.8, Math.max(12, width - 12)];
  for (const x of xs) {
    let stack: Element[];
    try {
      stack = doc.elementsFromPoint(Math.min(Math.max(x, 0), Math.max(width - 1, 0)), 2);
    } catch {
      continue;
    }
    for (const node of stack) {
      if (!(node instanceof HTMLElement)) continue;
      if (node === doc.body || node === doc.documentElement) continue;
      if (EXTENSION_HOSTS.has(node.localName)) continue;
      hits.push(node);
    }
  }
  return hits;
}

function outermostPinned(start: HTMLElement, doc: Document): HTMLElement | null {
  let found: HTMLElement | null = null;
  for (
    let node: HTMLElement | null = start;
    node && node !== doc.body && node !== doc.documentElement;
    node = node.parentElement
  ) {
    if (EXTENSION_HOSTS.has(node.localName)) break;
    if (offsetForElement(node, doc)) found = node;
  }
  return found;
}

function offsetForElement(element: HTMLElement, doc: Document): TopChromeOffset | null {
  return measureChrome(element, doc)?.offset ?? null;
}

function measureChrome(
  element: HTMLElement,
  doc: Document,
): { metrics: TopChromeMetrics; offset: TopChromeOffset } | null {
  const view = doc.defaultView;
  if (!view) return null;
  try {
    const metrics = metricsFor(element, view);
    const offset = topChromeOffset(metrics);
    if (!offset) return null;
    return { metrics, offset };
  } catch {
    return null;
  }
}

function offsetForHeldChrome(
  element: HTMLElement,
  doc: Document,
  prior: SavedChromeStyle,
): TopChromeOffset | null {
  const view = doc.defaultView;
  if (!view) return null;
  try {
    const metrics = metricsFor(element, view);
    metrics.ours = false;
    metrics.ancestorPinned = false;
    metrics.topPx = prior.baseTopPx;
    metrics.rectTop = prior.baseRectTop;
    if (prior.filledViewport) metrics.rectHeight = metrics.viewportHeight;
    else metrics.rectHeight = prior.baseRectHeight;
    return topChromeOffset(metrics);
  } catch {
    return null;
  }
}

function metricsFor(element: HTMLElement, view: Window): TopChromeMetrics {
  const style = view.getComputedStyle(element);
  const rect = element.getBoundingClientRect();
  return {
    ours: EXTENSION_HOSTS.has(element.localName),
    ancestorPinned: false,
    position: style.position ?? '',
    topPx: lengthPx(style.top),
    bottomPx: lengthPx(style.bottom),
    rectTop: rect.top,
    rectWidth: rect.width,
    rectHeight: rect.height,
    viewportWidth: view.innerWidth || 0,
    viewportHeight: view.innerHeight || 0,
    tag: element.localName,
    role: element.getAttribute('role'),
  };
}

function lengthPx(value: unknown): number | null {
  if (typeof value !== 'string' || value.length === 0 || value === 'auto') return null;
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function rememberChrome(
  saved: Map<HTMLElement, SavedChromeStyle>,
  element: HTMLElement,
  metrics: TopChromeMetrics | null,
  offset: TopChromeOffset,
): void {
  const prior = saved.get(element);
  if (!prior) {
    saved.set(element, {
      top: element.style.getPropertyValue('top'),
      topPriority: element.style.getPropertyPriority('top'),
      height: element.style.getPropertyValue('height'),
      heightPriority: element.style.getPropertyPriority('height'),
      heightTouched: offset.heightPx !== undefined,
      baseTopPx: metrics?.topPx ?? 0,
      baseRectTop: metrics?.rectTop ?? 0,
      baseRectHeight: metrics?.rectHeight ?? 0,
      filledViewport: offset.heightPx !== undefined,
    });
    return;
  }
  if (offset.heightPx === undefined || prior.heightTouched) return;
  prior.height = element.style.getPropertyValue('height');
  prior.heightPriority = element.style.getPropertyPriority('height');
  prior.heightTouched = true;
  prior.filledViewport = true;
}

function chromeOffsetApplied(element: HTMLElement, offset: TopChromeOffset): boolean {
  if (element.style.getPropertyValue('top') !== `${String(offset.topPx)}px`) return false;
  if (element.style.getPropertyPriority('top') !== 'important') return false;
  if (offset.heightPx === undefined) return true;
  return (
    element.style.getPropertyValue('height') === `${String(offset.heightPx)}px` &&
    element.style.getPropertyPriority('height') === 'important'
  );
}

function writeChromeOffset(element: HTMLElement, offset: TopChromeOffset): void {
  element.style.setProperty('top', `${String(offset.topPx)}px`, 'important');
  if (offset.heightPx !== undefined) {
    element.style.setProperty('height', `${String(offset.heightPx)}px`, 'important');
  }
}

function restoreChrome(element: HTMLElement, prior: SavedChromeStyle): void {
  writeStyleProperty(element, 'top', prior.top, prior.topPriority);
  if (prior.heightTouched)
    writeStyleProperty(element, 'height', prior.height, prior.heightPriority);
}

function writeStyleProperty(
  element: HTMLElement,
  name: 'top' | 'height',
  value: string,
  priority: string,
): void {
  if (!value) {
    element.style.removeProperty(name);
    return;
  }
  element.style.setProperty(name, value, priority);
}

function readPadding(root: HTMLElement): number {
  const value = root.ownerDocument.defaultView?.getComputedStyle(root).paddingTop ?? '';
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function paddingWithBar(currentPx: number): string {
  if (currentPx <= 0) return `${String(BAR_HEIGHT_PX)}px`;
  return `calc(${String(currentPx)}px + ${String(BAR_HEIGHT_PX)}px)`;
}
