/**
 * Generate the PWA PNG icons from the Brand Kit SVG (public/brand/app-icon.svg).
 *
 * The logo is NEVER redrawn: every PNG is a rasterisation of the supplied
 * brand asset. The maskable icon composites the same SVG (scaled to the
 * 80% safe zone) over a full-bleed primary-colour background, so no
 * meaningful pixel is clipped by the mask.
 *
 * Usage: pnpm pwa:icons   (or: node scripts/generate-pwa-icons.mjs)
 * Output: public/icons/icon-192.png, icon-512.png, icon-maskable-512.png,
 *         apple-touch-icon-180.png
 */
/* eslint-disable no-console -- CLI script: progress output is its purpose. */
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SRC = path.join(root, "public", "brand", "app-icon.svg");
const OUT_DIR = path.join(root, "public", "icons");

// Brand Kit v1.0 tokens (docs/brand-kit/code/design-tokens.json).
const PRIMARY = "#0B5ED7";

const jobs = [
  { name: "icon-192.png", size: 192, maskable: false },
  { name: "icon-512.png", size: 512, maskable: false },
  { name: "icon-maskable-512.png", size: 512, maskable: true },
  { name: "apple-touch-icon-180.png", size: 180, maskable: false },
];

async function main() {
  const svg = readFileSync(SRC);
  mkdirSync(OUT_DIR, { recursive: true });
  for (const job of jobs) {
    let image;
    if (job.maskable) {
      // Full-bleed primary background; the brand mark at 80% (the
      // maskable safe zone) centred on it.
      const mark = await sharp(svg)
        .resize(Math.round(job.size * 0.8), Math.round(job.size * 0.8))
        .png()
        .toBuffer();
      image = sharp({
        create: {
          width: job.size,
          height: job.size,
          channels: 4,
          background: PRIMARY,
        },
      }).composite([{ input: mark, gravity: "centre" }]);
    } else {
      image = sharp(svg).resize(job.size, job.size);
    }
    const out = path.join(OUT_DIR, job.name);
    await image.png().toFile(out);
    const meta = await sharp(out).metadata();
    console.log(`${job.name}: ${meta.width}x${meta.height}`);
    if (meta.width !== job.size || meta.height !== job.size) {
      throw new Error(`${job.name} has wrong dimensions: ${meta.width}x${meta.height}`);
    }
  }
  console.log("PWA icons generated from public/brand/app-icon.svg (logo not redrawn).");
}

await main();
