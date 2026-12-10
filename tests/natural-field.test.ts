// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { NATURAL_AMERICAN_TASK, type Engine, type TranslateOptions } from '@/engine/types';
import {
  applyNaturalFieldResult,
  containsHangul,
  installNaturalFieldShortcut,
  readNaturalFieldDraft,
} from '@/dom/natural-field';
import { collectNaturalRewrite } from '@/dom/natural-rewrite';

const labels = { running: 'Rewriting…', failed: 'Failed' };

function press(target: HTMLElement, init: KeyboardEventInit): KeyboardEvent {
  target.focus();
  const event = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(event);
  return event;
}

describe('Hangul in a page field', () => {
  it('recognizes syllables and jamo and ignores Latin text', () => {
    expect(containsHangul('오늘 늦을 것 같아요')).toBe(true);
    expect(containsHangul('ㄱ')).toBe(true);
    expect(containsHangul('Sounds good')).toBe(false);
  });

  it('reads the whole field when the caret is in Korean', () => {
    document.body.innerHTML = '<textarea id="box"></textarea>';
    const box = document.querySelector('textarea')!;
    box.value = '  오늘 회의가 길어요.  ';
    box.focus();
    box.setSelectionRange(box.value.length, box.value.length);

    const draft = readNaturalFieldDraft(document, box);
    expect(draft?.mode).toBe('value');
    expect(draft?.text).toBe('오늘 회의가 길어요.');
    expect(draft?.raw).toBe('  오늘 회의가 길어요.  ');
  });

  it('reads only a Hangul selection', () => {
    document.body.innerHTML = '<textarea id="box"></textarea>';
    const box = document.querySelector('textarea')!;
    box.value = 'Hello 오늘 늦어요';
    box.focus();
    box.setSelectionRange(6, box.value.length);

    const draft = readNaturalFieldDraft(document, box);
    expect(draft?.mode).toBe('selection');
    expect(draft?.text).toBe('오늘 늦어요');
    expect(draft?.selectionStart).toBe(6);
  });

  it('leaves an English field and a password alone', () => {
    document.body.innerHTML = '<textarea id="note"></textarea><input id="secret" type="password">';
    const note = document.querySelector('textarea')!;
    note.value = 'See you tomorrow';
    note.focus();
    expect(readNaturalFieldDraft(document, note)).toBeNull();

    const secret = document.querySelector('input')!;
    secret.value = '비밀번호';
    secret.focus();
    expect(readNaturalFieldDraft(document, secret)).toBeNull();
  });

  it('does not take a non-Korean selection inside a Korean field', () => {
    document.body.innerHTML = '<textarea></textarea>';
    const box = document.querySelector('textarea')!;
    box.value = '오늘 Hello';
    box.focus();
    box.setSelectionRange(3, box.value.length);
    expect(readNaturalFieldDraft(document, box)).toBeNull();
  });
});

describe('writing the English back', () => {
  it('replaces a textarea and notifies the page', () => {
    document.body.innerHTML = '<textarea></textarea>';
    const box = document.querySelector('textarea')!;
    box.value = '오늘 늦어요';
    box.focus();
    const draft = readNaturalFieldDraft(document, box);
    const inputs: Event[] = [];
    box.addEventListener('input', (event) => inputs.push(event));

    expect(draft && applyNaturalFieldResult(draft, ' Running late. ')).toBe(true);
    expect(box.value).toBe('Running late.');
    expect(inputs).toHaveLength(1);
  });

  it('replaces only the selected Korean', () => {
    document.body.innerHTML = '<textarea></textarea>';
    const box = document.querySelector('textarea')!;
    box.value = 'Hello 오늘 늦어요';
    box.focus();
    box.setSelectionRange(6, box.value.length);
    const draft = readNaturalFieldDraft(document, box);

    expect(draft && applyNaturalFieldResult(draft, 'running late')).toBe(true);
    expect(box.value).toBe('Hello running late');
  });

  it('replaces Korean when the IME appended one newline after the snapshot', () => {
    document.body.innerHTML = '<textarea></textarea>';
    const box = document.querySelector('textarea')!;
    box.value = '오늘 늦어요';
    box.focus();
    const draft = readNaturalFieldDraft(document, box)!;
    box.value = `${draft.raw}\n`;

    expect(applyNaturalFieldResult(draft, 'Running late.')).toBe(true);
    expect(box.value).toBe('Running late.');
  });

  it('does not overwrite Korean the reader changed while the rewrite was in flight', () => {
    document.body.innerHTML = '<textarea></textarea>';
    const box = document.querySelector('textarea')!;
    box.value = '오늘 늦어요';
    box.focus();
    const draft = readNaturalFieldDraft(document, box)!;
    box.value = '오늘 늦어요. 다시 쓸게요';

    expect(applyNaturalFieldResult(draft, 'Running late.')).toBe(false);
    expect(box.value).toBe('오늘 늦어요. 다시 쓸게요');
  });

  it('replaces a contenteditable field', () => {
    document.body.innerHTML = '<div id="editor" contenteditable="true">오늘 늦어요</div>';
    const editor = document.querySelector('div')!;
    editor.focus();
    const draft = readNaturalFieldDraft(document, editor);

    expect(draft?.mode).toBe('value');
    expect(draft && applyNaturalFieldResult(draft, 'Running late.')).toBe(true);
    expect(editor.textContent).toBe('Running late.');
  });
});

const SUSPENSION =
  "If you feel you've been wrongfully suspended from your account or stopped earning income, you can file a request.";

/**
 * A contenteditable that keeps its own leaves, the way X's composer does.
 * A link is an atomic leaf between text nodes. `insertText` (what `execCommand`
 * does, and it never fires `beforeinput`) inserts the string beside that link
 * and leaves the Korean in place. A later piece is inserted again, so the
 * English overlaps and the link is copied. A direct DOM write is undone.
 * `beforeinput` `insertReplacementText` whose selection covers every leaf,
 * anchored on text nodes, replaces the field once.
 */
