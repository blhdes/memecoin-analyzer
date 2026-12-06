import { existsSync, mkdirSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import type { Db } from "../db.ts";
import { fetchImage, fetchMetadata } from "../sources/metadata.ts";

// Token images for the panel. Their links come from anonymous token creators, so the browser never
// loads them: the server downloads each one once (bitmap formats only, size-capped, never a
// home-network address), shrinks it to a small WebP and serves it from the panel's own origin.

const SIZE = 128; // px, enough for the 64 px avatar on high-density screens
const RETRY_AFTER_MS = 60 * 60_000; // a failed download is tried again after an hour
const MAX_PARALLEL = 3; // a full feed asks for ~20 images at once: stay gentle with the gateways

export type ImageSource = { image_url: string | null; metadata_uri: string | null };

/** Whether asking for the image makes sense: '' means the metadata has none. */
export const mayHaveImage = (s: ImageSource): boolean =>
  s.image_url !== "" && (s.image_url !== null || s.metadata_uri !== null);

export function createImages(dir: string, db: Db, source: (address: string) => ImageSource | undefined) {
  mkdirSync(dir, { recursive: true });
  const failedUntil = new Map<string, number>();
  const inFlight = new Map<string, Promise<Buffer | null>>();
  let running = 0;
  const waiting: (() => void)[] = [];

  const acquire = async (): Promise<void> => {
    if (running >= MAX_PARALLEL) await new Promise<void>((resolve) => waiting.push(resolve));
    running++;
  };
  const release = (): void => {
    running--;
    waiting.shift()?.();
  };

  /** The image link, reading the metadata first if the bot never did (rejected tokens). */
  async function imageUrl(address: string, src: ImageSource): Promise<string | null> {
    if (src.image_url !== null) return src.image_url === "" ? null : src.image_url;
    if (src.metadata_uri === null) return null;
    const meta = await fetchMetadata(src.metadata_uri);
    db.setImageUrl(address, meta.image ?? "");
    return meta.image ?? null;
  }

  async function load(address: string): Promise<Buffer | null> {
    const file = join(dir, `${address}.webp`);
    if (existsSync(file)) return readFile(file);
    const src = source(address);
    if (src === undefined || !mayHaveImage(src)) return null;
    if ((failedUntil.get(address) ?? 0) > Date.now()) return null;

    await acquire();
    try {
      const url = await imageUrl(address, src);
      if (url === null) return null;
      const original = await fetchImage(url);
      // First frame only (GIFs stay still), metadata stripped, pixel count capped.
      const small = await sharp(original, { animated: false, limitInputPixels: 50_000_000 })
        .resize(SIZE, SIZE, { fit: "cover" })
        .webp({ quality: 80 })
        .toBuffer();
      await writeFile(`${file}.tmp`, small);
      await rename(`${file}.tmp`, file);
      failedUntil.delete(address);
      return small;
    } catch (err) {
      console.error(`[web] no image for ${address} (initials shown, retry in 1 h):`, err);
      failedUntil.set(address, Date.now() + RETRY_AFTER_MS);
      return null;
    } finally {
      release();
    }
  }

  return {
    /** The small WebP, or null when the token has no usable image. */
    get(address: string): Promise<Buffer | null> {
      const running = inFlight.get(address);
      if (running !== undefined) return running;
      const job = load(address).finally(() => inFlight.delete(address));
      inFlight.set(address, job);
      return job;
    },
  };
}
