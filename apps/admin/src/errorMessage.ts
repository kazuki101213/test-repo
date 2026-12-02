/** Supabaseのエラーは Error ではない普通のオブジェクトなので、String() すると [object Object] になる。中の説明文を取り出す。 */
const NETWORK_FAILURE = /Load failed|Failed to fetch|NetworkError|network connection was lost/i;
const NETWORK_MESSAGE = '通信が途切れて読み込めませんでした。電波のよい所で再読み込みしてください。';

// 2026-12-02：読み込みを時間で打ち切ったとき（AbortError）も英語のまま出さない。
const ABORTED = /AbortError|signal is aborted/;
const ABORTED_MESSAGE = '読み込みに時間がかかったため中止しました。少し待ってから再読み込みしてください。';

// 2026-12-02：8秒で打ち切られた（57014）エラーは、Error に包み直されて code が無くなっても英語のまま出さない。
const STATEMENT_TIMEOUT = /statement timeout/i;
const BUSY_MESSAGE = '混み合っていて読み込めませんでした。少し待ってから再読み込みしてください。';
const plainMessage = (message: string) =>
  NETWORK_FAILURE.test(message) ? NETWORK_MESSAGE : ABORTED.test(message) ? ABORTED_MESSAGE : STATEMENT_TIMEOUT.test(message) ? BUSY_MESSAGE : message;

export function errorMessage(cause: unknown): string {
  if (cause && typeof cause === 'object' && (cause as { name?: unknown }).name === 'AbortError') return ABORTED_MESSAGE;
  // 2026-12-02：iPhoneで通信が切れたときの「TypeError: Load failed」を日本語にする（読み直しても失敗したときだけ出る）
  if (cause instanceof Error) return plainMessage(cause.message);
  if (cause && typeof cause === 'object') {
    const value = cause as { message?: unknown; details?: unknown; hint?: unknown; code?: unknown };
    // 57014：データベースが混んでいて8秒で打ち切られた（2026-11-27）
    if (value.code === '57014') return BUSY_MESSAGE;
    const parts = [value.message, value.details, value.hint]
      .filter((part): part is string => typeof part === 'string' && part.length > 0);
    if (parts.length) return plainMessage(parts.join(' '));
    if (typeof value.code === 'string') return `データ参照エラー (${value.code})`;
  }
  return plainMessage(String(cause));
}
