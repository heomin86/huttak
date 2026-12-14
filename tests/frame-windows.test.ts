// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { FrameWindowListener } from '@/dom/frame-windows';
import { PageSession, type PageEngine, type SessionPreferences } from '@/dom/session';

const labels = {
  original: '原文',
  chromeNote: 'Chrome の内蔵翻訳',
  machine: 'PLaMo による機械翻訳です。',
  selectionPending: '翻訳しています…',
  selectionFailed: 'この選択範囲を翻訳できませんでした。',
  selectionTitle: '選択したテキスト',
  selectionIcon: '選択したテキストを翻訳します',
  close: '閉じる',
  bilingualOn: 'このサイトの表示を対訳にしました。',
  replaceOn: 'このサイトの表示を置換にしました。',
  barLabel: '翻訳の進み具合',
  barProgress: (done: number, total: number) => `翻訳中 ${String(done)} / ${String(total)}`,
  barRate: (tokens: string, segments: string) => `${tokens} tok/s · ${segments} seg/s`,
  barDone: '翻訳しました。',
  barPartial: (blocks: number) => `翻訳できない箇所が ${String(blocks)} 件残っています。`,
  barOriginal: '原文に戻す',
  barAlways: 'このサイトを常に翻訳します',
  barAlwaysOn: 'このサイトは常に翻訳します。',
};

/**
 * Properties a page may still read on another origin's window. `removeEventListener` is
 * not one of them: reading it throws SecurityError.
 */
const CROSS_ORIGIN_READABLE = new Set<PropertyKey>([
  'closed',
  'frames',
  'length',
  'location',
  'opener',
  'parent',
  'self',
  'top',
  'window',
  'postMessage',
  'blur',
  'focus',
  'close',
]);

type Flavor = 'chrome' | 'firefox';

/**
 * One frame window, the way a browser keeps it. The proxy object stays the same when the
 * frame navigates. Listeners live on the inner window and die with that document, except
 * the first about:blank window, which is handed to the next same-origin page. Once the
 * frame shows another origin, reading `removeEventListener` throws.
 */
class FrameModel {
  readonly element: HTMLIFrameElement;
  readonly proxy: Window;
  /** Names read on the proxy while it was showing another origin. */
  readonly blocked: string[] = [];
  removalCalls = 0;
  private inner = new EventTarget();
  private doc: Document | null;
  private initial = true;
  private crossOrigin = false;
  private gone = false;

  constructor(
    readonly flavor: Flavor,
    owner: Document,
  ) {
    this.element = owner.createElement('iframe');
    this.element.setAttribute('srcdoc', '');
    Object.defineProperty(this.element, 'contentDocument', {
      configurable: true,
      get: () => (this.crossOrigin || this.gone ? null : this.doc),
    });
    Object.defineProperty(this.element, 'contentWindow', {
      configurable: true,
      get: () => (this.gone ? null : this.proxy),
    });
    const removeEventListener = (
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | EventListenerOptions,
    ): void => {
      this.removalCalls += 1;
      this.inner.removeEventListener(type, listener, options);
    };
    const own: Record<PropertyKey, () => unknown> = {
      addEventListener: () => this.inner.addEventListener.bind(this.inner),
      removeEventListener: () => removeEventListener,
      dispatchEvent: () => this.inner.dispatchEvent.bind(this.inner),
      document: () => this.doc,
      frameElement: () => (this.gone ? null : this.element),
      closed: () => this.gone,
      innerHeight: () => 150,
      innerWidth: () => 300,
    };
    this.proxy = new Proxy(Object.create(null) as object, {
      get: (_target, key) => {
        if (this.crossOrigin && !CROSS_ORIGIN_READABLE.has(key)) {
          this.blocked.push(String(key));
          throw new DOMException(
            `Failed to read a named property '${String(key)}' from 'Window': Blocked a frame with origin "https://mail.google.com" from accessing a frame with origin "https://chat.google.com". Protocols, domains, and ports must match.`,
            'SecurityError',
          );
        }
        if (Object.hasOwn(own, key)) return own[key]?.();
        const value: unknown = Reflect.get(window, key);
        return typeof value === 'function' ? (value as () => unknown).bind(window) : value;
      },
    }) as Window;
    this.doc = this.makeDocument();
  }

  /** The document the parent can read, if this frame is still same-origin. */
  get readable(): Document | null {
    return this.crossOrigin || this.gone ? null : this.doc;
  }

  navigate(to: 'same' | 'cross'): void {
    const reuse = to === 'same' && this.initial && !this.crossOrigin;
    if (!reuse) this.inner = new EventTarget();
    this.initial = false;
    this.crossOrigin = to === 'cross';
    this.doc = to === 'same' ? this.makeDocument() : null;
    this.removalCalls = 0;
    this.blocked.length = 0;
  }

