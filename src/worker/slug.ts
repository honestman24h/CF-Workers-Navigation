/** 按 Unicode 码点安全截断，避免切分 UTF-16 代理对产生非法字符。 */
export function sliceCodePoints(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value;
  return Array.from(value).slice(0, maxLength).join('');
}

/** 将分类名称规范化为稳定 slug：保留 Unicode 字母数字，至少需含 1 个字母或数字。 */
export function slugify(value: string): string {
  const normalized = value
    .trim()
    .toLocaleLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}_-]/gu, '');
  return /[\p{L}\p{N}]/u.test(normalized) ? normalized : '';
}