function installRichLinkEditor(field: HTMLElement): {
  states: string[];
  refill: (prefix: string, label: string, suffix: string) => void;
  stop: () => void;
} {
  type Leaf = { kind: 'text'; text: string } | { kind: 'link'; text: string };
  let model: Leaf[] = [];
  let rendering = false;
  const states: string[] = [];
  const original = document.execCommand;

  const plain = (): string => model.map((leaf) => leaf.text).join('');

  const render = (): void => {
    rendering = true;
    field.replaceChildren();
    for (const leaf of model) {
      if (leaf.kind === 'text') {
        field.append(document.createTextNode(leaf.text));
        continue;
      }
      const link = document.createElement('a');
      link.href = 'https://t.co/S21uyfoFK4';
      link.textContent = leaf.text;
      field.append(link);
    }
    rendering = false;
    states.push(field.textContent ?? '');
  };

  const refill = (prefix: string, label: string, suffix: string): void => {
    model = [
      { kind: 'text', text: prefix },
      { kind: 'link', text: label },
      { kind: 'text', text: suffix },
    ];
    render();
  };

  const coversEveryLeaf = (): boolean => {
    const selection = field.ownerDocument.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return false;
    if (selection.anchorNode?.nodeType !== Node.TEXT_NODE) return false;
    if (selection.focusNode?.nodeType !== Node.TEXT_NODE) return false;
    const selected = selection.toString();
    return selected === plain() || selected === (field.textContent ?? '');
  };

  field.addEventListener('beforeinput', (event) => {
    if (!(event instanceof InputEvent)) return;
    if (event.inputType !== 'insertReplacementText' || !coversEveryLeaf()) return;
    event.preventDefault();
    model = [{ kind: 'text', text: event.data ?? '' }];
    render();
  });

  document.execCommand = ((command: string, showUI?: boolean, value?: string): boolean => {
    if (command === 'insertText' && typeof value === 'string') {
      const linkAt = model.findIndex((leaf) => leaf.kind === 'link');
      const piece: Leaf = { kind: 'text', text: value };
      if (linkAt === -1) model.push(piece);
      else model.splice(linkAt, 0, piece, { kind: 'link', text: 'http://request.you' });
      render();
      return true;
    }
    return typeof original === 'function' ? original.call(document, command, showUI, value) : false;
  }) as typeof document.execCommand;

  const observer = new MutationObserver(() => {
    if (rendering) return;
    const links = field.querySelectorAll('a').length;
    const modelLinks = model.filter((leaf) => leaf.kind === 'link').length;
    if ((field.textContent ?? '') === plain() && links === modelLinks) return;
    render();
  });
  observer.observe(field, { childList: true, subtree: true, characterData: true });

  return {
    states,
    refill,
    stop: () => {
      observer.disconnect();
      document.execCommand = original;
    },
  };
}

describe('Control+Enter in a composer that splits text around a link', () => {
  it('replaces the whole field once when the English streams in pieces, then again', async () => {
    document.body.innerHTML = '<div id="editor" contenteditable="true"></div>';
    const editor = document.querySelector('div')!;
    const rich = installRichLinkEditor(editor);
    const slice = "'ve been wrongfully suspended";
    const second = 'Thank you. If the suspension was a mistake, you can file a request.';
    const headOf = (full: string): string => full.slice(0, full.indexOf('request.')).trim();
    const stream = (full: string, publish?: (piece: string) => void): void => {
      publish?.(headOf(full));
      publish?.(full);
    };
    const stop = installNaturalFieldShortcut(document, {
      labels,
      rewrite: (_text, _signal, publish?: (piece: string) => void) => {
        const full = editor.textContent?.includes('감사합니다') ? second : SUSPENSION;
        stream(full, publish);
        return Promise.resolve(full);
      },
    });

    try {
      rich.refill(
        '다 오해는 아니구요 ㅋ ',
        'http://request.you',
        '지가 억울하다고 느끼면 이의신청 하시면 됩니다.',
      );
      editor.focus();
      const first = press(editor, { key: 'Enter', code: 'Enter', ctrlKey: true });
      expect(first.defaultPrevented).toBe(true);
      await Promise.resolve();
      await Promise.resolve();

      expect(editor.textContent).toBe(SUSPENSION);
      expect(editor.querySelectorAll('a')).toHaveLength(0);
      expect(editor.textContent?.split(slice).length).toBe(2);
      expect(rich.states).toContain(headOf(SUSPENSION));
      expect(rich.states.at(-1)).toBe(SUSPENSION);

      rich.refill('감사합니다 ', 'http://request.you', '확인 부탁드립니다.');
      editor.focus();
      const again = press(editor, { key: 'Enter', code: 'Enter', ctrlKey: true });
      expect(again.defaultPrevented).toBe(true);
      await Promise.resolve();
      await Promise.resolve();

      expect(editor.textContent).toBe(second);
      expect(editor.querySelectorAll('a')).toHaveLength(0);
      expect(editor.textContent?.includes('감사합니다')).toBe(false);
      expect(editor.textContent?.split('you can file a request.').length).toBe(2);
    } finally {
      stop();
      rich.stop();
    }
  });
});

const PARAGRAPH_ENGLISH = [
  "That's the magic of marketing.",
  'I paid 100 dollars.',
  'I think I will pay 1000 dollars too.',
  'Your product is worth that.',
].join('\n');

const PARAGRAPH_ENGLISH_AGAIN = [
  'Thank you.',
  'Please check this.',
  'I can send it again.',
  'Your note is enough.',
].join('\n');

type ParagraphLeaf = { kind: 'text'; text: string } | { kind: 'link'; href: string; text: string };
type ParagraphBlock = ParagraphLeaf[];

/**
 * X's composer as several paragraph blocks. A URL is its own link between text
 * nodes. Lexical applies that range only while the DOM selection is still a
 * caret. A selection that already spans the blocks is what the editor keeps:
 * the target ranges are ignored, the first block and the first word of the
 * last line change, and the Korean around the link stays. A collapsed target
 * range appends beside the link and copies it. A direct DOM write is put back.
 * One target range from the first text node through the last, dispatched while
 * the caret is collapsed, replaces the field.
 */