  private makeDocument(): Document {
    const doc = document.implementation.createHTMLDocument('');
    Object.defineProperty(doc, 'defaultView', {
      configurable: true,
      get: () => {
        if (this.doc === doc && !this.gone && !this.crossOrigin) return this.proxy;
        return this.flavor === 'firefox' && !this.gone ? this.proxy : null;
      },
    });
    return doc;
  }
}

function preferences(): SessionPreferences {
  return {
    targetLanguage: 'ja',
    targetExplicit: true,
    form: 'polite',
    display: 'replace',
    auto: 'ask',
    host: 'mail.google.com',
    context: false,
    tier: 'c8',
    pace: 'quality',
  };
}

function engine(): PageEngine {
  return {
    async *translate(segments) {
      for (const segment of segments) {
        yield { id: segment.id, final: `訳:${segment.text}`, engine: 'plamo' };
      }
    },
  };
}

const sessions: PageSession[] = [];

function start(): PageSession {
  const session = new PageSession(document, {
    engine: engine(),
    labels,
    preferences: preferences(),
    scheduleFrame: (callback) => callback(),
    debounceMs: 20,
  });
  sessions.push(session);
  return session;
}

function close(session: PageSession): void {
  const index = sessions.indexOf(session);
  if (index >= 0) sessions.splice(index, 1);
  session.dispose();
}

afterEach(() => {
  for (const session of sessions.splice(0)) session.dispose();
  document.body.innerHTML = '';
  document.documentElement.lang = '';
});

describe('cross-origin frames', () => {
  it.each<Flavor>(['chrome', 'firefox'])(
    'does not read a frame window that moved to another origin (%s)',
    async (flavor) => {
      document.documentElement.lang = 'en';
      document.body.innerHTML = '<p>Hello world</p>';
      const frame = new FrameModel(flavor, document);
      document.body.append(frame.element);
      const blank = frame.readable;
      if (!blank) throw new Error('missing frame document');
      const session = start();

      // Gmail's chat frame is about:blank while the page binds, then loads chat.google.com.
      frame.navigate('cross');
      await session.translate();
      await session.whenIdle();
      expect(document.querySelector('p')?.textContent).toBe('訳:Hello world');

      close(session);
      expect(frame.blocked).toEqual([]);
      expect(frame.removalCalls).toBe(0);
    },
  );

  it('does not read a frame that is already another origin', async () => {
    document.body.innerHTML = '<p>Hello world</p>';
    const frame = new FrameModel('chrome', document);
    frame.navigate('cross');
    document.body.append(frame.element);
    const session = start();

    await session.translate();
    close(session);

    expect(frame.blocked).toEqual([]);
    expect(frame.removalCalls).toBe(0);
  });
});

describe('FrameWindowListener', () => {
  it('forgets a cross-origin frame without reading removeEventListener', () => {
    const frame = new FrameModel('firefox', document);
    document.body.append(frame.element);
    const blank = frame.readable;
    if (!blank) throw new Error('missing frame document');
    const keys = new FrameWindowListener('keydown', () => undefined);

    keys.sync([document, blank]);
    frame.navigate('cross');
    expect(() => {
      keys.sync([document]);
      keys.clear();
    }).not.toThrow();
    expect(frame.blocked).toEqual([]);
    expect(frame.removalCalls).toBe(0);
  });

  it('still removes the listener while the frame shows that same document', () => {
    const frame = new FrameModel('chrome', document);
    document.body.append(frame.element);
    const blank = frame.readable;
    if (!blank) throw new Error('missing frame document');
    const heard: string[] = [];
    const keys = new FrameWindowListener('keydown', (event) => {
      heard.push((event as KeyboardEvent).key);
    });
    keys.sync([document, blank]);
    frame.proxy.dispatchEvent(new KeyboardEvent('keydown', { key: 's' }));
    expect(heard).toEqual(['s']);

    keys.sync([document]);
    expect(frame.removalCalls).toBe(1);
    expect(frame.blocked).toEqual([]);
    frame.proxy.dispatchEvent(new KeyboardEvent('keydown', { key: 's' }));
    expect(heard).toEqual(['s']);
    keys.clear();
  });

  it('keeps the listener an about:blank window hands to its same-origin page', () => {
    const frame = new FrameModel('chrome', document);
    document.body.append(frame.element);
    const blank = frame.readable;
    if (!blank) throw new Error('missing frame document');
    let heard = 0;
    const keys = new FrameWindowListener('keydown', () => {
      heard += 1;
    });
    keys.sync([document, blank]);

    frame.navigate('same');
    const next = frame.readable;
    if (!next) throw new Error('missing frame document');
    keys.sync([document, next]);
    frame.proxy.dispatchEvent(new KeyboardEvent('keydown', { key: 's' }));
    expect(heard).toBe(1);
    expect(frame.blocked).toEqual([]);

    keys.clear();
    frame.proxy.dispatchEvent(new KeyboardEvent('keydown', { key: 's' }));
    expect(heard).toBe(1);
  });
});
