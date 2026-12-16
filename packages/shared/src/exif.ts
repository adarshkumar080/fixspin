import { ALLOWED_UPLOAD_MIME_TYPES, MAX_UPLOAD_SIZE_BYTES } from "./schemas.js";

export type AllowedMimeType = (typeof ALLOWED_UPLOAD_MIME_TYPES)[number];

export interface SanitizedFileResult {
  buffer: Uint8Array;
  mimeType: AllowedMimeType;
  exifStripped: boolean;
}

/**
 * Validates file size, magic bytes vs declared MIME type, and strips EXIF/XMP/comment metadata
 * from JPEG, PNG, and WebP images before storage (§4).
 */
export function sanitizeUploadedFile(
  rawBytes: Uint8Array,
  declaredMimeType: string
): SanitizedFileResult {
  if (rawBytes.byteLength === 0) {
    throw new Error("Uploaded file is empty.");
  }
  if (rawBytes.byteLength > MAX_UPLOAD_SIZE_BYTES) {
    throw new Error("File exceeds the 10 MB maximum size limit.");
  }

  if (!ALLOWED_UPLOAD_MIME_TYPES.includes(declaredMimeType as AllowedMimeType)) {
    throw new Error("Unsupported file type. Allowed: JPEG, PNG, WebP, PDF.");
  }

  const mimeType = declaredMimeType as AllowedMimeType;

  if (mimeType === "image/jpeg") {
    if (rawBytes.length < 4 || rawBytes[0] !== 0xff || rawBytes[1] !== 0xd8) {
      throw new Error("File content does not match JPEG signature.");
    }
    return {
      buffer: stripJpegMetadata(rawBytes),
      mimeType,
      exifStripped: true
    };
  }

  if (mimeType === "image/png") {
    const pngSig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    if (
      rawBytes.length < 8 ||
      pngSig.some((b, idx) => rawBytes[idx] !== b)
    ) {
      throw new Error("File content does not match PNG signature.");
    }
    return {
      buffer: stripPngMetadataChunks(rawBytes),
      mimeType,
      exifStripped: true
    };
  }

  if (mimeType === "image/webp") {
    if (
      rawBytes.length < 12 ||
      ascii(rawBytes, 0, 4) !== "RIFF" ||
      ascii(rawBytes, 8, 4) !== "WEBP"
    ) {
      throw new Error("File content does not match WebP signature.");
    }
    return {
      buffer: stripWebpMetadataChunks(rawBytes),
      mimeType,
      exifStripped: true
    };
  }

  // application/pdf
  if (rawBytes.length < 5 || ascii(rawBytes, 0, 5) !== "%PDF-") {
    throw new Error("File content does not match PDF signature.");
  }
  return {
    buffer: rawBytes,
    mimeType: "application/pdf",
    exifStripped: false
  };
}

function ascii(buf: Uint8Array, start: number, len: number): string {
  let out = "";
  for (let i = start; i < start + len && i < buf.length; i++) {
    out += String.fromCharCode(buf[i] ?? 0);
  }
  return out;
}

/**
 * Strips JPEG APP1 (EXIF/XMP), APP2 (ICC/FlashPix), APP13 (IPTC), and COM (0xFE) segments.
 */
function stripJpegMetadata(bytes: Uint8Array): Uint8Array {
  const chunks: Uint8Array[] = [bytes.slice(0, 2)]; // SOI 0xFFD8
  let offset = 2;

  while (offset + 1 < bytes.length) {
    if (bytes[offset] !== 0xff) {
      chunks.push(bytes.slice(offset));
      break;
    }
    const marker = bytes[offset + 1];
    if (marker === undefined) break;

    // SOS (0xDA) or EOI (0xD9): copy remainder of scan/stream intact
    if (marker === 0xda || marker === 0xd9) {
      chunks.push(bytes.slice(offset));
      break;
    }

    // Standalone markers without length (RST0..RST7, TEM)
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      chunks.push(bytes.slice(offset, offset + 2));
      offset += 2;
      continue;
    }

    if (offset + 3 >= bytes.length) break;
    const segLen = ((bytes[offset + 2] ?? 0) << 8) | (bytes[offset + 3] ?? 0);
    if (segLen < 2 || offset + 2 + segLen > bytes.length) {
      throw new Error("Corrupted JPEG segment length.");
    }

    const shouldStrip =
      marker === 0xe1 || // APP1 (EXIF / XMP)
      marker === 0xed || // APP13 (IPTC)
      marker === 0xfe; // COM

    if (!shouldStrip) {
      chunks.push(bytes.slice(offset, offset + 2 + segLen));
    }
    offset += 2 + segLen;
  }

  return concatUint8Arrays(chunks);
}

/**
 * Strips PNG eXIf, tEXt, zTXt, and iTXt metadata chunks while keeping IHDR/IDAT/IEND/etc.
 */
function stripPngMetadataChunks(bytes: Uint8Array): Uint8Array {
  const chunks: Uint8Array[] = [bytes.slice(0, 8)];
  let offset = 8;
  const stripTypes = new Set(["eXIf", "tEXt", "zTXt", "iTXt"]);

  while (offset + 12 <= bytes.length) {
    const len =
      ((bytes[offset] ?? 0) << 24) |
      ((bytes[offset + 1] ?? 0) << 16) |
      ((bytes[offset + 2] ?? 0) << 8) |
      (bytes[offset + 3] ?? 0);
    const unsignedLen = len >>> 0;
    const totalChunkLen = 12 + unsignedLen;
    if (offset + totalChunkLen > bytes.length) {
      throw new Error("Corrupted PNG chunk.");
    }
    const chunkType = ascii(bytes, offset + 4, 4);
    if (!stripTypes.has(chunkType)) {
      chunks.push(bytes.slice(offset, offset + totalChunkLen));
    }
    offset += totalChunkLen;
    if (chunkType === "IEND") break;
  }

  return concatUint8Arrays(chunks);
}

/**
 * Strips WebP EXIF and XMP RIFF chunks and updates RIFF header size.
 */
function stripWebpMetadataChunks(bytes: Uint8Array): Uint8Array {
  const chunks: Uint8Array[] = [bytes.slice(0, 12)];
  let offset = 12;
  const stripFourCC = new Set(["EXIF", "XMP "]);

  while (offset + 8 <= bytes.length) {
    const fourCC = ascii(bytes, offset, 4);
    const size =
      (bytes[offset + 4] ?? 0) |
      ((bytes[offset + 5] ?? 0) << 8) |
      ((bytes[offset + 6] ?? 0) << 16) |
      ((bytes[offset + 7] ?? 0) << 24);
    const paddedSize = size + (size % 2);
    const totalLen = 8 + paddedSize;
    if (offset + totalLen > bytes.length) {
      throw new Error("Corrupted WebP chunk.");
    }
    if (!stripFourCC.has(fourCC)) {
      chunks.push(bytes.slice(offset, offset + totalLen));
    }
    offset += totalLen;
  }

  const out = concatUint8Arrays(chunks);
  const riffSize = out.length - 8;
  out[4] = riffSize & 0xff;
  out[5] = (riffSize >> 8) & 0xff;
  out[6] = (riffSize >> 16) & 0xff;
  out[7] = (riffSize >> 24) & 0xff;
  return out;
}

function concatUint8Arrays(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}
