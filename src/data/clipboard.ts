import { isTauri } from "@tauri-apps/api/core";
import type { Image } from "@tauri-apps/api/image";
import {
  readImage,
  readText,
  writeText,
} from "@tauri-apps/plugin-clipboard-manager";
import { bytesToBase64 } from "../domain/base64";

const MAX_REMOTE_IMAGE_BYTES = 4 * 1024 * 1024;

export type TerminalClipboard =
  | { type: "image"; dataBase64?: string; mimeType?: string }
  | { type: "text"; text: string };

export async function readClipboardText(): Promise<string> {
  if (isTauri()) return readText();
  if (!navigator.clipboard?.readText)
    throw new Error("Clipboard API unavailable");
  return navigator.clipboard.readText();
}

export async function blobBase64(blob: Blob): Promise<string> {
  return bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
}

export async function terminalClipboardImage(
  blob: Blob,
  encodeWebp = false,
): Promise<TerminalClipboard> {
  if (!blob.type.startsWith("image/"))
    throw new Error("Clipboard image unavailable");
  if (encodeWebp) blob = await clipboardWebp(await createImageBitmap(blob));
  if (blob.size > MAX_REMOTE_IMAGE_BYTES)
    throw new Error("Clipboard image unavailable");
  return {
    type: "image",
    dataBase64: await blobBase64(blob),
    mimeType: blob.type,
  };
}

async function clipboardWebp(image: Image | ImageBitmap): Promise<Blob> {
  try {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Clipboard image unavailable");
    if ("rgba" in image) {
      const [{ width, height }, rgba] = await Promise.all([
        image.size(),
        image.rgba(),
      ]);
      if (!width || !height || rgba.length !== width * height * 4)
        throw new Error("Clipboard image unavailable");
      canvas.width = width;
      canvas.height = height;
      const pixels = context.createImageData(width, height);
      pixels.data.set(rgba);
      context.putImageData(pixels, 0, 0);
    } else {
      canvas.width = image.width;
      canvas.height = image.height;
      context.drawImage(image, 0, 0);
    }
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (value) =>
          value
            ? resolve(value)
            : reject(new Error("Clipboard image unavailable")),
        "image/webp",
        0.82,
      ),
    );
  } finally {
    await image.close();
  }
}

async function browserImage() {
  for (const item of (await navigator.clipboard?.read?.()) ?? []) {
    const type = item.types.find((value) => value.startsWith("image/"));
    if (type) return { item, type };
  }
  return null;
}

/** Design calls this only in the desktop app, after a paste without a file or text. Native access errors must reach the user. */
export async function readClipboardImage(): Promise<Blob> {
  return clipboardWebp(await readImage());
}

export async function readTerminalClipboard(
  includeImageData = false,
): Promise<TerminalClipboard> {
  if (isTauri()) {
    const image = await readImage().catch(() => null);
    if (image) {
      if (includeImageData)
        return terminalClipboardImage(await clipboardWebp(image));
      await image.close();
      return { type: "image" };
    }
  } else {
    const image = await browserImage();
    if (image)
      return includeImageData
        ? terminalClipboardImage(await image.item.getType(image.type))
        : { type: "image" };
  }
  return { type: "text", text: await readClipboardText() };
}

export async function writeClipboardText(text: string): Promise<void> {
  if (isTauri()) return writeText(text);
  if (!navigator.clipboard?.writeText)
    throw new Error("Clipboard API unavailable");
  return navigator.clipboard.writeText(text);
}