function installParagraphLinkEditor(field: HTMLElement): {
  states: string[];
  setLines: (blocks: ParagraphBlock[]) => void;
  stop: () => void;
} {
  const href = 'https://t.co/S21uyfoFK4';
  let blocks: ParagraphBlock[] = [];
  let rendering = false;
  const states: string[] = [];
  const original = document.execCommand;

  const plain = (): string =>
    blocks.map((block) => block.map((leaf) => leaf.text).join('')).join('\n');

  const render = (): void => {
    rendering = true;
    field.replaceChildren();
    for (const block of blocks) {
      const row = document.createElement('div');
      for (const leaf of block) {
        if (leaf.kind === 'text') {
          if (leaf.text.length > 0) row.append(document.createTextNode(leaf.text));
          continue;
        }
        const link = document.createElement('a');
        link.href = leaf.href;
        link.textContent = leaf.text;
        row.append(link);
      }
      field.append(row);
    }
    rendering = false;
    states.push(field.innerText);
  };

  const textNodes = (): Text[] => {
    const nodes: Text[] = [];
    const visit = (node: Node): void => {
      if (node.nodeType === Node.TEXT_NODE) {
        const text = node as Text;
        if (text.data.length > 0) nodes.push(text);
        return;
      }
      for (const child of node.childNodes) visit(child);
    };
    visit(field);
    return nodes;
  };

  const targetRangesOf = (
    event: Event,
  ): Array<{
    startContainer: Node;
    startOffset: number;
    endContainer: Node;
    endOffset: number;
    collapsed?: boolean;
  }> => {
    if (!(event instanceof InputEvent)) return [];
    const read = (event as InputEvent & { getTargetRanges?: () => StaticRange[] }).getTargetRanges;
    if (typeof read !== 'function') return [];
    try {
      return read.call(event);
    } catch {
      return [];
    }
  };

  const coversField = (
    ranges: Array<{
      startContainer: Node;
      startOffset: number;
      endContainer: Node;
      endOffset: number;
    }>,
  ): boolean => {
    if (ranges.length !== 1) return false;
    const range = ranges[0];
    const nodes = textNodes();
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    if (!range || !first || !last) return false;
    return (
      range.startContainer === first &&
      range.startOffset === 0 &&
      range.endContainer === last &&
      range.endOffset === last.data.length
    );
  };

  const partialReplace = (data: string): void => {
    const lines = data.split('\n');
    const prefix = lines[0] ?? '';
    const tail = (lines[lines.length - 1] ?? '').match(/\S+/u)?.[0] ?? '';
    if (blocks.length === 0) return;
    blocks[0] = [{ kind: 'text', text: prefix }];
    if (blocks.length > 1) blocks[blocks.length - 1] = [{ kind: 'text', text: tail }];
  };

  const appendBesideLink = (data: string): void => {
    const block = blocks.find((item) => item.some((leaf) => leaf.kind === 'link'));
    const linkAt = block?.findIndex((leaf) => leaf.kind === 'link') ?? -1;
    if (!block || linkAt < 0) {
      blocks.push([{ kind: 'text', text: data }]);
      return;
    }
    block.splice(
      linkAt,
      0,
      { kind: 'text', text: data },
      { kind: 'link', href, text: 'http://request.you' },
    );
  };

  field.addEventListener('beforeinput', (event) => {
    if (!(event instanceof InputEvent) || event.inputType !== 'insertReplacementText') return;
    const ranges = targetRangesOf(event);
    const selection = field.ownerDocument.getSelection();
    event.preventDefault();
    // Lexical builds its selection from the DOM on beforeinput, and applies
    // getTargetRanges() only while that selection is collapsed. A selection
    // that already spans the blocks is kept, the ranges are ignored, and the
    // edit becomes the first line plus the first word of the last line.
    if (selection?.isCollapsed === true && coversField(ranges)) {
      blocks = (event.data ?? '').split('\n').map((line) => [{ kind: 'text', text: line }]);
      render();
      return;
    }
    if (ranges.length === 1 && ranges[0]?.collapsed === true) appendBesideLink(event.data ?? '');
    else partialReplace(event.data ?? '');
    render();
  });

  document.execCommand = ((command: string, showUI?: boolean, value?: string): boolean => {
    if (command === 'insertText' && typeof value === 'string') {
      appendBesideLink(value);
      render();
      return true;
    }
    return typeof original === 'function' ? original.call(document, command, showUI, value) : false;
  }) as typeof document.execCommand;

  const observer = new MutationObserver(() => {
    if (rendering) return;
    const links = field.querySelectorAll('a').length;
    const modelLinks = blocks.flat().filter((leaf) => leaf.kind === 'link').length;
    if (field.innerText === plain() && links === modelLinks) return;
    render();
  });
  observer.observe(field, { childList: true, subtree: true, characterData: true });

  return {
    states,
    setLines: (next) => {
      blocks = next.map((block) => block.map((leaf) => ({ ...leaf })));
      render();
    },
    stop: () => {
      observer.disconnect();
      document.execCommand = original;
    },
  };
}

