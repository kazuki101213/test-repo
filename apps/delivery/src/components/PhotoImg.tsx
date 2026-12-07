import {useState} from 'react';
import {addMissingPhotoThumb} from '@bussan/shared';
import type {ItemPhoto} from '../api';

/**
 * A photo in a list. Shows the small version when there is one; if the small version is
 * missing or fails to load, shows the full photo and (for older photos) makes the small
 * version from it so later views are light. If even reading the full photo for that fails,
 * it is shown plainly, as before.
 */
export function PhotoImg({photo,alt}:{photo:ItemPhoto;alt:string}){
 const [step,setStep]=useState<'thumb'|'full'|'plain'>(photo.thumbUrl?'thumb':'full');
 const src=step==='thumb'?photo.thumbUrl!:photo.url;
 const makeThumb=step==='full'&&!!photo.thumbPath;
 return <img key={`${step}:${src}`} src={src} alt={alt} loading="lazy"
  crossOrigin={makeThumb?'anonymous':undefined}
  onError={step==='plain'?undefined:()=>setStep(step==='thumb'?'full':'plain')}
  onLoad={makeThumb?event=>{void addMissingPhotoThumb(photo,event.currentTarget);}:undefined}/>;
}
