import { expect, test, type Page } from '@playwright/test';
import { loadExtension, type LoadedExtension } from './extension';
import { FIXTURE_ORIGIN, commandPage, resetExtensionStorage, waitTranslated } from './page';

/** Must match `BAR_HEIGHT_PX` in `src/dom/overlay.ts`. */
const BAR_HEIGHT_PX = 40;

let extension: LoadedExtension;

async function openOverlayPage(): Promise<Page> {
  await resetExtensionStorage(extension.worker);
  const page = await extension.context.newPage();
  await page.goto(`${FIXTURE_ORIGIN}/overlay-bar.html`);
  await commandPage(extension.worker, page, 'toggle');
  await waitTranslated(page);
  await expect(page.locator('sakutto-bar')).toBeVisible();
  return page;
}

async function headerTop(page: Page, selector: string): Promise<string> {
  return page.evaluate((selector) => {
    const node = document.querySelector(selector);
    if (!(node instanceof HTMLElement)) return '';
    return node.style.getPropertyValue('top');
  }, selector);
}

async function headerTopPriority(page: Page, selector: string): Promise<string> {
  return page.evaluate((selector) => {
    const node = document.querySelector(selector);
    if (!(node instanceof HTMLElement)) return '';
    return node.style.getPropertyPriority('top');
  }, selector);
}

test.describe('translate bar over site chrome', () => {
  test.beforeAll(async () => {
    extension = await loadExtension('en-US');
  });

  test.afterAll(async () => {
    if (!extension) return;
    await extension.close();
  });

  test('keeps a fixed header under the bar after remount and restyle', async () => {
    const page = await openOverlayPage();
    try {
      await expect.poll(async () => headerTop(page, '#site-header')).toBe(`${String(BAR_HEIGHT_PX)}px`);
      expect(await headerTopPriority(page, '#site-header')).toBe('important');

      // Sticky strip lives in normal flow; padding under the bar should keep it
      // from sitting under the translate chrome.
      const stickyTop = await page.evaluate(() => {
        const strip = document.querySelector('#sticky-strip');
        if (!(strip instanceof HTMLElement)) return -1;
        return Math.round(strip.getBoundingClientRect().top);
      });
      expect(stickyTop).toBeGreaterThanOrEqual(BAR_HEIGHT_PX - 1);

      // X remounts the menu. The new node never received the first write.
      await page.evaluate(() => {
        const current = document.querySelector('#site-header');
        if (!(current instanceof HTMLElement)) throw new Error('missing header');
        const next = document.createElement('header');
        next.id = 'site-header';
        next.setAttribute('role', 'banner');
        next.textContent = 'Site menu remounted';
        next.style.position = 'fixed';
        next.style.left = '0';
        next.style.right = '0';
        next.style.height = '53px';
        next.style.top = '0px';
        next.style.zIndex = '20';
        next.style.background = '#ffffff';
        current.replaceWith(next);
      });
      await expect.poll(async () => headerTop(page, '#site-header')).toBe(`${String(BAR_HEIGHT_PX)}px`);
      expect(await headerTopPriority(page, '#site-header')).toBe('important');

      // X rewrites the inline style on a later render.
      await page.evaluate(() => {
        const header = document.querySelector('#site-header');
        if (!(header instanceof HTMLElement)) throw new Error('missing header');
        header.style.setProperty('top', '0px');
      });
      await expect.poll(async () => headerTop(page, '#site-header')).toBe(`${String(BAR_HEIGHT_PX)}px`);
      expect(await headerTopPriority(page, '#site-header')).toBe('important');

      // Class-based restyle that clears the inline offset must also be put back.
      await page.evaluate(() => {
        const header = document.querySelector('#site-header');
        if (!(header instanceof HTMLElement)) throw new Error('missing header');
        header.removeAttribute('style');
        header.style.position = 'fixed';
        header.style.left = '0';
        header.style.right = '0';
        header.style.height = '53px';
        header.style.top = '0px';
        header.style.zIndex = '20';
        header.style.background = '#ffffff';
      });
      await expect.poll(async () => headerTop(page, '#site-header')).toBe(`${String(BAR_HEIGHT_PX)}px`);
    } finally {
      await page.close();
    }
  });
});
