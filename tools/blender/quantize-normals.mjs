// Store every normal in a GLB as three signed bytes (KHR_mesh_quantization) instead of three floats:
// 8 bytes less per vertex, about a fifth of an aircraft's download. three's GLTFLoader reads the
// extension without a decoder, and modelLoader.ts turns the normals back into floats as a model
// loads, so what is drawn is unchanged. Run after build_models.py (docs/models.md); a second run
// changes nothing.
//
//   pnpm exec node tools/blender/quantize-normals.mjs public/models/*.glb
import { readFileSync, writeFileSync } from 'node:fs';

const FLOAT = 5126,
  BYTE = 5120;
const EXT = 'KHR_mesh_quantization';
const pad4 = (n) => (n + 3) & ~3;

export function quantizeNormals(glb) {
  if (glb.readUInt32LE(0) !== 0x46546c67) throw new Error('not a GLB');
  const jsonLen = glb.readUInt32LE(12);
  const json = JSON.parse(glb.subarray(20, 20 + jsonLen).toString('utf8'));
  const binStart = 20 + jsonLen + 8;
  const bin = glb.subarray(binStart, binStart + glb.readUInt32LE(20 + jsonLen));
  const normals = new Set();
  for (const mesh of json.meshes ?? [])
    for (const p of mesh.primitives) if (p.attributes.NORMAL !== undefined) normals.add(p.attributes.NORMAL);
  const views = json.bufferViews.map((v) => bin.subarray(v.byteOffset ?? 0, (v.byteOffset ?? 0) + v.byteLength));
  let changed = false;
  for (const ai of normals) {
    const a = json.accessors[ai];
    if (a.componentType !== FLOAT) continue; // already quantized
    const v = json.bufferViews[a.bufferView];
    const src = views[a.bufferView];
    const stride = v.byteStride ?? 12;
    const out = Buffer.alloc(a.count * 4);
    for (let i = 0; i < a.count; i++)
      for (let k = 0; k < 3; k++) {
        const f = src.readFloatLE((a.byteOffset ?? 0) + i * stride + k * 4);
        out.writeInt8(Math.round(Math.max(-1, Math.min(1, f)) * 127), i * 4 + k);
      }
    // A fresh view for the accessor, so a view shared with another accessor is left alone.
    views.push(out);
    json.bufferViews.push({ buffer: 0, byteLength: out.length, byteStride: 4, target: v.target ?? 34962 });
    a.bufferView = json.bufferViews.length - 1;
    a.byteOffset = 0;
    a.componentType = BYTE;
    a.normalized = true;
    delete a.min;
    delete a.max;
    changed = true;
  }
  if (!changed) return glb;
  // Lay the views out again, leaving out those no accessor uses any more.
  const used = new Set(json.accessors.map((a) => a.bufferView));
  for (const img of json.images ?? []) if (img.bufferView !== undefined) used.add(img.bufferView);
  const remap = new Map();
  const parts = [];
  let offset = 0;
  const kept = [];
  json.bufferViews.forEach((v, i) => {
    if (!used.has(i)) return;
    remap.set(i, kept.length);
    const data = views[i];
    kept.push({ ...v, byteOffset: offset, byteLength: data.length });
    parts.push(data, Buffer.alloc(pad4(data.length) - data.length));
    offset += pad4(data.length);
  });
  json.bufferViews = kept;
  for (const a of json.accessors) a.bufferView = remap.get(a.bufferView);
  for (const img of json.images ?? []) if (img.bufferView !== undefined) img.bufferView = remap.get(img.bufferView);
  json.buffers[0].byteLength = offset;
  json.extensionsUsed = [...new Set([...(json.extensionsUsed ?? []), EXT])];
  json.extensionsRequired = [...new Set([...(json.extensionsRequired ?? []), EXT])];
  let text = Buffer.from(JSON.stringify(json), 'utf8');
  text = Buffer.concat([text, Buffer.alloc(pad4(text.length) - text.length, 0x20)]);
  const body = Buffer.concat(parts);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + text.length + 8 + body.length, 8);
  const chunk = (len, type) => {
    const b = Buffer.alloc(8);
    b.writeUInt32LE(len, 0);
    b.writeUInt32LE(type, 4);
    return b;
  };
  return Buffer.concat([header, chunk(text.length, 0x4e4f534a), text, chunk(body.length, 0x004e4942), body]);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const f of process.argv.slice(2)) {
    const before = readFileSync(f);
    const after = quantizeNormals(before);
    if (after !== before) writeFileSync(f, after);
    console.log(`${f}: ${before.length} -> ${after.length} bytes`);
  }
}
