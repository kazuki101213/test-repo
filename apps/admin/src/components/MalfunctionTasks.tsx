import {withTaskPurchaseProducts,type TaskPurchaseReferences} from '@bussan/shared';
import TaskProductLinks from './TaskProductLinks';
import ReturnReasonDialog from './ReturnReasonDialog';
import { useTaskConfirmation } from './TaskConfirmation';
import MalfunctionReportPhotos from './MalfunctionReportPhotos';
import { productSerial } from '../inventory';
import { readResourceSnapshot } from '@bussan/shared';
import { managementWorkflowButtons, staffDisplayName, workflowButtonDirection } from '@bussan/shared';
import { deliveryAppUrl } from '../appUrls';
import { useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { adminTaskNotice } from '../taskNotice';
import { malfunctionMaker } from '../malfunctionMaker';
import { getSupabase } from '@bussan/shared';
import type { Staff, ItemStatus, InventoryAction } from '@bussan/shared';
import { errorMessage } from '../errorMessage';

const PHOTO_AUCTION_TEMPLATES = [
  'Panasonic◯ヤフオク', 'Panasonic×ヤフオク',
  'SONY◯ヤフオク', 'SONY×ヤフオク',
  'SHARP◯ヤフオク', 'SHARP×ヤフオク',
  'TOSHIBA◯ヤフオク', 'TOSHIBA×ヤフオク',
] as const;
// 2026-12-24 ユーザー指示：仕入れ先の出品写真を転用する「×ヤフオク(写真転用)」（×だけ）。
// 写真は仕入れ先から取り、Geminiで「リモコンだけ」「B-CASカードだけ」の写真を外す（サーバーの yahoo-photo-reuse）。写真は消さずにそのまま使う。
export const REUSE_AUCTION_TEMPLATES = [
  'Panasonic×ヤフオク(写真転用)', 'SONY×ヤフオク(写真転用)', 'SHARP×ヤフオク(写真転用)', 'TOSHIBA×ヤフオク(写真転用)',
] as const;
const AUCTION_TEMPLATES = [...PHOTO_AUCTION_TEMPLATES, ...REUSE_AUCTION_TEMPLATES, 'ヤフオク その他'] as const;
const isReuseTemplate = (value: string) => (REUSE_AUCTION_TEMPLATES as readonly string[]).includes(value);
type ReusePhoto = { index: number; kind: 'original'; accessories: string[]; url: string; name: string };
type ReuseResult = { site: string; total: number; photos: ReusePhoto[]; dropped: { index: number; reason?: string; accessories: string[] }[]; overflow: number; unjudged?: number[] };
export function reuseSummary(result: Pick<ReuseResult, 'site' | 'total' | 'photos' | 'dropped' | 'overflow' | 'unjudged'>): string {
  const parts = [result.site + 'の写真' + result.total + '枚から' + result.photos.length + '枚を使います'];
  if (result.unjudged?.length) parts.push(result.unjudged.length + '枚はGeminiで判定できなかったのでそのまま入れました');
  const reasons = new Map<string, number>();
  for (const row of result.dropped) reasons.set(row.reason || '使えない写真', (reasons.get(row.reason || '使えない写真') ?? 0) + 1);
  for (const [reason, count] of reasons) parts.push(reason + 'のため' + count + '枚外しました');
  if (result.overflow) parts.push('送れるのは10枚までなので' + result.overflow + '枚は入れていません');
  return parts.join('。') + '。送る前に写真を確かめてください。';
}
const TASK_TEMPLATES = ['仕入先確認', ...AUCTION_TEMPLATES] as const;
const RETURN_TEMPLATES = {
  '返送依頼(ヤフオク)': '着払いでお願いします。',
  '返送依頼(メルカリ)': '返品くんで返品お願いします。',
} as const;
type TaskKind = typeof TASK_TEMPLATES[number];
type ReplyTemplate = TaskKind | keyof typeof RETURN_TEMPLATES;
interface MalfunctionTask extends TaskPurchaseReferences {
  maker: string | null; status: ItemStatus; id: string; sku: string; lot_seq: number; title: string; asin: string | null; marketplace_item_id: string | null;
  purchaser_id: string | null; deliverer_id: string | null; malfunction_comment: string; malfunction_reported_at: string; malfunction_reported_by: string | null;
  supplier_refund_pending?: boolean;
  supplier_refund_event_id?: string | null;
  supplier_refund_event_at?: string | null;
  products: { model_no: string | null }[];
}

// 返金待ちの経過日数。返品完了の翌日（仕入先に届く日）から数える（日本時間の日付、2026-11-21 ユーザー指定）。
export function refundWaitDays(eventAt: string | null | undefined, now = Date.now()): number | null {
  const at = eventAt ? Date.parse(eventAt) : NaN;
  if (!Number.isFinite(at)) return null;
  const tokyoDay = (ms: number) => Math.floor((ms + 9 * 60 * 60 * 1000) / (24 * 60 * 60 * 1000));
  return Math.max(0, tokyoDay(now) - tokyoDay(at) - 1);
}
type PurchaseSource = { id: string; marketplace: string | null; marketplace_item_id: string | null; marketplace_url: string | null };
interface TaskComment {
  id: string; item_id: string; author_id: string; body: string; created_at: string;
  task_kind?: TaskKind | null; task_completed_at?: string | null;
  item_comment_photos?: { id: string; storage_path: string; sort_order: number }[];
  photos?: { id: string; url: string }[];
}
interface ActionTask extends TaskPurchaseReferences {
  id: string; item_id: string; task_kind: TaskKind; task_completed_at: string | null; created_at: string;
  lot_seq: number; marketplace_item_id: string | null; sku: string;
}
const PHOTO_BUCKET = 'item-photos';
// Supabaseのエラーは普通のオブジェクトなので String() すると [object Object] になる（2026-11-27）
const messageOf = (cause: unknown) => errorMessage(cause);

function templateBody(kind: ReplyTemplate, row: MalfunctionTask): string {
  const model = row.products?.find(product => product.model_no)?.model_no || '型番未登録';
  const header = '【' + productSerial(row.sku, row.lot_seq) + '】【' + (row.marketplace_item_id || '商品ID未登録') + '】【' + model + '】';
  if (kind in RETURN_TEMPLATES) return header + '\n' + RETURN_TEMPLATES[kind as keyof typeof RETURN_TEMPLATES];
  if (kind === '仕入先確認') return header + '\n取引メッセージより仕入先へ連絡お願いします。';
  if (isReuseTemplate(kind)) return header + '\nヤフオク販売お願いします。\n付属品は本体と電源ケーブルだけです。リモコンやB-CASカードは付けないでください。\n【写真に関して】\n写真は撮らなくて大丈夫です。\n添付の写真をそのまま使って出品してください。\n写真は納品アプリの「写真を全部保存」からも保存できます。';
  if (kind === 'ヤフオク その他') return header + '\nヤフオク販売お願いします。\n【写真に関して】\n付属品はすべてつけてください。\n撮影ボックスではなくて、床やテーブル等で撮ってください。\n電源が確認できるものであれば、確認できるような写真お願いします。';
  return header + '\nヤフオク販売お願いします。\nリモコンやB-CASカードや電源ケーブルは予備としてください。\n【写真に関して】\n見本の写真に付属品が写っていれば付属させてください。\n撮影ボックスで撮っていますが、床やテーブル等で撮ってください。\nランプや表示は写真の通りお願いします。\nトレイは開かない場合は開かなくて大丈夫です。\n写真は以下の通りです。';
}

async function prepareImage(file: File): Promise<File> {
  if (!file.type.startsWith('image/')) throw new Error('画像ファイルを選択してください。');
  let bitmap: ImageBitmap;
  try { bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch { throw new Error('写真を読み込めません。JPEGまたはPNG画像を選択してください。'); }
  try {
    const scale = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale)); canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d'); if (!context) throw new Error('写真を変換できません。');
    context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height); context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob>((resolve, reject) => canvas.toBlob(value => value ? resolve(value) : reject(new Error('写真の変換に失敗しました。')), 'image/jpeg', 0.82));
    if (blob.size > 8 * 1024 * 1024) throw new Error('写真1枚が8MBを超えています。写真を小さくしてから追加してください。');
    return new File([blob], 'reply.jpg', { type: 'image/jpeg' });
  } finally { bitmap.close(); }
}

