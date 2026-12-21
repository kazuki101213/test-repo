import ColoredSelect from './ColoredSelect';
import { useListingKeywords } from '../useListingKeywords';
import { useListingMemoNotes } from '../useListingMemoNotes';
import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { productListingName, type DeliveryTask, type SellerDraft } from '@bussan/shared';
import { fetchPhotoManufactureYear, fetchProductMaker, saveDeliveryDescription } from '../api';
import { accessoryOptions, buildDescription, CONDITIONS_BY_TARGET, conditionForTarget, PRODUCT_TYPES, productLabel, SIZE_TIERS, storedCondition, withReportedDamage, type DescriptionTarget } from '../description';
import NumberInput from './NumberInput';

function initialTarget(task: DeliveryTask): DescriptionTarget {
  if (task.sales_channel === 'メルカリ') return 'mercari';
  if (task.sales_channel === 'ヤフオク') return 'yahoo-auction';
  if (task.marketplace === '動作品Amazon返品' || task.description?.startsWith('商品名（メルカリ）')) return 'mercari';
  if (task.description?.startsWith('商品名（ヤフオク）')) return 'yahoo-auction';
  return 'amazon';
}

function splitMarketplaceListing(value: string): { title: string; body: string } {
  const match = value.match(/^商品名（(?:メルカリ|ヤフオク)）\r?\n([\s\S]*?)\r?\n\r?\n説明文\r?\n([\s\S]*)$/);
  return match ? { title: match[1] ?? '', body: match[2] ?? '' } : { title: '', body: value };
}

function joinMarketplaceListing(target: DescriptionTarget, title: string, body: string): string {
  const marketplace = target === 'mercari' ? 'メルカリ' : 'ヤフオク';
  return `商品名（${marketplace}）\n${title}\n\n説明文\n${body}`;
}

function CopyIconButton({ label, copied, disabled, onClick, className = '' }: {
  label: string; copied: boolean; disabled: boolean; onClick: () => void; className?: string;
}) {
  return <button type="button" className={`copy-icon-button ${className}`} aria-label={`${label}をコピー`} title={copied ? 'コピーしました' : `${label}をコピー`}
    disabled={disabled} onClick={onClick}>
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {copied
        ? <path d="m5 12 4 4L19 6" />
        : <><rect x="8" y="8" width="12" height="13" rx="2" /><path d="M16 8V5a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h2" /></>}
    </svg>
  </button>;
}

const yearLine = /●【\s*\d{4}年製\s*】になります。/;
function withManufactureYear(description: string, year: string) {
  const line = year ? `●【 ${year}年製 】になります。` : '';
  if (yearLine.test(description)) return description.replace(yearLine, line);
  if (!line) return description;
  if (!description.trim()) return line;
  return description.includes('《商品状態》')
    ? description.replace('《商品状態》', `《商品状態》\n${line}`)
    : `${line}\n${description}`;
}

