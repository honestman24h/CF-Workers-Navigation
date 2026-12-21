import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';

// 静默常规 transfer 结构化 info 日志以降低测试输出噪声；
// observability.test.ts 通过 vi.spyOn(console, 'info') 拦截调用，不受此过滤影响。
const originalConsoleInfo = console.info.bind(console);
console.info = (...args: unknown[]) => {
  const first = args[0];
  if (
    typeof first === 'object' &&
    first !== null &&
    'event' in first &&
    (first as { event?: unknown }).event === 'transfer'
  ) {
    return;
  }
  originalConsoleInfo(...args);
};

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
