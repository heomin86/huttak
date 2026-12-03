import { describe, expect, it } from 'vitest';
import {
  alwaysOpenScope,
  applySitePatch,
  grantOriginsFor,
  isSiteHost,
  normalizeSiteRule,
  siteAccessOrigins,
  type SiteRule,
} from '@/dom/sites';

function rule(overrides: Partial<SiteRule> = {}): SiteRule {
  return { host: 'example.com', auto: 'ask', ...overrides };
}

describe('site access origins', () => {
  it('asks for both schemes on the open host', () => {
    expect(siteAccessOrigins('https://example.com/wiki/A')).toEqual([
      'https://example.com/*',
      'http://example.com/*',
    ]);
  });

  it('rejects hosts that could widen a permission', () => {
    expect(isSiteHost('..')).toBe(false);
    expect(isSiteHost('.example.com')).toBe(false);
    expect(isSiteHost('example.com.')).toBe(false);
    expect(isSiteHost('*')).toBe(false);
    expect(isSiteHost('example.com/path')).toBe(false);
    expect(isSiteHost('localhost')).toBe(true);
    expect(isSiteHost('xn--fsq.xn--0zwm56d')).toBe(true);
  });

  it('ignores a grant for a different tab', () => {
    expect(grantOriginsFor('https://other.test/a', 'example.com')).toBeNull();
    expect(grantOriginsFor(undefined, 'example.com')).toBeNull();
    expect(grantOriginsFor('https://example.com/a', 'example.com')).toEqual([
      'https://example.com/*',
      'http://example.com/*',
    ]);
  });
});

describe('always-translate site scope', () => {
  it('remembers posts only when always-translate is turned on with no saved mode', () => {
    expect(applySitePatch(rule(), { auto: 'always' })).toMatchObject({
      host: 'example.com',
      auto: 'always',
      scope: 'post',
    });
    expect(alwaysOpenScope({ scope: 'post' })).toBe('post');
  });

  it('keeps a scope the site already saved', () => {
    expect(applySitePatch(rule({ scope: 'page' }), { auto: 'always' }).scope).toBe('page');
    expect(applySitePatch(rule({ scope: 'post' }), { auto: 'always' }).scope).toBe('post');
    expect(applySitePatch(rule({ scope: 'page' }), { auto: 'always', scope: 'post' }).scope).toBe(
      'page',
    );
    expect(alwaysOpenScope({ scope: 'page' })).toBe('page');
    expect(alwaysOpenScope({})).toBe('page');
  });

  it('does not add a scope when another setting is saved', () => {
    const legacy = rule({ auto: 'always' });
    expect(applySitePatch(legacy, { display: 'bilingual' }).scope).toBeUndefined();
    expect(applySitePatch(rule({ scope: 'post' }), { auto: 'ask' }).scope).toBe('post');
  });

  it('keeps a stored scope through normalization and drops anything else', () => {
    expect(normalizeSiteRule('Example.com', { auto: 'always', scope: 'post' })).toMatchObject({
      host: 'example.com',
      auto: 'always',
      scope: 'post',
    });
    expect(normalizeSiteRule('example.com', { auto: 'always', scope: 'page' })?.scope).toBe('page');
    expect(normalizeSiteRule('example.com', { auto: 'always' })?.scope).toBeUndefined();
    expect(normalizeSiteRule('example.com', { auto: 'always', scope: 'sidebar' })?.scope).toBe(
      undefined,
    );
  });
});
