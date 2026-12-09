import {
  MAX_TYPED_CHARS,
  isNaturalRewriteShortcut,
  normalizeTypedInput,
  reduceNaturalRewriteKey,
  type NaturalRewriteKey,
} from '@/shared/typed-translation';
import { focusedEditableField } from './blocks';

/**
 * Hangul syllables, compatibility jamo, and conjoining jamo. A field without one of these
 * is left alone so Control+Enter can still mean "send" on that page.
 */
const HANGUL = /[\u1100-\u11FF\u3130-\u318F\uAC00-\uD7A3]/u;

const TEXT_INPUT_TYPES = new Set(['', 'text', 'search', 'email', 'url']);

const STATUS_NAME = 'sakutto-natural-status';

export function containsHangul(text: string): boolean {
  return HANGUL.test(text);
}

/**
 * A field whose text the reader typed and that we can replace.
 * Password, number, date, and select controls are not a sentence.
 */
export function isRewritableField(element: Element): boolean {
  if (element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement) {
    if (element.disabled || element.readOnly) return false;
    if (element instanceof HTMLTextAreaElement) return true;
    return TEXT_INPUT_TYPES.has(element.type);
  }
  return element instanceof HTMLElement && element.isContentEditable;
}

export interface NaturalFieldDraft {
  field: HTMLElement;
  /** Normalized Korean sent to the model. */
  text: string;
  mode: 'value' | 'selection';
  /** Exact field text, or the exact selected slice, at the moment of the key. */
  raw: string;
  selectionStart: number;
  selectionEnd: number;
  range: Range | null;
  /**
   * English already written for this draft. The next streamed piece replaces
   * this text, so a chunk is not inserted beside the previous one.
   */
  written?: string;
}

function plainText(field: HTMLElement): string {
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) return field.value;
  return field.innerText || field.textContent || '';
}

function selectedSlice(
  field: HTMLElement,
  doc: Document,
): {
  text: string;
  start: number;
  end: number;
  range: Range | null;
} | null {
  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
    const start = field.selectionStart ?? 0;
    const end = field.selectionEnd ?? 0;
    if (start === end) return null;
    return { text: field.value.slice(start, end), start, end, range: null };
  }

  const selection = doc.getSelection();
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  if (!field.contains(range.commonAncestorContainer)) return null;
  return { text: selection.toString(), start: 0, end: 0, range: range.cloneRange() };
}

/**
 * Korean the reader is typing in the focused field, or null when Control+Enter should
 * fall through to the page. A Hangul selection is rewritten on its own. Otherwise the
 * whole field is rewritten, and only when the caret is not holding a non-Korean selection.
 */
export function readNaturalFieldDraft(
  doc: Document,
  target: EventTarget | null,
): NaturalFieldDraft | null {
  const fromTarget = target instanceof Element ? focusedEditableField(target) : null;
  const field = fromTarget ?? focusedEditableField(doc.activeElement);
  if (!field || !isRewritableField(field) || !(field instanceof HTMLElement)) return null;
  if (field.closest(STATUS_NAME)) return null;

  const selected = selectedSlice(field, doc);
  if (selected && selected.text.length > 0) {
    const text = normalizeTypedInput(selected.text);
    if (!containsHangul(text) || text.length > MAX_TYPED_CHARS) return null;
    return {
      field,
      text,
      mode: 'selection',
      raw: selected.text,
      selectionStart: selected.start,
      selectionEnd: selected.end,
      range: selected.range,
    };
  }

  const raw = plainText(field);
  const text = normalizeTypedInput(raw);
  if (!containsHangul(text) || text.length === 0 || text.length > MAX_TYPED_CHARS) return null;
  return {
    field,
    text,
    mode: 'value',
    raw,
    selectionStart: 0,
    selectionEnd: 0,
    range: null,
  };
}

function setNativeValue(field: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const prototype =
    field instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
  if (setter) setter.call(field, value);
  else field.value = value;
}

