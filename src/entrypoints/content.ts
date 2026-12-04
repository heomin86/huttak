import { browser } from 'wxt/browser';
import { defineContentScript } from 'wxt/utils/define-content-script';
import { CaptionSession, type CaptionLabels } from '@/captions/session';
import { listPageBlocks } from '@/dom/blocks';
import { detectDocumentLanguage } from '@/dom/detect';
import { fakeTranslate } from '@/dom/fake-engine';
import { installNaturalFieldShortcut } from '@/dom/natural-field';
import { collectNaturalRewrite } from '@/dom/natural-rewrite';
import type { OverlayLabels } from '@/dom/overlay';
import { PageSession, preferencesFor } from '@/dom/session';
import {
  alwaysOpenScope,
  applySitePatch,
  loadSiteRule,
  pageHost,
  saveSiteRule,
  subscribeSiteRules,
} from '@/dom/sites';
import { isDefaultAltSShortcut, isPlainAltS } from '@/shared/shortcuts';
import { t } from '@/shared/i18n';
import {
  isModelProgressMessage,
  isPageCommandRequest,
  isPageInfoRequest,
  isPageStateRequest,
  requestCaptionBody,
  requestCaptionDiscovery,
  requestEngineStatus,
  requestEngineWarm,
  type PageCommandName,
  type PageInfo,
} from '@/shared/messages';
import { loadSettings, subscribeSettings } from '@/shared/storage';
import { translateViaBackground } from '@/shared/translation-client';

interface ContentBridgeGlobal {
  __sakuttoContentBridgeReady?: boolean;
}

const bridge = globalThis as typeof globalThis & ContentBridgeGlobal;

async function readSelectionShortcut(): Promise<boolean> {
  const response = await browser.runtime
    .sendMessage({ type: 'commands:shortcuts' })
    .catch(() => undefined);
  if (!response || typeof response !== 'object' || !('selection' in response)) return true;
  const selection = response.selection;
  if (selection === null) return true;
  if (typeof selection !== 'string' || selection.length === 0) return false;
  return isDefaultAltSShortcut(selection);
}

async function requestSiteAccess(host: string): Promise<boolean> {
  const response = await browser.runtime
    .sendMessage({ type: 'site:grant', host })
    .catch(() => false);
  return response === true;
}

function overlayLabels(): OverlayLabels {
  return {
    original: t('originalLabel'),
    chromeNote: t('chromeTranslationNote'),
    localNote: t('localServerNote'),
    machine: t('machineTranslationTooltip'),
    selectionPending: t('selectionPending'),
    selectionFailed: t('selectionFailed'),
    selectionTitle: t('selectionTitle'),
    selectionIcon: t('selectionIcon'),
    close: t('close'),
    bilingualOn: t('displayNowBilingual'),
    replaceOn: t('displayNowReplace'),
    barLabel: t('pageProgressLabel'),
    barProgress: (done, total) => t('pageProgress', [String(done), String(total)]),
    barRate: (tokens, segments) => t('pageRate', [tokens, segments]),
    barDone: t('pageTranslated'),
    barPartial: (blocks) => t('pagePartial', [String(blocks)]),
    barPostProgress: (done, total) => t('postProgress', [String(done), String(total)]),
    barPostDone: t('postTranslated'),
    barPostPartial: (blocks) => t('postPartial', [String(blocks)]),
    postNotFound: t('postNotFound'),
    barOriginal: t('restoreThisPage'),
    barAlways: t('alwaysTranslateSite'),
    barAlwaysOn: t('pageAlwaysOn'),
  };
}

function captionLabels(): CaptionLabels {
  return {
    translating: t('captionTranslating'),
    missing: t('captionMissing'),
    failed: t('captionFailed'),
    sameLanguage: t('captionSameLanguage'),
  };
}

function getPageInfo(): PageInfo {
  return {
    lang: document.documentElement.lang,
    translatableBlocks: listPageBlocks(document).length,
  };
}

