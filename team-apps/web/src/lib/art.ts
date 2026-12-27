import { useEffect, useState } from 'react';

/* Turns an app icon into a soft field of its own colours. The blur is baked into
   a small picture once, so moving and scaling it costs the phone nothing. */

const cache = new Map<string, Promise<string | null>>();

function sheet(size: number) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d', { willReadFrequently: size < 16 })!;
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = 'high';
  return { canvas, context };
}

const toLinear = (value: number) => Math.max(0, Math.min(value, 255) / 255) ** 2.2;

/* Deepens the colours. `cap` limits how bright a spot may get, so white words
   stay readable over a pale icon while its colours keep their strength. */
function enrich(pixels: ImageData, cap: number) {
  const { data } = pixels;
  for (let i = 0; i < data.length; i += 4) {
    const grey = 0.3 * data[i] + 0.59 * data[i + 1] + 0.11 * data[i + 2];
    const rgb = [0, 1, 2].map((c) => grey + (data[i + c] - grey) * 1.35);
    const bright =
      0.2126 * toLinear(rgb[0]) + 0.7152 * toLinear(rgb[1]) + 0.0722 * toLinear(rgb[2]);
    const less = bright > cap ? (cap / bright) ** (1 / 2.2) : 1;
    for (let c = 0; c < 3; c++) data[i + c] = rgb[c] * less;
    data[i + 3] = 255;
  }
  return pixels;
}

async function paint(source: string, cap: number) {
  const image = new Image();
  image.src = source;
  await image.decode();
  const middle = sheet(64);
  middle.context.drawImage(image, 0, 0, 64, 64);
  let step = sheet(9);
  step.context.fillStyle = '#101D24';
  step.context.fillRect(0, 0, 9, 9);
  // The corners of an icon are transparent, so sample a little inside.
  step.context.drawImage(middle.canvas, 5, 5, 54, 54, 0, 0, 9, 9);
  step.context.putImageData(enrich(step.context.getImageData(0, 0, 9, 9), cap), 0, 0);
  for (const size of [18, 36, 72, 144]) {
    const next = sheet(size);
    next.context.drawImage(step.canvas, 0, 0, size, size);
    step = next;
  }
  return step.canvas.toDataURL('image/png');
}

export function loadArt(source: string, cap = 1) {
  const key = `${cap} ${source}`;
  let art = cache.get(key);
  if (!art) {
    art = paint(source, cap).catch(() => {
      cache.delete(key);
      return null;
    });
    cache.set(key, art);
  }
  return art;
}

export function useArt(source: string | null | undefined, cap?: number) {
  const [art, setArt] = useState<{ source: string; url: string } | null>(null);
  useEffect(() => {
    if (!source) return;
    let live = true;
    void loadArt(source, cap).then((url) => live && url && setArt({ source, url }));
    return () => {
      live = false;
    };
  }, [source, cap]);
  return art && art.source === source ? art.url : null;
}
