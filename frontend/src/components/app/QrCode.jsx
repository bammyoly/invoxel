import { useEffect, useRef, useState } from 'react';

// `qrcode` and `jsqr` are imported where they are used, not here.
//
// They are display and convenience only, but a static import makes them a hard
// dependency of every page that renders a code — including invoice creation.
// When the bundler cannot pre-bundle them, the module fails to load at all and
// takes the whole page with it: the invoice is not created and nothing explains
// why. Loaded on demand, a failure costs a QR code and nothing else.

/**
 * QR code for a payment link.
 *
 * A link is the wrong shape for a person standing next to you: they have to
 * type it, or you have to message it. A code they can point a camera at closes
 * the invoice on the spot.
 *
 * Drawn onto a canvas at high scale so it scans cleanly on a printed page or a
 * projector — a small raster upscaled by the browser produces ragged modules
 * that some scanners miss.
 */
export default function QrCode({ value, size = 176, caption, className = '' }) {
  const canvasRef = useRef(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !value) return;

    let cancelled = false;

    // Quiet zone is generous because the code usually sits on a bordered panel,
    // and scanners need clear separation from whatever is around it.
    (async () => {
      try {
        const { default: QRCode } = await import('qrcode');
        await QRCode.toCanvas(canvas, value, {
          width: size,
          margin: 2,
          errorCorrectionLevel: 'M',
          color: {
            dark: '#1c1208ff',
            light: '#ffffffff',
          },
        });
        if (!cancelled) setError('');
      } catch (e) {
        if (!cancelled) setError(e?.message ?? 'Could not render the code');
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [value, size]);

  if (!value) return null;

  return (
    <figure className={`flex flex-col items-center gap-3 ${className}`}>
      <div className="rounded-2xl border border-line bg-white p-3 shadow-sm">
        {error ? (
          <div
            className="grid place-items-center text-[10px] text-bad"
            style={{ width: size, height: size }}
          >
            {error}
          </div>
        ) : (
          <canvas ref={canvasRef} width={size} height={size} className="block" aria-label="Payment QR code" />
        )}
      </div>
      {caption && (
        <figcaption className="max-w-[220px] text-center text-[11px] leading-relaxed text-quiet">
          {caption}
        </figcaption>
      )}
    </figure>
  );
}

/**
 * Read a payment link or invoice id back out of an uploaded image.
 *
 * Left as a hook-shaped helper rather than a component because the Pay page
 * owns the surrounding state — where the result goes, and what happens when the
 * scan finds nothing.
 */
export async function decodeQrFromFile(file) {
  if (!file) throw new Error('Choose an image first');

  // Loaded here rather than at module scope — see the note at the top.
  const { default: jsQR } = await import('jsqr');

  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(bitmap, 0, 0);

  const image = ctx.getImageData(0, 0, canvas.width, canvas.height);

  // Upscale small codes before scanning — jsQR is markedly better on images
  // where each module is several pixels across.
  const code = jsQR(image.data, image.width, image.height, {
    inversionAttempts: 'attemptBoth',
  });

  if (!code?.data) {
    // One retry at double scale, which rescues phone photos of a small code.
    const scale = 2;
    const big = document.createElement('canvas');
    big.width = canvas.width * scale;
    big.height = canvas.height * scale;
    const bctx = big.getContext('2d', { willReadFrequently: true });
    bctx.imageSmoothingEnabled = false;
    bctx.drawImage(canvas, 0, 0, big.width, big.height);
    const bigImage = bctx.getImageData(0, 0, big.width, big.height);

    const retry = jsQR(bigImage.data, bigImage.width, bigImage.height, {
      inversionAttempts: 'attemptBoth',
    });
    if (!retry?.data) throw new Error('No QR code found in that image');
    return retry.data;
  }

  return code.data;
}