export default defineContentScript({
  registration: 'runtime',
  main() {
    if (bridge.__sakuttoContentBridgeReady) return;
    if (pageHost(location.href) === null) return;
    bridge.__sakuttoContentBridgeReady = true;

    const stopNaturalField = installNaturalFieldShortcut(document, {
      labels: {
        running: t('naturalRunning'),
        failed: t('naturalFailed'),
        changed: t('naturalChanged'),
      },
      rewrite: async (text, signal, publish) => {
        if (!__SAKUTTO_FAKE_ENGINE__) void requestEngineWarm();
        const settings = await loadSettings();
        return collectNaturalRewrite(
          { translate: __SAKUTTO_FAKE_ENGINE__ ? fakeTranslate : translateViaBackground },
          text,
          signal,
          settings.glossary,
          publish,
        );
      },
    });
    document.defaultView?.addEventListener('pagehide', stopNaturalField, { once: true });

    const host = pageHost(location.href) ?? '';
    let allowSelectionShortcut = true;
    let lastCommand = '';
    let lastCommandAt = 0;
    void readSelectionShortcut().then((allowed) => {
      allowSelectionShortcut = allowed;
    });

    const sessionPromise = (async () => {
      const settings = await loadSettings();
      const rule = await loadSiteRule(host);
      const session = new PageSession(document, {
        engine: { translate: __SAKUTTO_FAKE_ENGINE__ ? fakeTranslate : translateViaBackground },
        labels: overlayLabels(),
        preferences: preferencesFor(settings, rule, host),
        onSitePatch: async (patch) => {
          const current = await loadSiteRule(host);
          await saveSiteRule(applySitePatch(current, { ...patch, host }));
        },
        onGrantSite: () => requestSiteAccess(host),
        selectionKey: (event) => allowSelectionShortcut && isPlainAltS(event),
      });

      const detected = await detectDocumentLanguage(document);
      session.setDetectedLanguage(detected);

      const captions = new CaptionSession(
        document,
        {
          discover: () => requestCaptionDiscovery(),
          readCaption: (languageCode, url) => requestCaptionBody(languageCode, url),
        },
        { translate: __SAKUTTO_FAKE_ENGINE__ ? fakeTranslate : translateViaBackground },
        captionLabels(),
      );

      const syncCaptions = (): void => {
        void (async () => {
          const [settings, rule] = await Promise.all([loadSettings(), loadSiteRule(host)]);
          const state = session.state();
          captions.setLabels(captionLabels());
          if (!state.active) {
            captions.stop();
            return;
          }
          const preferences = preferencesFor(settings, rule, host);
          captions.start({
            targetLanguage: state.targetLanguage,
            sourceLanguage: state.pageLanguage,
            form: preferences.form,
            ...(preferences.glossary ? { glossary: preferences.glossary } : {}),
          });
        })().catch(() => undefined);
      };

      const applyStored = async (): Promise<void> => {
        const [nextSettings, nextRule] = await Promise.all([loadSettings(), loadSiteRule(host)]);
        session.setLabels(overlayLabels());
        session.setPreferences(preferencesFor(nextSettings, nextRule, host));
        syncCaptions();
      };

      subscribeSettings(() => {
        void applyStored();
      });
      subscribeSiteRules(() => {
        void applyStored();
      });

      if (rule.auto === 'always') {
        if (!__SAKUTTO_FAKE_ENGINE__) {
          void requestEngineWarm();
          void requestEngineTier(session);
        }
        void session.translate(alwaysOpenScope(rule)).then(() => syncCaptions());
      }
      return { session, syncCaptions };
    })();

    const run = async (command: PageCommandName) => {
      const now = Date.now();
      if (lastCommand === command && now - lastCommandAt < 80) {
        return (await sessionPromise).session.state();
      }
      lastCommand = command;
      lastCommandAt = now;
      const { session, syncCaptions } = await sessionPromise;
      if (!__SAKUTTO_FAKE_ENGINE__) {
        void requestEngineWarm();
        void requestEngineTier(session);
      }
      await session.handle(command);
      syncCaptions();
      return session.state();
    };

    browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
      if (sender.id !== browser.runtime.id) return;
      if (isPageInfoRequest(message)) {
        sendResponse(getPageInfo());
        return;
      }
      if (isModelProgressMessage(message)) {
        if (message.status.state === 'loaded' && !__SAKUTTO_FAKE_ENGINE__) {
          void sessionPromise.then(({ session }) => requestEngineTier(session, true));
        }
        return;
      }
      if (!isPageCommandRequest(message) && !isPageStateRequest(message)) return;

      void sessionPromise.then(async ({ session }) => {
        if (isPageStateRequest(message)) {
          sendResponse(session.state());
          return;
        }
        if (isPageCommandRequest(message)) sendResponse(await run(message.command));
      });
      return true;
    });
  },
});

async function requestEngineTier(session: PageSession, retry = false): Promise<void> {
  try {
    const status = await requestEngineStatus();
    if (status?.tier) session.setTier(status.tier);
    if (retry || status?.model.state === 'loaded') session.retryUntranslated();
  } catch {
    // A load broadcast still re-queues the blocks that failed while the model loaded.
    if (retry) session.retryUntranslated();
  }
}
