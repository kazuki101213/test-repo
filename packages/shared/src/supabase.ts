import {invalidateReadCache} from './readCache';
import {clearPhotoUrlCache} from './photoUrlCache';
import {createGuardedFetch} from './requestGuard';
import {clearDeviceCache} from './deviceCache';
import {clearReceiptFileCache} from './receiptBlobCache';
import { createClient, type User } from '@supabase/supabase-js';
import type { Staff } from './types';

function createAppClient(url: string, key: string) {
  return createClient(url, key, {
    // テーブル・ビュー・RPC はすべて app スキーマに置いている
    db: { schema: 'app' },
    auth: { persistSession: true, autoRefreshToken: true },
    // 画面の不具合で同じ読み込みが連発しても、DBを占有しないよう間を空ける
    global: { fetch: createGuardedFetch() },
  });
}

/** app スキーマに固定した Supabase クライアント */
export type AppClient = ReturnType<typeof createAppClient>;

let client: AppClient | null = null;

/**
 * 2 つのアプリが同じ Supabase プロジェクトを見るためのクライアント。
 * schema は app 固定（config.toml で PostgREST に公開している）。
 */
export function getSupabase(): AppClient {
  if (client) return client;

  const url = import.meta.env.VITE_SUPABASE_URL;
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY;
  if (!url || !key) {
    throw new Error(
      'VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY が未設定です。.env.local を作成してください。',
    );
  }

  client = createAppClient(url, key);
  client.auth.onAuthStateChange(event=>{
    if(['SIGNED_OUT','SIGNED_IN','USER_UPDATED'].includes(event))invalidateReadCache();
    // Photo URLs are keyed by user, so a focus-time SIGNED_IN must not discard them.
    if(event==='SIGNED_OUT'){clearPhotoUrlCache();void clearReceiptFileCache();}
  });
  return client;
}

export interface Session {
  user: User;
  staff: Staff;
}

/** ログイン中のユーザーに紐づく app.staff を引く */
export async function loadSession(): Promise<Session | null> {
  const sb = getSupabase();
  const { data: auth } = await sb.auth.getUser();
  if (!auth.user) return null;

  // 埋め込み取得（staff:staff_id(...)）は PostgREST の版によって
  // オブジェクトと配列のどちらで返るかが変わる。ここはログインの根幹なので、
  // 素直に 2 回引いて振る舞いを固定する。
  const { data: profile, error: profileError } = await sb
    .from('profiles')
    .select('staff_id')
    .eq('user_id', auth.user.id)
    .maybeSingle();

  if (profileError) throw profileError;

  const staffId = (profile as { staff_id: string } | null)?.staff_id;
  if (!staffId) {
    throw new Error(
      'このアカウントは担当者に紐付いていません。'
        + '管理者に「app.link_login でこのメールアドレスを登録してほしい」と伝えてください。',
    );
  }

  const { data: staff, error: staffError } = await sb
    .from('staff')
    // 2026-12-17：can_use_bid_calculator（入札計算ツールの印）がまだ無いDBでも読めるよう、列を並べず全部読む。
    .select('*')
    .eq('id', staffId)
    .maybeSingle();

  if (staffError) throw staffError;
  if (!staff) throw new Error('担当者の情報が見つかりませんでした。');
  if (!(staff as Staff).is_active) {
    throw new Error('この担当者は在籍していない設定になっています。管理者に確認してください。');
  }

  return { user: auth.user, staff: staff as Staff };
}

export async function signIn(email: string): Promise<'signed-in' | 'check-email'> {
  const sb = getSupabase();
  const address = email.trim();
  const { data, error } = await sb.functions.invoke<{
    session?: { access_token: string; refresh_token: string };
    verificationRequired?: boolean;
  }>('email-only-login', {
    body: { email: address },
  });
  if (error) throw error;
  if (data?.verificationRequired) {
    const { error: verificationError } = await sb.auth.signInWithOtp({
      email: address,
      options: { shouldCreateUser: false, emailRedirectTo: new URL(window.location.pathname, window.location.origin).href },
    });
    if (verificationError) throw new Error('ログイン用のメールを送信できませんでした。管理者にお問い合わせください。');
    return 'check-email';
  }
  if (!data?.session?.access_token || !data.session.refresh_token) {
    throw new Error('ログインセッションを作成できませんでした。');
  }

  const { error: sessionError } = await sb.auth.setSession(data.session);
  if (sessionError) throw sessionError;
  return 'signed-in';
}

export async function signOut(): Promise<void> {
  invalidateReadCache();clearPhotoUrlCache();clearDeviceCache();await clearReceiptFileCache();
  // 管理画面のログアウトで、独立したChrome拡張機能の認証を失効させない。
  await getSupabase().auth.signOut({ scope: 'local' });
}