/**
 * Replaces the current selection the way typing would. Editors such as Lexical, Draft.js
 * and ProseMirror own their text and undo a DOM change they did not make; they accept an
 * edit that arrives as `beforeinput`/`input` from the browser. Also keeps the field's undo.
 */
function insertAsTyping(field: HTMLElement, text: string): boolean {
  const doc = field.ownerDocument;
  if (typeof doc.execCommand !== 'function') return false;
  try {
    return doc.execCommand('insertText', false, text);
  } catch {
    return false;
  }
}

function notifyInput(field: HTMLElement, english: string): void {
  field.dispatchEvent(
    new InputEvent('input', {
      bubbles: true,
      inputType: 'insertReplacementText',
      data: english,
    }),
  );
}

/**
 * Hangul IME on Chrome confirms the syllable and then delivers Enter again, which adds a
 * newline in a textarea. That newline is not something the reader typed between snapshot
 * and result.
 */
function imeTrailingNewline(current: string, raw: string): number {
  if (current === `${raw}\n`) return 1;
  if (current === `${raw}\r\n`) return 2;
  return 0;
}

/** A contenteditable's innerText sometimes keeps the newline the IME just inserted. */
function fieldShows(current: string, expected: string): boolean {
  return current === expected || imeTrailingNewline(current, expected) > 0;
}

function heldSource(draft: NaturalFieldDraft): string {
  return draft.written ?? draft.raw;
}

function textNodesIn(root: Node): Text[] {
  const nodes: Text[] = [];
  const visit = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node as Text;
      if (text.data.length > 0) nodes.push(text);
      return;
    }
    for (const child of node.childNodes) visit(child);
  };
  visit(root);
  return nodes;
}

/**
 * Anchors the range on the first and last text nodes. `selectNodeContents`
 * anchors on the element, which a rich editor cannot map across a link, so
 * the link stays and the English is inserted beside it. A range from the
 * first text node to the last one covers that link, including one that sits
 * in a middle paragraph.
 */
function textAnchoredContents(field: HTMLElement): Range {
  const range = field.ownerDocument.createRange();
  const nodes = textNodesIn(field);
  const first = nodes[0];
  const last = nodes[nodes.length - 1];
  if (!first || !last) {
    range.selectNodeContents(field);
    return range;
  }
  range.setStart(first, 0);
  range.setEnd(last, last.data.length);
  return range;
}

function rememberWritten(draft: NaturalFieldDraft, field: HTMLElement, next: string): void {
  draft.written = next;
  if (draft.mode !== 'selection') return;
  const node = textNodesIn(field).find((item) => item.data === next);
  if (!node) return;
  const range = field.ownerDocument.createRange();
  range.selectNodeContents(node);
  draft.range = range;
}

/**
 * The range X actually replaces. A synthetic `insertReplacementText` has no
 * target ranges unless the event is given them. The selection is not a
 * substitute: across several paragraphs the editor then rewrites the first
 * block and a truncated tail, and the link in the middle stays.
 */
function replacementEvent(range: Range, text: string): InputEvent {
  const view = range.startContainer.ownerDocument?.defaultView;
  const Ctor = view?.StaticRange;
  let staticRange: StaticRange | null = null;
  if (typeof Ctor === 'function') {
    try {
      staticRange = new Ctor({
        startContainer: range.startContainer,
        startOffset: range.startOffset,
        endContainer: range.endContainer,
        endOffset: range.endOffset,
      });
    } catch {
      staticRange = null;
    }
  }
  const fallback = {
    startContainer: range.startContainer,
    startOffset: range.startOffset,
    endContainer: range.endContainer,
    endOffset: range.endOffset,
    collapsed: range.collapsed,
  };
  const init: InputEventInit = {
    bubbles: true,
    cancelable: true,
    inputType: 'insertReplacementText',
    data: text,
  };
  if (staticRange) init.targetRanges = [staticRange];
  let event: InputEvent;
  try {
    event = new InputEvent('beforeinput', init);
  } catch {
    event = new InputEvent('beforeinput', {
      bubbles: true,
      cancelable: true,
      inputType: 'insertReplacementText',
      data: text,
    });
  }
  let reported: readonly unknown[] = [];
  try {
    reported = typeof event.getTargetRanges === 'function' ? event.getTargetRanges() : [];
  } catch {
    // A host without target ranges leaves the list empty.
  }
  if (reported.length > 0) return event;
  try {
    Object.defineProperty(event, 'getTargetRanges', {
      configurable: true,
      value: () => [staticRange ?? fallback],
    });
  } catch {
    // The host already exposes the ranges, or it refuses a new property.
  }
  return event;
}

