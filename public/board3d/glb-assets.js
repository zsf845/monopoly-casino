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

export async function loadGlb(url, buffer) {
  const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
    import('./vendor/gltf-loader.min.js'), import('./vendor/meshopt_decoder.module.js')
  ]);
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  return buffer ? loader.parseAsync(buffer, '') : loader.loadAsync(url);
}
