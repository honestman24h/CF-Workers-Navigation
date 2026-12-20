import { describe, expect, it } from 'vitest';

import { getAuthReturnPath, parseLoginSearch, resolveAuthRedirect } from '@/features/auth/redirect';

describe('认证返回地址', () => {
  it('保留设置页路径', () => {
    expect(getAuthReturnPath({ pathname: '/settings', searchStr: '', hash: '' })).toBe('/settings');
  });

  it('保留首页的查询参数与 hash', () => {
    expect(
      getAuthReturnPath({
        pathname: '/',
        searchStr: '?category=dev&q=tanstack',
        hash: 'bookmark-42',
      }),
    ).toBe('/?category=dev&q=tanstack#bookmark-42');
  });

  it('缺失 redirect 时使用默认去向', () => {
    expect(parseLoginSearch({})).toEqual({});
    expect(resolveAuthRedirect(undefined)).toBeUndefined();
  });

  it('只接受单个站内路径', () => {
    expect(resolveAuthRedirect('/settings')).toBe('/settings');
    expect(parseLoginSearch({ redirect: '/?category=dev' })).toEqual({
      redirect: '/?category=dev',
    });
    expect(resolveAuthRedirect(['/', '/settings'])).toBeUndefined();
  });

  it('拒绝外部、协议相对、反斜杠与控制字符地址', () => {
    expect(resolveAuthRedirect('https://example.com')).toBeUndefined();
    expect(resolveAuthRedirect('//example.com')).toBeUndefined();
    expect(resolveAuthRedirect('/\\evil.com')).toBeUndefined();
    expect(resolveAuthRedirect('/settings\\path')).toBeUndefined();
    expect(resolveAuthRedirect('/settings\r\nSet-Cookie: a=1')).toBeUndefined();
    expect(resolveAuthRedirect('/settings\u0000')).toBeUndefined();
  });
});
