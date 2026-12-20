/** 平级单选搜索选项数据与匹配规则。 */
export type SelectOption = {
  value: string;
  label: string;
  keywords?: string;
  hint?: string;
};

export type SearchSelectProps = {
  options: SelectOption[];
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder: string;
  disabled?: boolean;
  id?: string;
  className?: string;
};

export function optionLabel(option: SelectOption): string {
  return option.label;
}

export function matchOption(option: SelectOption, query: string): boolean {
  const haystack = [option.label, option.keywords].filter(Boolean).join(' ').toLocaleLowerCase();
  return query
    .trim()
    .toLocaleLowerCase()
    .split(/\s+/)
    .every((word) => haystack.includes(word));
}

/** URL 或刷新期间暂时缺失的选项保留原值，不能静默切换筛选。 */
export function retainSelectedOption(options: SelectOption[], value: string): SelectOption[] {
  return options.some((option) => option.value === value)
    ? options
    : [...options, { value, label: `当前选择：${value}` }];
}
