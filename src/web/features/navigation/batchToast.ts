import type {
  BookmarkBatchDeleteResponse,
  BookmarkBatchMoveResponse,
  BookmarkBatchPinResponse,
  BookmarkBatchUnpinResponse,
  BookmarkBatchVisibilityResponse,
  Visibility,
} from '@shared/api/types';

export type BatchToastPayload = {
  message: string;
  kind: 'success' | 'info';
};

export function formatBatchMoveToast(result: BookmarkBatchMoveResponse): BatchToastPayload {
  const parts: string[] = [];
  if (result.affected > 0) parts.push(`已移动 ${result.affected} 条书签`);
  if (result.skippedConflicts > 0) parts.push(`跳过 ${result.skippedConflicts} 条重复网址`);
  if (result.skippedMissing > 0) parts.push(`${result.skippedMissing} 条已不存在`);
  return {
    message: parts.length > 0 ? parts.join('，') : '所选书签均已在目标分类中',
    kind: result.affected > 0 ? 'success' : 'info',
  };
}

export function formatBatchVisibilityToast(
  result: BookmarkBatchVisibilityResponse,
  visibility: Visibility,
): BatchToastPayload {
  if (result.affected === 0) {
    return { message: '所选书签已不存在', kind: 'info' };
  }
  const label = visibility === 'public' ? '公开' : '私有';
  const parts = [`已将 ${result.affected} 条书签设为${label}`];
  if (visibility === 'public' && result.inheritedPrivateCount > 0) {
    parts.push(`其中 ${result.inheritedPrivateCount} 条因所属私有分类仍对外保持私有`);
  }
  if (result.skippedMissing > 0) {
    parts.push(`跳过 ${result.skippedMissing} 条已不存在的书签`);
  }
  return { message: parts.join('，'), kind: 'success' };
}

export function formatBatchPinToast(result: BookmarkBatchPinResponse): BatchToastPayload {
  const parts: string[] = [];
  if (result.affected > 0) parts.push(`已将 ${result.affected} 条书签加入常用`);
  if (result.skippedAlreadyPinned > 0) {
    parts.push(`跳过 ${result.skippedAlreadyPinned} 条已在常用中`);
  }
  if (result.skippedMissing > 0) parts.push(`${result.skippedMissing} 条已不存在`);
  return {
    message: parts.length > 0 ? parts.join('，') : '所选书签均已在常用中',
    kind: result.affected > 0 ? 'success' : 'info',
  };
}

export function formatBatchUnpinToast(result: BookmarkBatchUnpinResponse): BatchToastPayload {
  const parts: string[] = [];
  if (result.affected > 0) parts.push(`已将 ${result.affected} 条书签移出常用`);
  if (result.skippedNotPinned > 0) parts.push(`跳过 ${result.skippedNotPinned} 条未在常用中`);
  if (result.skippedMissing > 0) parts.push(`${result.skippedMissing} 条已不存在`);
  return {
    message: parts.length > 0 ? parts.join('，') : '所选书签均未在常用中',
    kind: result.affected > 0 ? 'success' : 'info',
  };
}

export function formatBatchDeleteToast(result: BookmarkBatchDeleteResponse): BatchToastPayload {
  if (result.affected > 0 && result.skippedMissing > 0) {
    return {
      message: `已删除 ${result.affected} 条书签，跳过 ${result.skippedMissing} 条已不存在的书签`,
      kind: 'success',
    };
  }
  if (result.affected > 0) {
    return { message: `已删除 ${result.affected} 条书签`, kind: 'success' };
  }
  return { message: '所选书签已不存在', kind: 'info' };
}
