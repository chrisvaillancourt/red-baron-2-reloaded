/**
 * River/canal water ribbons at true width, drawn near the camera where the
 * terrain LOD resolves the flat valley floor. Farther away the terrain
 * shader's feature mask carries the water.
 */
import { BufferGeometry, Float32BufferAttribute, Mesh, Vector3 } from 'three';
import { cameraPosition, distance, min, modelWorldMatrix, positionGeometry, vec3, vec4 } from 'three/tsl';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import { StillGroup } from './stillGroup';
import { riverPolylines } from '../world/terrain';
import { logDepthOffset } from './nodes/shared';
import { settle } from './nodes/settled';

const PIECE = 1500; // metres of river per mesh
/** 3D distance within which the terrain LOD is fine enough to resolve the valley floor under the ribbon. */
const SHOW_DIST = 2600;
/** The visible set is looked at again once the camera has moved this far, m. */
const RECHECK_M = 20;

interface Piece {
  mesh: Mesh;
  cx: number;
  cz: number;
  radius: number;
}

export class RiverRibbons {
  readonly group = new StillGroup();
  private readonly pieces: Piece[] = [];
  private readonly checkedAt = new Vector3(Infinity, 0, 0);
  private readonly material = logDepthOffset(
    new MeshStandardNodeMaterial({
      color: 0x28393d,
      roughness: 0.06,
      metalness: 0,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    }),
    0.001,
  );

  constructor() {
    this.group.name = 'rivers';
    // Lift the water with distance (≈3 mm per metre, < 2 px on screen) so coarser
    // terrain LOD triangles between valley-floor vertices can't bite chunks out of it.
    this.material.name = 'rivers';
    const world = modelWorldMatrix.mul(vec4(positionGeometry, 1)).xyz;
    this.material.positionNode = positionGeometry.add(vec3(0, min(10, distance(world, cameraPosition).mul(0.003)), 0));
    settle(this.material); // still ribbons; cameraPosition is three's own renderGroup uniform
    for (const r of riverPolylines()) {
      const pts = r.points;
      // Arc-length split into pieces.
      let start = 0;
      let acc = 0;
      for (let i = 1; i < pts.length; i++) {
        acc += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
        if (acc >= PIECE || i === pts.length - 1) {
          this.addPiece(pts.slice(start, i + 1), r.floor.slice(start, i + 1), r.width);
          start = i;
          acc = 0;
        }
      }
    }
  }

  private addPiece(pts: { x: number; z: number }[], floor: number[], width: number): void {
    if (pts.length < 2) return;
    const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length;
    const cz = pts.reduce((s, p) => s + p.z, 0) / pts.length;
    const pos: number[] = [];
    const idx: number[] = [];
    const hw = width / 2;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)];
      const b = pts[Math.min(pts.length - 1, i + 1)];
      const dx = b.x - a.x,
        dz = b.z - a.z;
      const l = Math.hypot(dx, dz) || 1;
      const nx = -dz / l,
        nz = dx / l;
      const y = floor[i] + 0.15;
      pos.push(pts[i].x + nx * hw - cx, y, pts[i].z + nz * hw - cz, pts[i].x - nx * hw - cx, y, pts[i].z - nz * hw - cz);
      if (i > 0) {
        const k = i * 2;
        idx.push(k - 2, k, k - 1, k - 1, k, k + 1);
      }
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    // Normals should be straight up (flat water).
    const n = g.getAttribute('normal');
    for (let i = 0; i < n.count; i++) n.setXYZ(i, 0, 1, 0);
    g.computeBoundingSphere();
    const m = new Mesh(g, this.material);
    m.position.set(cx, 0, cz);
    m.visible = false;
    this.group.add(m);
    this.pieces.push({ mesh: m, cx, cz, radius: g.boundingSphere!.radius });
  }

  update(cam: Vector3): void {
    if (cam.distanceToSquared(this.checkedAt) < RECHECK_M * RECHECK_M) return;
    this.checkedAt.copy(cam);
    for (const p of this.pieces) {
      // Beyond this the terrain mask draws the water; coarse terrain LOD would bead the ribbon.
      const d = Math.hypot(p.cx - cam.x, p.cz - cam.z, cam.y) - p.radius;
      p.mesh.visible = d < SHOW_DIST;
    }
  }
}
