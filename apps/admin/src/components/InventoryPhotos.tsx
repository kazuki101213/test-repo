import { useEffect, useState } from 'react';
import { addMissingPhotoThumb } from '@bussan/shared';
import { readReviewPhotos, type ReviewPhoto } from '../reviewPhotos';

export default function InventoryPhotos({ itemId, sku, id }: { itemId: string; sku: string; id: string }) {
  const [photos, setPhotos] = useState<ReviewPhoto[] | null>(null);
  const [archived, setArchived] = useState<{ count: number; driveFolderUrl: string | null }>({ count: 0, driveFolderUrl: null });
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let active = true;
    readReviewPhotos(itemId).then(result => {
      if (active) { setPhotos(result.items); setArchived({ count: result.archivedCount, driveFolderUrl: result.driveFolderUrl }); }
    }).catch(() => {
      if (active) setError('商品写真を取得できませんでした。');
    });
    return () => { active = false; };
  }, [itemId, revision]);

  function reload() {
    setPhotos(null);
    setError('');
    setRevision(value => value + 1);
  }

  return <section id={id} aria-label={`${sku}の商品写真`}>
    {error && <div className="error" role="alert">{error} <button type="button" className="btn" onClick={reload}>再読み込み</button></div>}
    {!error && photos === null && <p role="status">写真を読み込み中…</p>}
    {archived.count > 0 && <p className="muted">売れてから30日を過ぎた写真{archived.count}枚はGoogleドライブに移しました。{archived.driveFolderUrl && <> <a href={archived.driveFolderUrl} target="_blank" rel="noopener noreferrer">Googleドライブで見る</a></>}</p>}
    {photos?.length === 0 && archived.count === 0 && <p className="muted">登録された商品写真はありません。</p>}
    {!!photos?.length && <div className="photo-review-gallery inventory-photo-gallery">
      {photos.map((photo, index) => <a href={photo.url} target="_blank" rel="noopener noreferrer" key={photo.id}>
        <ListPhoto photo={photo} alt={`商品写真 ${index + 1}`} onFail={() => setError('商品写真の一部を表示できませんでした。')} />
      </a>)}
    </div>}
  </section>;
}

// Small version first; the full photo if it is missing or fails. Older photos get their
// small version made from the shown full photo, so the next view is light.
function ListPhoto({ photo, alt, onFail }: { photo: ReviewPhoto; alt: string; onFail: () => void }) {
  const [step, setStep] = useState<'thumb' | 'full' | 'plain'>(photo.thumbUrl ? 'thumb' : 'full');
  const src = step === 'thumb' ? photo.thumbUrl! : photo.url;
  const makeThumb = step === 'full' && !!photo.thumbPath;
  return <img key={`${step}:${src}`} src={src} alt={alt} loading="lazy"
    crossOrigin={makeThumb ? 'anonymous' : undefined}
    onError={() => { if (step === 'thumb') setStep('full'); else if (step === 'full' && makeThumb) setStep('plain'); else onFail(); }}
    onLoad={makeThumb ? event => { void addMissingPhotoThumb(photo, event.currentTarget); } : undefined} />;
}
