/** Programs travel inside the link itself, compressed, after the #, which browsers never send to a server. */
const MAX_CODE = 200_000;

async function pipe(data: BodyInit, stream: CompressionStream | DecompressionStream, limit = Infinity): Promise<Uint8Array> {
  const reader = new Response(data).body!.pipeThrough(stream as unknown as ReadableWritablePair<Uint8Array, Uint8Array>).getReader(), parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) { await reader.cancel(); throw new Error("too large"); }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

export async function encode(code: string, step: number): Promise<string> {
  const bytes = await pipe(code, new CompressionStream("deflate-raw"));
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return `code=${btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "")}&step=${step + 1}`;
}

/** Returns null if the link holds no program or a damaged one. */
export async function decode(hash: string): Promise<{ code: string; step: number } | null> {
  const params = new URLSearchParams(hash.replace(/^#/, "")), packed = params.get("code");
  if (!packed) return null;
  try {
    const bytes = Uint8Array.from(atob(packed.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
    const code = new TextDecoder("utf-8", { fatal: true }).decode(await pipe(bytes, new DecompressionStream("deflate-raw"), MAX_CODE) as Uint8Array<ArrayBuffer>);
    return { code, step: Math.max(0, (Math.trunc(Number(params.get("step"))) || 1) - 1) };
  } catch {
    return null;
  }
}