describe('Control+Enter in a multi-paragraph composer with a link', () => {
  it('replaces every line when the English streams, then does not duplicate it', async () => {
    document.body.innerHTML = '<div id="editor" contenteditable="true"></div>';
    const editor = document.querySelector('div')!;
    const rich = installParagraphLinkEditor(editor);
    const stream = (full: string, publish?: (piece: string) => void): void => {
      const lines = full.split('\n');
      publish?.(lines[0] ?? '');
      publish?.(full);
    };
    const stop = installNaturalFieldShortcut(document, {
      labels,
      rewrite: (text, _signal, publish?: (piece: string) => void) => {
        const full = text.includes('감사합니다') ? PARAGRAPH_ENGLISH_AGAIN : PARAGRAPH_ENGLISH;
        stream(full, publish);
        return Promise.resolve(full);
      },
    });

    try {
      rich.setLines([
        [{ kind: 'text', text: '마케팅의 마법이야.' }],
        [
          { kind: 'text', text: '나 100달러 ' },
          { kind: 'link', href: 'https://t.co/S21uyfoFK4', text: 'http://request.you' },
          { kind: 'text', text: ' 결제했어.' },
        ],
        [{ kind: 'text', text: '아니 1000달러도 결제할것 같아.' }],
        [{ kind: 'text', text: '당신의 제품은 그만한 가치가 있어.' }],
      ]);
      editor.focus();
      const first = press(editor, { key: 'Enter', code: 'Enter', ctrlKey: true });
      expect(first.defaultPrevented).toBe(true);
      await Promise.resolve();
      await Promise.resolve();

      // A partial replace leaves the English opening, the Korean around the
      // link, and a tail cut to "Your".
      expect(editor.innerText).toBe(PARAGRAPH_ENGLISH);
      expect(editor.querySelectorAll('a')).toHaveLength(0);
      expect(editor.innerText.includes('나 100달러')).toBe(false);
      expect(editor.innerText.includes('아니 1000달러도 결제할것 같아.')).toBe(false);
      expect(editor.innerText.split('\n').at(-1)).not.toBe('Your');
      expect(editor.innerText.split("That's the magic of marketing.").length).toBe(2);
      expect(rich.states.at(-1)).toBe(PARAGRAPH_ENGLISH);

      const second = press(editor, { key: 'Enter', code: 'Enter', ctrlKey: true });
      expect(second.defaultPrevented).toBe(false);
      await Promise.resolve();
      await Promise.resolve();
      expect(editor.innerText).toBe(PARAGRAPH_ENGLISH);
      expect(editor.querySelectorAll('a')).toHaveLength(0);

      rich.setLines([
        [{ kind: 'text', text: '감사합니다.' }],
        [
          { kind: 'text', text: '확인 ' },
          { kind: 'link', href: 'https://t.co/S21uyfoFK4', text: 'http://request.you' },
          { kind: 'text', text: '부탁드립니다.' },
        ],
        [{ kind: 'text', text: '다시 보낼게요.' }],
        [{ kind: 'text', text: '이 정도면 충분해요.' }],
      ]);
      editor.focus();
      const again = press(editor, { key: 'Enter', code: 'Enter', ctrlKey: true });
      expect(again.defaultPrevented).toBe(true);
      await Promise.resolve();
      await Promise.resolve();

      expect(editor.innerText).toBe(PARAGRAPH_ENGLISH_AGAIN);
      expect(editor.querySelectorAll('a')).toHaveLength(0);
      expect(editor.innerText.includes('감사합니다')).toBe(false);
      expect(editor.innerText.includes("That's the magic of marketing.")).toBe(false);
      expect(editor.innerText.split('Your note is enough.').length).toBe(2);
      expect(editor.innerText.split('http://request.you').length).toBe(1);
    } finally {
      stop();
      rich.stop();
    }
  });
});

