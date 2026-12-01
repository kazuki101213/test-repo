// 2026-12-02：iPhoneで通信が切れたときの「TypeError: Load failed」を日本語にする（読み直しても失敗したときだけ出る）
const NETWORK_FAILURE = /Load failed|Failed to fetch|NetworkError|network connection was lost/i;
const NETWORK_MESSAGE = '通信が途切れて読み込めませんでした。電波のよい所で再読み込みしてください。';

export function deliveryErrorMessage(cause: unknown): string {
  if (cause instanceof Error) return NETWORK_FAILURE.test(cause.message) ? NETWORK_MESSAGE : cause.message;
  if (cause && typeof cause === 'object') {
    const error = cause as { message?: unknown; details?: unknown; hint?: unknown };
    const parts = [error.message, error.details, error.hint]
      .filter((part): part is string => typeof part === 'string' && !!part.trim());
    if (parts.length) return NETWORK_FAILURE.test(parts.join(' ')) ? NETWORK_MESSAGE : [...new Set(parts)].join(' / ');
  }
  return typeof cause === 'string' && cause.trim() ? cause : '読み込みに失敗しました。再読み込みしてください。';
}
