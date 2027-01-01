// Measuring tree shapes in tests: the box, area and mean shade of a shape's crown (its `crown` = 1 triangles).
import { Box3, Vector3, type BufferGeometry } from 'three';

export interface CrownMeasure {
  box: Box3;
  /** Crown triangles' total area, m². */
  area: number;
  /** Area-weighted mean of the crown's vertex colour (green channel). */
  shade: number;
  triangles: number;
}

export function measureCrown(g: BufferGeometry): CrownMeasure {
  const p = g.getAttribute('position');
  const crown = g.getAttribute('crown');
  const col = g.getAttribute('color');
  const box = new Box3();
  const a = new Vector3(),
    b = new Vector3(),
    c = new Vector3();
  let area = 0,
    shade = 0;
  for (let i = 0; i < p.count; i += 3) {
    if (crown.getX(i) < 0.5) continue;
    a.fromBufferAttribute(p, i);
    b.fromBufferAttribute(p, i + 1);
    c.fromBufferAttribute(p, i + 2);
    box.expandByPoint(a).expandByPoint(b).expandByPoint(c);
    const t = b.clone().sub(a).cross(c.clone().sub(a)).length() / 2;
    area += t;
    shade += (t * (col.getY(i) + col.getY(i + 1) + col.getY(i + 2))) / 3;
  }
  return { box, area, shade: shade / Math.max(1e-9, area), triangles: p.count / 3 };
}

/** The wider of a box's two ground extents, m. */
export const widthOf = (box: Box3): number => Math.max(box.max.x - box.min.x, box.max.z - box.min.z);