describe('Control+Enter on a web page', () => {
  it('rewrites Korean and ignores Command+Enter and English', async () => {
    document.body.innerHTML = '<textarea></textarea>';
    const box = document.querySelector('textarea')!;
    const seen: string[] = [];
    const stop = installNaturalFieldShortcut(document, {
      labels,
      rewrite: (text) => {
        seen.push(text);
        return Promise.resolve('Running late.');
      },
    });

    box.value = '오늘 늦어요';
    const command = press(box, { key: 'Enter', metaKey: true });
    expect(command.defaultPrevented).toBe(false);
    expect(seen).toEqual([]);

    const control = press(box, { key: 'Enter', ctrlKey: true });
    expect(control.defaultPrevented).toBe(true);
    await Promise.resolve();
    await Promise.resolve();
    expect(seen).toEqual(['오늘 늦어요']);
    expect(box.value).toBe('Running late.');
    expect(document.querySelector('sakutto-natural-status')).toBeNull();

    box.value = 'See you';
    const english = press(box, { key: 'Enter', ctrlKey: true });
    expect(english.defaultPrevented).toBe(false);
    stop();
  });

  it('shows a failure and keeps the Korean when the rewrite throws', async () => {
    document.body.innerHTML = '<textarea></textarea>';
    const box = document.querySelector('textarea')!;
    box.value = '오늘 늦어요';
    const stop = installNaturalFieldShortcut(document, {
      labels,
      rewrite: () => Promise.reject(new Error('offline')),
    });

    press(box, { key: 'Enter', ctrlKey: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(box.value).toBe('오늘 늦어요');
    expect(document.querySelector('sakutto-natural-status')?.textContent).toBe('Failed');
    stop();
  });

  it('says so when the field changed before the English came back', async () => {
    document.body.innerHTML = '<textarea></textarea>';
    const box = document.querySelector('textarea')!;
    box.value = '오늘 늦어요';
    let finish: (value: string) => void = () => undefined;
    const stop = installNaturalFieldShortcut(document, {
      labels: { ...labels, changed: 'Changed' },
      rewrite: () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    });

    press(box, { key: 'Enter', ctrlKey: true });
    box.value = '오늘 늦어요. 다시';
    finish('Running late.');
    await Promise.resolve();
    await Promise.resolve();
    expect(box.value).toBe('오늘 늦어요. 다시');
    expect(document.querySelector('sakutto-natural-status')?.textContent).toBe('Changed');
    stop();
  });

  it('forgets a Control keyup lost to another window', async () => {
    document.body.innerHTML = '<textarea></textarea>';
    const box = document.querySelector('textarea')!;
    box.value = '오늘 늦어';
    const seen: string[] = [];
    const stop = installNaturalFieldShortcut(document, {
      labels,
      rewrite: (text) => {
        seen.push(text);
        return Promise.resolve('Late.');
      },
    });

    press(box, { key: 'Control', code: 'ControlLeft', ctrlKey: true });
    window.dispatchEvent(new Event('blur'));
    // A plain composing Enter, then its commit. Without the reset the latch reads Control.
    press(box, { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: true });
    box.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '요' }));
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(seen).toEqual([]);
    stop();
  });

  it('ignores a key that is still composing', () => {
    document.body.innerHTML = '<textarea></textarea>';
    const box = document.querySelector('textarea')!;
    box.value = '오늘';
    let called = false;
    const stop = installNaturalFieldShortcut(document, {
      labels,
      rewrite: () => {
        called = true;
        return Promise.resolve('Hi');
      },
    });
    const event = press(box, { key: 'Enter', ctrlKey: true, isComposing: true });
    expect(event.defaultPrevented).toBe(false);
    expect(called).toBe(false);
    stop();
  });

  it('does not pull focus back when the reader moved to another field', async () => {
    document.body.innerHTML = '<textarea id="a"></textarea><input id="b" />';
    const box = document.querySelector('textarea')!;
    const other = document.querySelector('input')!;
    box.value = '오늘 늦어요';
    let finish: (value: string) => void = () => {};
    const stop = installNaturalFieldShortcut(document, {
      labels,
      rewrite: () => new Promise<string>((resolve) => (finish = resolve)),
    });
    press(box, { key: 'Enter', ctrlKey: true });
    other.focus();
    finish('Running late today');
    await Promise.resolve();
    await Promise.resolve();
    expect(box.value).toBe('Running late today');
    expect(document.activeElement).toBe(other);
    stop();
  });

  function composingField(): { box: HTMLTextAreaElement; calls: string[]; stop: () => void } {
    document.body.innerHTML = '<textarea></textarea>';
    const box = document.querySelector('textarea')!;
    box.value = '안녕하세요';
    const calls: string[] = [];
    const stop = installNaturalFieldShortcut(document, {
      labels,
      rewrite: (text) => {
        calls.push(text);
        return Promise.resolve('Hello');
      },
    });
    return { box, calls, stop };
  }

  it('rewrites once after the last syllable is committed', async () => {
    const { box, calls, stop } = composingField();
    press(box, { key: 'Process', code: 'Enter', keyCode: 229, ctrlKey: true, isComposing: true });
    expect(calls).toEqual([]);
    box.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '요' }));
    expect(calls).toEqual(['안녕하세요']);
    await Promise.resolve();
    await Promise.resolve();
    expect(box.value).toBe('Hello');
    stop();
  });

  it('swallows the Control+Enter the IME repeats after committing', () => {
    const { box, calls, stop } = composingField();
    press(box, { key: 'Enter', ctrlKey: true, isComposing: true });
    box.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '요' }));
    const repeated = press(box, { key: 'Enter', ctrlKey: true });
    expect(repeated.defaultPrevented).toBe(true);
    expect(calls).toEqual(['안녕하세요']);
    stop();
  });

  it('starts on keyup when the IME sends no compositionend', async () => {
    const { box, calls, stop } = composingField();
    try {
      press(box, { key: 'Enter', ctrlKey: true, isComposing: true });
      box.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'Enter', ctrlKey: true }));
      // keyup is not proof the syllable is in the field yet. compositionend usually
      // follows it; when the IME never emits one, the rewrite starts after a short wait.
      expect(calls).toEqual([]);
      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(calls).toEqual(['안녕하세요']);
    } finally {
      stop();
    }
  });

  it('rewrites the syllable that lands after Enter keyup', async () => {
    document.body.innerHTML = '<textarea></textarea>';
    const box = document.querySelector('textarea')!;
    box.value = '안녕하세';
    const calls: string[] = [];
    let finish: (value: string) => void = () => {};
    const stop = installNaturalFieldShortcut(document, {
      labels,
      rewrite: (text) => {
        calls.push(text);
        return new Promise<string>((resolve) => {
          finish = resolve;
        });
      },
    });
    try {
      press(box, { key: 'Control', code: 'ControlLeft', ctrlKey: true });
      press(box, { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: true });
      box.dispatchEvent(
        new KeyboardEvent('keyup', {
          bubbles: true,
          key: 'Enter',
          code: 'Enter',
          ctrlKey: true,
        }),
      );
      expect(calls).toEqual([]);

      box.value = '안녕하세요';
      box.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '요' }));
      expect(calls).toEqual(['안녕하세요']);
      const echo = press(box, { key: 'Enter', code: 'Enter', keyCode: 13 });
      expect(echo.defaultPrevented).toBe(true);
      expect(calls).toEqual(['안녕하세요']);

      finish('Hello');
      await Promise.resolve();
      await Promise.resolve();
      expect(box.value).toBe('Hello');

      const later = press(box, { key: 'Enter', code: 'Enter' });
      expect(later.defaultPrevented).toBe(false);
    } finally {
      stop();
    }
  });

  it('keeps the gesture when Control shows up on keyup before the field has Korean', () => {
    const { box, calls, stop } = composingField();
    try {
      box.value = '';
      const composing = press(box, {
        key: 'Enter',
        code: 'Enter',
        keyCode: 229,
        isComposing: true,
      });
      expect(composing.defaultPrevented).toBe(false);
      box.dispatchEvent(
        new KeyboardEvent('keyup', {
          bubbles: true,
          key: 'Enter',
          code: 'Enter',
          ctrlKey: true,
        }),
      );
      expect(calls).toEqual([]);
      box.value = '안녕하세요';
      box.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '요' }));
      expect(calls).toEqual(['안녕하세요']);
    } finally {
      stop();
    }
  });

  it('rewrites the whole contenteditable once composition commits after keyup', () => {
    document.body.innerHTML = '<div id="editor" contenteditable="true">안녕하세</div>';
    const editor = document.querySelector('div')!;
    const calls: string[] = [];
    const stop = installNaturalFieldShortcut(document, {
      labels,
      rewrite: (text) => {
        calls.push(text);
        return Promise.resolve('Hello');
      },
    });
    try {
      editor.focus();
      const node = editor.firstChild;
      if (node) {
        const range = document.createRange();
        range.setStart(node, 3);
        range.setEnd(node, 4);
        const selection = document.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }
      press(editor, {
        key: 'Enter',
        code: 'Enter',
        keyCode: 229,
        isComposing: true,
        ctrlKey: true,
      });
      editor.dispatchEvent(
        new KeyboardEvent('keyup', {
          bubbles: true,
          key: 'Enter',
          code: 'Enter',
          ctrlKey: true,
        }),
      );
      expect(calls).toEqual([]);

      editor.textContent = '안녕하세요';
      document.getSelection()?.removeAllRanges();
      editor.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '요' }));
      expect(calls).toEqual(['안녕하세요']);
    } finally {
      stop();
    }
  });

  it('does not let a Control echo send the draft before the syllable is committed', () => {
    document.body.innerHTML = '<textarea></textarea>';
    const box = document.querySelector('textarea')!;
    box.value = '안녕하세';
    const calls: string[] = [];
    const stop = installNaturalFieldShortcut(document, {
      labels,
      rewrite: (text) => {
        calls.push(text);
        return Promise.resolve('Hello');
      },
    });
    box.addEventListener('keydown', (event) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.ctrlKey && (event.key === 'Enter' || event.keyCode === 13)) box.value = 'sent';
    });
    try {
      press(box, { key: 'Control', code: 'ControlLeft', ctrlKey: true });
      press(box, { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: true });
      box.dispatchEvent(
        new KeyboardEvent('keyup', {
          bubbles: true,
          key: 'Enter',
          code: 'Enter',
          ctrlKey: true,
        }),
      );
      const echo = press(box, { key: 'Enter', code: 'Enter', keyCode: 13, ctrlKey: true });
      expect(echo.defaultPrevented).toBe(true);
      expect(box.value).toBe('안녕하세');
      expect(calls).toEqual([]);

      box.value = '안녕하세요';
      box.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '요' }));
      expect(calls).toEqual(['안녕하세요']);
    } finally {
      stop();
    }
  });

  it('does not let a plain echo insert a newline before the syllable is committed', () => {
    document.body.innerHTML = '<textarea></textarea>';
    const box = document.querySelector('textarea')!;
    box.value = '안녕하세';
    const calls: string[] = [];
    const stop = installNaturalFieldShortcut(document, {
      labels,
      rewrite: (text) => {
        calls.push(text);
        return Promise.resolve('Hello');
      },
    });
    box.addEventListener('keydown', (event) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === 'Enter' || event.keyCode === 13) box.value += '\n';
    });
    try {
      press(box, { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: true });
      box.dispatchEvent(
        new KeyboardEvent('keyup', {
          bubbles: true,
          key: 'Enter',
          code: 'Enter',
          ctrlKey: true,
        }),
      );
      const echo = press(box, { key: 'Enter', code: 'Enter', keyCode: 13 });
      expect(echo.defaultPrevented).toBe(true);
      expect(box.value).toBe('안녕하세');
      expect(calls).toEqual([]);

      box.value = '안녕하세요';
      box.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '요' }));
      expect(calls).toEqual(['안녕하세요']);
    } finally {
      stop();
    }
  });

  it('lets the next Enter through after an echo that arrived before compositionend', () => {
    document.body.innerHTML = '<textarea></textarea>';
    const box = document.querySelector('textarea')!;
    box.value = '안녕하세요';
    const calls: string[] = [];
    const stop = installNaturalFieldShortcut(document, {
      labels,
      rewrite: (text) => {
        calls.push(text);
        return Promise.resolve('Hello');
      },
    });
    box.addEventListener('keydown', (event) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === 'Enter' || event.keyCode === 13) box.value += '\n';
    });
    try {
      press(box, { key: 'Control', code: 'ControlLeft', ctrlKey: true });
      press(box, { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: true });
      box.dispatchEvent(
        new KeyboardEvent('keyup', {
          bubbles: true,
          key: 'Enter',
          code: 'Enter',
          ctrlKey: true,
        }),
      );
      const echo = press(box, { key: 'Enter', code: 'Enter', keyCode: 13 });
      expect(echo.defaultPrevented).toBe(true);
      expect(box.value).toBe('안녕하세요');

      box.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '요' }));
      expect(calls).toEqual(['안녕하세요']);

      const next = press(box, { key: 'Enter', code: 'Enter', keyCode: 13 });
      expect(next.defaultPrevented).toBe(false);
      expect(box.value).toBe('안녕하세요\n');
    } finally {
      stop();
    }
  });

  it('lets the next Enter through when the fallback follows an already swallowed echo', async () => {
    document.body.innerHTML = '<textarea></textarea>';
    const box = document.querySelector('textarea')!;
    box.value = '안녕하세요';
    const calls: string[] = [];
    const stop = installNaturalFieldShortcut(document, {
      labels,
      rewrite: (text) => {
        calls.push(text);
        return Promise.resolve('Hello');
      },
    });
    box.addEventListener('keydown', (event) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === 'Enter' || event.keyCode === 13) box.value += '\n';
    });
    try {
      press(box, { key: 'Control', code: 'ControlLeft', ctrlKey: true });
      press(box, { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: true });
      box.dispatchEvent(
        new KeyboardEvent('keyup', {
          bubbles: true,
          key: 'Enter',
          code: 'Enter',
          ctrlKey: true,
        }),
      );
      const echo = press(box, { key: 'Enter', code: 'Enter', keyCode: 13 });
      expect(echo.defaultPrevented).toBe(true);
      expect(calls).toEqual([]);

      await new Promise((resolve) => setTimeout(resolve, 60));
      expect(calls).toEqual(['안녕하세요']);

      const next = press(box, { key: 'Enter', code: 'Enter', keyCode: 13 });
      expect(next.defaultPrevented).toBe(false);
      expect(box.value).toBe('Hello\n');
    } finally {
      stop();
    }
  });

  it('does not start when Control is released before the syllable is committed', () => {
    const { box, calls, stop } = composingField();
    press(box, { key: 'Enter', ctrlKey: true, isComposing: true });
    box.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'a' }));
    box.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '요' }));
    expect(calls).toEqual([]);
    stop();
  });

  it('leaves Command+Enter alone while composing', () => {
    const { box, calls, stop } = composingField();
    press(box, { key: 'Enter', metaKey: true, isComposing: true });
    box.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '요' }));
    expect(calls).toEqual([]);
    stop();
  });

  it('rewrites when Control+Enter ends composition and the echo Enter has no ctrlKey', async () => {
    document.body.innerHTML = '<textarea></textarea>';
    const box = document.querySelector('textarea')!;
    box.value = '안녕하세요';
    const calls: string[] = [];
    let finish: (value: string) => void = () => {};
    const stop = installNaturalFieldShortcut(document, {
      labels,
      rewrite: (text) => {
        calls.push(text);
        return new Promise<string>((resolve) => {
          finish = resolve;
        });
      },
    });
    box.addEventListener('keydown', (event) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === 'Enter' || event.keyCode === 13) box.value += '\n';
    });

    press(box, { key: 'Control', code: 'ControlLeft', ctrlKey: true });
    const composing = press(box, {
      key: 'Enter',
      code: 'Enter',
      keyCode: 229,
      isComposing: true,
    });
    expect(composing.defaultPrevented).toBe(false);
    expect(calls).toEqual([]);

    box.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '요' }));
    expect(calls).toEqual(['안녕하세요']);

    const echo = press(box, { key: 'Enter', code: 'Enter', keyCode: 13 });
    expect(echo.defaultPrevented).toBe(true);
    expect(calls).toEqual(['안녕하세요']);
    expect(box.value).toBe('안녕하세요');

    finish('Hello');
    await Promise.resolve();
    await Promise.resolve();
    expect(box.value).toBe('Hello');
    stop();
  });

  it('keeps rewriting when Control arrives only on keyup', async () => {
    document.body.innerHTML = '<textarea id="a"></textarea><textarea id="b"></textarea>';
    const box = document.querySelector('#a') as HTMLTextAreaElement;
    const other = document.querySelector('#b') as HTMLTextAreaElement;
    const calls: string[] = [];
    const stop = installNaturalFieldShortcut(document, {
      labels,
      rewrite: (text) => {
        calls.push(text);
        return Promise.resolve('Hello');
      },
    });
    box.addEventListener('keydown', (event) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === 'Enter' || event.keyCode === 13) box.value += '\n';
    });
    const phrases = ['안녕하세요', '감사합니다', '오늘 늦어요', '확인 부탁드립니다'];
    try {
      for (const phrase of phrases) {
        box.value = phrase;
        // The Hangul IME often omits Control on the composing keydown. The keyup
        // is the event that still has it. `started` from the previous rewrite
        // must not eat that keyup.
        press(box, { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: true });
        box.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '요' }));
        box.dispatchEvent(
          new KeyboardEvent('keyup', { bubbles: true, key: 'Enter', code: 'Enter', ctrlKey: true }),
        );
        const echo = press(box, { key: 'Enter', code: 'Enter', keyCode: 13 });
        expect(echo.defaultPrevented).toBe(true);
        await Promise.resolve();
        await Promise.resolve();
        expect(box.value).toBe('Hello');
      }
      expect(calls).toEqual(phrases);

      other.value = '반갑습니다';
      other.focus();
      press(other, { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: true });
      other.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '다' }));
      other.dispatchEvent(
        new KeyboardEvent('keyup', { bubbles: true, key: 'Enter', code: 'Enter', ctrlKey: true }),
      );
      await Promise.resolve();
      await Promise.resolve();
      expect(calls).toEqual([...phrases, '반갑습니다']);
      expect(other.value).toBe('Hello');

      box.value = 'See you';
      const english = press(box, { key: 'Enter', ctrlKey: true });
      const command = press(box, { key: 'Enter', metaKey: true });
      expect(english.defaultPrevented).toBe(false);
      expect(command.defaultPrevented).toBe(false);
      expect(calls).toEqual([...phrases, '반갑습니다']);
    } finally {
      stop();
    }
  });

  it('keeps rewriting when keyup precedes compositionend on later chords', async () => {
    const { box, calls, stop } = composingField();
    const phrases = ['안녕하세요', '감사합니다', '오늘 늦어요'];
    box.addEventListener('keydown', (event) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === 'Enter' || event.keyCode === 13) box.value += '\n';
    });
    try {
      for (const phrase of phrases) {
        box.value = phrase.slice(0, -1);
        press(box, { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: true });
        box.dispatchEvent(
          new KeyboardEvent('keyup', { bubbles: true, key: 'Enter', code: 'Enter', ctrlKey: true }),
        );
        box.value = phrase;
        box.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '요' }));
        const echo = press(box, { key: 'Enter', code: 'Enter', keyCode: 13 });
        expect(echo.defaultPrevented).toBe(true);
        await Promise.resolve();
        await Promise.resolve();
        expect(box.value).toBe('Hello');
      }
      expect(calls).toEqual(phrases);
    } finally {
      stop();
    }
  });

  it('keeps rewriting when Control is only on a composing keyup', async () => {
    document.body.innerHTML = '<textarea id="a"></textarea><textarea id="b"></textarea>';
    const box = document.querySelector('#a') as HTMLTextAreaElement;
    const other = document.querySelector('#b') as HTMLTextAreaElement;
    const calls: string[] = [];
    const stop = installNaturalFieldShortcut(document, {
      labels,
      rewrite: (text) => {
        calls.push(text);
        return new Promise((resolve) => {
          setTimeout(() => resolve(`EN:${text}`), 15);
        });
      },
    });
    const watch = (field: HTMLTextAreaElement): void => {
      field.addEventListener('keydown', (event) => {
        if (event.defaultPrevented || event.isComposing) return;
        if (event.key === 'Enter' || event.keyCode === 13) field.value += '\n';
      });
    };
    watch(box);
    watch(other);
    const phrases = [
      '안녕하세요',
      '감사합니다',
      '오늘 늦어요',
      '확인 부탁드립니다',
      '회의가 길었어요',
      '다시 보내 주세요',
      '점심 먹었어요',
      '내일 봐요',
    ];
    const macKeyup = async (field: HTMLTextAreaElement, phrase: string): Promise<void> => {
      field.value = phrase.slice(0, -1);
      field.focus();
      press(field, { key: 'Process', code: 'Enter', keyCode: 229, isComposing: true });
      field.dispatchEvent(
        new KeyboardEvent('keyup', {
          bubbles: true,
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          ctrlKey: true,
          isComposing: true,
        }),
      );
      const echo = press(field, { key: 'Enter', code: 'Enter', keyCode: 13 });
      expect(echo.defaultPrevented).toBe(true);
      expect(field.value).toBe(phrase.slice(0, -1));
      field.value = phrase;
      field.dispatchEvent(
        new CompositionEvent('compositionend', { bubbles: true, data: phrase.slice(-1) }),
      );
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(field.value).toBe(`EN:${phrase}`);
      const next = press(field, { key: 'Enter', code: 'Enter', keyCode: 13 });
      expect(next.defaultPrevented).toBe(false);
      expect(field.value).toBe(`EN:${phrase}\n`);
    };
    try {
      for (const phrase of phrases) await macKeyup(box, phrase);
      expect(calls).toEqual(phrases);
      await macKeyup(other, '반갑습니다');
      expect(calls).toEqual([...phrases, '반갑습니다']);
    } finally {
      stop();
    }
  });

  it('rewrites again after the IME echo of the first composing Control+Enter', () => {
    const { box, calls, stop } = composingField();
    press(box, { key: 'Control', code: 'ControlLeft', ctrlKey: true });
    press(box, { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: true });
    box.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '요' }));
    const echo = press(box, { key: 'Enter', code: 'Enter', keyCode: 13 });
    expect(echo.defaultPrevented).toBe(true);
    expect(calls).toEqual(['안녕하세요']);

    box.value = '감사합니다';
    press(box, { key: 'Control', code: 'ControlLeft', ctrlKey: true });
    press(box, { key: 'Enter', code: 'Enter', keyCode: 229, isComposing: true });
    box.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '다' }));
    expect(calls).toEqual(['안녕하세요', '감사합니다']);
    const again = press(box, { key: 'Enter', code: 'Enter', keyCode: 13 });
    expect(again.defaultPrevented).toBe(true);
    expect(calls).toEqual(['안녕하세요', '감사합니다']);
    stop();
  });

  it('drops a missed Control keyup so a later Enter stays with the page', () => {
    const { box, calls, stop } = composingField();
    press(box, { key: 'Control', code: 'ControlLeft', ctrlKey: true });
    const typed = press(box, { key: 'a', code: 'KeyA' });
    expect(typed.defaultPrevented).toBe(false);
    const enter = press(box, { key: 'Enter', code: 'Enter' });
    expect(enter.defaultPrevented).toBe(false);
    expect(calls).toEqual([]);
    stop();
  });

  it('does not rewrite the plain Enter that reveals a missed Control keyup', () => {
    const { box, calls, stop } = composingField();
    press(box, { key: 'Control', code: 'ControlLeft', ctrlKey: true });
    const enter = press(box, { key: 'Enter', code: 'Enter' });
    expect(enter.defaultPrevented).toBe(false);
    expect(calls).toEqual([]);
    stop();
  });

  it('starts from keyup when the composing keydown never reported Control', () => {
    const { box, calls, stop } = composingField();
    const composing = press(box, {
      key: 'Enter',
      code: 'Enter',
      keyCode: 229,
      isComposing: true,
    });
    expect(composing.defaultPrevented).toBe(false);
    box.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true, data: '요' }));
    expect(calls).toEqual([]);
    box.dispatchEvent(
      new KeyboardEvent('keyup', {
        bubbles: true,
        key: 'Enter',
        code: 'Enter',
        ctrlKey: true,
      }),
    );
    expect(calls).toEqual(['안녕하세요']);
    stop();
  });
});

