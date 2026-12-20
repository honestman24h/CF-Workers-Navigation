import { expect, it } from 'vitest';

import { matchOption, retainSelectedOption } from '@/features/selection/options';

it('索引暂时缺失时保留筛选原值，不产生重复选项', () => {
  const options = [{ value: '', label: '全部选项' }];
  expect(retainSelectedOption(options, '')).toBe(options);
  const retained = retainSelectedOption(options, 'missing');
  expect(retained.at(-1)).toEqual({ value: 'missing', label: '当前选择：missing' });
  expect(options).toHaveLength(1);
});

it('按名称与关键词忽略大小写匹配选项', () => {
  const option = { value: 'tools', label: '工具', keywords: 'tools' };
  expect(matchOption(option, 'TOOLS')).toBe(true);
  expect(matchOption(option, '工具')).toBe(true);
  expect(matchOption(option, 'unknown')).toBe(false);
});