/**
 * One replacement of `range` with `text`. Composers such as the X editor own
 * their DOM and accept `beforeinput` `insertReplacementText` for the event's
 * target ranges. Lexical reads the DOM selection when that event arrives and
 * applies the ranges only while the caret is collapsed. Selecting `range`
 * first makes the selection span every block, the ranges are ignored, and the
 * editor rewrites the first line and the first word of the last line. The
 * caret is left collapsed for that event. An editor that instead requires the
 * selection to cover the text, and did not handle the collapsed event, gets
 * the range selected afterwards. `execCommand` `insertText` does not fire
 * `beforeinput`; the editor then inserts the string next to a link and leaves
 * the Korean. That result is not a replacement.
 */
function replaceRangeAsTyping(
  field: HTMLElement,
  range: Range,
  text: string,
  expected: string,
): boolean {
  const doc = field.ownerDocument;
  const selection = doc.getSelection();
  if (!selection || focusedEditableField(doc.activeElement) !== field) return false;

  const dispatch = (collapse: boolean): { handled: boolean; shown: boolean } => {
    const live = range.cloneRange();
    if (collapse) live.collapse(false);
    selection.removeAllRanges();
    selection.addRange(live);
    let handled: boolean;
    try {
      handled = !field.dispatchEvent(replacementEvent(range, text));
    } catch {
      handled = false;
    }
    return { handled, shown: fieldShows(plainText(field), expected) };
  };

  const collapsed = dispatch(true);
  if (collapsed.shown) return true;
  // The editor took the event and wrote something else. Selecting the range
  // and inserting again would edit that result a second time.
  if (collapsed.handled) return false;

  const selected = dispatch(false);
  if (selected.shown) return true;
  if (selected.handled) return false;
  return insertAsTyping(field, text) && fieldShows(plainText(field), expected);
}

/**
 * The field still holds this rewrite. A streamed piece can leave the English
 * opening in place and the Korean, including the link, in the middle. That is
 * still our draft: the next piece has to replace the whole field. Korean the
 * reader typed after the rewrite started does not begin with that opening.
 */
function fieldStillRewritable(draft: NaturalFieldDraft, current: string, held: string): boolean {
  if (fieldShows(current, held) || fieldShows(current, draft.raw)) return true;
  const opening = draft.written?.split('\n', 1)[0] ?? '';
  if (opening.length === 0) return false;
  return current.startsWith(opening) && containsHangul(current);
}

/**
 * Writes the English back only when the field still holds the same Korean. Returns false
 * when the reader kept typing, so a late result does not wipe the newer text.
 */