export default function DescriptionEditor({ task, listingSkus, onSaved, embedded }: { task: DeliveryTask; listingSkus: string[]; onSaved: () => Promise<void>; embedded?: {beforeActions?:ReactNode;actions?:ReactNode | ((persistDetails:()=>Promise<void>,readingYear:boolean)=>ReactNode);afterActions?:ReactNode;value:SellerDraft;manufacturer:string;disabled:boolean;onSaving:(busy:boolean)=>void;onChange:(value:Partial<SellerDraft>)=>void;yearPhotoKey?:string;suggestedAccessories?:string[]} }) {
  const [product, setProduct] = useState(embedded?.value.category??task.description_template ?? (task.work_stream === 'テレビ' ? 'テレビ' : task.work_stream === 'ブルーレイ' ? 'ブルーレイレコーダー' : task.work_stream && SIZE_TIERS.includes(task.work_stream) ? '小物' : ''));
  const [target, setTarget] = useState<DescriptionTarget>(() => embedded?(task.sales_channel==='メルカリ'?'mercari':task.sales_channel==='ヤフオク'?'yahoo-auction':'amazon'):initialTarget(task));
  const [condition, setCondition] = useState(() => embedded?.value.condition??conditionForTarget(initialTarget(task), task.condition));
  const [manualAccessories, setAccessories] = useState<string|null>(null);
  const savedAccessories = useRef(task.accessories ?? '');
  const [year, setYear] = useState(task.manufacture_year?.toString() ?? '');
  const [yearStatus, setYearStatus] = useState('');
  const [readingYear, setReadingYear] = useState(false);
  const yearEdited = useRef(false);
  const savedYear = useRef(task.manufacture_year?.toString() ?? '');
  const [manufacturer, setManufacturer] = useState(embedded?.manufacturer??'');
  const savedChannel=task.description?.match(/^商品名（(メルカリ|ヤフオク)）/)?.[1];
  const savedForOtherChannel=!!savedChannel&&['メルカリ','ヤフオク'].includes(task.sales_channel??'')&&savedChannel!==task.sales_channel;
  const [manual, setManual] = useState<string | null>(savedForOtherChannel?null:withReportedDamage(task.description??'',task.sales_channel==='ヤフオク'&&task.has_physical_damage===true)||null);
  const [saved, setSaved] = useState(Boolean(task.description)&&!savedForOtherChannel);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [copiedField, setCopiedField] = useState<'title' | 'body' | null>(null);
  const photoKey=embedded?.yearPhotoKey;
  useEffect(() => {
    if (target !== 'amazon' || !photoKey || savedYear.current || yearEdited.current) return;
    let active = true;
    setReadingYear(true);
    setYearStatus('写真から製造年を確認中…');
    void fetchPhotoManufactureYear(task.id,photoKey).then(result => {
      if (!active || yearEdited.current) return;
      if (result !== null) {
        setYear(String(result));
        setSaved(false);
        setYearStatus('');
      } else setYearStatus('写真で製造年を確認できませんでした。');
    }).catch(() => {
      if (active && !yearEdited.current) setYearStatus('写真で製造年を確認できませんでした。');
    }).finally(() => { if (active) setReadingYear(false); });
    return () => { active = false; };
  }, [task.id, target, photoKey]);

  useEffect(() => {
    if(embedded)return;
    let active = true;
    void fetchProductMaker(task.asin).then(value => { if (active) setManufacturer(value); })
      .catch(() => { if (active) setManufacturer(''); });
    return () => { active = false; };
  }, [task.asin]);

  const serial = task.sku.match(/^(\d+[a-z]*)-/i)?.[1]?.toLowerCase() || String(task.lot_seq);
  const accessoryChoices = accessoryOptions(product);
  const savedChoices = savedAccessories.current.split(/[、,\n]+/).map(value=>value.trim()).filter(Boolean);
  const suggested = embedded?.suggestedAccessories ?? [];
  const accessories = manualAccessories ?? (suggested.length
    ? [...new Set([...savedChoices,...accessoryChoices.filter(choice=>suggested.includes(choice))])].join('、')
    : savedAccessories.current);
  const generated = buildDescription({
    product, condition, accessories, year, target, salesChannel: task.sales_channel,
    hasPhysicalDamage: task.has_physical_damage===true, inspected: task.inspected, sku: task.sku, listingSkus,
    itemNumber: serial, modelNo: productListingName(task), manufacturer,
  });
  const baseDescription = embedded?(target==='amazon'?embedded.value.description:joinMarketplaceListing(target,embedded.value.title,embedded.value.description)):manual ?? generated;
  const includedLine = /(《同梱物》\s*●【)[^】]*(】になります。)/;
  const draftDescription = target==='amazon' && accessories!==savedAccessories.current
    ? includedLine.test(baseDescription)
      ? baseDescription.replace(includedLine,(_match,before,after)=>`${before} ${accessories} ${after}`)
      : baseDescription.trim() ? baseDescription : generated
    : baseDescription;
  const description = target==='amazon' && (yearEdited.current || year!==savedYear.current) && (!year || /^\d{4}$/.test(year))
    ? withManufactureYear(draftDescription || generated,year)
    : draftDescription;
  const generatedListing = splitMarketplaceListing(generated);
  const listing = splitMarketplaceListing(description);
  const listingTitle = embedded?embedded.value.title:listing.title || generatedListing.title;
  const selected = accessories.split(/[、,\n]+/).map(value => value.trim()).filter(Boolean);
  const [regenerate,setRegenerate] = useState(false);
  useEffect(()=>{if(!embedded||!regenerate)return;const next=splitMarketplaceListing(generated);embedded.onChange({title:target==='amazon'?embedded.value.title:next.title,description:target==='amazon'?generated:next.body,condition,...(PRODUCT_TYPES.includes(product as typeof PRODUCT_TYPES[number])?{category:product as SellerDraft['category']}:{})});setRegenerate(false);},[generated,regenerate]);
  const updateSelection = () => { memoNotes.reset(); setManual(null); setSaved(false); setNotice('');if(embedded)setRegenerate(true); };

  function updateListing(title: string, body: string) {
    embedded?.onChange({title,description:body});
    setManual(joinMarketplaceListing(target, title, body)); setSaved(false); setNotice('');
  }

  // 2026-12-18 ユーザー指示：説明文を作るとき、仕入担当者からのコメントも見る（コメントから作った文を説明文に入れる）
  // 2026-12-20 ユーザー指示：動作不良の報告・納品担当者のコメント・報告の写真も読む（中身はサーバーで読む。ここは変わったかどうかの目印だけ）
  const noteSource = [task.memo?.trim(),task.malfunction_comment?.trim(),task.malfunction_reported_at,task.last_comment_at].some(Boolean) ? JSON.stringify([task.memo?.trim()??'',task.malfunction_comment?.trim()??'',task.malfunction_reported_at??'',task.last_comment_at??'']) : '';
  const memoNotes = useListingMemoNotes({itemId:task.id,target,category:product,source:noteSource,body:target==='amazon'?description:listing.body,disabled:busy||!!embedded?.disabled,
    apply:next=>{ if(target==='amazon'){ embedded?.onChange({description:next}); setManual(next); setSaved(false); setNotice(''); } else updateListing(listingTitle,next); }});
  const ai = useListingKeywords({itemId:task.id,target,title:listingTitle,body:listing.body,category:product,manufacturer,sku:task.sku,disabled:busy||!!embedded?.disabled,apply:body=>updateListing(listingTitle,body)});

  async function copyField(field: 'title' | 'body', value: string) {
    if (!value.trim()) return;
    let copied = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(value);
        copied = true;
      }
    } catch { /* Use the fallback for browsers without clipboard permission. */ }
    if (!copied) {
      const textarea = document.createElement('textarea');
      textarea.value = value;
      textarea.setAttribute('readonly', '');
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      copied = document.execCommand('copy');
      textarea.remove();
    }
    if (copied) {
      setCopiedField(field);
      window.setTimeout(() => setCopiedField(current => current === field ? null : current), 1600);
    } else setError('コピーできませんでした。ブラウザーの権限を確認してください。');
  }

  function toggleAccessory(value: string) {
    const next = selected.includes(value) ? selected.filter(entry => entry !== value) : [...selected, value];
    setAccessories(next.join('、'));
    setSaved(false); setNotice('');
  }

  async function save(e: FormEvent) {
    e.preventDefault(); setError(''); setNotice('');
    if (!description.trim()) { setError('商品・コンディション・付属品を入力してください。'); return; }
    setBusy(true); embedded?.onSaving(true);
    try {
      await persistDescription();
      await onSaved(); setSaved(true); setNotice('保存しました。');
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); embedded?.onSaving(false); }
  }

  async function persistDescription() {
    if (!description.trim()) throw new Error('商品・コンディション・付属品を入力してください。');
    const yearNumber=year?Number(year):null;
    if(yearNumber!==null&&(!Number.isInteger(yearNumber)||yearNumber<1900||yearNumber>2100))throw new Error('製造年を確認してください。');
    await saveDeliveryDescription(task.id, {
      condition: storedCondition(target, condition), accessories, description,
      template: product || null, year: yearNumber,
    });
    savedYear.current=year;
    savedAccessories.current=accessories;
    if (target==='amazon' && embedded && description!==embedded.value.description) embedded.onChange({description});
  }

  async function persistDetails() {
    if (year!==savedYear.current||accessories!==savedAccessories.current) await persistDescription();
  }

  const listingLayout = !!embedded && target !== 'amazon';
  const options = (<div className="description-options">
        {!embedded&&<label>販売先<ColoredSelect value={target} onChange={e => {
          const nextTarget = e.target.value as DescriptionTarget;
          setTarget(nextTarget);
          if (!CONDITIONS_BY_TARGET[nextTarget].includes(condition)) setCondition(conditionForTarget(nextTarget, storedCondition(target, condition)) || CONDITIONS_BY_TARGET[nextTarget][0] || '');
          updateSelection();
        }}><option value="amazon">Amazon</option><option value="mercari">メルカリ</option><option value="yahoo-auction">ヤフオク</option></ColoredSelect></label>}
        <label>商品<select value={product} onChange={e => { setProduct(e.target.value); updateSelection(); }}><option value="">選択してください</option>{PRODUCT_TYPES.map(value => <option key={value} value={value}>{productLabel(value, task.work_stream)}</option>)}</select></label>
        <label>コンディション<ColoredSelect value={condition} onChange={e => { setCondition(e.target.value); updateSelection(); }}><option value="">選択してください</option>{CONDITIONS_BY_TARGET[target].map(value => <option key={value}>{value}</option>)}</ColoredSelect></label>
        {target !== 'amazon' && <label>メーカー<input value={manufacturer} onChange={e => { setManufacturer(e.target.value); updateSelection(); }} placeholder="商品リストから取得・必要に応じて修正" /></label>}
        {target === 'amazon' && <label>製造年（任意）<NumberInput min={1900} max={2100} step={1} value={year} onChange={e => {
          yearEdited.current=true; setReadingYear(false); setYearStatus(''); setYear(e.target.value); setSaved(false); setNotice('');
        }} placeholder="例：2020" />{yearStatus&&<small role="status">{yearStatus}</small>}</label>}
      </div>);

  return <form className="card description-editor" onSubmit={e => void save(e)}>
    {!embedded&&<h2>商品説明文</h2>}
    <fieldset disabled={busy||embedded?.disabled}>
      {!listingLayout && options}
      {(target === 'amazon' || embedded?.suggestedAccessories !== undefined || manualAccessories!==null) && <>
        <fieldset className="accessory-options" style={{ '--accessory-rows': Math.ceil(accessoryChoices.length / 2) } as CSSProperties}>
          <legend>付属品</legend>
          {accessoryChoices.map(value => <label key={value}><input type="checkbox" checked={selected.includes(value)} onChange={() => toggleAccessory(value)} />{value}</label>)}
        </fieldset>
        <label>付属品<textarea maxLength={2000} value={accessories} onChange={e => { setAccessories(e.target.value); setSaved(false); setNotice(''); }} placeholder="手入力" /></label>
      </>}
      {target !== 'amazon' && description ? <div className="marketplace-listing-fields">
        <label><span className="marketplace-listing-heading">商品名<CopyIconButton label="商品名" copied={copiedField === 'title'} disabled={!listingTitle.trim()} onClick={() => void copyField('title', listingTitle)} /></span>
          <input className="marketplace-title-text" type="text" maxLength={embedded?128:500} value={listingTitle} onChange={e => updateListing(e.target.value, listing.body)} /></label>
        <label><span className="marketplace-listing-heading">説明文<CopyIconButton label="説明文" copied={copiedField === 'body'} disabled={!listing.body.trim()} onClick={() => void copyField('body', listing.body)} /></span>
          <textarea className="description-text marketplace-body-text" maxLength={embedded?5000:10000} value={listing.body} onChange={e => updateListing(listingTitle, e.target.value)} /></label>
      </div> : description ? <label>商品名・説明文（自動生成）<textarea className="description-text" maxLength={10000} value={description} onChange={e => { embedded?.onChange({description:e.target.value});setManual(e.target.value); setSaved(false); setNotice(''); }} /></label>
        : <p className="muted">販売先・商品・コンディションを選ぶと、商品名と説明文を生成します。</p>}
      {embedded?.beforeActions}
      <div className={`description-actions${embedded?.actions?' description-listing-actions':''}`}>
      {manual !== null && description && <button type="button" className="btn" disabled={!generated} onClick={updateSelection}>選択内容から再生成</button>}
      {target !== 'amazon' && <button className="btn primary" type="button" disabled={ai.busy||!listingTitle.trim()||!product} onClick={()=>void ai.generate(true)}>{ai.busy?'生成中…':'関連キーワードを生成'}</button>}
      {!!noteSource && <button className="btn" type="button" disabled={memoNotes.busy||!memoNotes.lines.length||!(target==='amazon'?description:listing.body).trim()} title="仕入担当者・納品担当者のコメントと、動作不良の報告（写真も）の内容を説明文に入れ直します" onClick={memoNotes.applyNow}>{memoNotes.busy?'コメント確認中…':'コメントを反映'}</button>}
      <button className="btn primary" type="submit" disabled={readingYear}>{busy ? '保存中…' : saved ? '上書き保存' : '説明文を保存'}</button>
      {typeof embedded?.actions==='function'?embedded.actions(persistDetails,readingYear):embedded?.actions}
      </div>
      {embedded?.afterActions}
      {target !== 'amazon' && ai.message && <p className="description-ai-message muted" role="status">{ai.message}</p>}
      {memoNotes.message && <p className="description-ai-message muted" role="status">{memoNotes.message}</p>}
      {listingLayout && options}
    </fieldset>
    {notice && <p role="status">{notice}</p>}{error && <div className="error" role="alert">{error}</div>}
  </form>;
}
