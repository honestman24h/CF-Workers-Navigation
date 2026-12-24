import { describe, expect, it } from 'vitest';

import {
  formatExtensionConnectionBundle,
  parseExtensionConnectionBundle,
} from '@shared/extension-config';

describe('extension connection bundle format & parser', () => {
  it('formats normalized origin + token into compact JSON and round-trips cleanly', () => {
    const formatted = formatExtensionConnectionBundle({
      siteUrl: 'https://nav.example.com/settings?tab=tokens#top',
      token: '  hmn_abc123_XYZ-789  ',
    });

    expect(formatted).toBe('{"siteUrl":"https://nav.example.com","token":"hmn_abc123_XYZ-789"}');
    expect(parseExtensionConnectionBundle(formatted!)).toEqual({
      siteUrl: 'https://nav.example.com',
      token: 'hmn_abc123_XYZ-789',
    });
  });

  it('returns null when formatting invalid URL or invalid token', () => {
    expect(
      formatExtensionConnectionBundle({ siteUrl: 'javascript:alert(1)', token: 'hmn_abc' }),
    ).toBeNull();
    expect(
      formatExtensionConnectionBundle({ siteUrl: 'https://nav.example.com', token: '   ' }),
    ).toBeNull();
    expect(
      formatExtensionConnectionBundle({
        siteUrl: 'https://nav.example.com',
        token: 'hmn_has space',
      }),
    ).toBeNull();
    expect(
      formatExtensionConnectionBundle({
        siteUrl: 'https://nav.example.com',
        token: 'hmn_bad\nline',
      }),
    ).toBeNull();
  });

  it('parses JSON bundles with extra whitespace and normalizes origin', () => {
    expect(
      parseExtensionConnectionBundle(
        '  { "siteUrl": "http://localhost:8788/settings/", "token": "hmn_local_token" }  ',
      ),
    ).toEqual({
      siteUrl: 'http://localhost:8788',
      token: 'hmn_local_token',
    });
  });

  it('parses two-part newline or space separated siteUrl + hmn_ token in either order', () => {
    expect(
      parseExtensionConnectionBundle('https://nav.example.com/settings\nhmn_secret_123'),
    ).toEqual({
      siteUrl: 'https://nav.example.com',
      token: 'hmn_secret_123',
    });

    expect(
      parseExtensionConnectionBundle('hmn_secret_123   https://nav.example.com:8443/'),
    ).toEqual({
      siteUrl: 'https://nav.example.com:8443',
      token: 'hmn_secret_123',
    });
  });

  it('rejects normal single inputs, malformed bundles, non-http URLs, and oversized payloads', () => {
    expect(parseExtensionConnectionBundle('')).toBeNull();
    expect(parseExtensionConnectionBundle('https://nav.example.com')).toBeNull();
    expect(parseExtensionConnectionBundle('https://nav.example.com/hmn_path')).toBeNull();
    expect(parseExtensionConnectionBundle('hmn_only_token')).toBeNull();
    expect(parseExtensionConnectionBundle('https://nav.example.com not_a_hmn_token')).toBeNull();
    expect(parseExtensionConnectionBundle('https://nav.example.com hmn_')).toBeNull();
    expect(
      parseExtensionConnectionBundle('https://a.example.com https://b.example.com'),
    ).toBeNull();
    expect(
      parseExtensionConnectionBundle('{"siteUrl":"ftp://nav.example.com","token":"hmn_123"}'),
    ).toBeNull();
    expect(
      parseExtensionConnectionBundle('{"siteUrl":"https://nav.example.com","token":""}'),
    ).toBeNull();
    expect(parseExtensionConnectionBundle('{not-json}')).toBeNull();
    expect(
      parseExtensionConnectionBundle(`https://nav.example.com hmn_${'a'.repeat(5000)}`),
    ).toBeNull();
  });
});
