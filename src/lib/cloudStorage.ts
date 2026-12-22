import { getDownloadURL, ref, uploadBytes } from 'firebase/storage';
import { auth, storage } from './firebase';

function safeStorageToken(raw: string): string {
  const clean = (raw || '')
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 96);
  return clean || `item_${Date.now()}`;
}

/**
 * Compresses an uploaded image receipt client-side into a lightweight JPEG (<= 1280px wide)
 * before sending it to Firebase Storage (`receipts/{orderId}.jpg`) / server.
 */
export async function compressReceiptImageToJpg(
  fileOrBlob: File | Blob,
  fallbackName = 'receipt.jpg'
): Promise<File> {
  const file =
    fileOrBlob instanceof File
      ? fileOrBlob
      : new File([fileOrBlob], fallbackName, {
          type: fileOrBlob.type || 'image/jpeg',
          lastModified: Date.now(),
        });

  if (!file.type.startsWith('image/')) {
    return file;
  }

  try {
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('READ_FAILED'));
      reader.readAsDataURL(file);
    });

    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('IMAGE_DECODE_FAILED'));
      el.src = dataUrl;
    });

    const maxWidth = 1280;
    const scale = img.naturalWidth > maxWidth ? maxWidth / img.naturalWidth : 1;
    const width = Math.max(1, Math.round(img.naturalWidth * scale));
    const height = Math.max(1, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);

    const compressedBlob = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((blob) => resolve(blob), 'image/jpeg', 0.8);
    });
    if (!compressedBlob || compressedBlob.size === 0) {
      return file;
    }

    if (compressedBlob.size >= file.size && file.type === 'image/jpeg') {
      return file;
    }

    const baseName = file.name.replace(/\.[^.]+$/, '') || 'receipt';
    return new File([compressedBlob], `${baseName}.jpg`, {
      type: 'image/jpeg',
      lastModified: Date.now(),
    });
  } catch {
    return file;
  }
}

/**
 * Uploads compressed receipt to Firebase Storage at `receipts/{orderId}.jpg`
 * when an authenticated Firebase user is active. Falls back gracefully to null
 * if Firebase Storage is unavailable or unauthenticated so server URLs still work.
 */
export async function uploadReceiptToCloudStorage(
  orderId: string,
  file: File
): Promise<{ receiptUrl: string; storagePath: string } | null> {
  return uploadReceiptBlobToCloudStorage(orderId, file, file.name);
}

/**
 * Uploads an image receipt Blob or File (e.g. fetched from server `/proof`)
 * to Firebase Storage at `receipts/{orderId}.jpg`.
 */
export async function uploadReceiptBlobToCloudStorage(
  orderId: string,
  fileOrBlob: File | Blob,
  fallbackName = 'receipt.jpg'
): Promise<{ receiptUrl: string; storagePath: string } | null> {
  if (!auth.currentUser) {
    return null;
  }
  const safeId = safeStorageToken(orderId);
  const storagePath = `receipts/${safeId}.jpg`;
  try {
    const compressed = await compressReceiptImageToJpg(fileOrBlob, fallbackName);
    const storageRef = ref(storage, storagePath);
    await uploadBytes(storageRef, compressed, {
      contentType: compressed.type || 'image/jpeg',
      cacheControl: 'public, max-age=31536000',
    });
    const receiptUrl = await getDownloadURL(storageRef);
    return { receiptUrl, storagePath };
  } catch (err) {
    console.warn(
      `[CloudStorage] Receipt upload skipped for ${storagePath}; using permanent server receipt endpoint.`,
      err instanceof Error ? err.message : ''
    );
    return null;
  }
}

/**
 * Uploads a generated PDF document directly to Firebase Storage (`pdfs/{orderId}.pdf`)
 * and returns its permanent download URL (`pdfUrl`) for cross-device Firestore storage.
 */
export async function uploadPdfToCloudStorage(
  orderId: string,
  pdfData: Blob | Uint8Array | ArrayBuffer
): Promise<{ pdfUrl: string; storagePath: string } | null> {
  if (!auth.currentUser) {
    return null;
  }
  const byteSize =
    pdfData instanceof Blob
      ? pdfData.size
      : pdfData instanceof Uint8Array
        ? pdfData.byteLength
        : pdfData.byteLength;
  if (!byteSize || byteSize <= 0) {
    return null;
  }
  const safeId = safeStorageToken(orderId);
  const storagePath = `pdfs/${safeId}.pdf`;
  try {
    const storageRef = ref(storage, storagePath);
    await uploadBytes(storageRef, pdfData, {
      contentType: 'application/pdf',
      cacheControl: 'public, max-age=31536000',
    });
    const pdfUrl = await getDownloadURL(storageRef);
    return { pdfUrl, storagePath };
  } catch (err) {
    console.warn(
      `[CloudStorage] PDF upload skipped for ${storagePath}; permanent server PDF ticket remains active.`,
      err instanceof Error ? err.message : ''
    );
    return null;
  }
}

/**
 * Uploads a generated PowerPoint deck directly to Firebase Storage (`pptx/{orderId}.pptx`)
 * and returns its permanent download URL (`pptxUrl`) for cross-device Firestore storage.
 */
export async function uploadPptxToCloudStorage(
  orderId: string,
  pptxData: Blob | Uint8Array | ArrayBuffer
): Promise<{ pptxUrl: string; storagePath: string } | null> {
  if (!auth.currentUser) {
    return null;
  }
  const byteSize =
    pptxData instanceof Blob
      ? pptxData.size
      : pptxData instanceof Uint8Array
        ? pptxData.byteLength
        : pptxData.byteLength;
  if (!byteSize || byteSize <= 0) {
    return null;
  }
  const safeId = safeStorageToken(orderId);
  const storagePath = `pptx/${safeId}.pptx`;
  try {
    const storageRef = ref(storage, storagePath);
    await uploadBytes(storageRef, pptxData, {
      contentType:
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      cacheControl: 'public, max-age=31536000',
    });
    const pptxUrl = await getDownloadURL(storageRef);
    return { pptxUrl, storagePath };
  } catch (err) {
    console.warn(
      `[CloudStorage] PPTX upload skipped for ${storagePath}; permanent server PPTX ticket remains active.`,
      err instanceof Error ? err.message : ''
    );
    return null;
  }
}
