import type { ExtensionConfig, ExtensionEnvironment } from './browser';

import { isHttpUrl, normalizeSiteOrigin } from '@shared/url';

import { submitBookmark, verifyConnection } from './api';

const AUTO_CLOSE_DELAY_MS = 1200;

function fallbackTitleForUrl(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

export async function mountPopup(doc: Document, env: ExtensionEnvironment): Promise<() => void> {
  const configView = doc.querySelector<HTMLElement>('[data-view="config"]')!;
  const addView = doc.querySelector<HTMLElement>('[data-view="add"]')!;
  const successView = doc.querySelector<HTMLElement>('[data-view="success"]')!;

  const toggleConfigBtn = doc.querySelector<HTMLButtonElement>('[data-action="toggle-config"]')!;
  const toggleConfigLabel = doc.querySelector<HTMLElement>('[data-role="toggle-config-label"]')!;
  const clearConfigBtn = doc.querySelector<HTMLButtonElement>('[data-action="clear-config"]')!;
  const openConfigBtn = doc.querySelector<HTMLButtonElement>('[data-action="open-config"]')!;

  const configForm = configView.querySelector<HTMLFormElement>('form')!;
  const siteUrlInput = doc.querySelector<HTMLInputElement>('#site-url')!;
  const tokenInput = doc.querySelector<HTMLInputElement>('#api-token')!;
  const configFeedback = doc.querySelector<HTMLElement>('[data-role="config-feedback"]')!;
  const configSubmitBtn = doc.querySelector<HTMLButtonElement>('[data-role="config-submit"]')!;

  const addForm = addView.querySelector<HTMLFormElement>('form')!;
  const tabHint = doc.querySelector<HTMLElement>('[data-role="tab-hint"]')!;
  const titleInput = doc.querySelector<HTMLInputElement>('#bookmark-title')!;
  const urlInput = doc.querySelector<HTMLInputElement>('#bookmark-url')!;
  const addFeedbackBox = doc.querySelector<HTMLElement>('[data-role="add-feedback-box"]')!;
  const addFeedback = doc.querySelector<HTMLElement>('[data-role="add-feedback"]')!;
  const addSubmitBtn = doc.querySelector<HTMLButtonElement>('[data-role="add-submit"]')!;

  const successSubtitle = doc.querySelector<HTMLElement>('[data-role="success-subtitle"]')!;
  const openSiteLink = doc.querySelector<HTMLAnchorElement>('[data-role="open-site-link"]')!;

  let currentConfig: ExtensionConfig | null = null;
  let currentView: 'config' | 'add' | 'success' = 'config';
  let tabInitialized = false;
  let busy = false;
  let closeTimer: ReturnType<typeof globalThis.setTimeout> | null = null;

  function cancelAutoClose() {
    if (closeTimer !== null) {
      env.clearTimeout(closeTimer);
      closeTimer = null;
    }
  }

  function showConfigFeedback(message: string | null, tone: 'error' | 'info' = 'error') {
    if (!message) {
      configFeedback.hidden = true;
      configFeedback.textContent = '';
      delete configFeedback.dataset.tone;
      return;
    }
    configFeedback.textContent = message;
    configFeedback.dataset.tone = tone;
    configFeedback.hidden = false;
  }

  function showAddFeedback(message: string | null, options?: { showReconfig?: boolean }) {
    if (!message) {
      addFeedbackBox.hidden = true;
      addFeedback.textContent = '';
      openConfigBtn.hidden = true;
      return;
    }
    addFeedback.textContent = message;
    openConfigBtn.hidden = !options?.showReconfig;
    addFeedbackBox.hidden = false;
  }

  function focusCurrentView() {
    if (currentView === 'config') {
      siteUrlInput.focus();
    } else if (currentView === 'add') {
      if (urlInput.value.trim()) {
        titleInput.focus();
      } else {
        urlInput.focus();
      }
    }
  }

  function setView(view: 'config' | 'add' | 'success') {
    currentView = view;
    if (view !== 'success') cancelAutoClose();

    configView.hidden = view !== 'config';
    addView.hidden = view !== 'add';
    successView.hidden = view !== 'success';

    if (currentConfig) {
      toggleConfigBtn.hidden = false;
      const inConfig = view === 'config';
      toggleConfigLabel.textContent = inConfig ? '返回' : '设置';
      toggleConfigBtn.setAttribute('aria-label', inConfig ? '返回添加视图' : '扩展设置');
      toggleConfigBtn.title = inConfig ? '返回添加视图' : '扩展设置';
      clearConfigBtn.hidden = false;
    } else {
      toggleConfigBtn.hidden = true;
      clearConfigBtn.hidden = true;
    }

    focusCurrentView();
  }

  async function initActiveTab() {
    if (tabInitialized) return;
    tabInitialized = true;
    const tab = await env.getActiveTab().catch(() => null);
    const rawUrl = tab?.url?.trim() ?? '';
    if (rawUrl && isHttpUrl(rawUrl)) {
      urlInput.value = rawUrl;
      titleInput.value = tab?.title?.trim() || fallbackTitleForUrl(rawUrl);
      tabHint.hidden = true;
      tabHint.textContent = '';
    } else {
      titleInput.value = '';
      urlInput.value = '';
      tabHint.textContent =
        '无法自动读取当前页面（仅支持 http/https 网页），可手动粘贴网址与标题后添加。';
      tabHint.hidden = false;
    }
  }

  function openConfigView() {
    if (currentConfig) {
      siteUrlInput.value = currentConfig.siteUrl;
      tokenInput.value = currentConfig.token;
    }
    showConfigFeedback(null);
    setView('config');
  }

  const onToggleConfig = () => {
    if (busy) return;
    if (currentView === 'config' && currentConfig) {
      showAddFeedback(null);
      void initActiveTab().then(() => setView('add'));
    } else {
      openConfigView();
    }
  };

  const onClearConfig = async () => {
    if (busy) return;
    busy = true;
    try {
      await env.clearConfig();
      currentConfig = null;
      siteUrlInput.value = '';
      tokenInput.value = '';
      showAddFeedback(null);
      setView('config');
      showConfigFeedback('已清除本机配置', 'info');
    } finally {
      busy = false;
    }
  };

  const onOpenConfigFromError = () => {
    openConfigView();
  };

  const onConfigSubmit = async (event: Event) => {
    event.preventDefault();
    if (busy) return;

    const normalizedOrigin = normalizeSiteOrigin(siteUrlInput.value);
    if (!normalizedOrigin) {
      showConfigFeedback('请输入合法的 http(s) 导航站地址');
      return;
    }
    const trimmedToken = tokenInput.value.trim();
    if (!trimmedToken) {
      showConfigFeedback('请输入扩展令牌');
      return;
    }

    const candidateConfig: ExtensionConfig = {
      siteUrl: normalizedOrigin,
      token: trimmedToken,
    };

    busy = true;
    configSubmitBtn.disabled = true;
    configSubmitBtn.textContent = '验证中…';
    showConfigFeedback(null);
    try {
      const check = await verifyConnection(env, candidateConfig);
      if (!check.ok) {
        showConfigFeedback(check.message);
        return;
      }
      await env.saveConfig(candidateConfig);
      currentConfig = candidateConfig;
      showConfigFeedback(null);
      showAddFeedback(null);
      await initActiveTab();
      setView('add');
    } catch {
      showConfigFeedback('保存本机配置失败，请重试');
    } finally {
      busy = false;
      configSubmitBtn.disabled = false;
      configSubmitBtn.textContent = '保存并验证';
    }
  };

  const onAddSubmit = async (event: Event) => {
    event.preventDefault();
    if (busy || !currentConfig) return;

    const trimmedUrl = urlInput.value.trim();
    if (!isHttpUrl(trimmedUrl)) {
      showAddFeedback('请输入合法的 http(s) 网址');
      return;
    }
    const trimmedTitle = titleInput.value.trim() || fallbackTitleForUrl(trimmedUrl);

    busy = true;
    addSubmitBtn.disabled = true;
    addSubmitBtn.textContent = '添加中…';
    showAddFeedback(null);
    try {
      const result = await submitBookmark(env, currentConfig, {
        title: trimmedTitle,
        url: trimmedUrl,
      });
      if (!result.ok) {
        showAddFeedback(result.message, { showReconfig: result.status === 401 });
        return;
      }

      successSubtitle.textContent = trimmedTitle;
      openSiteLink.href = currentConfig.siteUrl;
      setView('success');
      cancelAutoClose();
      closeTimer = env.setTimeout(() => {
        closeTimer = null;
        env.closeWindow();
      }, AUTO_CLOSE_DELAY_MS);
    } finally {
      busy = false;
      addSubmitBtn.disabled = false;
      addSubmitBtn.textContent = '添加到未分类';
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      cancelAutoClose();
      env.closeWindow();
      return;
    }
    if (currentView === 'success') {
      cancelAutoClose();
    }
  };

  const onUserInteraction = () => {
    if (currentView === 'success') {
      cancelAutoClose();
    }
  };

  toggleConfigBtn.addEventListener('click', onToggleConfig);
  clearConfigBtn.addEventListener('click', onClearConfig);
  openConfigBtn.addEventListener('click', onOpenConfigFromError);
  configForm.addEventListener('submit', onConfigSubmit);
  addForm.addEventListener('submit', onAddSubmit);
  doc.addEventListener('keydown', onKeyDown);
  doc.body.addEventListener('pointerenter', onUserInteraction);
  doc.body.addEventListener('mouseenter', onUserInteraction);
  doc.body.addEventListener('pointermove', onUserInteraction);
  doc.body.addEventListener('mousemove', onUserInteraction);
  doc.body.addEventListener('pointerdown', onUserInteraction);
  doc.body.addEventListener('focusin', onUserInteraction);

  currentConfig = await env.loadConfig().catch(() => null);
  if (currentConfig) {
    siteUrlInput.value = currentConfig.siteUrl;
    tokenInput.value = currentConfig.token;
    await initActiveTab();
    setView('add');
  } else {
    setView('config');
  }

  return () => {
    cancelAutoClose();
    toggleConfigBtn.removeEventListener('click', onToggleConfig);
    clearConfigBtn.removeEventListener('click', onClearConfig);
    openConfigBtn.removeEventListener('click', onOpenConfigFromError);
    configForm.removeEventListener('submit', onConfigSubmit);
    addForm.removeEventListener('submit', onAddSubmit);
    doc.removeEventListener('keydown', onKeyDown);
    doc.body.removeEventListener('pointerenter', onUserInteraction);
    doc.body.removeEventListener('mouseenter', onUserInteraction);
    doc.body.removeEventListener('pointermove', onUserInteraction);
    doc.body.removeEventListener('mousemove', onUserInteraction);
    doc.body.removeEventListener('pointerdown', onUserInteraction);
    doc.body.removeEventListener('focusin', onUserInteraction);
  };
}
