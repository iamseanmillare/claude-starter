#!/usr/bin/env node
// Shrinks an image until it fits in maxBytes, for Console's Files tab, whose Svg can hold only a
// small embedded image. Prints one JSON line: { mime, w, h, srcW, srcH, base64 }. Exit 1 with
// the reason on stderr when the file is not an image sharp reads or nothing fits.
//   node thumb.js <file> <maxBytes>
const sharp = require('sharp');

// Largest first: 1200 px stays sharp on a high-density screen at panel width.
const WIDTHS = [1200, 1000, 800, 600, 400, 300, 200];
const QUALITIES = [80, 65, 50];

async function main() {
  const [file, maxArg] = process.argv.slice(2);
  const max = Number(maxArg);
  if (!file || !(max > 0)) throw new Error('usage: node thumb.js <file> <maxBytes>');
  // rotate() with no angle applies the EXIF orientation, so a phone photo stands the right way up.
  const base = sharp(file, { failOn: 'none' }).rotate();
  const meta = await base.metadata();
  const src = meta.autoOrient ?? { width: meta.width, height: meta.height };
  for (const width of WIDTHS) {
    for (const quality of QUALITIES) {
      const { data, info } = await base.clone()
        .resize({ width, height: width, fit: 'inside', withoutEnlargement: true })
        .webp({ quality })
        .toBuffer({ resolveWithObject: true });
      if (data.length <= max) {
        process.stdout.write(JSON.stringify({ mime: 'image/webp', w: info.width, h: info.height, srcW: src.width, srcH: src.height, base64: data.toString('base64') }) + '\n');
        return;
      }
    }
  }
  throw new Error(`no size under ${max} bytes`);
}

main().catch(err => {
  process.stderr.write(`${err && err.message ? err.message : err}\n`);
  process.exit(1);
});
