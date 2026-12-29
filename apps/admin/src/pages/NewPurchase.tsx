import { SALES_DESTINATIONS, PURCHASE_SOURCES, accountLabelFor, marketplaceSelectOptions, purchaseSourceFields, salesDestinationFields, salesChannelLabel, siteDisplayName } from '@bussan/shared';
import { staffDisplayName, deliveryStaffOptions, purchaserChoices, accessoryTitleFor } from '@bussan/shared';
import ColoredSelect from '../components/ColoredSelect';
import DateInput from '../components/DateInput';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import {
  CONDITIONS, MARKETPLACES, WORK_STREAMS, WORK_STREAM_LABELS, yen, buildSku,
  fetchSpareAccessories,
} from '@bussan/shared';
import type {
  ItemCondition, ItemInsert, Marketplace, Product, Staff, WorkStream,
  PurchaseDraft, SpareAccessory,
} from '@bussan/shared';
import { amazonPayoutFor, createItem, createSpareAccessory, registerPurchaseDraftSpare, fetchCards, fetchPurchaseDraftDate, fetchPurchasePaymentHint, fetchPurchaseDraftCod, learnPaymentCardNumber, type PurchasePaymentHint, findInventoryForAmazonReturn, fetchProduct, fetchProductCandidates, fetchStaff, nextLotSeq } from '../api';
import PurchaseDraftToSpare from '../components/PurchaseDraftToSpare';
import { buildPurchaseUrl, parsePurchaseUrl } from '../purchaseUrl';
import NumberInput from '../../../delivery/src/components/NumberInput';

// 2026-12-21 通番号は全角の英数字（１８９４ａａ）も半角に直す。
const halfWidthSerial = (value: string) => value.replace(/[０-９Ａ-Ｚａ-ｚ]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));

const today = () => new Date().toISOString().slice(0, 10);
const canAssignPurchase = (staff: Staff) => staff.is_active && (staff.role === 'admin' || staff.role === 'purchaser');
// 仕入担当者 → 使う商品リストの持ち主（DBの app.catalog_owner_for_staff と同じ決め方）：管理者なら本人、それ以外はアプリの持ち主。
const catalogOwnerIdFor = (staff: Staff[], purchaserId: string) => {
  const person = staff.find(row => row.id === purchaserId);
  if (!person || person.role === 'admin') return purchaserId;
  return (staff.find(row => row.is_owner) ?? staff.find(row => row.code === 'AA'))?.id ?? purchaserId;
};
const productAsin = (product: Product) => product.asin?.trim().toUpperCase() || product.id;
// 2026-12-27 ユーザー指示：同じ商品（ASIN）が2人の商品リストにあるときは、選んだ仕入担当者の分だけを出す。その人のリストに無い商品は、もう1人の分を出す。
const productsForOwner = (products: Product[], ownerId: string) => {
  const own = products.filter(product => product.owner_staff_id === ownerId);
  const ownAsins = new Set(own.map(productAsin));
  return [...own, ...products.filter(product => product.owner_staff_id !== ownerId && !ownAsins.has(productAsin(product)))];
};
const workStreamLabels = WORK_STREAM_LABELS;
const COD_NOTE = '着払いです。';
// 申し送りから自動で入れた「着払いです。」の行だけを除く（別の行を選び直したとき用）。
const hasCodNote = (note: string) => note.split('\n').some(line => line.trim() === COD_NOTE);
// 自動で足すのは最後の行なので、最後に出てくる「着払いです。」の1行だけを外す（手で同じ文を書き足していても1行は残る）。
const withoutCodNote = (note: string) => {
  const lines = note.split('\n');
  const index = lines.map(line => line.trim()).lastIndexOf(COD_NOTE);
  return index < 0 ? note : lines.filter((_, i) => i !== index).join('\n').replace(/\n+$/, '');
};
const handoffTemplates = [
  COD_NOTE,
  '動作確認は出来る環境があればやってください。\nできなければ大丈夫です。',
  '付属品は揃っていますか。',
];

/** 振込想定金額を自動で出せるASIN（半角英数字10文字）。出せなければ null。 */
function payoutAsinOf(asin: string): string | null {
  const value = asin.normalize('NFKC').trim().toUpperCase();
  return /^[A-Z0-9]{10}$/.test(value) ? value : null;
}

function errorMessage(cause: unknown): string {
  if (cause instanceof Error) return cause.message;
  if (cause && typeof cause === 'object') {
    const value = cause as { message?: unknown; details?: unknown; hint?: unknown; code?: unknown };
    const parts = [value.message, value.details, value.hint]
      .filter((part): part is string => typeof part === 'string' && part.length > 0);
    if (parts.length) return parts.join(' ');
    if (typeof value.code === 'string') return `データ参照エラー (${value.code})`;
  }
  return String(cause);
}