describe('the webpage rewrite request', () => {
  it('asks for natural American English and keeps the final text', async () => {
    let options: TranslateOptions | null = null;
    const engine: Engine = {
      async *translate(segments, next) {
        options = next;
        yield { id: segments[0]!.id, textDelta: 'Run' };
        yield { id: segments[0]!.id, textDelta: 'ning', restart: true };
        yield { id: segments[0]!.id, final: 'Running late.' };
      },
    };

    const result = await collectNaturalRewrite(
      engine,
      '  오늘 늦어요  ',
      new AbortController().signal,
      [{ source: '회의', target: 'the meeting' }],
    );

    expect(result).toBe('Running late.');
    expect(options).not.toBeNull();
    expect(options!.task).toBe(NATURAL_AMERICAN_TASK);
    expect(options!.src).toBe('ko');
    expect(options!.tgt).toBe('en');
    expect(options!.glossary).toEqual([{ source: '회의', target: 'the meeting' }]);
  });

  it('keeps one copy when a streamed snapshot repeats the English', async () => {
    const full = SUSPENSION;
    const engine: Engine = {
      async *translate() {
        yield { id: 'natural-field', textDelta: full.slice(0, full.indexOf('request.')) };
        yield { id: 'natural-field', textDelta: full };
        yield { id: 'natural-field', final: full.slice(0, 24) };
      },
    };

    const result = await collectNaturalRewrite(
      engine,
      '다 오해는 아니구요 ㅋ 이의신청 하시면 됩니다.',
      new AbortController().signal,
    );

    expect(result).toBe(full);
    expect(result.split("'ve been wrongfully suspended").length).toBe(2);
  });
});
