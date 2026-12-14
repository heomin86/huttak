import { expect, test, type Page } from '@playwright/test';
import { loadExtension, type LoadedExtension } from './extension';
import { FIXTURE_ORIGIN, injectContentScript } from './page';

/**
 * Mac Hangul IME shapes for Control+Enter, driven through the built content script.
 *
 * - compositionend-first: the syllable commits, then keyup carries Control.
 * - keyup-first: the composing Enter keyup already has Control, and compositionend follows.
 *   Control is not on the keydown. keyCode 229, isComposing.
 * - no-compositionend: that keyup is the only signal, and the ~50ms fallback must rewrite.
 *
 * The Enter that follows the chord has no Control. It must not submit or insert a newline,
 * and it must not open a second swallow window over the reader's next Enter.
 */

type Order = 'compositionend-first' | 'keyup-first' | 'no-compositionend';

const PHRASES = [
  '안녕하세요',
  '감사합니다',
  '오늘 늦어요',
  '확인 부탁드립니다',
  '회의가 길었어요',
  '다시 보내 주세요',
  '점심 먹었어요',
  '내일 봐요',
];

const ORDERS: Order[] = [
  'compositionend-first',
  'compositionend-first',
  'keyup-first',
  'no-compositionend',
  'keyup-first',
  'compositionend-first',
  'no-compositionend',
  'keyup-first',
];

interface GestureResult {
  afterEcho: string;
  echoPrevented: boolean;
  accepted: number;
}

let extension: LoadedExtension;

function englishOf(phrase: string): string {
  return `§en§${phrase}`;
}

async function openFieldPage(): Promise<Page> {
  const page = await extension.context.newPage();
  await page.goto(`${FIXTURE_ORIGIN}/natural-field.html`);
  await page.evaluate(() => {
    const state = { accepted: 0 };
    (window as unknown as { __fieldAccepts: { accepted: number } }).__fieldAccepts = state;
    document.documentElement.setAttribute(
      'data-bench-pace',
      JSON.stringify({ ttfbMs: 40, msPerChar: 0, deltas: 0 }),
    );
    const form = document.querySelector('form');
    form?.addEventListener('submit', (event) => {
      event.preventDefault();
    });
    const onKeyDown = (event: Event): void => {
      if (!(event instanceof KeyboardEvent)) return;
      if (event.isComposing) return;
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (event.key !== 'Enter' && event.code !== 'Enter' && event.keyCode !== 13) return;
      if (event.defaultPrevented) return;
      state.accepted += 1;
      const field = event.currentTarget;
      if (field instanceof HTMLTextAreaElement) field.value += '\n';
      else if (field instanceof HTMLInputElement) {
        field.form?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      } else if (field instanceof HTMLElement) {
        field.textContent = `${field.textContent ?? ''}\n`;
      }
    };
    for (const field of document.querySelectorAll('textarea, input, [contenteditable]')) {
      field.addEventListener('keydown', onKeyDown);
    }
  });
  await injectContentScript(extension.worker, page);
  return page;
}

