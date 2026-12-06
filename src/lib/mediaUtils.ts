const MAX_IMAGE_WIDTH = 880;
const MAX_MEDIA_CHARS = 720000; // Fits safely inside Firestore 1MB document limit
export const MAX_RAW_VIDEO_BYTES = 520 * 1024; // ~520 KB raw -> ~700 KB base64

export function isSafeMediaUrl(url: string): boolean {
  const trimmed = url.trim();
  if (trimmed.length < 5 || trimmed.length > MAX_MEDIA_CHARS) return false;
  return (
    trimmed.startsWith('https://') ||
    trimmed.startsWith('http://') ||
    trimmed.startsWith('/src/assets/') ||
    trimmed.startsWith('data:image/') ||
    trimmed.startsWith('data:video/')
  );
}

/**
 * Converts YouTube, YouTube Shorts, or Vimeo share URLs into safe embed URLs.
 * Returns null for direct video files (.mp4 / .webm / data:video) so native <video> renders them.
 */
export function parseVideoEmbedUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed.startsWith('https://') && !trimmed.startsWith('http://')) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname.replace(/^www\./, '').toLowerCase();

    if (host === 'youtu.be') {
      const id = parsed.pathname.split('/').filter(Boolean)[0];
      if (id && /^[a-zA-Z0-9_-]{6,20}$/.test(id)) {
        return `https://www.youtube.com/embed/${id}`;
      }
    }

    if (host === 'youtube.com' || host === 'm.youtube.com') {
      if (parsed.pathname.startsWith('/shorts/')) {
        const id = parsed.pathname.split('/')[2];
        if (id && /^[a-zA-Z0-9_-]{6,20}$/.test(id)) {
          return `https://www.youtube.com/embed/${id}`;
        }
      }
      if (parsed.pathname.startsWith('/embed/')) {
        const id = parsed.pathname.split('/')[2];
        if (id && /^[a-zA-Z0-9_-]{6,20}$/.test(id)) {
          return `https://www.youtube.com/embed/${id}`;
        }
      }
      const v = parsed.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{6,20}$/.test(v)) {
        return `https://www.youtube.com/embed/${v}`;
      }
    }

    if (host === 'vimeo.com') {
      const id = parsed.pathname.split('/').filter(Boolean)[0];
      if (id && /^\d{4,15}$/.test(id)) {
        return `https://player.vimeo.com/video/${id}`;
      }
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Resizes and compresses an uploaded image file to a JPEG Data URL safely under 720 KB.
 */
export function compressImageFileToDataUrl(
  file: File,
  maxWidth: number = MAX_IMAGE_WIDTH
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('image/')) {
      reject(new Error('Please select a valid image file (JPG, PNG, or WebP).'));
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Unable to read image file.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Unable to decode selected image.'));
      img.onload = () => {
        const scale = img.width > maxWidth ? maxWidth / img.width : 1;
        const targetW = Math.max(1, Math.round(img.width * scale));
        const targetH = Math.max(1, Math.round(img.height * scale));

        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Image compression canvas is unavailable.'));
          return;
        }
        ctx.drawImage(img, 0, 0, targetW, targetH);

        let quality = 0.76;
        let dataUrl = canvas.toDataURL('image/jpeg', quality);
        while (dataUrl.length > MAX_MEDIA_CHARS && quality > 0.35) {
          quality -= 0.1;
          dataUrl = canvas.toDataURL('image/jpeg', quality);
        }

        if (dataUrl.length > MAX_MEDIA_CHARS) {
          reject(new Error('Image is still too large after compression. Please pick a smaller image.'));
          return;
        }
        resolve(dataUrl);
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  });
}

/**
 * Reads a short MP4/WebM video or vlog clip up to ~520 KB as a Data URL.
 */
export function readShortVideoFileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!file.type.startsWith('video/')) {
      reject(new Error('Please select a valid video file (MP4 or WebM).'));
      return;
    }
    if (file.size > MAX_RAW_VIDEO_BYTES) {
      reject(
        new Error(
          `Selected video is ${(file.size / 1024).toFixed(0)} KB. Direct uploads support clips up to 520 KB (~5-10 sec vlog). For longer videos, paste a YouTube, Shorts, or MP4 link instead.`
        )
      );
      return;
    }

    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Unable to read selected video file.'));
    reader.onload = () => {
      const result = String(reader.result || '');
      if (result.length > MAX_MEDIA_CHARS) {
        reject(new Error('Video clip exceeds size limit. Please use a shorter clip or paste a video URL.'));
        return;
      }
      resolve(result);
    };
    reader.readAsDataURL(file);
  });
}
