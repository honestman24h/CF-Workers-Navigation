import type { Bookmark, Visibility } from '@shared/api/types';

import type { ExtensionConfig, ExtensionConfigDraft, ExtensionEnvironment } from './browser';

import { parseExtensionConnectionBundle } from '@shared/extension-config';
import { isHttpUrl, normalizeSiteOrigin } from '@shared/url';

import { submitBookmark, verifyConnection } from './api';

const AUTO_CLOSE_DELAY_MS = 1200;
const MAX_TITLE_LENGTH = 200;
const MAX_DESCRIPTION_LENGTH = 2000;

function formatSuccessTitle(
  bookmark: Pick<Bookmark, 'effectiveVisibility' | 'visibility'>,
): string {
  const resolved = bookmark.effectiveVisibility ?? bookmark.visibility;
  if (resolved === 'public') return '已添加到未分类 · 公开 ✓';
  if (resolved === 'private') return '已添加到未分类 · 私有 ✓';
  return '已添加到未分类 ✓';
}

function truncateTitle(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length <= MAX_TITLE_LENGTH) return trimmed;
  return `${trimmed.slice(0, MAX_TITLE_LENGTH - 3).trimEnd()}...`;
}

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
  const descriptionInput = doc.querySelector<HTMLTextAreaElement>('#bookmark-description')!;
  const iconUrlInput = doc.querySelector<HTMLInputElement>('#bookmark-icon')!;
  const iconPreviewImg = doc.querySelector<HTMLImageElement>('[data-role="icon-preview-img"]')!;
  const iconPreviewFallback = doc.querySelector<HTMLElement>(
    '[data-role="icon-preview-fallback"]',
  )!;
  const visibilityInputs = [
    ...addForm.querySelectorAll<HTMLInputElement>('input[name="visibility"]'),
  ];
  const defaultVisibilityInput =
    visibilityInputs.find((input) => input.value === 'default') ?? visibilityInputs[0];
  const addFeedbackBox = doc.querySelector<HTMLElement>('[data-role="add-feedback-box"]')!;
  const addFeedback = doc.querySelector<HTMLElement>('[data-role="add-feedback"]')!;
  const addSubmitBtn = doc.querySelector<HTMLButtonElement>('[data-role="add-submit"]')!;

  const successTitle = doc.querySelector<HTMLElement>('[data-role="success-title"]')!;
  const successSubtitle = doc.querySelector<HTMLElement>('[data-role="success-subtitle"]')!;
  const openSiteLink = doc.querySelector<HTMLAnchorElement>('[data-role="open-site-link"]')!;

  let currentConfig: ExtensionConfig | null = null;
  let pendingDraft: ExtensionConfigDraft | null = null;
  let currentView: 'config' | 'add' | 'success' = 'config';
  let tabInitialized = false;
  let busy = false;
  let closeTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  let hasQueuedDraft = false;
  let queuedDraft: ExtensionConfigDraft | null = null;
  let activeDraftFlush: Promise<void> | null = null;

  function runDraftFlush(): Promise<void> {
    if (activeDraftFlush) return activeDraftFlush;
    activeDraftFlush = (async () => {
      try {
        while (hasQueuedDraft) {
          const next = queuedDraft;
          hasQueuedDraft = false;
          queuedDraft = null;
          try {
            if (next) {
              await env.saveConfigDraft(next);
            } else {
              await env.clearConfigDraft();
            }
          } catch {
            // 会话存储不可用时静默降级，不阻塞正常配置流程
          }
        }
      } finally {
        activeDraftFlush = null;
      }
    })();
    return activeDraftFlush;
  }

  function persistConfigDraft(draft: ExtensionConfigDraft | null): Promise<void> {
    pendingDraft = draft;
    queuedDraft = draft;
    hasQueuedDraft = true;
    return runDraftFlush();
  }

  function syncDraftFromInputs() {
    const nextSiteUrl = siteUrlInput.value;
    const nextToken = tokenInput.value;
    if (!nextSiteUrl.trim() && !nextToken.trim()) {
      void persistConfigDraft(null);
      return;
    }
    if (
      currentConfig &&
      nextSiteUrl.trim() === currentConfig.siteUrl &&
      nextToken.trim() === currentConfig.token
    ) {
      void persistConfigDraft(null);
      return;
    }
    void persistConfigDraft({ siteUrl: nextSiteUrl, token: nextToken });
  }

  function applyConnectionBundle(raw: string): boolean {
    const parsed = parseExtensionConnectionBundle(raw);
    if (!parsed) return false;
    siteUrlInput.value = parsed.siteUrl;
    tokenInput.value = parsed.token;
    syncDraftFromInputs();
    showConfigFeedback('已自动识别导航站地址与扩展令牌，点击「保存并验证」即可完成配置', 'info');
    configSubmitBtn.focus();
    return true;
  }

  function getSelectedVisibility(): Visibility | undefined {
    const selected = visibilityInputs.find((input) => input.checked)?.value;
    return selected === 'public' || selected === 'private' ? selected : undefined;
  }

  function resetVisibilitySelection() {
    for (const input of visibilityInputs) {
      input.checked = input === defaultVisibilityInput;
    }
  }

  function setVisibilityControlsDisabled(disabled: boolean) {
    for (const input of visibilityInputs) {
      input.disabled = disabled;
    }
  }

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
      if (!siteUrlInput.value.trim()) {
        siteUrlInput.focus();
      } else if (!tokenInput.value.trim()) {
        tokenInput.focus();
      } else if (!currentConfig) {
        configSubmitBtn.focus();
      } else {
        siteUrlInput.focus();
      }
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

  function syncIconPreview() {
    const trimmed = iconUrlInput.value.trim();
    if (trimmed && isHttpUrl(trimmed)) {
      // 地址未变时保留当前加载/失败状态，避免因首尾输入空白而重新露出已失效的破损图标
      if (iconPreviewImg.getAttribute('src') === trimmed) return;
      iconPreviewImg.hidden = true;
      iconPreviewFallback.hidden = false;
      iconPreviewImg.src = trimmed;
      if (iconPreviewImg.complete && iconPreviewImg.naturalWidth > 0) {
        iconPreviewImg.hidden = false;
        iconPreviewFallback.hidden = true;
      }
    } else {
      iconPreviewImg.removeAttribute('src');
      iconPreviewImg.hidden = true;
      iconPreviewFallback.hidden = false;
    }
  }

  async function initActiveTab() {
    if (tabInitialized) return;
    tabInitialized = true;
    const tab = await env.getActiveTab().catch(() => null);
    const rawUrl = tab?.url?.trim() ?? '';
    if (rawUrl && isHttpUrl(rawUrl)) {
      urlInput.value = rawUrl;
      titleInput.value = truncateTitle(tab?.title?.trim() || fallbackTitleForUrl(rawUrl));
      descriptionInput.value = tab?.description?.trim() ?? '';
      const detectedIcon = tab?.iconUrl?.trim() ?? '';
      iconUrlInput.value = detectedIcon && isHttpUrl(detectedIcon) ? detectedIcon : '';
      tabHint.hidden = true;
      tabHint.textContent = '';
    } else {
      titleInput.value = '';
      urlInput.value = '';
      descriptionInput.value = '';
      iconUrlInput.value = '';
      tabHint.textContent =
        '无法自动读取当前页面（仅支持 http/https 网页），可手动填写信息后添加。';
      tabHint.hidden = false;
    }
    syncIconPreview();
  }

  function openConfigView() {
    const source = pendingDraft ?? currentConfig;
    if (source) {
      siteUrlInput.value = source.siteUrl;
      tokenInput.value = source.token;
    }
    if (pendingDraft) {
      showConfigFeedback('已恢复上次未保存的输入（仅暂存在当前浏览器会话中）', 'info');
    } else {
      showConfigFeedback(null);
    }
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
      await Promise.all([env.clearConfig(), persistConfigDraft(null)]);
      currentConfig = null;
      siteUrlInput.value = '';
      tokenInput.value = '';
      resetVisibilitySelection();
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
      await persistConfigDraft(null);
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
    const trimmedDescription = descriptionInput.value.trim();
    if (trimmedDescription.length > MAX_DESCRIPTION_LENGTH) {
      showAddFeedback(`描述长度不能超过 ${MAX_DESCRIPTION_LENGTH} 字符`);
      return;
    }
    const trimmedIconUrl = iconUrlInput.value.trim();
    if (trimmedIconUrl && !isHttpUrl(trimmedIconUrl)) {
      showAddFeedback('请输入合法的 http(s) 图标地址，或留空使用站点默认策略');
      return;
    }
    const trimmedTitle = titleInput.value.trim() || fallbackTitleForUrl(trimmedUrl);
    if (trimmedTitle.length > MAX_TITLE_LENGTH) {
      showAddFeedback(`标题长度不能超过 ${MAX_TITLE_LENGTH} 字符`);
      return;
    }

    const selectedVisibility = getSelectedVisibility();

    busy = true;
    addSubmitBtn.disabled = true;
    setVisibilityControlsDisabled(true);
    addSubmitBtn.textContent = '添加中…';
    showAddFeedback(null);
    try {
      const result = await submitBookmark(env, currentConfig, {
        title: trimmedTitle,
        url: trimmedUrl,
        ...(trimmedDescription ? { description: trimmedDescription } : {}),
        ...(trimmedIconUrl ? { iconUrl: trimmedIconUrl } : {}),
        ...(selectedVisibility ? { visibility: selectedVisibility } : {}),
      });
      if (!result.ok) {
        showAddFeedback(result.message, { showReconfig: result.status === 401 });
        return;
      }

      successTitle.textContent = formatSuccessTitle(result.data);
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
      setVisibilityControlsDisabled(false);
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

  const onIconPreviewLoad = () => {
    const trimmed = iconUrlInput.value.trim();
    if (trimmed && iconPreviewImg.getAttribute('src') === trimmed) {
      iconPreviewImg.hidden = false;
      iconPreviewFallback.hidden = true;
    }
  };

  const onIconPreviewError = () => {
    iconPreviewImg.hidden = true;
    iconPreviewFallback.hidden = false;
  };

  const onDescriptionKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      addForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    }
  };

  const onConfigPaste = (event: ClipboardEvent) => {
    const pasted = event.clipboardData?.getData('text') ?? '';
    if (!pasted) return;
    if (applyConnectionBundle(pasted)) {
      event.preventDefault();
    }
  };

  const onConfigInput = (event: Event) => {
    const target = event.currentTarget;
    if (target instanceof HTMLInputElement && applyConnectionBundle(target.value)) {
      return;
    }
    syncDraftFromInputs();
  };

  toggleConfigBtn.addEventListener('click', onToggleConfig);
  clearConfigBtn.addEventListener('click', onClearConfig);
  openConfigBtn.addEventListener('click', onOpenConfigFromError);
  configForm.addEventListener('submit', onConfigSubmit);
  siteUrlInput.addEventListener('paste', onConfigPaste);
  tokenInput.addEventListener('paste', onConfigPaste);
  siteUrlInput.addEventListener('input', onConfigInput);
  tokenInput.addEventListener('input', onConfigInput);
  addForm.addEventListener('submit', onAddSubmit);
  iconUrlInput.addEventListener('input', syncIconPreview);
  iconPreviewImg.addEventListener('load', onIconPreviewLoad);
  iconPreviewImg.addEventListener('error', onIconPreviewError);
  descriptionInput.addEventListener('keydown', onDescriptionKeyDown);
  doc.addEventListener('keydown', onKeyDown);
  doc.body.addEventListener('pointerenter', onUserInteraction);
  doc.body.addEventListener('mouseenter', onUserInteraction);
  doc.body.addEventListener('pointermove', onUserInteraction);
  doc.body.addEventListener('mousemove', onUserInteraction);
  doc.body.addEventListener('pointerdown', onUserInteraction);
  doc.body.addEventListener('focusin', onUserInteraction);

  const [loadedConfig, loadedDraft] = await Promise.all([
    env.loadConfig().catch(() => null),
    env.loadConfigDraft().catch(() => null),
  ]);
  currentConfig = loadedConfig;
  pendingDraft = loadedDraft;

  if (currentConfig) {
    const initialFields = pendingDraft ?? currentConfig;
    siteUrlInput.value = initialFields.siteUrl;
    tokenInput.value = initialFields.token;
    await initActiveTab();
    setView('add');
  } else {
    if (pendingDraft) {
      siteUrlInput.value = pendingDraft.siteUrl;
      tokenInput.value = pendingDraft.token;
      showConfigFeedback('已恢复上次未保存的输入（仅暂存在当前浏览器会话中）', 'info');
    }
    setView('config');
  }

  return () => {
    cancelAutoClose();
    toggleConfigBtn.removeEventListener('click', onToggleConfig);
    clearConfigBtn.removeEventListener('click', onClearConfig);
    openConfigBtn.removeEventListener('click', onOpenConfigFromError);
    configForm.removeEventListener('submit', onConfigSubmit);
    siteUrlInput.removeEventListener('paste', onConfigPaste);
    tokenInput.removeEventListener('paste', onConfigPaste);
    siteUrlInput.removeEventListener('input', onConfigInput);
    tokenInput.removeEventListener('input', onConfigInput);
    addForm.removeEventListener('submit', onAddSubmit);
    iconUrlInput.removeEventListener('input', syncIconPreview);
    iconPreviewImg.removeEventListener('load', onIconPreviewLoad);
    iconPreviewImg.removeEventListener('error', onIconPreviewError);
    descriptionInput.removeEventListener('keydown', onDescriptionKeyDown);
    doc.removeEventListener('keydown', onKeyDown);
    doc.body.removeEventListener('pointerenter', onUserInteraction);
    doc.body.removeEventListener('mouseenter', onUserInteraction);
    doc.body.removeEventListener('pointermove', onUserInteraction);
    doc.body.removeEventListener('mousemove', onUserInteraction);
    doc.body.removeEventListener('pointerdown', onUserInteraction);
    doc.body.removeEventListener('focusin', onUserInteraction);
  };
}
