// 2026-12-30：Windowsのパソコン（Edge・Chrome）でも「共有」が使えるため、写真の保存で共有画面が開き、
// そこに「画像を保存」が無くて保存できなかった。Androidの共有画面にも端末へ保存する項目は無い。
// 共有画面から写真アプリに保存できるのはiPhone・iPadだけなので、それ以外はダウンロードにする。
type Device = Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'>;
export function savesPhotosFromShareMenu(device: Device): boolean {
  // iPadのSafariは自分をMacと名乗るので、タッチの数で見分ける。
  return /iPhone|iPad|iPod/.test(device.userAgent) || (device.platform === 'MacIntel' && device.maxTouchPoints > 1);
}

const wait = (ms: number) => new Promise<void>(resolve => { setTimeout(resolve, ms); });

/** share＝共有画面を開いた、download＝ダウンロードを始めた、press-again＝写真の準備に時間がかかり、もう一度押す必要がある。 */
export async function savePhotosToDevice(files: File[], title: string): Promise<'share' | 'download' | 'press-again'> {
  if (savesPhotosFromShareMenu(navigator) && navigator.share && navigator.canShare?.({ files })) {
    try { await navigator.share({ files, title }); }
    catch (cause) {
      // 押してから時間がたつと、iPhoneは共有画面を開かせてくれない。用意した写真を残して、もう一度押してもらう。
      if (cause instanceof DOMException && cause.name === 'NotAllowedError') return 'press-again';
      throw cause;
    }
    return 'share';
  }
  for (const file of files) {
    const url = URL.createObjectURL(file), link = document.createElement('a');
    link.href = url; link.download = file.name;
    document.body.appendChild(link); link.click(); link.remove();
    // 「複数のファイルのダウンロード」の許可を押すまで待たされるので、すぐには消さない。
    setTimeout(() => URL.revokeObjectURL(url), 600_000);
    await wait(250);
  }
  return 'download';
}
