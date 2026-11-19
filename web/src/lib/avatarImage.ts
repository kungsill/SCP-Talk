// Turns any photo into a small square JPEG for a profile picture.

export const AVATAR_PX = 640;

/** Centre square of the photo, scaled to AVATAR_PX, as JPEG (usually 60–200 KB). */
export async function squareAvatar(file: Blob): Promise<Blob> {
  if (!file.type.startsWith('image/')) throw new Error('กรุณาเลือกไฟล์รูปภาพ');
  // createImageBitmap applies the photo's rotation (EXIF) like the gallery does.
  const bmp = await createImageBitmap(file).catch(() => {
    throw new Error('เปิดรูปนี้ไม่ได้ ลองรูป JPG หรือ PNG');
  });
  const side = Math.min(bmp.width, bmp.height);
  const sx = (bmp.width - side) / 2;
  const sy = (bmp.height - side) / 2;
  const out = Math.min(AVATAR_PX, side);
  const canvas = document.createElement('canvas');
  canvas.width = out;
  canvas.height = out;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('เบราว์เซอร์นี้ย่อรูปไม่ได้');
  ctx.fillStyle = '#fff'; // transparent PNGs become white, not black
  ctx.fillRect(0, 0, out, out);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bmp, sx, sy, side, side, 0, 0, out, out);
  bmp.close();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('ย่อรูปไม่สำเร็จ'))), 'image/jpeg', 0.9));
}
