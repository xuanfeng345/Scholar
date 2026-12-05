import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { zstdDecompressSync } from "node:zlib";

const [catalog, destination, target] = process.argv.slice(2);
const origin = "https://firefox-settings-attachments.cdn.mozilla.net";
const maxFileBytes = 64 * 1024 * 1024;
const { data } = JSON.parse(await readFile(catalog, "utf8"));
const files = new Map();
for (const record of data) {
  if (record.sourceLanguage !== "en" || record.targetLanguage !== target)
    continue;
  const previous = files.get(record.fileType);
  if (
    !previous ||
    record.version.localeCompare(previous.version, "en", { numeric: true }) > 0
  ) {
    files.set(record.fileType, record);
  }
}
if (
  !files.has("model") ||
  !(files.has("vocab") || (files.has("srcvocab") && files.has("trgvocab")))
) {
  throw new Error("Incomplete language model catalog");
}

await mkdir(destination, { recursive: true });
async function download(location, size) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetch(`${origin}/${location}`, {
        redirect: "error",
        signal: AbortSignal.timeout(90_000),
      });
      if (!response.ok || !response.body)
        throw new Error("Language model download failed");
      let downloaded = 0;
      const chunks = [];
      for await (const chunk of response.body) {
        downloaded += chunk.length;
        if (downloaded > size) throw new Error("Unexpected model size");
        chunks.push(chunk);
      }
      if (downloaded === size) return Buffer.concat(chunks, downloaded);
      throw new Error("Incomplete language model");
    } catch (error) {
      if (attempt === 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
}

for (const {
  attachment,
  decompressedHash,
  decompressedSize,
} of files.values()) {
  const { filename, hash, location, size } = attachment;
  if (
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]+$/.test(filename) ||
    !/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.zst$/.test(location) ||
    !Number.isInteger(size) ||
    size <= 0 ||
    size > maxFileBytes
  ) {
    throw new Error("Invalid translation model catalog record");
  }
  const bytes = await download(location, size);
  if (createHash("sha256").update(bytes).digest("hex") !== hash) {
    throw new Error("Language model checksum mismatch");
  }
  const content = filename.endsWith(".zst")
    ? zstdDecompressSync(bytes, { maxOutputLength: maxFileBytes })
    : bytes;
  if (
    (decompressedSize && content.length !== decompressedSize) ||
    (decompressedHash &&
      createHash("sha256").update(content).digest("hex") !== decompressedHash)
  ) {
    throw new Error("Unpacked language model checksum mismatch");
  }
  await writeFile(join(destination, filename.replace(/\.zst$/, "")), content, {
    flag: "wx",
  });
}
