import { describe, expect, it } from 'vitest';
import {
  DEFAULT_SETTINGS,
  matchesSite,
  sanitizeSettings,
  sitePatternForUrl,
} from './settings.js';

describe('sanitizeSettings', () => {
  it('falls back to defaults for invalid input', () => {
    expect(sanitizeSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings('nope')).toEqual(DEFAULT_SETTINGS);
    expect(sanitizeSettings({ enabled: 'yes', startMode: 'weird' })).toEqual(DEFAULT_SETTINGS);
  });

  it('keeps valid values, trims and de-duplicates the site whitelist', () => {
    expect(
      sanitizeSettings({
        enabled: false,
        startMode: 'insert',
        allowedSites: [' github.com ', 'github.com', 42, '', 'example.com'],
      }),
    ).toEqual({
      ...DEFAULT_SETTINGS,
      enabled: false,
      startMode: 'insert',
      allowedSites: ['github.com', 'example.com'],
    });
    expect(DEFAULT_SETTINGS.allowedSites).toEqual([]);
  });

  it('ignores the legacy excludedSites field so old storage does not enable every site', () => {
    const legacy = sanitizeSettings({ excludedSites: ['github.com'] });
    expect(legacy.allowedSites).toEqual([]);
  });

  it('sanitizes clipboardSync and textWidth', () => {
    expect(sanitizeSettings({ clipboardSync: true, textWidth: 72 })).toMatchObject({
      clipboardSync: true,
      textWidth: 72,
    });
    expect(sanitizeSettings({ clipboardSync: 'yes', textWidth: 'wide' })).toMatchObject({
      clipboardSync: false,
      textWidth: 80,
    });
    expect(sanitizeSettings({ textWidth: 2 }).textWidth).toBe(10);
    expect(sanitizeSettings({ textWidth: 9999 }).textWidth).toBe(500);
    expect(sanitizeSettings({ textWidth: 72.9 }).textWidth).toBe(72);
  });

  it('sanitizes insert helpers and clamps tab width', () => {
    expect(
      sanitizeSettings({
        expandTab: true,
        tabWidth: 4,
        autoIndent: true,
        autoCloseBrackets: true,
      }),
    ).toMatchObject({
      expandTab: true,
      tabWidth: 4,
      autoIndent: true,
      autoCloseBrackets: true,
    });
    expect(sanitizeSettings({ expandTab: 'yes', autoIndent: 1 }).expandTab).toBe(false);
    expect(sanitizeSettings({ autoIndent: 1 }).autoIndent).toBe(false);
    expect(sanitizeSettings({ tabWidth: 0 }).tabWidth).toBe(1);
    expect(sanitizeSettings({ tabWidth: 99 }).tabWidth).toBe(8);
    expect(sanitizeSettings({ tabWidth: 3.9 }).tabWidth).toBe(3);
    expect(sanitizeSettings({ tabWidth: 'wide' }).tabWidth).toBe(2);
  });
});

describe('matchesSite', () => {
  it('matches bare hostnames and subdomains', () => {
    const patterns = ['github.com', 'localhost'];
    expect(matchesSite('https://github.com/philc/vimium', patterns)).toBe(true);
    expect(matchesSite('https://gist.github.com/x', patterns)).toBe(true);
    expect(matchesSite('http://localhost:4173/', patterns)).toBe(true);
    expect(matchesSite('https://notgithub.com/', patterns)).toBe(false);
    expect(matchesSite('https://example.com/', patterns)).toBe(false);
  });

  it('matches wildcard hostnames', () => {
    expect(matchesSite('https://docs.example.com/a', ['*.example.com'])).toBe(true);
    expect(matchesSite('https://example.com/', ['*.example.com'])).toBe(true);
    expect(matchesSite('https://badexample.com/', ['*.example.com'])).toBe(false);
  });

  it('matches URL glob patterns', () => {
    expect(matchesSite('https://github.com/foo/bar', ['*://github.com/*'])).toBe(true);
    expect(matchesSite('http://github.com/', ['*://github.com/*'])).toBe(true);
    expect(matchesSite('https://github.com.evil.test/', ['*://github.com/*'])).toBe(false);
    expect(matchesSite('https://example.com/docs/a', ['*://example.com/docs/*'])).toBe(true);
    expect(matchesSite('https://example.com/blog/a', ['*://example.com/docs/*'])).toBe(false);
  });

  it('returns false for invalid URLs and ignores blank patterns', () => {
    expect(matchesSite('not a url', ['github.com'])).toBe(false);
    expect(matchesSite('https://github.com/', ['', '   '])).toBe(false);
  });
});

describe('sitePatternForUrl', () => {
  it('returns the hostname in lower case', () => {
    expect(sitePatternForUrl('https://GitHub.com/foo')).toBe('github.com');
    expect(sitePatternForUrl('http://localhost:4173/lab')).toBe('localhost');
    expect(sitePatternForUrl('about:blank')).toBeNull();
    expect(sitePatternForUrl('not a url')).toBeNull();
  });
});