async function fetchCommentRows(itemId: string): Promise<TaskComment[]> {
  const sb = getSupabase();
  const { data, error } = await sb.from('item_comments')
    .select('id,item_id,author_id,body,created_at,task_kind,task_completed_at,item_comment_photos(id,storage_path,sort_order)')
    .eq('item_id', itemId).order('created_at');
  if (error) throw error;
  const rows = (data ?? []) as TaskComment[];
  const paths = rows.flatMap(row => (row.item_comment_photos ?? []).map(photo => photo.storage_path));
  const signed = paths.length ? await sb.storage.from(PHOTO_BUCKET).createSignedUrls(paths, 3600) : { data: [] as { signedUrl?: string }[], error: null };
  if (signed.error) throw signed.error;
  let nextIndex = 0;
  for (const row of rows) {
    row.photos = (row.item_comment_photos ?? []).sort((a,b) => a.sort_order - b.sort_order).flatMap(photo => {
      const url = signed.data?.[nextIndex++]?.signedUrl;
      return url ? [{ id: photo.id, url }] : [];
    });
  }
  return rows;
}

function MalfunctionConversation({ item, staff, onReplied, actions }: { item: MalfunctionTask; staff: Staff; onReplied: () => Promise<void>; actions: ReactNode }) {
  const { ask, pending, confirmation } = useTaskConfirmation();
  const maker=malfunctionMaker(item.maker);
  const auctionTemplates=AUCTION_TEMPLATES.filter(template=>template==='ヤフオク その他'||!!maker&&template.startsWith(maker));
  const [comments, setComments] = useState<TaskComment[]>([]);
  const [authors, setAuthors] = useState<Map<string, string>>(new Map());
  const [draft, setDraft] = useState('');
  const [kind, setKind] = useState<ReplyTemplate | ''>('');
  const [photos, setPhotos] = useState<File[]>([]);
  const [busy, setBusy] = useState(false);
  const [loadingTemplatePhotos, setLoadingTemplatePhotos] = useState(false);
  const [error, setError] = useState('');
  const [photoNote, setPhotoNote] = useState('');
  const [previews, setPreviews] = useState<string[]>([]);
  const [choosingYahooInstruction, setChoosingYahooInstruction] = useState(false);
  const yahooInstructionDialog = useRef<HTMLDialogElement>(null);
  const replyEditor = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const urls = photos.map(file => URL.createObjectURL(file));
    setPreviews(urls);
    return () => urls.forEach(url => URL.revokeObjectURL(url));
  }, [photos]);

  useEffect(() => {
    if (choosingYahooInstruction) yahooInstructionDialog.current?.showModal();
    else yahooInstructionDialog.current?.close();
  }, [choosingYahooInstruction]);

  async function refreshComments() {
    const rows = await fetchCommentRows(item.id);
    setComments(rows);
    const ids = [...new Set(rows.map(row => row.author_id))];
    if (ids.length) {
      const { data, error: peopleError } = await getSupabase().from('staff').select('id,name').in('id', ids);
      if (peopleError) throw peopleError;
      setAuthors(new Map((data ?? []).map(person => [person.id as string, staffDisplayName(person.name)])));
    } else setAuthors(new Map());
  }

  useEffect(() => {
    let active = true;
    void refreshComments().catch(cause => { if (active) setError(messageOf(cause)); });
    return () => { active = false; };
  }, [item.id]);

  async function chooseTemplate(value: ReplyTemplate | '') {
    setKind(value);
    setPhotos([]);
    setError('');
    setPhotoNote('');
    if (!value) return;
    setDraft(templateBody(value, item));
    if (isReuseTemplate(value)) {
      setLoadingTemplatePhotos(true);
      try {
        const { data, error: reuseError } = await getSupabase().functions.invoke<ReuseResult>('yahoo-photo-reuse', { body: { itemId: item.id } });
        if (reuseError) {
          const response = reuseError.context instanceof Response ? await reuseError.context.json().catch(() => null) : null;
          throw new Error(typeof response?.error === 'string' ? response.error : '仕入れ先の写真を準備できませんでした。');
        }
        if (!data?.photos?.length) throw new Error('使える仕入れ先の写真がありませんでした。');
        const files = await Promise.all(data.photos.map(async photo => {
          const response = await fetch(photo.url);
          if (!response.ok) throw new Error('仕入れ先の写真を読み込めませんでした。');
          const blob = await response.blob();
          return new File([blob], photo.name, { type: blob.type || 'image/jpeg' });
        }));
        setPhotos(files);
        setPhotoNote(reuseSummary(data));
      } catch (cause) {
        setError(messageOf(cause) + '（見本写真の「×ヤフオク」で送ることもできます）');
      } finally { setLoadingTemplatePhotos(false); }
      return;
    }
    if (!(PHOTO_AUCTION_TEMPLATES as readonly string[]).includes(value)) return;
    setLoadingTemplatePhotos(true);
    try {
      const { data, error: photoError } = await getSupabase().from('item_comment_template_photos')
        .select('file_name,mime_type,photo_base64,sort_order')
        .eq('task_kind', value).order('sort_order');
      if (photoError) throw photoError;
      if (!data?.length) throw new Error(value + 'の定型写真が登録されていません。');
      const files = (data as { file_name: string; mime_type: string; photo_base64: string; sort_order: number }[]).map(photo => {
        const bytes = Uint8Array.from(atob(photo.photo_base64), char => char.charCodeAt(0));
        return new File([bytes], photo.file_name, { type: photo.mime_type });
      });
      setPhotos(files);
    } catch (cause) {
      setError(messageOf(cause));
    } finally { setLoadingTemplatePhotos(false); }
  }

  async function sendReply() {
    const body = draft.trim();
    if ((!body && photos.length === 0) || busy) return;
    if (photos.length > 10) { setError('写真は一度に10枚まで追加できます。'); return; }
    setBusy(true); setError('');
    const sb = getSupabase();
    const commentId = crypto.randomUUID();
    const paths: string[] = [];
    let saved = false;
    try {
      for (let index = 0; index < photos.length; index++) {
        const file = await prepareImage(photos[index]!);
        const path = item.sku + '/reply/' + commentId + '/' + String(index + 1).padStart(2, '0') + '.jpg';
        const { error: uploadError } = await sb.storage.from(PHOTO_BUCKET).upload(path, file, { contentType: 'image/jpeg', cacheControl: '3600', upsert: false });
        if (uploadError) throw uploadError;
        paths.push(path);
      }
      const { error: insertError } = await sb.rpc('send_malfunction_reply', {
        p_comment_id: commentId, p_item_id: item.id, p_body: body || '写真を送信しました。',
        p_task_kind: kind && !(kind in RETURN_TEMPLATES) ? kind : null,
        p_photo_paths: paths,
        // 返送依頼の定型文は、納品アプリに「返送お願いします。」として出す（2026-11-21 ユーザー指定）。
        p_return_request: !!kind && kind in RETURN_TEMPLATES,
      });
      if (insertError) throw insertError;
      saved = true;
      setDraft(''); setKind(''); setPhotos([]); setPhotoNote('');
      await refreshComments();
      await onReplied();
    } catch (cause) {
      // An uncertain response may have committed. Never remove a successfully saved reply's photos.
      if (!saved) {
        const { data: existing, error: lookupError } = await sb.from('item_comments').select('id').eq('id', commentId).maybeSingle();
        if (!lookupError && !existing && paths.length) await sb.storage.from(PHOTO_BUCKET).remove(paths);
      }
      setError(messageOf(cause));
    } finally { setBusy(false); }
  }

  function choosePhotos(files: FileList | null) {
    if (!files) return;
    const selected = Array.from(files);
    if (selected.length > 10) { setError('写真は一度に10枚まで追加できます。'); return; }
    setPhotos(selected); setError(''); setPhotoNote('');
  }

  return <div className="malfunction-conversation">
    <div className="malfunction-conversation-body">
    <strong className="task-conversation-title">納品担当者とのメッセージ</strong>
    <div className="task-conversation-history">
    {comments.length === 0 && <p className="muted malfunction-empty-message">まだメッセージありません。</p>}
    {comments.map(comment => <div className={'comment ' + (comment.author_id === staff.id ? 'mine' : '')} key={comment.id}>
      <div className="meta">{staffDisplayName(authors.get(comment.author_id)) || '担当者'} · {new Date(comment.created_at).toLocaleString('ja-JP')}</div>
      <p style={{ whiteSpace: 'pre-wrap', margin: '4px 0 0' }}>{comment.body}</p>
      {comment.photos?.length ? <div className="malfunction-comment-photos">{comment.photos.map((photo, index) =>
        <a key={photo.id} href={photo.url} target="_blank" rel="noreferrer"><img src={photo.url} alt={'返信写真 ' + (index + 1)} loading="lazy" /></a>)}</div> : null}
    </div>)}
    </div>
    <div className="task-template-row"><select aria-label="返信の定型文" value={kind} disabled={busy || pending || loadingTemplatePhotos} onChange={event => void chooseTemplate(event.target.value as ReplyTemplate | '')}>
      <option value="">定型文選択</option>{(item.status === '動作不良' ? ['仕入先確認', ...auctionTemplates, ...Object.keys(RETURN_TEMPLATES)] : auctionTemplates).map(value => <option key={value} value={value}>{value}</option>)}
    </select><button type="button" className="btn task-reply-send" disabled={(!draft.trim() && photos.length === 0) || busy || pending || loadingTemplatePhotos}
      onClick={() => ask('納品担当者とのメッセージ：送信', sendReply)}>{busy ? '送信中…' : '送信'}</button></div>
    <div className="task-reply-editor"><textarea ref={replyEditor} aria-label="納品担当者への返信" value={draft} disabled={busy || pending} onChange={event => setDraft(event.target.value)}
      maxLength={2000} placeholder="納品担当者への返信を入力" />
    {previews.length > 0 && <div className="reply-photo-previews">{previews.map((url, index) => <figure key={url}>
      <img src={url} alt={'送る写真 ' + (index + 1)} />
      <button type="button" className="btn" aria-label={'送る写真 ' + (index + 1) + 'を外す'} disabled={busy || pending}
        onClick={() => setPhotos(current => current.filter((_, at) => at !== index))}>外す</button>
    </figure>)}</div>}
    {photoNote && <p className="muted" role="status">{photoNote}</p>}
    <label className="btn photo-upload">{loadingTemplatePhotos ? (isReuseTemplate(kind) ? '仕入れ先の写真を準備中…（1〜2分）' : '定型写真を読み込み中…') : ('写真追加（' + photos.length + '枚）')}
      <input type="file" aria-label="返信写真を追加" accept="image/*" multiple disabled={busy || pending || loadingTemplatePhotos} onChange={event => { choosePhotos(event.target.files); event.target.value = ''; }} />
    </label>
    {error && <p className="error" role="alert">メッセージ：{error}</p>}
    </div></div>
    <div className="malfunction-management-actions">
      {item.status === '動作不良' && <button type="button" className="btn yahoo-instruction-open" data-action="yahoo_instruction" aria-haspopup="dialog"
        disabled={busy || pending || loadingTemplatePhotos} onClick={() => setChoosingYahooInstruction(true)}>ヤフオク販売指示</button>}
      {actions}
    </div>
    <dialog ref={yahooInstructionDialog} className="admin-task-confirmation" aria-label="ヤフオク販売指示"
      onCancel={event => { event.preventDefault(); setChoosingYahooInstruction(false); }}>
      <h3>ヤフオク販売指示</h3>
      <p>種類を選択すると、指示文と定型写真を準備します。「写真転用」は仕入れ先の写真を使い、リモコンだけ・B-CASカードだけの写真はGeminiで外します。内容を確認して「送信」を押してください。</p>
      <label className="field"><span>指示の種類</span><select aria-label="ヤフオク販売指示の種類" value="" onChange={event => {
        const value = event.target.value;
        if (!value) return;
        setChoosingYahooInstruction(false);
        void chooseTemplate(value as typeof AUCTION_TEMPLATES[number]).then(() => {
          replyEditor.current?.scrollIntoView({ block: 'center' });
          replyEditor.current?.focus();
        });
      }}><option value="">種類を選択</option>{auctionTemplates.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
      <button type="button" className="btn" onClick={() => setChoosingYahooInstruction(false)}>閉じる</button>
    </dialog>
    {confirmation}
  </div>;
}

