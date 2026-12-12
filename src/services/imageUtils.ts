export interface CapturedImages {
  analysisBase64: string;
  thumbnailDataUrl: string;
}

const MAX_CLOUD_THUMBNAIL_CHARS = 65_000;

function drawResizedCrop(
  source: CanvasImageSource,
  srcX: number,
  srcY: number,
  srcW: number,
  srcH: number,
  maxWidth: number,
  quality: number
): string {
  const scale = srcW > maxWidth ? maxWidth / srcW : 1;
  const targetW = Math.max(1, Math.round(srcW * scale));
  const targetH = Math.max(1, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetW;
  canvas.height = targetH;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D canvas context.');
  }
  ctx.drawImage(source, srcX, srcY, srcW, srcH, 0, 0, targetW, targetH);
  return canvas.toDataURL('image/jpeg', quality);
}

function buildCompactThumbnail(
  source: CanvasImageSource,
  srcX: number,
  srcY: number,
  srcW: number,
  srcH: number
): string {
  // Target compact JPEG thumbnails (<= 65 KB) so they store smoothly in both IndexedDB and Firestore
  const attempts: Array<{ width: number; quality: number }> = [
    { width: 280, quality: 0.62 },
    { width: 240, quality: 0.54 },
    { width: 200, quality: 0.45 },
  ];

  let out = '';
  for (const step of attempts) {
    out = drawResizedCrop(
      source,
      srcX,
      srcY,
      srcW,
      srcH,
      step.width,
      step.quality
    );
    if (out.length <= MAX_CLOUD_THUMBNAIL_CHARS) {
      return out;
    }
  }
  return out;
}

export function captureVideoFrame(
  video: HTMLVideoElement,
  digitalZoom = 1
): CapturedImages {
  if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
    throw new Error('Camera video frame is still warming up. Wait a moment and tap Capture again.');
  }
  const width = video.videoWidth;
  const height = video.videoHeight;
  const zoom = Math.max(1, digitalZoom);

  const cropW = width / zoom;
  const cropH = height / zoom;
  const cropX = (width - cropW) / 2;
  const cropY = (height - cropH) / 2;

  const analysisBase64 = drawResizedCrop(
    video,
    cropX,
    cropY,
    cropW,
    cropH,
    1024,
    0.8
  );
  const thumbnailDataUrl = buildCompactThumbnail(
    video,
    cropX,
    cropY,
    cropW,
    cropH
  );

  return { analysisBase64, thumbnailDataUrl };
}

export function processUploadedImageFile(file: File): Promise<CapturedImages> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Failed to read selected image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () =>
        reject(new Error('Selected file could not be decoded as an image.'));
      img.onload = () => {
        try {
          const analysisBase64 = drawResizedCrop(
            img,
            0,
            0,
            img.naturalWidth,
            img.naturalHeight,
            1024,
            0.8
          );
          const thumbnailDataUrl = buildCompactThumbnail(
            img,
            0,
            0,
            img.naturalWidth,
            img.naturalHeight
          );
          resolve({ analysisBase64, thumbnailDataUrl });
        } catch (err) {
          reject(err);
        }
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}
