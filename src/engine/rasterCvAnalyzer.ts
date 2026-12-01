/**
 * Pure algorithmic Computer Vision pre-processor operating on Canvas ImageData.
 * Zero LLM calls: Otsu thresholding, morphological horizontal/vertical line
 * extraction, connected-component box detection, and sharpness diagnostics.
 */

export interface CvDetectedBox {
  x: number; // normalized 0..1 of image width
  y: number; // normalized 0..1 of image height
  w: number;
  h: number;
}

export interface CvScanAnalysis {
  boxes: CvDetectedBox[];
  contrastScore: number; // 0..1
  sharpnessScore: number; // 0..1
}

function loadImage(dataUrl: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
    img.src = dataUrl;
  });
}

function otsuThreshold(hist: Uint32Array, total: number): number {
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0;
  let wB = 0;
  let maxVar = -1;
  let threshold = 128;

  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > maxVar) {
      maxVar = between;
      threshold = t;
    }
  }
  return threshold;
}

export async function analyzeRasterImageCv(
  imageDataUrl: string
): Promise<CvScanAnalysis> {
  const img = await loadImage(imageDataUrl);
  // Downscale to analysis grid (~900px max side) for fast deterministic CV
  const maxDim = 900;
  const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
  const w = Math.max(32, Math.round(img.width * scale));
  const h = Math.max(32, Math.round(img.height * scale));

  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d")!;
  ctx.drawImage(img, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);

  const gray = new Uint8Array(w * h);
  const hist = new Uint32Array(256);
  let minL = 255;
  let maxL = 0;

  for (let i = 0, p = 0; i < data.length; i += 4, p++) {
    const lum = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
    gray[p] = lum;
    hist[lum]++;
    if (lum < minL) minL = lum;
    if (lum > maxL) maxL = lum;
  }

  const contrastScore = Number(((maxL - minL) / 255).toFixed(2));
  const thresh = Math.min(210, Math.max(70, otsuThreshold(hist, w * h)));

  // Sharpness estimation via simple Laplacian gradient energy
  let gradSum = 0;
  let gradCount = 0;
  for (let y = 1; y < h - 1; y += 2) {
    for (let x = 1; x < w - 1; x += 2) {
      const idx = y * w + x;
      const lap = Math.abs(
        4 * gray[idx] - gray[idx - 1] - gray[idx + 1] - gray[idx - w] - gray[idx + w]
      );
      gradSum += lap;
      gradCount++;
    }
  }
  const sharpnessScore = Number(
    Math.min(1, gradSum / Math.max(1, gradCount * 24)).toFixed(2)
  );

  // Binary foreground mask (1 = dark ink, 0 = background)
  const bin = new Uint8Array(w * h);
  for (let i = 0; i < gray.length; i++) {
    bin[i] = gray[i] < thresh ? 1 : 0;
  }

  // Extract long horizontal and vertical line segments via run-length filtering
  const minLineW = Math.max(24, Math.round(w * 0.06));
  const minLineH = Math.max(18, Math.round(h * 0.03));

  const hMask = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    let run = 0;
    for (let x = 0; x <= w; x++) {
      const val = x < w ? bin[y * w + x] : 0;
      if (val === 1) {
        run++;
      } else {
        if (run >= minLineW) {
          for (let kx = x - run; kx < x; kx++) hMask[y * w + kx] = 1;
        }
        run = 0;
      }
    }
  }

  const vMask = new Uint8Array(w * h);
  for (let x = 0; x < w; x++) {
    let run = 0;
    for (let y = 0; y <= h; y++) {
      const val = y < h ? bin[y * w + x] : 0;
      if (val === 1) {
        run++;
      } else {
        if (run >= minLineH) {
          for (let ky = y - run; ky < y; ky++) vMask[ky * w + x] = 1;
        }
        run = 0;
      }
    }
  }

  // Combine line masks + slight 1px dilation to bridge corner gaps
  const lineGrid = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const idx = y * w + x;
      if (hMask[idx] || vMask[idx]) {
        lineGrid[idx] = 1;
        lineGrid[idx - 1] = 1;
        lineGrid[idx + 1] = 1;
        lineGrid[idx - w] = 1;
        lineGrid[idx + w] = 1;
      }
    }
  }

  // Connected-component bounding boxes on structural line grid
  const visited = new Uint8Array(w * h);
  const boxes: CvDetectedBox[] = [];
  const queue = new Int32Array(w * h);

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const start = y * w + x;
      if (!lineGrid[start] || visited[start]) continue;

      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      visited[start] = 1;

      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let count = 0;

      while (head < tail) {
        const curr = queue[head++];
        const cx = curr % w;
        const cy = (curr - cx) / w;
        count++;
        if (cx < minX) minX = cx;
        if (cx > maxX) maxX = cx;
        if (cy < minY) minY = cy;
        if (cy > maxY) maxY = cy;

        const neighbors = [curr - 1, curr + 1, curr - w, curr + w];
        for (const n of neighbors) {
          if (n >= 0 && n < w * h && lineGrid[n] && !visited[n]) {
            visited[n] = 1;
            queue[tail++] = n;
          }
        }
      }

      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (bw >= minLineW && bh >= minLineH && count >= 40) {
        boxes.push({
          x: minX / w,
          y: minY / h,
          w: bw / w,
          h: bh / h,
        });
      }
    }
  }

  return {
    boxes,
    contrastScore,
    sharpnessScore,
  };
}
