import { PDFDocument } from 'pdf-lib';

// 2026-12-17 ユーザー指示：FBAの配送ラベル（ヤマト連携）の右下の空白に、納品アプリの箱の番号「箱1」「箱2」を小さめに入れる。
// 位置はラベル1枚（A4の上側）の、ヤマト運輸の段より下・右端寄りの何も書かれていない所。バーコードや宛先には重ねない。
// 位置と大きさはページの幅に対する割合で決める（A4の幅595ptで、文字の大きさ約29pt）。
const RIGHT = 0.955;
const TOP = 0.6;
const HEIGHT = 0.06;

async function textImage(text: string): Promise<Uint8Array> {
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) throw new Error('箱の番号を描けませんでした。');
  const font = 'bold 120px "Yu Gothic", "YuGothic", "Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", sans-serif';
  context.font = font;
  const metrics = context.measureText(text);
  canvas.width = Math.ceil(metrics.width) + 8;
  canvas.height = 150;
  const draw = canvas.getContext('2d')!;
  draw.font = font;
  draw.fillStyle = '#000';
  draw.textBaseline = 'middle';
  draw.fillText(text, 4, 75);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
  if (!blob) throw new Error('箱の番号を描けませんでした。');
  return new Uint8Array(await blob.arrayBuffer());
}

/** 箱ごとのラベルPDFに「箱N」を書き足し、箱の順に1つのPDFにまとめる。 */
export async function stampFbaBoxLabels(parts: { bytes: ArrayBuffer; text: string }[]): Promise<Uint8Array> {
  const output = await PDFDocument.create();
  for (const part of parts) {
    const source = await PDFDocument.load(part.bytes);
    const image = await output.embedPng(await textImage(part.text));
    const pages = await output.copyPages(source, source.getPageIndices());
    pages.forEach((page, index) => {
      const { width, height } = page.getSize();
      // 箱1つ分のラベルは1ページ目の上側にある。2ページ目以降と横向きのページには書かない（ラベルに重ねないため）。
      if (index === 0 && height > width) {
        const h = width * HEIGHT;
        const w = h * (image.width / image.height);
        page.drawImage(image, { x: width * RIGHT - w, y: height - width * TOP - h, width: w, height: h });
      }
      output.addPage(page);
    });
  }
  return output.save();
}
