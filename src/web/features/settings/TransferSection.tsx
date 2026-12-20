import type { ChangeEvent, DragEvent } from 'react';

import type { ImportSummary, TransferFormat } from '@shared/api/types';

import {
  Braces,
  CheckCircle,
  Download,
  FileCode,
  FileUp,
  LoaderCircle,
  RefreshCw,
  TriangleAlert,
  Upload,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { ApiError, api } from '@/api/client';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from '@/components/ui/empty';
import { pushToast } from '@/components/ui/toast';
import { useAuthContext } from '@/features/auth/useAuthContext';
import { loadSnapshot } from '@/features/snapshot/store';
import { cn } from '@/lib/utils';
import { ENDPOINTS, buildQuery } from '@shared/api/endpoints';

type Stage = 'idle' | 'reading' | 'uploading' | 'processing' | 'done';

type ImportState = {
  stage: Stage;
  progress: number;
  summary: ImportSummary | null;
  error: string | null;
};

const INITIAL_IMPORT: ImportState = { stage: 'idle', progress: 0, summary: null, error: null };

function summaryText(summary: ImportSummary) {
  const parts = [
    `新建 ${summary.bookmarksCreated} 个书签，跳过 ${summary.bookmarksSkipped} 个重复，更新 ${summary.bookmarksUpdated} 个书签。`,
  ];
  if (summary.categoriesFlattened) {
    parts.push(`已将 ${summary.categoriesFlattened} 个深层分类提升到二级。`);
  }
  if (summary.settingsUpdated) {
    parts.push('已同步站点设置。');
  }
  return parts.join('');
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function friendlyError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return '登录已过期，请重新登录';
    if (error.status === 413) return '文件过大（超过 10MB），请缩减后再导入';
    return error.message || '导入失败，请重试';
  }
  return '导入失败，请重试';
}

