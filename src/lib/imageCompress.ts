/**
 * Prepares a payment proof file for fast, reliable mobile upload:
 * - Compresses and resizes large raster images (JPG/PNG/WEBP/HEIC-decoded) to a compact JPEG
 *   capped at 1400px so uploads complete in under a second even on slow mobile networks.
 * - Normalizes the upload filename to clean ASCII while preserving PDF files untouched.
 */
export async function prepareProofFileForUpload(file: File): Promise<File> {
  if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
    return new File([file], 'payment-proof.pdf', { type: 'application/pdf' });
  }

  if (!file.type.startsWith('image/')) {
    return file;
  }

  try {
    const objectUrl = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Image decode timeout')), 5000);
        const el = new Image();
        el.onload = () => {
          clearTimeout(timer);
          resolve(el);
        };
        el.onerror = () => {
          clearTimeout(timer);
          reject(new Error('Image decode failed'));
        };
        el.src = objectUrl;
      });

      const maxDim = 1400;
      const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
      const targetWidth = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
      const targetHeight = Math.max(1, Math.round((img.naturalHeight || 1) * scale));

      const canvas = document.createElement('canvas');
      canvas.width = targetWidth;
      canvas.height = targetHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        return new File([file], 'payment-proof.jpg', { type: file.type || 'image/jpeg' });
      }

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, targetWidth, targetHeight);
      ctx.drawImage(img, 0, 0, targetWidth, targetHeight);

      const compressedBlob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, 'image/jpeg', 0.82)
      );

      if (compressedBlob && compressedBlob.size > 0 && compressedBlob.size < file.size) {
        return new File([compressedBlob], 'payment-proof.jpg', {
          type: 'image/jpeg',
        });
      }

      if (compressedBlob && compressedBlob.size > 0 && file.type !== 'image/jpeg' && file.type !== 'image/png' && file.type !== 'image/webp') {
        return new File([compressedBlob], 'payment-proof.jpg', {
          type: 'image/jpeg',
        });
      }

      const fallbackExt =
        file.type === 'image/png'
          ? '.png'
          : file.type === 'image/webp'
            ? '.webp'
            : '.jpg';
      return new File([file], `payment-proof${fallbackExt}`, {
        type: file.type || 'image/jpeg',
      });
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  } catch {
    return file;
  }
}
