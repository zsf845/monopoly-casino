// File URLs cannot fetch sibling assets on several phone browsers.
// The downloadable page embeds the same GLBs used by the hosted game.
export function embeddedGlb(id) {
  const node = document.getElementById(id);
  if (!node) return null;
  const encoded = node.textContent;
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(encoded).buffer;
  const binary = atob(encoded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

// Only the full-resolution character is compressed in the single-file review.
// Decode bounded base64 blocks so a phone never needs a second full binary string.
export async function embeddedPawnGlb(id) {
  const node = document.getElementById(id);
  if (node?.dataset.codec !== 'gzip') return embeddedGlb(id);
  const output = new Uint8Array(Number(node.dataset.bytes));
  if (typeof DecompressionStream !== 'function') {
    return window.reviewGunzip(new Uint8Array(embeddedGlb(id)), {out:output}).buffer;
  }
  const encoded = node.textContent;
  let cursor = 0;
  const compressed = new ReadableStream({
    pull(controller) {
      if (cursor >= encoded.length) { controller.close(); return; }
      const block = encoded.slice(cursor, cursor + 256 * 1024);
      cursor += block.length;
      if (typeof Uint8Array.fromBase64 === 'function') {
        controller.enqueue(Uint8Array.fromBase64(block));
      } else {
        const binary = atob(block), bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        controller.enqueue(bytes);
      }
    }
  });
  const reader = compressed.pipeThrough(new DecompressionStream('gzip')).getReader();
  let written = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    output.set(value, written);
    written += value.length;
  }
  if (written !== output.byteLength) throw new Error('棋子数据长度不符');
  return output.buffer;
}

export async function loadGlb(url, buffer) {
  const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
    import('./vendor/gltf-loader.min.js'), import('./vendor/meshopt_decoder.module.js')
  ]);
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  return buffer ? loader.parseAsync(buffer, '') : loader.loadAsync(url);
}