export function applyNaturalFieldResult(draft: NaturalFieldDraft, english: string): boolean {
  const field = draft.field;
  if (!field.isConnected) return false;
  const next = english.trim();
  if (next.length === 0) return false;
  // Typing-style insertion needs the field focused and its text selected. When the reader
  // has moved on to another field during the rewrite, focus and selection stay where they
  // are and the text is written directly instead.
  const stillFocused = focusedEditableField(field.ownerDocument.activeElement) === field;

  if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
    const held = heldSource(draft);
    if (draft.written === next) {
      if (draft.mode === 'value' && field.value === next) return true;
      if (
        draft.mode === 'selection' &&
        field.value.slice(draft.selectionStart, draft.selectionEnd) === next
      ) {
        return true;
      }
    }
    const newline = draft.mode === 'value' ? imeTrailingNewline(field.value, held) : 0;
    const start = draft.mode === 'selection' ? draft.selectionStart : 0;
    const end = draft.mode === 'selection' ? draft.selectionEnd : field.value.length - newline;
    if (field.value.slice(start, end) !== held) return false;
    const replaceEnd = newline > 0 ? field.value.length : end;
    const expected = field.value.slice(0, start) + next + field.value.slice(replaceEnd);
    const markWritten = (): void => {
      draft.written = next;
      if (draft.mode === 'selection') draft.selectionEnd = start + next.length;
    };
    if (stillFocused) {
      field.setSelectionRange(start, replaceEnd);
      if (insertAsTyping(field, next) && field.value === expected) {
        markWritten();
        return true;
      }
    }
    if (field.value !== expected && field.value.slice(start, end) !== held) return false;
    if (draft.mode === 'selection') {
      const value = field.value.slice(0, start) + next + field.value.slice(end);
      setNativeValue(field, value);
      const caret = start + next.length;
      field.setSelectionRange(caret, caret);
    } else {
      if (!fieldShows(field.value, held)) return false;
      setNativeValue(field, next);
      field.setSelectionRange(next.length, next.length);
    }
    markWritten();
    notifyInput(field, next);
    return true;
  }

  return writeContentEditable(draft, next);
}

/**
 * Replaces the whole source once. A link sitting between text nodes, including
 * one in a later paragraph, is part of that range, so it is not left in place
 * and copied for every streamed piece. The piece replaces the Korean, or the
 * piece written before it, never both.
 */
function writeContentEditable(draft: NaturalFieldDraft, next: string): boolean {
  const field = draft.field;
  const held = heldSource(draft);
  const current = plainText(field);

  if (draft.mode === 'selection' && draft.range) {
    const range = draft.range;
    if (!range.startContainer.isConnected || range.toString() !== held) return false;
    const at = current.indexOf(held);
    const unique = at >= 0 && current.indexOf(held, at + held.length) < 0;
    const expected = unique ? current.slice(0, at) + next + current.slice(at + held.length) : next;
    if (replaceRangeAsTyping(field, range, next, expected)) {
      rememberWritten(draft, field, next);
      return true;
    }
    if (!range.startContainer.isConnected || range.toString() !== held) return false;
    range.deleteContents();
    range.insertNode(field.ownerDocument.createTextNode(next));
    rememberWritten(draft, field, next);
    notifyInput(field, next);
    return true;
  }

  if (draft.written === next && fieldShows(current, next)) return true;
  if (!fieldStillRewritable(draft, current, held)) return false;
  if (replaceRangeAsTyping(field, textAnchoredContents(field), next, next)) {
    rememberWritten(draft, field, next);
    return true;
  }
  // The editor spliced the piece in beside a link, or ignored the event.
  // One replacement of the field drops the split nodes and the link.
  field.replaceChildren(field.ownerDocument.createTextNode(next));
  if (!fieldShows(plainText(field), next)) return false;
  rememberWritten(draft, field, next);
  notifyInput(field, next);
  return true;
}

export interface NaturalFieldShortcut {
  /**
   * `publish` receives each streamed piece already accumulated, so the field
   * can show it before the final text. Omitting it waits for the return value.
   */
  rewrite(text: string, signal: AbortSignal, publish?: (piece: string) => void): Promise<string>;
  /**
   * `changed`: the English came back but the field no longer held the Korean that was
   * sent, so it was not written. Shown instead of disappearing without a word.
   */
  labels: { running: string; failed: string; changed?: string };
}

function statusNode(doc: Document): HTMLElement {
  const existing = doc.querySelector(STATUS_NAME);
  if (existing instanceof HTMLElement) return existing;
  const node = doc.createElement(STATUS_NAME);
  node.setAttribute('role', 'status');
  const dark = doc.defaultView?.matchMedia('(prefers-color-scheme: dark)').matches === true;
  node.style.cssText = [
    'position:fixed',
    'z-index:2147483646',
    'left:16px',
    'bottom:16px',
    'max-width:min(360px, calc(100vw - 32px))',
    'padding:8px 12px',
    'border-radius:10px',
    dark ? 'border:1px solid #2d3947' : 'border:1px solid #d5dde6',
    dark ? 'background:#151b23' : 'background:#ffffff',
    dark ? 'color:#e7edf4' : 'color:#18202d',
    'font:12px/1.45 "Segoe UI", "Hiragino Sans", "Noto Sans KR", sans-serif',
    'box-shadow:0 8px 24px rgb(15 23 32 / 16%)',
  ].join(';');
  doc.documentElement.append(node);
  return node;
}

