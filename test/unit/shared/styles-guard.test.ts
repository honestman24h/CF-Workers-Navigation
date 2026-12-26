import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const stylesPath = path.join(
  fileURLToPath(new URL('../../../', import.meta.url)),
  'src/web/styles.css',
);
const extensionStylesPath = path.join(
  fileURLToPath(new URL('../../../', import.meta.url)),
  'src/extension/popup.css',
);

/** 解析所有 light-dark(...) 调用的顶层逗号分隔参数，支持嵌套函数括号。 */
function extractLightDarkCalls(css: string): Array<{ raw: string; args: string[] }> {
  const results: Array<{ raw: string; args: string[] }> = [];
  const token = 'light-dark(';
  let index = 0;

  while ((index = css.indexOf(token, index)) !== -1) {
    const start = index + token.length;
    let depth = 1;
    let cursor = start;
    const args: string[] = [];
    let argStart = start;

    while (cursor < css.length && depth > 0) {
      const ch = css[cursor];
      if (ch === '(') depth += 1;
      else if (ch === ')') {
        depth -= 1;
        if (depth === 0) {
          args.push(css.slice(argStart, cursor).trim());
        }
      } else if (ch === ',' && depth === 1) {
        args.push(css.slice(argStart, cursor).trim());
        argStart = cursor + 1;
      }
      cursor += 1;
    }

    results.push({ raw: css.slice(index, cursor), args });
    index = cursor;
  }

  return results;
}

const BARE_NUMERIC_OR_PERCENT = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:%|px|rem|em|deg|ms|s)?$/i;

describe('styles.css 现代 CSS 静态守卫', () => {
  const css = readFileSync(stylesPath, 'utf8');
  const cssWithoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');

  it('禁止使用 color-mix(in oklch, ...) 以避免中性色混合产生色偏', () => {
    expect(cssWithoutComments).not.toMatch(/color-mix\(\s*in\s+oklch\b/i);
  });

  it('所有 light-dark() 调用均接收两个合法颜色表达式而非裸百分比/数值', () => {
    const calls = extractLightDarkCalls(cssWithoutComments);
    expect(calls.length).toBeGreaterThan(0);
    for (const call of calls) {
      expect(call.args, `非法 light-dark 参数数量：${call.raw}`).toHaveLength(2);
      for (const arg of call.args) {
        expect(arg.length, `空 light-dark 参数：${call.raw}`).toBeGreaterThan(0);
        expect(arg, `light-dark 仅接受 <color>，发现非颜色字面量：${call.raw}`).not.toMatch(
          BARE_NUMERIC_OR_PERCENT,
        );
      }
    }
  });

  it('禁止使用 background-attachment: fixed 以避免滚动触发全屏重绘', () => {
    expect(cssWithoutComments).not.toMatch(/background-attachment\s*:\s*fixed/i);
    expect(cssWithoutComments).not.toMatch(/\bno-repeat\s+fixed\b/i);
  });

  it('禁止全局 0.01ms 减少动态反模式，保留按规则精细降级', () => {
    const extensionCss = readFileSync(extensionStylesPath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(cssWithoutComments).not.toMatch(/(?:transition|animation)-duration\s*:\s*0\.01ms/i);
    expect(extensionCss).not.toMatch(/(?:transition|animation)-duration\s*:\s*0\.01ms/i);
  });

  it('禁用硬编码霓虹紫/青氛围底色，保持克制中性与主题派生配色', () => {
    expect(cssWithoutComments).not.toMatch(/#a855f7/i);
  });
});
