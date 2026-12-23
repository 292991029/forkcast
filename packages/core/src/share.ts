import { type ForkCastFile, validateCast } from "./schema.js";

export const MAX_SHARE_HASH_CHARS = 24_000;
const MAX_DECOMPRESSED_BYTES = 10 * 1024 * 1024;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

function bytesToBase64Url(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK)));
  }
  return globalThis
    .btoa(parts.join(""))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function base64UrlToBytes(input: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(input)) {
    throw new Error("Invalid base64url share token.");
  }
  const padded = input.replace(/-/g, "+").replace(/_/g, "/");
  const mod = padded.length % 4;
  const base64 = mod === 0 ? padded : `${padded}${"=".repeat(4 - mod)}`;
  const bin = globalThis.atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

async function compressDeflateRaw(bytes: Uint8Array): Promise<Uint8Array> {
  const stream = new CompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  const writePromise = writer.write(new Uint8Array(bytes)).then(() => writer.close());
  const readPromise = new Response(stream.readable).arrayBuffer();
  try {
    const [, buffer] = await Promise.all([writePromise, readPromise]);
    return new Uint8Array(buffer);
  } catch (err) {
    await writePromise.catch(() => {});
    throw err;
  }
}

async function decompressDeflateRaw(bytes: Uint8Array, maxBytes: number): Promise<Uint8Array> {
  const stream = new DecompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  const writePromise = writer.write(new Uint8Array(bytes)).then(() => writer.close());

  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel("Decompressed share payload exceeds limit.");
        throw new Error(`Decompressed share payload exceeds ${maxBytes} bytes.`);
      }
      chunks.push(value);
    }
    await writePromise;
  } catch (err) {
    await writePromise.catch(() => {});
    throw err;
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

export async function encodeCastToHash(
  cast: ForkCastFile,
  maxChars = MAX_SHARE_HASH_CHARS,
): Promise<string> {
  const validated = validateCast(cast);
  if (!validated.ok) {
    throw new Error(`Invalid .fcast recording: ${validated.errors[0]}`);
  }
  const raw = textEncoder.encode(JSON.stringify(validated.cast));
  let token: string;
  if (typeof CompressionStream !== "undefined") {
    const compressed = await compressDeflateRaw(raw);
    token = `z1.${bytesToBase64Url(compressed)}`;
  } else {
    token = `r1.${bytesToBase64Url(raw)}`;
  }
  if (token.length > maxChars) {
    throw new Error(
      `Share link payload is too large (${token.length} > ${maxChars} chars). Download .fcast instead.`,
    );
  }
  return token;
}

export async function decodeCastFromHash(
  token: string,
  maxChars = MAX_SHARE_HASH_CHARS * 2,
): Promise<ForkCastFile> {
  const trimmed = token.trim();
  if (!trimmed) {
    throw new Error("Share token is empty.");
  }
  if (trimmed.length > maxChars) {
    throw new Error(`Share token exceeds maximum length (${trimmed.length} > ${maxChars} chars).`);
  }

  let jsonBytes: Uint8Array;
  if (trimmed.startsWith("z1.")) {
    if (typeof DecompressionStream === "undefined") {
      throw new Error("This browser does not support DecompressionStream for compressed links.");
    }
    const compressed = base64UrlToBytes(trimmed.slice(3));
    jsonBytes = await decompressDeflateRaw(compressed, MAX_DECOMPRESSED_BYTES);
  } else if (trimmed.startsWith("r1.")) {
    jsonBytes = base64UrlToBytes(trimmed.slice(3));
    if (jsonBytes.byteLength > MAX_DECOMPRESSED_BYTES) {
      throw new Error(`Share payload exceeds ${MAX_DECOMPRESSED_BYTES} bytes.`);
    }
  } else {
    throw new Error("Unsupported share token format.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(textDecoder.decode(jsonBytes));
  } catch (err) {
    throw new Error(
      `Could not parse shared recording JSON: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const validated = validateCast(parsed);
  if (!validated.ok) {
    throw new Error(`Invalid shared recording: ${validated.errors[0]}`);
  }
  return validated.cast;
}