async function gesture(
  page: Page,
  selector: string,
  phrase: string,
  order: Order,
): Promise<GestureResult> {
  return page.evaluate(
    ({ selector, phrase, order }) => {
      const field = document.querySelector(selector);
      if (!(field instanceof HTMLElement)) throw new Error(`missing ${selector}`);
      const state = (window as unknown as { __fieldAccepts: { accepted: number } }).__fieldAccepts;
      const before = state.accepted;

      const write = (text: string): void => {
        if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
          field.value = text;
          field.focus();
          field.setSelectionRange(text.length, text.length);
          return;
        }
        field.textContent = text;
        field.focus();
        const selection = field.ownerDocument.getSelection();
        const range = field.ownerDocument.createRange();
        range.selectNodeContents(field);
        range.collapse(false);
        selection?.removeAllRanges();
        selection?.addRange(range);
      };

      const read = (): string => {
        if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
          return field.value;
        }
        return field.textContent ?? '';
      };

      const key = (type: 'keydown' | 'keyup', init: KeyboardEventInit): KeyboardEvent => {
        const event = new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init });
        field.dispatchEvent(event);
        return event;
      };

      // The last syllable is not in the field until compositionend, except when the IME
      // never emits one and the value is already committed.
      write(order === 'keyup-first' ? phrase.slice(0, -1) : phrase);
      key('keydown', { key: 'Process', code: 'Enter', keyCode: 229, isComposing: true });

      if (order === 'compositionend-first') {
        field.dispatchEvent(
          new CompositionEvent('compositionend', { bubbles: true, data: phrase.slice(-1) }),
        );
        key('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, ctrlKey: true });
      } else {
        key('keyup', {
          key: 'Enter',
          code: 'Enter',
          keyCode: 13,
          ctrlKey: true,
          isComposing: true,
        });
      }

      const echo = key('keydown', { key: 'Enter', code: 'Enter', keyCode: 13 });
      const afterEcho = read();

      if (order === 'keyup-first') {
        write(phrase);
        field.dispatchEvent(
          new CompositionEvent('compositionend', { bubbles: true, data: phrase.slice(-1) }),
        );
      }

      return { afterEcho, echoPrevented: echo.defaultPrevented, accepted: state.accepted - before };
    },
    { selector, phrase, order },
  );
}

async function fieldText(page: Page, selector: string): Promise<string> {
  return page.evaluate((selector) => {
    const field = document.querySelector(selector);
    if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)
      return field.value;
    return field?.textContent ?? '';
  }, selector);
}

async function expectEnglish(page: Page, selector: string, phrase: string): Promise<void> {
  const expected = englishOf(phrase);
  await expect
    .poll(async () => (await fieldText(page, selector)).replace(/\n+$/u, ''))
    .toBe(expected);
}

async function expectPageKeepsNextEnter(page: Page, selector: string): Promise<void> {
  const accepted = await page.evaluate((selector) => {
    const field = document.querySelector(selector);
    if (!(field instanceof HTMLElement)) throw new Error(`missing ${selector}`);
    const state = (window as unknown as { __fieldAccepts: { accepted: number } }).__fieldAccepts;
    const before = state.accepted;
    const event = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
    });
    field.dispatchEvent(event);
    return { prevented: event.defaultPrevented, accepted: state.accepted - before };
  }, selector);
  expect(accepted.prevented).toBe(false);
  expect(accepted.accepted).toBe(1);
}

async function rewrite(page: Page, selector: string, phrase: string, order: Order): Promise<void> {
  const held = order === 'keyup-first' ? phrase.slice(0, -1) : phrase;
  const result = await gesture(page, selector, phrase, order);
  expect(result.echoPrevented, `${order} ${phrase}`).toBe(true);
  expect(result.accepted, `${order} ${phrase}`).toBe(0);
  expect(result.afterEcho, `${order} ${phrase}`).toBe(held);
  await expectEnglish(page, selector, phrase);
  await expectPageKeepsNextEnter(page, selector);
}