export function TransferSection({ onSettingsImported }: { onSettingsImported?: () => void }) {
  const auth = useAuthContext();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<(() => void) | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const readingRef = useRef(false);
  const mountedRef = useRef(true);

  const [exporting, setExporting] = useState(false);
  const [exportFormat, setExportFormat] = useState<TransferFormat | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [importState, setImportState] = useState<ImportState>(INITIAL_IMPORT);
  const [importNotice, setImportNotice] = useState<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.();
      exportAbortRef.current?.abort();
    };
  }, []);

  const busy =
    importState.stage === 'uploading' ||
    importState.stage === 'processing' ||
    importState.stage === 'reading' ||
    exporting;

  function clearSelectedFile() {
    setSelectedFile(null);
    setImportState(INITIAL_IMPORT);
    setImportNotice(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  }

  async function refreshSnapshotAfterTransfer() {
    await loadSnapshot({
      force: true,
      authed: true,
      onUnauthorized: () => {
        void auth.logout();
      },
    });
  }

  async function handleExport(format: TransferFormat) {
    exportAbortRef.current?.abort();
    const controller = new AbortController();
    exportAbortRef.current = controller;
    setExporting(true);
    setExportFormat(format);
    setExportError(null);
    try {
      const url = `${ENDPOINTS.transferExport}${buildQuery({ format })}`;
      const response = await fetch(`${ENDPOINTS.transferExportPrepare}${buildQuery({ format })}`, {
        cache: 'no-store',
        credentials: 'include',
        signal: controller.signal,
      });
      if (!mountedRef.current || controller.signal.aborted) return;
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          error?: { code?: string; message?: string };
        } | null;
        throw new ApiError(
          response.status,
          body?.error?.message ?? '导出准备失败，请重试',
          body?.error?.code,
        );
      }
      const link = document.createElement('a');
      link.href = url;
      document.body.append(link);
      link.click();
      link.remove();
      pushToast(
        format === 'json' ? '正在下载 JSON 完整备份' : '正在下载 Netscape HTML 书签',
        'success',
      );
      await refreshSnapshotAfterTransfer();
    } catch (caught) {
      if (!mountedRef.current) return;
      if (caught instanceof DOMException && caught.name === 'AbortError') return;
      if (caught instanceof ApiError && caught.status === 401) {
        await auth.logout();
        return;
      }
      setExportError(caught instanceof ApiError ? caught.message : '导出失败');
    } finally {
      if (exportAbortRef.current === controller) exportAbortRef.current = null;
      if (mountedRef.current) {
        setExporting(false);
        setExportFormat(null);
      }
    }
  }

  function pickFile(file: File) {
    if (busy || readingRef.current || abortRef.current) return;
    setSelectedFile(file);
    setImportState(INITIAL_IMPORT);
    setImportNotice(null);
  }

  async function runImport() {
    const file = selectedFile;
    if (!file || busy || readingRef.current || abortRef.current) return;

    readingRef.current = true;
    setImportNotice(null);
    setImportState({ stage: 'reading', progress: 0, summary: null, error: null });
    try {
      const content = await file.text();
      if (!mountedRef.current) return;
      setImportState({ stage: 'uploading', progress: 0, summary: null, error: null });

      const { promise, abort } = api.importDataAuto(content, 'skip', (loaded, total) => {
        const ratio = total > 0 ? loaded / total : 0;
        setImportState((prev) =>
          prev.stage === 'uploading' || prev.stage === 'processing'
            ? { ...prev, progress: ratio, stage: ratio >= 1 ? 'processing' : 'uploading' }
            : prev,
        );
      });
      abortRef.current = abort;

      const result = await promise;
      if (!mountedRef.current) return;
      setImportState({ stage: 'done', progress: 1, summary: result, error: null });
      pushToast(
        result.settingsUpdated ? '导入完成，已同步最新书签与站点设置' : '导入完成，已同步最新书签',
        'success',
      );
      if (result.settingsUpdated && mountedRef.current) {
        onSettingsImported?.();
      }
      await refreshSnapshotAfterTransfer();
    } catch (caught) {
      if (!mountedRef.current) return;
      if (caught instanceof DOMException && caught.name === 'AbortError') {
        setImportState(INITIAL_IMPORT);
        return;
      }
      if (caught instanceof ApiError && caught.status === 401) {
        await auth.logout();
        return;
      }
      setImportState({ ...INITIAL_IMPORT, error: friendlyError(caught) });
    } finally {
      readingRef.current = false;
      abortRef.current = null;
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  }

  function onDrop(event: DragEvent) {
    event.preventDefault();
    setDragging(false);
    const file = event.dataTransfer.files?.[0];
    if (file) pickFile(file);
  }

  function onInputChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (file) pickFile(file);
  }

  const stageLabels: Record<Stage, string> = {
    idle: '等待导入',
    reading: '读取文件…',
    uploading: '上传中…',
    processing: '服务端处理…',
    done: '完成',
  };

  return (
    <Card className="glass-panel rounded-3xl border ring-0 [--card-spacing:--spacing(6)] sm:[--card-spacing:--spacing(7)]">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Download aria-hidden="true" className="size-4.5 text-primary" />
          <h2>备份与迁移</h2>
        </CardTitle>
        <CardDescription>
          一键导出新版 JSON 完整备份（含分类、书签与站点设置）或标准 Netscape HTML
          书签。导入时自动识别格式、校验完整性并跳过同分类重复网址。
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-5">
        <div className="grid gap-4 lg:grid-cols-2">
          <section className="flex flex-col gap-3 rounded-2xl border border-border/70 bg-background/35 p-4">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <Download aria-hidden="true" className="size-4 text-primary" />
              一键导出
            </h3>
            <div className="grid gap-2.5">
              <Button
                className="h-auto min-h-18 justify-start gap-3.5 rounded-xl px-4 py-3.5 text-left"
                disabled={busy}
                onClick={() => void handleExport('json')}
                type="button"
                variant="secondary"
              >
                {exportFormat === 'json' ? (
                  <LoaderCircle className="motion-safe:animate-spin" data-icon="inline-start" />
                ) : (
                  <Braces className="text-primary" data-icon="inline-start" />
                )}
                <span className="flex min-w-0 flex-col items-start">
                  <span>导出 JSON 完整备份</span>
                  <span className="text-xs font-normal text-muted-foreground">
                    含分类层级、权限、顺序、书签与站点设置
                  </span>
                </span>
              </Button>
              <Button
                className="h-auto min-h-18 justify-start gap-3.5 rounded-xl px-4 py-3.5 text-left"
                disabled={busy}
                onClick={() => void handleExport('html')}
                type="button"
                variant="secondary"
              >
                {exportFormat === 'html' ? (
                  <LoaderCircle className="motion-safe:animate-spin" data-icon="inline-start" />
                ) : (
                  <FileCode className="text-primary" data-icon="inline-start" />
                )}
                <span className="flex min-w-0 flex-col items-start">
                  <span>导出 Netscape HTML 书签</span>
                  <span className="text-xs font-normal text-muted-foreground">
                    兼容 Chrome / Firefox / Safari 导入
                  </span>
                </span>
              </Button>
            </div>
            <p className="text-xs leading-5 text-muted-foreground">
              导出文件包含私有书签内容，请妥善保管；不包含管理员密码、密钥与登录会话。
            </p>
            {exportError ? (
              <div role="alert" className="flex items-start gap-2 text-xs text-destructive">
                <TriangleAlert size={14} className="mt-0.5 shrink-0" />
                <span>{exportError}</span>
              </div>
            ) : null}
          </section>

          <section className="flex flex-col gap-3 rounded-2xl border border-border/70 bg-background/35 p-4">
            <h3 className="flex items-center gap-2 text-sm font-semibold text-foreground">
              <Upload aria-hidden="true" className="size-4 text-primary" />
              导入备份或浏览器书签
            </h3>
            <Empty
              className={cn(
                'min-h-40 gap-3 rounded-xl border border-dashed bg-background/45 px-4 py-5 transition-colors',
                dragging ? 'border-primary bg-primary/10' : 'border-border',
              )}
              onDragOver={(event) => {
                event.preventDefault();
                if (!busy) setDragging(true);
              }}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                  setDragging(false);
                }
              }}
              onDrop={onDrop}
            >
              <EmptyHeader>
                <EmptyMedia variant="icon" className="bg-primary/10 text-primary">
                  <FileUp />
                </EmptyMedia>
                <EmptyTitle className="text-sm">拖入 JSON 或 HTML 书签文件</EmptyTitle>
                <EmptyDescription>自动识别格式，单文件上限 10MB</EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                <Button
                  variant="outline"
                  size="sm"
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={busy}
                >
                  选择文件
                </Button>
              </EmptyContent>
            </Empty>
            <input
              ref={fileInputRef}
              className="hidden"
              type="file"
              accept=".html,.htm,.json,text/html,application/json"
              onChange={onInputChange}
              disabled={busy}
            />
            {selectedFile ? (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-border bg-card/70 px-2.5 py-1.5 text-xs">
                <span className="min-w-0 truncate text-muted-foreground" title={selectedFile.name}>
                  {selectedFile.name} · {formatBytes(selectedFile.size)}
                </span>
                {!busy ? (
                  <button
                    className="shrink-0 text-muted-foreground hover:text-destructive"
                    onClick={clearSelectedFile}
                    type="button"
                    aria-label="移除文件"
                  >
                    <X size={14} />
                  </button>
                ) : null}
              </div>
            ) : null}
          </section>
        </div>

        {selectedFile &&
        (importState.stage !== 'idle' || importState.error || importState.summary) ? (
          <div className="rounded-2xl border border-border/70 bg-background/40 p-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm text-foreground">
                {importState.stage === 'done' ? (
                  <CheckCircle size={16} className="text-primary" />
                ) : busy ? (
                  <LoaderCircle size={16} className="text-primary motion-safe:animate-spin" />
                ) : (
                  <RefreshCw size={16} className="text-muted-foreground" />
                )}
                <span>{stageLabels[importState.stage]}</span>
              </div>
              {importState.stage === 'uploading' ? (
                <span className="text-xs text-muted-foreground tabular-nums">
                  {Math.round(importState.progress * 100)}%
                </span>
              ) : null}
            </div>

            {importState.stage === 'uploading' ? (
              <progress
                className="native-progress mt-2"
                value={Math.round(importState.progress * 100)}
                max={100}
                aria-label="导入上传进度"
              />
            ) : null}

            {importState.stage === 'reading' || importState.stage === 'processing' ? (
              <progress
                className="native-progress mt-2"
                aria-label={stageLabels[importState.stage]}
              />
            ) : null}

            {importState.summary ? (
              <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-3">
                <SummaryStat
                  label="新建书签"
                  value={importState.summary.bookmarksCreated}
                  tone="accent"
                />
                <SummaryStat
                  label="跳过重复"
                  value={importState.summary.bookmarksSkipped}
                  tone="muted"
                />
                <SummaryStat
                  label="更新书签"
                  value={importState.summary.bookmarksUpdated}
                  tone="muted"
                />
                {importState.summary.errors.length > 0 ? (
                  <SummaryStat label="警告" value={importState.summary.errors.length} tone="warn" />
                ) : null}
              </div>
            ) : null}

            {importState.summary ? (
              <p className="mt-2.5 text-xs leading-5 text-muted-foreground">
                {summaryText(importState.summary)}
              </p>
            ) : null}

            {importState.error ? (
              <div role="alert" className="mt-2 flex items-start gap-2 text-xs text-destructive">
                <TriangleAlert size={14} className="mt-0.5 shrink-0" />
                <span>{importState.error}</span>
              </div>
            ) : null}
          </div>
        ) : null}

        {importNotice ? (
          <p role="status" className="text-sm text-muted-foreground">
            {importNotice}
          </p>
        ) : null}

        {selectedFile && importState.stage !== 'done' ? (
          <div className="flex items-center justify-end gap-2">
            {importState.stage === 'uploading' || importState.stage === 'processing' ? (
              <Button
                variant="ghost"
                onClick={() => {
                  setImportNotice(
                    importState.stage === 'processing'
                      ? '已停止等待，导入可能仍在继续，可稍后查看书签'
                      : '已取消上传',
                  );
                  abortRef.current?.();
                }}
                type="button"
              >
                {importState.stage === 'processing' ? '停止等待' : '取消上传'}
              </Button>
            ) : (
              <>
                <Button variant="ghost" onClick={clearSelectedFile} disabled={busy} type="button">
                  移除文件
                </Button>
                <Button
                  onClick={() => void runImport()}
                  disabled={busy}
                  type="button"
                  variant="default"
                >
                  <Upload data-icon="inline-start" />
                  开始导入
                </Button>
              </>
            )}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function SummaryStat({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone: 'accent' | 'muted' | 'warn';
}) {
  const toneClass =
    tone === 'accent' ? 'text-primary' : tone === 'warn' ? 'text-destructive' : 'text-foreground';
  return (
    <div className="rounded-xl bg-secondary/50 px-3.5 py-2.5">
      <div className={cn('text-xl font-semibold tabular-nums', toneClass)}>{value}</div>
      <div className="text-[11px] text-muted-foreground">{label}</div>
    </div>
  );
}