/**
 * Control+Enter in a web page field rewrites Korean the reader typed. The natural-English
 * screen has its own listener. This one stays out of page translation: a field with no
 * Hangul does not take the key.
 */
export function installNaturalFieldShortcut(
  doc: Document,
  shortcut: NaturalFieldShortcut,
): () => void {
  let generation = 0;
  let controller: AbortController | null = null;
  let hideTimer = 0;

  const hide = (): void => {
    if (hideTimer !== 0) doc.defaultView?.clearTimeout(hideTimer);
    hideTimer = 0;
    doc.querySelector(STATUS_NAME)?.remove();
  };

  const show = (text: string, persist: boolean): void => {
    if (hideTimer !== 0) doc.defaultView?.clearTimeout(hideTimer);
    hideTimer = 0;
    statusNode(doc).textContent = text;
    if (!persist) {
      hideTimer = doc.defaultView?.setTimeout(hide, 4000) ?? 0;
    }
  };

  /** Control+Enter came while the last Hangul syllable was still composing. */
  let armed = false;
  let armedTarget: EventTarget | null = null;
  /** This Control+Enter already requested one rewrite. */
  let started = false;
  /** When `started` stops blocking the next gesture. The echo clears `swallowUntil` early. */
  let startedUntil = 0;
  /**
   * After a composing Control+Enter, Chrome's Hangul IME commits the syllable and then
   * sends Enter again. On a Mac that second key often has no ctrlKey. It still inserts a
   * newline or submits the form, so the field no longer matches the Korean we snapshotted
   * and the English is thrown away. Swallow that one Enter.
   */
  let swallowUntil = 0;
  /**
   * Physical Control. The composing keydown on a Mac can omit ctrlKey while this key is
   * already down, so the shortcut never arms and compositionend has nothing to finish.
   */
  let controlDown = false;
  /**
   * The composing Enter keydown has been seen and compositionend has not. Chrome on a
   * Mac often delivers that Enter's keyup, with Control, before compositionend, and the
   * keyup can still be isComposing. The syllable is not in the field yet. Starting on
   * that keyup either rewrites the older Korean and then ignores the commit, or the
   * read fails and the arm is dropped, so the commit has nothing left to finish.
   * Which order Chrome picks varies from one key to the next, which is why the same
   * field sometimes rewrites and sometimes stays Korean.
   */
  let compositionOpen = false;
  /** Control arrived on keyup before the syllable was committed, and keydown did not arm. */
  let pendingTarget: EventTarget | null = null;
  /**
   * The IME echo for this gesture was already swallowed. compositionend and the
   * fallback timer must not open a second window, or the reader's next Enter
   * loses its newline or send.
   */
  let echoConsumed = false;
  let pendingTimer = 0;
  const now = (): number => doc.defaultView?.performance.now() ?? Date.now();
  const HOLD_MS = 400;
  /**
   * Gives compositionend, which Chrome sometimes queues as the next task, time to
   * read the field first. Zero would run in the same turn as keyup and snapshot the
   * syllable before it lands.
   */
  const COMMIT_FALLBACK_MS = 50;

  const isControlKey = (event: KeyboardEvent): boolean =>
    event.key === 'Control' || event.code === 'ControlLeft' || event.code === 'ControlRight';

  const composingKey = (event: KeyboardEvent): boolean =>
    event.isComposing === true ||
    event.keyCode === 229 ||
    event.key === 'Process' ||
    event.key === 'Unidentified';

  const controlIsDown = (event: KeyboardEvent): boolean => {
    if (event.altKey === true || event.shiftKey === true || event.metaKey === true) return false;
    if (event.ctrlKey === true) return true;
    if (typeof event.getModifierState === 'function' && event.getModifierState('Control')) {
      return true;
    }
    return controlDown && !isControlKey(event);
  };

  const keyOf = (type: 'keydown' | 'keyup', event: KeyboardEvent): NaturalRewriteKey => ({
    type,
    key: event.key,
    code: event.code,
    keyCode: event.keyCode,
    ctrlKey: controlIsDown(event),
    metaKey: event.metaKey,
    altKey: event.altKey,
    shiftKey: event.shiftKey,
    isComposing: event.isComposing,
  });

  const isEnterKey = (event: KeyboardEvent): boolean =>
    event.key === 'Enter' ||
    event.code === 'Enter' ||
    event.code === 'NumpadEnter' ||
    event.keyCode === 13;

  const isFollowUpEnter = (event: KeyboardEvent): boolean => {
    if (event.isComposing === true || event.altKey === true || event.shiftKey === true)
      return false;
    if (event.metaKey === true) return false;
    return isEnterKey(event);
  };

  const clearPending = (): void => {
    if (pendingTimer !== 0) doc.defaultView?.clearTimeout(pendingTimer);
    pendingTimer = 0;
  };

  /**
   * IMEs that commit the syllable without compositionend still rewrite. compositionend
   * cancels this timer when it runs first, which is the usual Mac order.
   */
  const schedulePendingStart = (): void => {
    if (pendingTimer !== 0) return;
    const view = doc.defaultView;
    if (!view) return;
    pendingTimer = view.setTimeout(() => {
      pendingTimer = 0;
      if (started) return;
      const target = armed ? armedTarget : pendingTarget;
      if (!armed && pendingTarget === null) return;
      if (!start(target)) return;
      compositionOpen = false;
      pendingTarget = null;
      noteStarted();
      armed = false;
      armedTarget = null;
      holdFollowUp();
    }, COMMIT_FALLBACK_MS);
  };

  const holdFollowUp = (): void => {
    if (echoConsumed) return;
    swallowUntil = now() + HOLD_MS;
  };

  const noteStarted = (): void => {
    started = true;
    startedUntil = now() + HOLD_MS;
    compositionOpen = false;
    pendingTarget = null;
    clearPending();
  };

  const clearStarted = (): void => {
    started = false;
    startedUntil = 0;
  };

  const expireHold = (): void => {
    const t = now();
    if (swallowUntil > 0 && t > swallowUntil) swallowUntil = 0;
    if (started && t > startedUntil) clearStarted();
  };

  const eventReportsControl = (event: KeyboardEvent): boolean =>
    event.ctrlKey === true ||
    (typeof event.getModifierState === 'function' && event.getModifierState('Control') === true);

  /**
   * A composing keydown can omit ctrlKey while Control is still down. A normal key does
   * not, so a missed Control keyup is dropped from the event itself. `controlIsDown`
   * still trusts the latch and must not be used for this check.
   */
  const releaseStaleControl = (event: KeyboardEvent): void => {
    if (composingKey(event) || eventReportsControl(event)) return;
    controlDown = false;
  };

  const settle = (key: NaturalRewriteKey, target: EventTarget | null): boolean => {
    const wasArmed = armed;
    const next = reduceNaturalRewriteKey(armed, key);
    if (next.armed && !wasArmed) {
      armedTarget = target;
      // A new composing Control+Enter. The previous rewrite must not block its
      // compositionend, even when the echo already cleared the swallow timer.
      clearStarted();
    }
    armed = next.armed;
    if (!next.run) return false;
    const from = key.type === 'keydown' ? target : armedTarget;
    armedTarget = null;
    const ran = start(from);
    if (ran) noteStarted();
    return ran;
  };

  const onKeyDown = (event: Event): void => {
    if (!(event instanceof KeyboardEvent) || event.repeat) return;
    if (isControlKey(event)) {
      controlDown = true;
      return;
    }
    expireHold();
    releaseStaleControl(event);

    const composingEnter = composingKey(event) && isEnterKey(event);
    if (composingEnter) {
      // A composing Enter is a new gesture. On a Mac the keydown often omits
      // Control, so it does not arm and the old `started` flag used to stay set.
      // compositionend and the keyup that actually carries Control then return
      // without rewriting, and every later chord in that hold window is dropped.
      // An echo of a gesture already in progress is not composing anymore.
      if (!compositionOpen) {
        clearPending();
        pendingTarget = null;
      }
      compositionOpen = true;
      echoConsumed = false;
      clearStarted();
    } else if (!(compositionOpen && isFollowUpEnter(event))) {
      // A different key means this Enter is no longer waiting on the syllable.
      compositionOpen = false;
      clearPending();
      pendingTarget = null;
    }

    // The syllable is not committed yet. This Enter is not a new rewrite, and it must
    // not disarm the gesture. It also must not reach the page: Control+Enter sends the
    // Korean draft, and a plain Enter inserts a newline.
    if (
      compositionOpen &&
      isFollowUpEnter(event) &&
      (armed || pendingTarget !== null || (swallowUntil > 0 && now() <= swallowUntil))
    ) {
      echoConsumed = true;
      swallowUntil = 0;
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    if (swallowUntil > 0 && now() <= swallowUntil && isFollowUpEnter(event)) {
      // The latch must not turn the IME's plain echo into a new shortcut. Only a key
      // that itself reports Control is a later Control+Enter.
      const shortcut =
        eventReportsControl(event) &&
        isNaturalRewriteShortcut({
          key: event.key,
          ctrlKey: true,
          metaKey: event.metaKey,
          altKey: event.altKey,
          shiftKey: event.shiftKey,
          isComposing: event.isComposing,
        });
      // A later Control+Enter is its own gesture. An English field keeps the key, the
      // same way a committed Control+Enter does. The IME's echo is the Enter that no
      // longer reports Control.
      if (shortcut) {
        swallowUntil = 0;
        if (started && readNaturalFieldDraft(doc, event.target)) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        clearStarted();
        armed = false;
        armedTarget = null;
      } else {
        swallowUntil = 0;
        // The field can still hold the previous syllable. Starting here snapshots
        // that Korean, and compositionend is ignored because the rewrite already
        // started. The committed syllable then fails the snapshot check.
        if (!compositionOpen && !started && armed && start(event.target ?? armedTarget)) {
          noteStarted();
          armed = false;
          armedTarget = null;
        }
        // Swallow only an echo of a rewrite that is already running. An English field,
        // and a syllable that is not in the field yet, keep the key.
        if (!started) return;
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }

    const ran = settle(keyOf('keydown', event), event.target);
    // The window is only for the Enter the IME sends after a composing Control+Enter.
    // A key that was already committed must not eat the reader's next line break.
    if (armed) holdFollowUp();
    if (!ran) return;
    event.preventDefault();
    event.stopPropagation();
  };

  const onKeyUp = (event: Event): void => {
    if (!(event instanceof KeyboardEvent)) return;
    if (isControlKey(event)) {
      controlDown = false;
      return;
    }
    releaseStaleControl(event);
    expireHold();
    const controlHeld = eventReportsControl(event) || controlDown;
    const blockedModifier =
      event.altKey === true || event.shiftKey === true || event.metaKey === true;
    // Mac Hangul often delivers this Enter's keyup, still isComposing and with Control
    // only here, before compositionend. The keydown did not arm. Leaving the keyup
    // on the floor drops the chord, so the echo is not swallowed and the committed
    // syllable has nothing waiting for it. The same field then rewrites or does not
    // depending on which order Chrome picked. Wait for compositionend, and keep the
    // short fallback when that event never arrives. A rewrite already in flight must
    // not make this keyup return early.
    if (
      isEnterKey(event) &&
      (compositionOpen || (event.isComposing === true && controlHeld)) &&
      (event.isComposing !== true || controlHeld)
    ) {
      if (blockedModifier) {
        compositionOpen = false;
        clearPending();
        pendingTarget = null;
        armed = false;
        armedTarget = null;
        return;
      }
      if (!controlHeld) {
        armed = false;
        armedTarget = null;
        pendingTarget = null;
        compositionOpen = false;
        clearPending();
        return;
      }
      clearStarted();
      if (!armed) pendingTarget = event.target;
      compositionOpen = true;
      holdFollowUp();
      schedulePendingStart();
      return;
    }
    if (started) return;
    if (compositionOpen && !isEnterKey(event)) {
      compositionOpen = false;
      clearPending();
      pendingTarget = null;
    }
    if (armed) {
      if (settle(keyOf('keyup', event), event.target)) holdFollowUp();
      return;
    }
    // The composing keydown never reported Control, and no compositionend ran the
    // rewrite. The keyup still has Control: that is the shortcut.
    if (event.isComposing === true) return;
    const key = keyOf('keyup', event);
    if (!isNaturalRewriteShortcut(key)) return;
    if (start(event.target)) {
      noteStarted();
      holdFollowUp();
    }
  };

  const onCompositionEnd = (): void => {
    compositionOpen = false;
    clearPending();
    if (started) return;
    const target = armed ? armedTarget : pendingTarget;
    if (!armed && pendingTarget === null) return;
    // Don't go through the reducer here. A failed read must leave the gesture armed so
    // the echo Enter or the fallback timer can start once the syllable is in the field.
    if (!start(target)) {
      schedulePendingStart();
      return;
    }
    noteStarted();
    armed = false;
    armedTarget = null;
    pendingTarget = null;
    holdFollowUp();
  };

  /** Starts a rewrite of the field the key was in. False when there is nothing to rewrite. */
  const start = (target: EventTarget | null): boolean => {
    const draft = readNaturalFieldDraft(doc, target);
    if (!draft) return false;

    controller?.abort();
    const current = new AbortController();
    controller = current;
    const token = ++generation;
    show(shortcut.labels.running, true);

    const publish = (piece: string): void => {
      if (token !== generation || current.signal.aborted) return;
      applyNaturalFieldResult(draft, piece);
    };

    void shortcut
      .rewrite(draft.text, current.signal, publish)
      .then((english) => {
        if (token !== generation || current.signal.aborted) return;
        if (english.trim().length === 0 || !applyNaturalFieldResult(draft, english)) {
          // An empty result is a failed rewrite. A field that changed under us keeps the
          // reader's text, and says so: a status that just vanished looked like the key
          // had done nothing.
          if (english.trim().length === 0) show(shortcut.labels.failed, false);
          else if (shortcut.labels.changed) show(shortcut.labels.changed, false);
          else hide();
          return;
        }
        hide();
      })
      .catch(() => {
        if (token !== generation || current.signal.aborted) return;
        show(shortcut.labels.failed, false);
      });
    return true;
  };

  /**
   * Leaving the page (another app, the input source switcher, another tab) can take the
   * Control keyup with it. A latch left set turns the next composing plain Enter into a
   * rewrite, and composing keys never clear it.
   */
  const onFocusLost = (): void => {
    controlDown = false;
  };
  const onVisibility = (): void => {
    if (doc.visibilityState === 'hidden') controlDown = false;
  };

  const view = doc.defaultView;
  doc.addEventListener('keydown', onKeyDown, true);
  doc.addEventListener('keyup', onKeyUp, true);
  doc.addEventListener('compositionend', onCompositionEnd, true);
  doc.addEventListener('visibilitychange', onVisibility);
  view?.addEventListener('blur', onFocusLost);
  return () => {
    clearPending();
    generation += 1;
    controller?.abort();
    doc.removeEventListener('keydown', onKeyDown, true);
    doc.removeEventListener('keyup', onKeyUp, true);
    doc.removeEventListener('compositionend', onCompositionEnd, true);
    doc.removeEventListener('visibilitychange', onVisibility);
    view?.removeEventListener('blur', onFocusLost);
    hide();
  };
}