test.describe('Control+Enter in a page field', () => {
  test.beforeAll(async () => {
    extension = await loadExtension('en-US');
  });

  test.afterAll(async () => {
    if (!extension) return;
    await extension.close();
  });

  for (const [name, selector, fresh] of [
    ['textarea', '#box', '#box-fresh'],
    ['input', '#line', '#line-fresh'],
    ['contenteditable', '#editor', '#editor-fresh'],
  ] as const) {
    test(`rewrites eight Korean sentences in one ${name}, then a fresh field`, async () => {
      const page = await openFieldPage();
      try {
        for (let index = 0; index < PHRASES.length; index += 1) {
          const phrase = PHRASES[index];
          const order = ORDERS[index];
          if (!phrase || !order) throw new Error('missing phrase');
          await rewrite(page, selector, phrase, order);
        }
        await rewrite(page, fresh, '반갑습니다', 'keyup-first');

        if (name === 'textarea') {
          const leftAlone = await page.evaluate((selector) => {
            const field = document.querySelector(selector);
            if (!(field instanceof HTMLTextAreaElement)) throw new Error('missing textarea');
            field.value = 'See you';
            field.focus();
            const control = new KeyboardEvent('keydown', {
              bubbles: true,
              cancelable: true,
              key: 'Enter',
              code: 'Enter',
              ctrlKey: true,
            });
            const command = new KeyboardEvent('keydown', {
              bubbles: true,
              cancelable: true,
              key: 'Enter',
              code: 'Enter',
              metaKey: true,
            });
            field.dispatchEvent(control);
            field.dispatchEvent(command);
            return {
              value: field.value,
              controlPrevented: control.defaultPrevented,
              commandPrevented: command.defaultPrevented,
            };
          }, selector);
          expect(leftAlone.value).toBe('See you');
          expect(leftAlone.controlPrevented).toBe(false);
          expect(leftAlone.commandPrevented).toBe(false);
        }
      } finally {
        await page.close();
      }
    });
  }

  test('replaces a linked composer once when the English streams, then again', async () => {
    const page = await openFieldPage();
    try {
      const phrases = [
        {
          prefix: '다 오해는 아니구요 ㅋ ',
          suffix: '지가 억울하다고 느끼면 이의신청 하시면 됩니다.',
        },
        {
          prefix: '감사합니다 ',
          suffix: '확인 부탁드립니다.',
        },
      ];
      for (const phrase of phrases) {
        const expected = await page.evaluate(({ prefix, suffix }) => {
          const composer = (
            window as unknown as {
              __linkComposer: {
                set: (prefix: string, href: string, label: string, suffix: string) => void;
              };
            }
          ).__linkComposer;
          composer.set(prefix, 'https://t.co/S21uyfoFK4', 'http://request.you', suffix);
          const field = document.querySelector('#linked');
          if (!(field instanceof HTMLElement)) throw new Error('missing linked composer');
          const source = (field.innerText || field.textContent || '')
            .replace(/\r\n?/g, '\n')
            .replace(/[ \t]+/g, ' ')
            .trim();
          document.documentElement.setAttribute(
            'data-bench-pace',
            JSON.stringify({ ttfbMs: 15, msPerChar: 0, deltas: 4 }),
          );
          field.focus();
          const event = new KeyboardEvent('keydown', {
            bubbles: true,
            cancelable: true,
            key: 'Enter',
            code: 'Enter',
            ctrlKey: true,
          });
          field.dispatchEvent(event);
          return { expected: `§en§${source}`, prevented: event.defaultPrevented };
        }, phrase);
        expect(expected.prevented).toBe(true);
        await expect.poll(async () => fieldText(page, '#linked')).toBe(expected.expected);
        const links = await page.evaluate(() => document.querySelectorAll('#linked a').length);
        expect(links).toBe(0);
        const text = await fieldText(page, '#linked');
        expect(text.split('http://request.you').length).toBe(2);
      }
    } finally {
      await page.close();
    }
  });

  test('replaces every line of a linked composer when the English streams, then again', async () => {
    const page = await openFieldPage();
    try {
      const drafts = [
        [
          { text: '마케팅의 마법이야.' },
          { before: '나 100달러 ', link: 'http://request.you', after: ' 결제했어.' },
          { text: '아니 1000달러도 결제할것 같아.' },
          { text: '당신의 제품은 그만한 가치가 있어.' },
        ],
        [
          { text: '감사합니다.' },
          { before: '확인 ', link: 'http://request.you', after: ' 부탁드립니다.' },
          { text: '다시 보낼게요.' },
          { text: '이 정도면 충분해요.' },
        ],
      ];
      for (const blocks of drafts) {
        const expected = await page.evaluate((blocks) => {
          const composer = (
            window as unknown as {
              __linkComposer: {
                setParagraphs: (
                  blocks: Array<{ text?: string; before?: string; link?: string; after?: string }>,
                ) => void;
              };
            }
          ).__linkComposer;
          composer.setParagraphs(blocks);
          const field = document.querySelector('#linked');
          if (!(field instanceof HTMLElement)) throw new Error('missing linked composer');
          const source = (field.innerText || field.textContent || '')
            .replace(/\r\n?/g, '\n')
            .replace(/[ \t]+/g, ' ')
            .replace(/\n+$/g, '')
            .trim();
          document.documentElement.setAttribute(
            'data-bench-pace',
            JSON.stringify({ ttfbMs: 15, msPerChar: 0, deltas: 4 }),
          );
          field.focus();
          const event = new KeyboardEvent('keydown', {
            bubbles: true,
            cancelable: true,
            key: 'Enter',
            code: 'Enter',
            ctrlKey: true,
          });
          field.dispatchEvent(event);
          return { expected: `§en§${source}`, prevented: event.defaultPrevented };
        }, blocks);
        expect(expected.prevented).toBe(true);
        await expect
          .poll(async () => {
            const text = await page.evaluate(() => {
              const field = document.querySelector('#linked');
              if (!(field instanceof HTMLElement)) return '';
              return (field.innerText || '').replace(/\n+$/g, '');
            });
            return text;
          })
          .toBe(expected.expected);
        const after = await page.evaluate(() => {
          const field = document.querySelector('#linked');
          if (!(field instanceof HTMLElement)) throw new Error('missing linked composer');
          return {
            text: (field.innerText || '').replace(/\n+$/g, ''),
            links: field.querySelectorAll('a').length,
          };
        });
        expect(after.links).toBe(0);
        expect(after.text.split('http://request.you').length).toBe(2);
        expect(after.text.split('\n').at(-1)).not.toBe('Your');
        expect(after.text.split('\n').at(-1)).not.toBe('당신의');
        // One English blob only. A partial #36 replace leaves middle Hangul
        // lines and never equals the full `§en§…` draft above.
        expect(after.text.startsWith('§en§')).toBe(true);
        expect(after.text.split('§en§').length).toBe(2);

        // A second Control+Enter must not copy the URL or leave a link.
        // With SAKUTTO_FAKE_ENGINE the English is `§en§` + the Korean draft, so
        // Hangul remains and the chord may rewrite again; the golden is still
        // one URL string and no <a>. The #36 path appended beside the link.
        await page.evaluate(() => {
          const field = document.querySelector('#linked');
          if (!(field instanceof HTMLElement)) throw new Error('missing linked composer');
          field.focus();
          field.dispatchEvent(
            new KeyboardEvent('keydown', {
              bubbles: true,
              cancelable: true,
              key: 'Enter',
              code: 'Enter',
              ctrlKey: true,
            }),
          );
        });
        await expect
          .poll(async () => {
            return page.evaluate(() => {
              const field = document.querySelector('#linked');
              if (!(field instanceof HTMLElement)) {
                return { text: '', links: -1, urls: -1 };
              }
              const text = (field.innerText || '').replace(/\n+$/g, '');
              return {
                text,
                links: field.querySelectorAll('a').length,
                urls: text.split('http://request.you').length - 1,
              };
            });
          })
          .toMatchObject({ links: 0, urls: 1 });
        const afterSecond = await page.evaluate(() => {
          const field = document.querySelector('#linked');
          if (!(field instanceof HTMLElement)) throw new Error('missing linked composer');
          return (field.innerText || '').replace(/\n+$/g, '');
        });
        expect(afterSecond.split('\n').at(-1)).not.toBe('Your');
        expect(afterSecond.includes('http://request.you http://request.you')).toBe(false);
      }
    } finally {
      await page.close();
    }
  });
});
