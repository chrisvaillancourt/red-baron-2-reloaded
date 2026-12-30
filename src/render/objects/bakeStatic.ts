/**
 * Bake a group of small fixed meshes into one mesh per material, so that a gun pit of thirty
 * boxes costs a few draw calls instead of thirty, in the picture and again in the shadow map.
 */
import { Mesh, type BufferGeometry, type Material, type Matrix4, type Object3D } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/** What decides how a mesh is drawn, apart from its geometry. */
type Look = Pick<Mesh, 'castShadow' | 'receiveShadow' | 'renderOrder'> & { material: Material };

/**
 * The meshes under `root` (itself left out) as one mesh for each material and way of drawing,
 * in `root`'s own frame. The originals are not touched; the result shares their materials.
 */
export function bakeStatic(root: Object3D): Mesh[] {
  root.updateWorldMatrix(true, true);
  const toRoot = root.matrixWorld.clone().invert();
  const looks: { look: Look; parts: BufferGeometry[] }[] = [];
  root.traverse((o) => {
    if (o === root || !(o instanceof Mesh)) return;
    const { castShadow, receiveShadow, renderOrder } = o;
    const material = o.material as Material;
    let entry = looks.find(({ look: l }) => l.material === material && l.castShadow === castShadow && l.receiveShadow === receiveShadow && l.renderOrder === renderOrder);
    if (!entry) looks.push((entry = { look: { material, castShadow, receiveShadow, renderOrder }, parts: [] }));
    entry.parts.push(placed(o.geometry as BufferGeometry, toRoot.clone().multiply(o.matrixWorld)));
  });
  return looks.map(({ look, parts }) => {
    if ('map' in look.material && look.material.map && parts.some((p) => !p.attributes.uv)) throw new Error('bakeStatic: a textured part has no uv');
    const mesh = new Mesh(merge(parts), look.material);
    mesh.castShadow = look.castShadow;
    mesh.receiveShadow = look.receiveShadow;
    mesh.renderOrder = look.renderOrder;
    return mesh;
  });
}

function placed(geometry: BufferGeometry, m: Matrix4): BufferGeometry {
  if (m.determinant() < 0) throw new Error('bakeStatic: a mirrored part would turn inside out');
  return geometry.clone().applyMatrix4(m);
}

/** Merge, keeping the attributes every part has. */
function merge(parts: BufferGeometry[]): BufferGeometry {
  const shared = Object.keys(parts[0].attributes).filter((k) => parts.every((p) => k in p.attributes));
  for (const p of parts) for (const k of Object.keys(p.attributes)) if (!shared.includes(k)) p.deleteAttribute(k);
  // Merging needs an index on all parts or on none.
  if (parts.some((p) => p.index)) for (const p of parts) if (!p.index) p.setIndex(Array.from({ length: p.attributes.position.count }, (_, i) => i));
  const g = parts.length > 1 ? mergeGeometries(parts) : parts[0];
  if (!g) throw new Error('bakeStatic: parts have different kinds of attribute');
  g.clearGroups();
  return g;
}