export default function MalfunctionTasks({ staff }: { staff: Staff }) {
  const { ask, pending, confirmation } = useTaskConfirmation();
  const notice = adminTaskNotice();
  const noticeHandled = useRef(false);
  const [loaded, setLoaded] = useState(false);
  const [noticeMessage, setNoticeMessage] = useState('');
  const [rows, setRows] = useState<MalfunctionTask[]>([]);
  const [purchaseSources, setPurchaseSources] = useState<Map<string, PurchaseSource>>(new Map());
  const [actionTasks, setActionTasks] = useState<ActionTask[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const pendingRefresh=useRef<Promise<void>|null>(null);
  const alive=useRef(true);
  async function refresh() {
    if(pendingRefresh.current)return pendingRefresh.current;
    const load=async()=>{
    const [tasks,actions] = await Promise.all([
      readResourceSnapshot<MalfunctionTask & {people:{id:string|null;name:string|null}[]}>('malfunctions'),
      staff.role==='admin'?readResourceSnapshot<ActionTask & {id:string;created_at:string}>('actions'):Promise.resolve([]),
    ]);
    const [detailedTasks,detailedActions] = await Promise.all([withTaskPurchaseProducts(tasks),withTaskPurchaseProducts(actions)]);
    const references = tasks.length ? await getSupabase().from('items')
      .select('id,marketplace,marketplace_item_id,marketplace_url').in('id', tasks.map(row => row.id))
      : { data: [], error: null };
    if(!alive.current)return;
    setPurchaseSources(new Map((references.data ?? []).map(row => [row.id, row as PurchaseSource])));
    setRows([...detailedTasks].sort((a,b)=>b.malfunction_reported_at.localeCompare(a.malfunction_reported_at)));
    setActionTasks(detailedActions.filter(task=>task.task_kind!=='仕入先確認'&&!task.task_kind.includes('ヤフオク')).sort((a,b)=>b.created_at.localeCompare(a.created_at)));
    setError(references.error ? '仕入先リンクを取得できませんでした。次回更新時に再取得します。' : '');
    setLoaded(true);
    };
    const request=load();pendingRefresh.current=request;
    try{await request;}finally{pendingRefresh.current=null;}
  }

  useEffect(() => {
    if (!loaded || noticeHandled.current || !notice || !['malfunction','action'].includes(notice.kind)) return;
    noticeHandled.current = true;
    const id = notice.kind === 'malfunction' ? notice.itemId : notice.taskId;
    const found = notice.kind === 'malfunction' ? rows.some(row => row.id === id) : actionTasks.some(task => task.id === id);
    if (found) document.getElementById(`admin-${notice.kind}-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    else setNoticeMessage('通知のタスクはすでに対応済みか、現在は確認できません。');
  }, [loaded, rows, actionTasks]);

  useEffect(() => {
    let active = true;alive.current=true;
    const load = () => { void refresh().catch(cause => { if (active) setError(messageOf(cause)); }); };
    load();
    const timer = window.setInterval(() => { if(document.visibilityState==='visible') load(); }, 300000);
    return () => { active = false; alive.current=false; window.clearInterval(timer); };
  }, [staff.id, staff.role]);

  async function completeTask(id: string) {
    setBusy(id); setError('');
    try {
      const { error: rpcError } = await getSupabase().rpc('complete_item_comment_task', { p_comment_id: id });
      if (rpcError) throw rpcError;
      await refresh();
    } catch (cause) { setError(messageOf(cause)); }
    finally { setBusy(null); }
  }

  async function completeCompensationReport(row:MalfunctionTask){
    const {error}=await getSupabase().rpc('complete_compensation_report',{p_item_id:row.id,p_reported_at:row.malfunction_reported_at});
    if(error)throw error;await refresh();
  }
  async function completeMalfunctionTask(row: MalfunctionTask) {
    setBusy(row.id);
    setError('');
    try {
      const supabase = getSupabase();
      const { error } = row.supplier_refund_pending
        ? await supabase.rpc('complete_supplier_refund_task', {
            p_item_id: row.id, p_return_event_id: row.supplier_refund_event_id,
          })
        : await supabase.rpc('complete_malfunction_task', {
            p_item_id: row.id, p_reported_at: row.malfunction_reported_at,
          });
      if (error) throw new Error(error.message);
      // Finish any older refresh before removing the saved task from the list.
      await pendingRefresh.current?.catch(() => {});
      setRows(current => current.filter(task =>
        task.id !== row.id || task.malfunction_reported_at !== row.malfunction_reported_at
          || task.supplier_refund_event_id !== row.supplier_refund_event_id,
      ));
      await refresh();
    } finally {
      setBusy(null);
    }
  }
  const [returning,setReturning]=useState<MalfunctionTask|null>(null);
  const returnRequest=useRef('');
  async function returnReport(reason:string){
    if(!returning)return;
    const {error:returnError}=await getSupabase().rpc('perform_inventory_action',{p_item_id:returning.id,p_action:'send_back',p_expected_status:returning.status,p_note:reason,p_request_id:returnRequest.current});
    if(returnError)throw returnError;
    await refresh();setReturning(null);
  }
  async function resolve(row: MalfunctionTask, action: InventoryAction) {
    setBusy(row.id); setError('');
    try {
      const { error: rpcError } = await getSupabase().rpc('perform_inventory_action', {p_item_id:row.id,p_action:action,p_expected_status:row.status,p_request_id:crypto.randomUUID(),p_note:null});
      if (rpcError) throw rpcError;
      await refresh();
    } catch (cause) { setError(messageOf(cause)); }
    finally { setBusy(null); }
  }

  return <>
    {noticeMessage && <li role="status">{noticeMessage}</li>}
    {error && <li className="error" role="alert">動作不良タスク：{error}</li>}
    {!error && rows.length === 0 && actionTasks.length === 0 && <li className="muted">動作不良の報告はありません。</li>}
    {actionTasks.map(task => <li id={`admin-action-${task.id}`} key={'action-' + task.id} className="malfunction-task-row admin-task-card admin-simple-task">
      <div className="task-action-details supplier-task-details"><strong>{task.task_kind}</strong><a className="listing-inventory-link" href={deliveryAppUrl+'?itemId='+encodeURIComponent(task.item_id)} target="_blank" rel="noopener noreferrer" aria-label="仕入先確認商品の在庫を開く">【{productSerial(task.sku,task.lot_seq)}】</a><TaskProductLinks products={task.purchase_products} fallback={task}/><small>{task.sku}</small></div>
      <button type="button" className="btn" disabled={busy !== null || pending} onClick={() => ask('仕入先確認：完了', () => completeTask(task.id))}>{busy === task.id ? '更新中…' : '完了'}</button>
    </li>)}
    {rows.map(row => {
      const source = purchaseSources.get(row.id);
      const purchaseId = source?.marketplace_item_id ?? row.marketplace_item_id;
      const id = `admin-malfunction-${row.id}`;
      const key = 'malfunction-' + row.id;
      const inventoryLink = <a className="listing-inventory-link" href={deliveryAppUrl+'?itemId='+encodeURIComponent(row.id)} target="_blank" rel="noopener noreferrer" aria-label="報告商品の在庫を開く">【{productSerial(row.sku,row.lot_seq)}】</a>;
      const purchaseLink = <TaskProductLinks products={row.purchase_products} fallback={{...row,...source}}/>;
      if (row.supplier_refund_pending) {
        return <li id={id} key={key} className="malfunction-task-row admin-task-card">
          <div className="task-action-details supplier-refund-details">
            <strong>動作不良(返金待ち){(() => { const days = refundWaitDays(row.supplier_refund_event_at); return days === null ? '' : `(${days}日経過)`; })()}</strong>
            {inventoryLink}
            {purchaseLink}
            <small>{row.sku}</small>
          </div>
          <button type="button" className="btn" disabled={busy !== null || pending || !row.supplier_refund_event_id}
            onClick={() => ask(`【${productSerial(row.sku,row.lot_seq)}】の返金を仕入先から受け取りましたか？完了すると仕入金額の全額を返金額として記録します。`, () => completeMalfunctionTask(row))}>完了</button>
        </li>;
      }
      const controls = (staff.role === 'admin' || staff.role === 'purchaser') && (
        <div className="workflow-buttons">
          {row.status === 'Amazon補填申請中' && (
            <button type="button" className="btn" data-action="complete_compensation_report" data-direction="back"
              disabled={busy !== null || pending} onClick={() => ask('動作不良：完了', () => completeCompensationReport(row))}>完了</button>
          )}
          {managementWorkflowButtons(row.status)
            .filter(button => !['yahoo_instruction', 'compensation_complete', 'compensation_denied'].includes(button.key))
            .sort((a, b) => ['supplier_check', 'send_back'].indexOf(a.key) - ['supplier_check', 'send_back'].indexOf(b.key))
            .map(button => (
              <button key={button.key} type="button" className="btn" data-action={button.key}
                data-direction={workflowButtonDirection(button.key)} disabled={busy !== null || pending}
                onClick={() => {
                  if (button.key === 'send_back') {
                    returnRequest.current = crypto.randomUUID();
                    setReturning(row);
                  } else {
                    ask('動作不良：' + button.label,
                      () => resolve(row, button.key as InventoryAction));
                  }
                }}>{button.label}</button>
            ))}
          {row.status === '動作不良' && (
            <button type="button" className="btn" data-action="complete_malfunction_task"
              disabled={busy !== null || pending}
              onClick={() => void completeMalfunctionTask(row).catch(cause => setError(messageOf(cause)))}>完了</button>
          )}
        </div>
      );
      return <li id={id} key={key} className="malfunction-task-row admin-task-card malfunction-report-row admin-fault-task">
      <div className="malfunction-task-content">
        <div className="task-action-details malfunction-report-details">
          <strong>動作不良</strong>
          {inventoryLink}
          {purchaseLink}
          <small>{row.sku}</small>
        </div>

        <p className="malfunction-report-message" style={{ whiteSpace: 'pre-wrap' }}>{row.malfunction_comment || '報告内容が登録されていません。'}</p>
        <MalfunctionReportPhotos key={row.malfunction_reported_at} itemId={row.id} />
      </div>
      <MalfunctionConversation item={{...row, marketplace_item_id: purchaseId}} staff={staff} onReplied={refresh} actions={controls} />
    </li>;})}
    {returning&&<ReturnReasonDialog label="動作不良：差し戻し" onSubmit={returnReport} onCancel={()=>setReturning(null)}/>}
    {confirmation}
  </>;
}