function SpareOptionText({ text }: { text: string }) {
  const line = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const element = line.current;
    if (!element) return;
    const fit = () => {
      element.style.fontSize = '';
      if (element.clientWidth > 0 && element.scrollWidth > element.clientWidth) {
        const base = parseFloat(getComputedStyle(element).fontSize);
        element.style.fontSize = `${Math.floor(base * element.clientWidth / element.scrollWidth * 100) / 100}px`;
      }
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text]);
  return <span ref={line} className="purchase-spare-line">{text}</span>;
}
export default function NewPurchase({ me, onSaved, draft, registeredCount = 0 }: { me: Staff; onSaved?: () => void; draft?: PurchaseDraft | null; registeredCount?: number }) {
  const [staff, setStaff] = useState<Staff[]>([]);
  const [cards, setCards] = useState<{ id: string; name: string }[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [spares, setSpares] = useState<SpareAccessory[]>([]);
  const [spareId, setSpareId] = useState('');
  const availableSpares = spares.filter(row => !row.used_for_item_id);
  const selectedSpare = availableSpares.find(row => row.id === spareId);

  const [purchaserId, setPurchaserId] = useState(me.id);
  const [selectedDelivererId, setDelivererId] = useState('');
  const deliverers = deliveryStaffOptions(staff, 'assignee');
  const assignedDeliverer = deliverers.find(person => person.id === selectedDelivererId);
  const delivererId = assignedDeliverer?.id ?? '';
  const [workStream, setWorkStream] = useState<WorkStream | ''>('ブルーレイ');
  const [lotSeq, setLotSeq] = useState<string>('');
  const [purchasedAt, setPurchasedAt] = useState(today());
  const purchasedAtEdited = useRef(false);
  const [trackingNo, setTrackingNo] = useState('');
  const [productId, setProductId] = useState('');
  const productIdNow = useRef(productId);
  productIdNow.current = productId;
  const keepEditedInput = useRef(false);
  const [productSearch, setProductSearch] = useState('');
  const [title, setTitle] = useState('');
  const [asin, setAsin] = useState('');
  const [cost, setCost] = useState<number | ''>('');
  const [purchaseSource, setPurchaseSource] = useState('メルカリ');
  const { marketplace, purchase_account_id } = purchaseSourceFields(purchaseSource);
  const [returnSku, setReturnSku] = useState<string | null>(null);
  const [returnLookup, setReturnLookup] = useState('');
  const [marketplaceItemId, setMarketplaceItemId] = useState('');
  const [urlOverride, setUrlOverride] = useState<string | null>(null);
  const generatedReference = buildPurchaseUrl(marketplace, marketplaceItemId);
  const marketplaceUrl = urlOverride ?? generatedReference?.url ?? '';
  // An accessory can come from an Amazon-return spare without being a new returned body.
  const isAmazonReturn = marketplace === 'Amazon返品' && workStream !== '付属品';
  const isWorkingAmazonReturn = marketplace === '動作品Amazon返品' && workStream !== '付属品';
  const [cardId, setCardId] = useState('');
  // 2026-12-21 購入手続きの画面で拡張機能が控えた支払い方法（あれば）
  const [paymentHint, setPaymentHint] = useState<PurchasePaymentHint | null>(null);
  const autoCodNote = useRef(false);
  // 画面で支払い方法を選んだら、あとから届いた控えで上書きしない
  const cardChosen = useRef(false);
  const [condition, setCondition] = useState<ItemCondition | ''>('非常に良い');
  const [salesChannel, setSalesChannel] = useState('FBA2');
  const [plannedPrice, setPlannedPrice] = useState<number | ''>('');
  const [plannedPayout, setPlannedPayout] = useState<number | ''>('');
  // 2026-12-22 ユーザー指示：販売想定価格を手で変えたら、振込想定金額を自動で計算し直す（商品リスト登録と同じAmazonの手数料API）。
  const priceEdited = useRef(false);
  // 振込想定金額がどのASIN・価格の組で決まったか（「ASIN:価格」）。手で直したときもその組を入れる。
  const payoutForPrice = useRef<string | null>(null);
  // 計算中に振込想定金額を手で直したら、その計算の結果は使わない。
  const payoutRequest = useRef(0);
  const [payoutNote, setPayoutNote] = useState('');
  const resetPayoutFollow = () => { priceEdited.current = false; payoutForPrice.current = null; setPayoutNote(''); };
  const [note, setNote] = useState('');
  const noteNow = useRef(note);
  noteNow.current = note;
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const noteInput = useRef<HTMLTextAreaElement>(null);
  // 手入力と仕入れリストの登録画面が同時に開いていても、見出しと欄の対応が混ざらないようにする。
  const handoffId = draft ? `purchase-handoff-${draft.id}` : 'purchase-handoff';

  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [registeringSpare,setRegisteringSpare]=useState(false);
  const spareSelection = useRef({ id: spareId, busy });
  spareSelection.current = { id: spareId, busy };
  const unavailableSpareMessage = '選択した予備はすでに別の商品に使用されているか、削除されています。「使用しない」または別の未使用の予備を選択してください。本体の入力内容は保持しています。';
  useEffect(() => {
    let active = true, fetching = false;
    const refresh = async () => {
      if (fetching || spareSelection.current.busy) return;
      fetching = true;
      try {
        const rows = await fetchSpareAccessories();
        if (!active || spareSelection.current.busy) return;
        setSpares(rows);
        const selected = spareSelection.current.id;
        if (selected && !rows.some(row => row.id === selected && !row.used_for_item_id)) {
          setSpareId(''); setError(unavailableSpareMessage);
        }
      } catch (cause) { if (active) setError(errorMessage(cause)); }
      finally { fetching = false; }
    };
    let lastAutomaticCheck = 0;
    const visible = () => { if (document.visibilityState === 'visible' && Date.now() - lastAutomaticCheck >= 30000) { lastAutomaticCheck = Date.now(); void refresh(); } };
    void refresh();
    const timer = window.setInterval(visible,300000);
    window.addEventListener('focus', visible);
    document.addEventListener('visibilitychange', visible);
    return () => { active = false; window.clearInterval(timer); window.removeEventListener('focus', visible);
      document.removeEventListener('visibilitychange', visible); };
  }, [me.id]);

  useEffect(() => {
    if (!draft) return;
    setPurchaseSource(accountLabelFor(draft.marketplace, draft.account_label) || siteDisplayName(draft.marketplace));
    setMarketplaceItemId(draft.marketplace_item_id);
    setUrlOverride(draft.marketplace_url);
    setTitle(draft.model_no || draft.title);
    setPurchasedAt(draft.purchased_at || '');
    setCost(draft.cost_amount ?? '');
    setAsin(draft.asin ?? '');
    setPlannedPrice(draft.planned_price ?? '');
    setPlannedPayout(draft.planned_payout ?? '');
    resetPayoutFollow();
    setProductId(draft.product_id ?? '');
    // 2026-12-09：仕入れリストのうちに読んだ追跡番号を入れておく（空ならそのまま空）。
    setTrackingNo(draft.tracking_no ?? '');
    // 2026-12-03：仕入れリストの商品がリモコン・電源ケーブルなら、作業区分を付属品にし、商品名を「リモコン」「電源ケーブル」にする。
    const accessoryTitle = accessoryTitleFor(draft);
    // 2026-12-18 ユーザー指示：作業ラインは仕入れリストで決めたもの（商品リストのサイズ区分・題名）を入れる。決まらなければ空にして人が選ぶ。
    setWorkStream(accessoryTitle ? '付属品' : draft.work_stream ?? '');
    if (accessoryTitle) setTitle(accessoryTitle);
    if (draft.deliverer_id) setDelivererId(draft.deliverer_id);
    let active=true;
    // 2026-12-22 ユーザー指示「着払いの時は納品担当者への申し送りのところに着払いを書くようにして、自動的に」：
    // ヤフオクの出品ページの送料の設定が着払いなら「着払いです。」を足す。前の行で自動で足した分は、行を選び直したら外す。
    if (autoCodNote.current) { autoCodNote.current = false; setNote(current => withoutCodNote(current)); }
    if (draft.marketplace === 'ヤフオク') fetchPurchaseDraftCod(draft.id).then(cod => {
      // 手で書いた「着払いです。」があれば何もしない（自動で足した分だけを、あとで外す対象にする。Codex指摘）
      if (!active || cod !== true || hasCodNote(noteNow.current)) return;
      autoCodNote.current = true;
      setNote(current => hasCodNote(current) ? current : current.trim() ? `${current.trimEnd()}\n${COD_NOTE}` : COD_NOTE);
    }).catch(() => undefined);
    // 2026-12-21 ユーザー指示「支払い方法ってサイトごとで読めないかな」：購入手続きの画面で控えたカードを入れる。
    // 2026-12-27 ユーザー指示「判断できなかったらハイフンにしてほしい」：控えから支払い方法が分かったときだけ入れる。
    // 控えが無い・読み込み中・読み込みの失敗・対応の分からない支払いは「—」のまま（アメックスは入れない）。
    setPaymentHint(null);
    cardChosen.current = false;
    // 前の商品のカードを持ち越さない（Codex指摘）
    setCardId('');
    fetchPurchasePaymentHint(draft.marketplace, draft.marketplace_item_id).then(hint=>{
      if(!active)return;
      setPaymentHint(hint);
      if(hint?.card_id && !cardChosen.current)setCardId(hint.card_id);
    }).catch(()=>undefined);
    if (draft.product_id) fetchProduct(draft.product_id).then(product=>{if(active && product)setProducts(current=>current.some(row=>row.id===product.id)?current:[...current,product]);}).catch(()=>undefined);
    return()=>{active=false;};
  }, [draft?.id]);

  // 2026-12-29 ユーザー指示「購入日は支払い日だから」：一覧を読んだあとや、この画面を開いたあとに支払った分も支払い日を入れる。分からなければ空のまま登録を止める。手で入れた日付は変えない。
  useEffect(() => {
    purchasedAtEdited.current = false;
    if (draft?.marketplace !== 'ヤフオク') return;
    let active = true;
    const refresh = () => {
      if (document.visibilityState !== 'visible' || purchasedAtEdited.current) return;
      fetchPurchaseDraftDate(draft.id).then(date => {
        if (active && !purchasedAtEdited.current && date) setPurchasedAt(date);
      }).catch(() => undefined);
    };
    refresh();
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => { active = false; window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh); };
  }, [draft?.id]);

  // 2026-12-12 ユーザー指示：仕入れリストで納品担当者を選び直したら、開いている商品登録の納品担当者も同じ人にする。
  useEffect(() => {
    if (draft?.deliverer_id) setDelivererId(draft.deliverer_id);
  }, [draft?.deliverer_id]);

  // 2026-12-19 ユーザー指示：仕入れリストで選んだ仕入担当者を入れる。未設定なら登録する人のまま。
  useEffect(() => {
    // 2026-12-27 開いたまま担当者を選び直したら、商品もその人の商品リストのものに付け替える。
    if (draft) changePurchaser(draft.purchaser_id || me.id);
  }, [draft?.id, draft?.purchaser_id, me.id]);

  useEffect(() => {
    fetchStaff().then(rows => {
      setStaff(rows);
      const purchasers = purchaserChoices(rows.filter(canAssignPurchase));
      setPurchaserId(current => purchasers.some(s => s.id === current) ? current : purchasers[0]?.id ?? '');
    }).catch((e) => setError(errorMessage(e)));
    fetchCards().then(rows => {
      setCards(rows);
      // 仕入れリストからの登録では最初の値を入れない（控えで分かったものだけ）。手入力の登録は今までどおりアメックス。
      if (!draft) setCardId(current => current || rows.find(card => card.name === 'アメックスカード')?.id || '');
    }).catch(() => undefined);
  }, []);
  // 開いたまま仕入れリストの商品を登録したら（registeredCount）、次の通番号に進める。手で入れた通番号は変えない。
  const suggestedLotSeq = useRef('');
  useEffect(() => {
    let active = true;
    nextLotSeq().then(value => {
      if (!active) return;
      const previous = suggestedLotSeq.current, next = String(value);
      suggestedLotSeq.current = next;
      setLotSeq(current => current === previous ? next : current);
    }).catch(() => undefined);
    return () => { active = false; };
  }, [registeredCount]);
  const sparePurchaserId = workStream === '付属品' ? selectedSpare?.purchaser_id : null;
  const assignedPurchaserId = sparePurchaserId || purchaserId;
  const catalogOwnerId = catalogOwnerIdFor(staff, assignedPurchaserId);
  const catalogOwnerNow = useRef(catalogOwnerId);
  catalogOwnerNow.current = catalogOwnerId;
  useEffect(() => {
    if (productId && !isWorkingAmazonReturn) return;
    const term = isWorkingAmazonReturn ? asin.trim().toUpperCase() : productSearch.trim();
    if (!term) { setProducts([]); return; }
    let active = true;
    const timer = setTimeout(() => { fetchProductCandidates(term, catalogOwnerId).then(rows => { if (active) setProducts(rows); }).catch(() => undefined); }, 220);
    return () => { active = false; clearTimeout(timer); };
  }, [productSearch, productId, isWorkingAmazonReturn, asin, catalogOwnerId]);

  const matchingProducts = productsForOwner(products, catalogOwnerId);
  const product = products.find((p) => p.id === productId);
  useEffect(() => {
    if (!priceEdited.current || workStream === '付属品') return;
    const price = plannedPrice === '' ? 0 : Number(plannedPrice);
    if (!(price > 0)) { setPayoutNote(''); if (plannedPrice === '') setPlannedPayout(''); return; }
    const targetAsin = payoutAsinOf(asin);
    if (!targetAsin) { setPayoutNote('ASINがないため、振込想定金額は自動で計算できません。'); return; }
    const key = `${targetAsin}:${price}`;
    if (payoutForPrice.current === key) return;
    let active = true;
    setPayoutNote('振込想定金額を計算しています…');
    const timer = setTimeout(() => {
      const request = ++payoutRequest.current;
      amazonPayoutFor(targetAsin, price).then(payout => {
        if (!active || request !== payoutRequest.current) return;
        setPlannedPayout(payout);
        payoutForPrice.current = key;
        setPayoutNote('販売想定価格に合わせて計算しました。');
      }).catch(cause => { if (active && request === payoutRequest.current) setPayoutNote(`振込想定金額を計算できませんでした：${errorMessage(cause)}`); });
    }, 700);
    return () => { active = false; clearTimeout(timer); };
  }, [plannedPrice, asin, workStream]);

  const returnProduct = isWorkingAmazonReturn ? matchingProducts.find(p => p.asin.trim() === asin.trim().toUpperCase()) : undefined;

  // 商品マスタを選んだら、想定販売価格と振込額を引き継ぐ
  useEffect(() => {
    if (!product) return;
    // 仕入担当者を変えて同じ商品のもう1人の分に付け替えたとき、手で直した型番・価格は残す。
    if (keepEditedInput.current) { keepEditedInput.current = false; return; }
    setTitle(product.model_no || '');
    setAsin(product.asin || '');
    setPlannedPrice(product.list_price ?? '');
    setPlannedPayout(product.payout_estimate ?? '');
    resetPayoutFollow();
  }, [product]);
  // 商品を選んだ後に仕入担当者を変えたら、同じASINの、その人の商品リストの商品に付け替える（無ければそのまま）。
  function changePurchaser(nextId: string) {
    setPurchaserId(nextId);
    const ownerId = catalogOwnerIdFor(staff, nextId);
    catalogOwnerNow.current = ownerId;
    if (!product?.asin?.trim() || product.owner_staff_id === ownerId) return;
    const edited = priceEdited.current || title !== (product.model_no || '') || plannedPrice !== (product.list_price ?? '') || plannedPayout !== (product.payout_estimate ?? '');
    fetchProductCandidates(product.asin.trim(), ownerId).then(rows => {
      const own = rows.find(row => row.owner_staff_id === ownerId && productAsin(row) === productAsin(product));
      if (!own || catalogOwnerNow.current !== ownerId || productIdNow.current !== product.id) return;
      keepEditedInput.current = edited;
      setProducts(current => current.some(row => row.id === own.id) ? current : [...current, own]);
      setProductId(own.id);
    }).catch(() => undefined);
  }
  function fillAccessoryPurchase(spare: SpareAccessory) {
    setProductId('');
    setProductSearch('');
    setTitle(spare.title);
    setAsin('');
    setPlannedPrice('');
    setPlannedPayout('');
    resetPayoutFollow();
    if (spare.purchased_at) { purchasedAtEdited.current = true; setPurchasedAt(spare.purchased_at); }
    setCost(spare.cost_amount);
    setTrackingNo(spare.tracking_no ?? '');
    setMarketplaceItemId(spare.marketplace_item_id ?? '');
    setUrlOverride(null);
    // 2026-12-03：仕入先に「その他」は使わない。予備品の仕入先が分からないときは今の選択のまま。
    setPurchaseSource(current => accountLabelFor(spare.marketplace, spare.purchase_account_label) ||
      (spare.marketplace && MARKETPLACES.includes(spare.marketplace as Marketplace) && spare.marketplace !== 'その他' ? siteDisplayName(spare.marketplace) : current));
  }

  function selectSpare(id: string) {
    setSpareId(id);
    const spare = availableSpares.find(row => row.id === id);
    // 仕入れリストから開いた付属品は、その仕入れを残したまま予備も別の付属品として登録する。
    if (spare && workStream === '付属品' && !draft) fillAccessoryPurchase(spare);
  }

  function changeWorkStream(next: WorkStream | '') {
    setWorkStream(next);
    if (next === '付属品' && selectedSpare && !draft) fillAccessoryPurchase(selectedSpare);
  }
  useEffect(() => {
    if ((!isAmazonReturn && !isWorkingAmazonReturn) || lotSeq === '') {
      setReturnSku(null);
      setReturnLookup('');
      return;
    }
    let active = true;
    setReturnLookup('読み込み中…');
    void findInventoryForAmazonReturn(lotSeq).then(source => {
      if (!active) return;
      if (!source) {
        setReturnSku(null);
        setReturnLookup(`通番号 ${lotSeq} の本体が見つかりません。通番号を確認してください。`);
        return;
      }
      const serial = lotSeq.trim().toLowerCase();
      const specialSku = source.sku.replace(/^\d+[a-z]*(?=-)/i, `${serial}b`);
      setReturnSku(isWorkingAmazonReturn ? specialSku : source.sku);
      setPurchaserId(current => source.purchaser_id ?? current);
      setDelivererId(current => source.deliverer_id ?? current);
      setWorkStream(source.work_stream ?? '');
      if (isWorkingAmazonReturn) { purchasedAtEdited.current = true; setPurchasedAt(source.purchased_at ?? today()); }
      setTitle(isWorkingAmazonReturn ? source.model_no || '' : source.title);
      setCost(isAmazonReturn ? 0 : source.cost_amount);
      setProductId(isWorkingAmazonReturn ? '' : source.product_id ?? '');
      setProductSearch(isWorkingAmazonReturn ? '' : source.model_no || source.title);
      setAsin(source.asin ?? '');
      setCondition(source.condition ?? '');
      setPlannedPrice(source.planned_price ?? '');
      setPlannedPayout(source.planned_payout ?? '');
      resetPayoutFollow();
      setSalesChannel(accountLabelFor(source.sales_channel, source.sales_account_label) || salesChannelLabel(source.sales_channel ?? 'FBA2'));
      setMarketplaceItemId(source.marketplace_item_id ?? '');
      setTrackingNo('');
      setCardId('');
      setUrlOverride(source.marketplace_url ?? null);
      setReturnLookup(isWorkingAmazonReturn
        ? `元商品 ${source.original_sku} の情報を反映しました。新しいSKU: ${specialSku}（通番号の直後にb）`
        : `元商品 ${source.original_sku} の情報を反映しました。新しい返品SKU: ${source.sku}`);
    }).catch(cause => {
      if (active) setReturnLookup(`元商品の情報を読み込めませんでした: ${errorMessage(cause)}`);
    });
    return () => { active = false; };
  }, [marketplace, lotSeq, isAmazonReturn, isWorkingAmazonReturn]);
  const purchaser = staff.find((s) => s.id === assignedPurchaserId);
  // 利益が出ない仕入れはその場で気づけるようにする
  const overTarget = product?.target_cost != null && cost !== '' && Number(cost) > product.target_cost;

  function changeItemId(value: string) {
    const parsed = parsePurchaseUrl(value);
    if (parsed) setPurchaseSource(current => purchaseSourceFields(current).marketplace === parsed.marketplace ? current : siteDisplayName(parsed.marketplace));
    setMarketplaceItemId(parsed?.itemId ?? value);
    setUrlOverride(null);
  }

  function changePurchaseUrl(value: string) {
    const parsed = parsePurchaseUrl(value);
    if (parsed) {
      setPurchaseSource(current => purchaseSourceFields(current).marketplace === parsed.marketplace ? current : siteDisplayName(parsed.marketplace));
      setMarketplaceItemId(parsed.itemId);
      setUrlOverride(null);
    } else setUrlOverride(value);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      if (draft?.marketplace === 'ヤフオク' && !purchasedAt) throw new Error('購入日（支払った日）を入力してください。');
      if (!purchaser || !canAssignPurchase(purchaser)) throw new Error('仕入担当者を選択してください。');
      const accessorySerial = lotSeq.trim().toLowerCase();
      if (workStream === '付属品' && !/^[1-9][0-9]*[a-z]*$/.test(accessorySerial)) {
        throw new Error('付属品には本体と同じ通番号を入力してください（例：1894aa）。');
      }
      // 2026-12-21 通番号の欄を数字専用（type="number"）から全角も入る文字の欄にしたので、数字以外が混ざったら止める。
      if (workStream !== '付属品' && !isAmazonReturn && !isWorkingAmazonReturn && lotSeq.trim() !== '' && !/^[1-9][0-9]*$/.test(lotSeq.trim())) {
        throw new Error('通番号は数字で入力してください。');
      }
      if (workStream !== '付属品') {
        if (!delivererId) throw new Error('納品担当者を選択してください。');
        if (!marketplace) throw new Error('仕入先を選択してください。');
        if (cost === '') throw new Error('仕入金額を入力してください。');
        if (!title.trim() && !isWorkingAmazonReturn) throw new Error('型番を入力してください。');
        if (!salesChannel) throw new Error('販売先を選択してください。');
      }
      const paymentToLearn = draft && paymentHint?.method === 'card' && !paymentHint.card_id && paymentHint.card_last4 ? paymentHint.card_last4 : null;
      if (paymentToLearn && !cardId) throw new Error(`支払い方法を選んでください（購入したときのカードは下4桁${paymentToLearn}です）。`);
      if ((isAmazonReturn || isWorkingAmazonReturn) && !returnSku) throw new Error('返品商品は、元商品の通番号を入力して情報を読み込んでください。');
      if (isWorkingAmazonReturn && (!asin.trim() || !trackingNo.trim() || !marketplaceItemId.trim())) throw new Error('動作品Amazon返品は、ASIN・FNSKU（追跡番号欄）・ENA（商品ID欄）を入力してください。');
      if (marketplaceUrl.trim()) {
        let url: URL;
        try { url = new URL(marketplaceUrl.trim()); }
        catch { throw new Error('仕入先URLは https:// から始まるURLを入力してください。'); }
        if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw new Error('仕入先URLの形式を確認してください。');
      }
      let assignedReturnSku = returnSku;
      if (isWorkingAmazonReturn && returnSku) {
        if (!assignedDeliverer || !purchaser?.code || !assignedDeliverer.code) throw new Error('動作品Amazon返品は納品担当者を選択してください。');
        const parts = returnSku.split('-');
        if (parts.length !== 4) throw new Error('動作品Amazon返品のSKU形式を確認してください。');
        parts[1] = purchaser.code + assignedDeliverer.code;
        assignedReturnSku = parts.join('-');
      }

      let payoutToSave: number | '' = plannedPayout;
      const priceToSave = plannedPrice === '' ? 0 : Number(plannedPrice);
      const asinForPayout = priceEdited.current && workStream !== '付属品' && priceToSave > 0 ? payoutAsinOf(asin) : null;
      if (asinForPayout && payoutForPrice.current !== `${asinForPayout}:${priceToSave}`) {
        // 自動計算がまだ・失敗のときは、ここで計算する（失敗したら登録しない）。
        payoutToSave = await amazonPayoutFor(asinForPayout, priceToSave);
        setPlannedPayout(payoutToSave);
        payoutForPrice.current = `${asinForPayout}:${priceToSave}`;
      }

      const payload: ItemInsert = {
        ...(!isAmazonReturn && !isWorkingAmazonReturn && workStream === '付属品' && /[a-z]/.test(accessorySerial) ? {
          sku: buildSku({ lotSeq: accessorySerial, purchaserCode: purchaser.code,
            delivererCode: assignedDeliverer?.code ?? '', purchasedAt, costAmount: Number(cost) }),
        } : {}),
        ...((isAmazonReturn || isWorkingAmazonReturn) && assignedReturnSku ? { sku: assignedReturnSku } : {}),
        lot_seq: lotSeq === '' ? undefined : Number(lotSeq.match(/^\d+/)?.[0] ?? ''),
        is_accessory: !isWorkingAmazonReturn && workStream === '付属品',
        purchaser_id: assignedPurchaserId,
        deliverer_id: delivererId || null,
        work_stream: workStream || null,
        purchased_at: purchasedAt,
        title: isWorkingAmazonReturn ? returnProduct?.model_no || '型番未登録' : title.trim(),
        cost_amount: Number(cost),
        marketplace,
        purchase_account_id,
        marketplace_item_id: generatedReference?.itemId ?? (marketplaceItemId.trim() || null),
        marketplace_url: marketplaceUrl.trim() || null,
        tracking_no: trackingNo.trim() || null,
        card_id: cardId || null,
        product_id: isWorkingAmazonReturn ? null : productId || null,
        asin: asin.trim().toUpperCase() || null,
        condition: condition || null,
        planned_price: plannedPrice === '' ? null : Number(plannedPrice),
        planned_payout: payoutToSave === '' ? null : Number(payoutToSave),
        ...salesDestinationFields(salesChannel),
        memo: note || null,
        ...(draft ? { source_purchase_draft_id: draft.id } : {}),
      };

      if (spareId) {
        const latest = await fetchSpareAccessories();
        setSpares(latest);
        if (!latest.some(row => row.id === spareId && !row.used_for_item_id)) {
          setSpareId(''); throw new Error(unavailableSpareMessage);
        }
      }
      const created = await createItem(payload, spareId || undefined);
      // 選んだカードを、その下4桁のカードとして覚える（次からは自動で入る）。失敗しても登録は済んでいる。
      if (paymentToLearn && cardId) void learnPaymentCardNumber(paymentToLearn, cardId).catch(() => undefined);
      if (spareId) {
        setSpares(current => current.filter(row => row.id !== spareId));
        setSpareId('');
      }
      setDone(`登録しました: ${created.sku}${created.accessory_sku ? ` ／ 付属品 ${created.accessory_sku}` : ''}`);
      // 続けて同じ商品の仕入れを登録できるよう、通番号と担当者は残す
      setTitle(''); setAsin(''); setProductSearch(''); setCost(''); setMarketplaceItemId(''); setTrackingNo(''); setUrlOverride(null);
      if (isAmazonReturn || isWorkingAmazonReturn) { setLotSeq(''); setReturnSku(null); setReturnLookup(''); }
      setProductId(''); setNote(''); autoCodNote.current = false; setTemplatesOpen(false); resetPayoutFollow();
      onSaved?.();
    } catch (e2) {
      setError(errorMessage(e2));
    } finally {
      setBusy(false);
    }
  }

  function openSpareRegistration() {
    setError(null);setDone(null);
    if(spareId){setError('既存の予備を選択しています。新しく予備登録するときは「使用しない」を選んでください。');return;}
    if(draft&&(draft.marketplace!==marketplace||draft.marketplace_item_id!==(generatedReference?.itemId??marketplaceItemId.trim()))){
      setError('仕入れリストの商品と仕入先・商品IDが変わっています。元の商品情報を確認してください。');return;
    }
    setRegisteringSpare(true);
  }

  return (
    <>
      <h2>在庫登録</h2>

      {done && <div className="ok">{done}</div>}
      {error && <div className="error">{error}</div>}

      <form className="registration-entry inventory-registration-entry" onSubmit={submit}>
          <div className="grid cols2">
            <div className="grid inventory-registration-fields">
              <label className="field"><span>購入日</span>
                <DateInput className="registration-date" value={purchasedAt} onChange={(e) => { purchasedAtEdited.current = true; setPurchasedAt(e.target.value); }} required />
                {draft?.marketplace === 'ヤフオク' && !purchasedAt && <small className="sub">支払い日がまだ分かりません。支払った日を入れてください。</small>}
              </label>
              <label className="field"><span>仕入金額（円）</span>
                <NumberInput comma min={0} value={cost} onChange={(e) => setCost(e.target.value === '' ? '' : Number(e.target.value))} required />
              </label>
              <label className="field"><span>仕入先</span>
                <ColoredSelect value={purchaseSource} onChange={(e) => { setPurchaseSource(e.target.value); setUrlOverride(null); }}>
                  {marketplaceSelectOptions(PURCHASE_SOURCES, purchaseSource).map((m) => <option key={m} value={m}>{m}</option>)}
                </ColoredSelect>
              </label>
              <label className="field"><span>支払い方法</span>
                <select value={cardId} onChange={(e) => { cardChosen.current = true; setCardId(e.target.value); }}>
                  <option value="">—</option>
                  {cards.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </label>
              <label className="field"><span>{isWorkingAmazonReturn ? 'ENA' : '商品ID'}</span>
                <input type="text" value={marketplaceItemId} onChange={(e) => changeItemId(e.target.value)} />
              </label>
              <label className="field"><span>{isWorkingAmazonReturn ? 'FNSKU' : '追跡番号'}</span>
                <input type="text" value={trackingNo} onChange={(e) => setTrackingNo(e.target.value)} />
              </label>
              <label className="field registration-wide inventory-purchase-url"><span>仕入先URL</span>
                <input type="url" value={marketplaceUrl} onChange={(e) => changePurchaseUrl(e.target.value)} />
              </label>
              {!isWorkingAmazonReturn && <label className="field inventory-product-search"><span>商品リスト検索</span>
                <input type="search" value={productSearch} onChange={e => { setProductSearch(e.target.value); setProductId(''); }} placeholder="ASINまたは型番" />
              </label>}
            </div>
            {!isWorkingAmazonReturn && marketplaceItemId.trim() && !generatedReference && !marketplaceUrl && <p className="sub" role="status">商品IDの形式を確認するか、仕入先URLを直接貼り付けてください。ラクマは商品URL末尾の32文字のIDを使います。</p>}
          <div>
            {!isWorkingAmazonReturn && matchingProducts.length > 0 && <div className="product-search-results" role="listbox" aria-label="一致した商品">
              {matchingProducts.slice(0, 20).map(p => <button type="button" role="option" aria-selected={productId === p.id} key={p.id} onClick={() => { setProductId(p.id); setProductSearch(`${p.model_no ?? ''} / ${p.asin ?? ''}`); }}>
                {p.model_no ?? '型番なし'} / {p.asin ?? 'ASINなし'} / 目標 {p.target_cost ? yen(p.target_cost) : '—'}
              </button>)}
            </div>}
            <div className="grid inventory-registration-fields" style={{ marginTop: 8 }}>
              <label className="field"><span>型番</span>
                <input type="text" value={isWorkingAmazonReturn ? returnProduct?.model_no || '' : title} readOnly={isWorkingAmazonReturn} placeholder={isWorkingAmazonReturn ? 'ASINから型番を参照' : undefined} onChange={(e) => setTitle(e.target.value)} required={!isWorkingAmazonReturn} />
              </label>
              <label className="field"><span>ASIN</span>
                <input type="text" value={asin} onChange={(e) => setAsin(e.target.value)} />
              </label>
              <label className="field"><span>コンディション</span>
                <ColoredSelect value={condition} onChange={(e) => setCondition(e.target.value as ItemCondition)}>
                  <option value="">—</option>
                  {CONDITIONS.map((c) => <option key={c} value={c}>{c}</option>)}
                </ColoredSelect>
              </label>
              <label className="field"><span>販売先</span>
                <ColoredSelect value={salesChannel} onChange={(e) => setSalesChannel(e.target.value)}>
                  {marketplaceSelectOptions(SALES_DESTINATIONS, salesChannel).map((c) => <option key={c} value={c}>{c}</option>)}
                </ColoredSelect>
              </label>
              <label className="field"><span>販売想定価格</span>
                <NumberInput comma min={0} value={plannedPrice} onChange={(e) => { priceEdited.current = true; setPlannedPrice(e.target.value === '' ? '' : Number(e.target.value)); }} />
              </label>
              <label className="field"><span>振込想定金額</span>
                <NumberInput comma min={0} value={plannedPayout} onChange={(e) => { payoutRequest.current++; setPayoutNote(''); const handAsin = payoutAsinOf(asin); payoutForPrice.current = handAsin && plannedPrice !== '' ? `${handAsin}:${Number(plannedPrice)}` : null; setPlannedPayout(e.target.value === '' ? '' : Number(e.target.value)); }} />
                {payoutNote && <small className="muted">{payoutNote}</small>}
              </label>
            </div>
            {overTarget && (
              <div className="error" style={{ marginBottom: 0 }}>
                仕入れ目標（{yen(product?.target_cost)}）を超えています。
              </div>
            )}
          </div>
          <div>
            <div className="grid inventory-registration-fields">
              <label className="field"><span>仕入担当者</span>
                <select value={assignedPurchaserId} onChange={(e) => changePurchaser(e.target.value)} disabled={!!sparePurchaserId} required>
                  {purchaserChoices(staff.filter(canAssignPurchase), assignedPurchaserId).map(s => <option key={s.id} value={s.id}>{staffDisplayName(s)}</option>)}
                </select>
              </label>
              <label className="field"><span>納品担当者</span>
                <select value={delivererId} onChange={(e) => setDelivererId(e.target.value)} required={workStream !== '付属品'}>
                  <option value="">— 未定 —</option>
                  {deliverers.map(s => <option key={s.id} value={s.id}>{staffDisplayName(s)}</option>)}
                </select>
              </label>
              <label className="field"><span>作業ライン</span>
                <select value={workStream} onChange={(e) => changeWorkStream(e.target.value as WorkStream | '')} required={!!draft}>
                  <option value="">—</option>
                  {WORK_STREAMS.map((w) => <option key={w} value={w}>{workStreamLabels[w]}</option>)}
                </select>
              </label>
              <label className="field"><span>{isAmazonReturn || isWorkingAmazonReturn ? '元商品の通番号' : '通番号'}</span>
                {/* 2026-12-21 全角で打っても半角に直す（数字だけの通番号もカンマは付けない） */}
                <input
                  type="text"
                  inputMode={isAmazonReturn || isWorkingAmazonReturn || workStream === '付属品' ? 'text' : 'numeric'}
                  autoCapitalize="none" spellCheck={false} autoComplete="off"
                  placeholder={workStream === '付属品' ? '例：1894aa' : isAmazonReturn || isWorkingAmazonReturn ? '例：1z、1za' : undefined}
                  value={lotSeq}
                  onChange={(e) => setLotSeq((e.nativeEvent as InputEvent | undefined)?.isComposing ? e.target.value : halfWidthSerial(e.target.value))}
                  onCompositionEnd={(e) => setLotSeq(halfWidthSerial(e.currentTarget.value))}
                />
              </label>
              {(isAmazonReturn || isWorkingAmazonReturn) && <p className="sub" role="status" style={{ gridColumn: '1 / -1', margin: 0 }}>{returnLookup || '元商品の通番号を入力すると、商品情報を読み込みます。'}</p>}
              <fieldset className="purchase-spare-picker">
                <legend>使用する予備付属品</legend>
                <div className="purchase-spare-options">
                  <label><input type="radio" name="purchase-spare" value="" checked={!spareId} onChange={() => selectSpare('')} /><span>使用しない</span></label>
                  {availableSpares.map(row => <label key={row.id}>
                    <input type="radio" name="purchase-spare" value={row.id} checked={spareId === row.id} onChange={() => selectSpare(row.id)} />
                    <SpareOptionText text={`${staffDisplayName(row.owner_name) || '担当未設定'}／${row.title}／${row.manufacturer || '未登録'}／${yen(row.cost_amount)}`} />
                  </label>)}
                </div>
              </fieldset>
              {selectedSpare && workStream !== '付属品' && <p className="sub" style={{ gridColumn: '1 / -1', margin: 0 }}>本体の入力情報を保ち、付属品「{selectedSpare.title}」（{yen(selectedSpare.cost_amount)}）を同じ通番号に登録します。</p>}
              {selectedSpare && workStream === '付属品' && draft && <p className="sub" style={{ gridColumn: '1 / -1', margin: 0 }}>仕入れリストの付属品「{title || draft.title}」と、予備の付属品「{selectedSpare.title}」（{yen(selectedSpare.cost_amount)}）の2つを同じ通番号に登録します。</p>}
            </div>
            <div className="field" style={{ marginTop: 10 }}>
              <label htmlFor={handoffId}>納品担当者への申し送り</label>
              <div className="handoff-input" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setTemplatesOpen(false); }} onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setTemplatesOpen(false); } }}>
                <textarea ref={noteInput} id={handoffId} value={note} onChange={e => setNote(e.target.value)} placeholder="手入力、または右の▼から定型文を選択" />
                <button type="button" className="handoff-toggle" aria-label="申し送りの定型文を選択" aria-expanded={templatesOpen} aria-controls={`${handoffId}-templates`} onClick={() => setTemplatesOpen(open => !open)}>▼</button>
                {templatesOpen && <div id={`${handoffId}-templates`} className="handoff-options">
                  {handoffTemplates.map(template => <button type="button" key={template} onClick={() => {
                    setNote(current => current ? `${current.trimEnd()}\n${template}` : template);
                    setTemplatesOpen(false);
                    noteInput.current?.focus();
                  }}>{template}</button>)}
                </div>}
              </div>
            </div>
          </div>
        </div>
        <div className="toolbar registration-actions"><button type="button" className="btn" disabled={busy||registeringSpare} onClick={openSpareRegistration}>予備登録</button><button className="btn primary" disabled={busy||registeringSpare}>{busy ? '登録中…' : '在庫登録'}</button></div>
      </form>
      {registeringSpare&&<PurchaseDraftToSpare
        draft={{id:draft?.id??'',title:title||draft?.title||'',marketplace,marketplace_item_id:generatedReference?.itemId??marketplaceItemId.trim(),purchased_at:purchasedAt,cost_amount:cost===''?null:Number(cost)}}
        staff={staff} initialOwnerId={selectedDelivererId} initialManufacturer={product?.maker??undefined}
        onClose={()=>setRegisteringSpare(false)}
        save={async input=>{
          const metadata={purchaser_id:purchaserId||undefined,model_no:product?.model_no||title.trim()||null,asin:asin.trim().toUpperCase()||null,tracking_no:trackingNo.trim()||null};
          if(draft) return registerPurchaseDraftSpare(draft.id,{...input,...metadata});
          const holder=staff.find(person=>person.id===input.owner_staff_id);
          await createSpareAccessory({...input,...metadata,owner_name:holder?.name??null,source_sku:null,marketplace,purchase_account_id,marketplace_item_id:generatedReference?.itemId??(marketplaceItemId.trim()||null),usage_note:null});
        }}
        onRegistered={()=>{setRegisteringSpare(false);setDone('予備に登録しました。');setTitle('');setAsin('');setProductSearch('');setCost('');setMarketplaceItemId('');setTrackingNo('');setUrlOverride(null);setProductId('');setNote('');onSaved?.();}}
      />}
    </>
  );
}
