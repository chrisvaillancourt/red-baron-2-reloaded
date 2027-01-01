"""
Parametric WWI aircraft generator for Blender (bpy).

Builds one aircraft from the AircraftGeometry JSON exported by
tools/export-aircraft-json.ts. Used by build_models.py (GLB export +
previews) and art.py (key art renders).

Frame (DECISIONS.md D-004): nose -> Blender +Y, top -> +Z, right wing -> +X.
The glTF exporter's Y-up conversion turns that into body frame
(forward -Z, up +Y, right +X). Origin = centre of gravity.

UV / canvas conventions consumed by src/render/aircraft/livery.ts are
documented in docs/models.md. All "canvas" v coordinates below have v=0 at
the TOP of the canvas (glTF convention); they are flipped for Blender.
"""
import math
import os

import bmesh
import bpy
from mathutils import Vector

# The pinned version (docs/models.md "Blender version"): another one can build different files.
with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'VERSION')) as f:
    PINNED = f.read().strip()
RUNNING = '.'.join(map(str, bpy.app.version))
if RUNNING != PINNED:
    raise RuntimeError(f'This is Blender {RUNNING}, but tools/blender/VERSION pins {PINNED}. See docs/models.md "Blender version".')

TAU = math.tau

# ---------------------------------------------------------------------------
# Per-type details that AircraftGeometry doesn't carry.
# ---------------------------------------------------------------------------

TIP = {
    'fokker_dvii': 'square', 'se5a': 'raked', 'spad_vii': 'square', 'spad_xiii': 'square',
    'bristol_f2b': 'raked', 're8': 'raked', 'dh4': 'square', 'rumpler_civ': 'raked',
    'halberstadt_clii': 'square', 'fokker_dviii': 'round', 'airco_dh2': 'square',
    'sopwith_triplane': 'round', 'fokker_eiii': 'square',
    'be2c': 'raked', 'fe2b': 'raked', 'albatros_ciii': 'raked', 'farman_f40': 'square',
}
THICK = {'fokker_dvii': 0.12, 'fokker_dri': 0.12, 'fokker_dviii': 0.14}
SPINNER = {'albatros_dii', 'albatros_diii', 'albatros_dv', 'pfalz_diiia', 'rumpler_civ', 'albatros_ciii'}
WING_RADIATOR = {'albatros_diii', 'albatros_dv', 'pfalz_diiia', 'albatros_dii'}
EXPOSED_HEADS = {'albatros_dii', 'albatros_diii', 'albatros_dv', 'pfalz_diiia', 'halberstadt_clii', 'rumpler_civ', 'fokker_dvii', 'albatros_ciii'}
AXLE_WING = {'fokker_dri', 'fokker_dvii', 'fokker_dviii'}
NO_WIRES = {'fokker_dri', 'fokker_dvii', 'fokker_dviii'}
TWO_BAY = {'bristol_f2b', 're8', 'dh4', 'rumpler_civ', 'halberstadt_clii', 'be2c', 'albatros_ciii', 'fe2b', 'farman_f40'}
INTERMEDIATE_STRUTS = {'spad_vii', 'spad_xiii'}
N_STRUTS = {'fokker_dvii'}
RADIATOR_FRONT = {'fokker_dvii': 'box', 'se5a': 'box', 'bristol_f2b': 'box', 'dh4': 'box', 're8': 'none',
                  'spad_vii': 'round', 'spad_xiii': 'round', 'halberstadt_clii': 'none', 'rumpler_civ': 'none',
                  'albatros_ciii': 'none', 'be2c': 'none'}
HUMP = {'sopwith_camel'}
LOWER_WING_BELOW = {'bristol_f2b'}
SHARED_COCKPIT = {'halberstadt_clii'}
# Tall exhaust stacks rising over the upper wing (RAF 1a / RAF 4a air-cooled V-8s).
EXHAUST_STACKS = {'re8', 'be2c'}
# Pusher tail booms: half-width where they meet the tail (F.E.2b converges, the Farman stays wide).
BOOM_TAIL_X = {'farman_f40': 0.9, 'voisin_iii': 0.6}
NOSE_WHEEL = {'fe2b'}

# --- Bombers (docs/models.md "Bombers") ---
TIP.update({'gotha_gv': 'square', 'aeg_giv': 'raked', 'handley_page_o400': 'square', 'breguet_14b2': 'square', 'dh9': 'square', 'voisin_iii': 'square'})
TWO_BAY |= {'breguet_14b2', 'dh9'}
RADIATOR_FRONT.update({'breguet_14b2': 'box', 'dh9': 'none'})
EXPOSED_HEADS |= {'dh9'}
# Interplane strut stations, metres from the centre line along the lower wing (overrides the bay tables).
BAYS_M = {'gotha_gv': [1.85, 2.95, 6.4, 10.5], 'aeg_giv': [1.6, 2.6, 5.5, 8.1], 'handley_page_o400': [2.7, 3.9, 7.0, 10.1], 'voisin_iii': [4.3, 6.5]}
# Upper-wing overhang braced by raked struts from the lower wing tip (O/400).
OVERHANG_STRUTS = {'handley_page_o400'}
FOUR_BLADES = {'handley_page_o400'}
# Where the cabane struts and the inner landing wires meet the upper wing, metres from the centre line.
CABANE_X = 0.32
PROP_RADIUS = {'gotha_gv': 1.5, 'aeg_giv': 1.35, 'handley_page_o400': 1.65, 'voisin_iii': 1.35}
# Cockpit centre (Blender y) for the twins: the pilot sits between the nose gunner and the wings.
PILOT_Y = {'gotha_gv': 1.75, 'aeg_giv': 1.5, 'handley_page_o400': 4.3, 'voisin_iii': 1.35}
# Pusher two-seater with the pilot in front and the observer behind him (Voisin).
REAR_SEAT_OBSERVER = {'voisin_iii'}
# Quadricycle undercarriage: a second pair of wheels under the nose.
FOUR_WHEEL = {'voisin_iii'}
# Bomb loads carried inside the fuselage (not modelled): the O/400's vertical cells.
INTERNAL_BOMBS = {'handley_page_o400'}
# Where each store hangs: ('fuselage', across, along_spacing, y_centre) under the fuselage, or
# ('wing', x_first, x_spacing, rows) under the lower wings, in symmetric pairs.
BOMB_RACKS = {
    'dh4': [('wing', 0.95, 0.45, 1)],
    'dh9': [('wing', 1.05, 0.0, 1)],
    'breguet_14b2': [('wing', 1.0, 0.2, 2)],
    'gotha_gv': [('fuselage', 3, 1.85, -0.9), ('wing', 0.95, 0.3, 1)],
    'aeg_giv': [('wing', 0.3, 0.42, 1)],
    'voisin_iii': [('fuselage', 1, 0.0, -0.1), ('wing', 0.62, 0.25, 1)],
}
# Bomb sizes (IWM and period tables) come with each store in aircraft.json (lengthM, diameterM): the table is
# bombDimensions() in src/data/aircraft.ts, shared with the falling bombs the renderer draws.


# ---------------------------------------------------------------------------
# Small helpers
# ---------------------------------------------------------------------------

def smoothstep(a, b, x):
    if b == a:
        return 1.0 if x >= b else 0.0
    t = max(0.0, min(1.0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def lerp(a, b, t):
    return a + (b - a) * t


def hex_rgba(h, a=1.0):
    h = h.lstrip('#')
    r, g, b = (int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))
    # sRGB -> linear
    f = lambda c: c / 12.92 if c <= 0.04045 else ((c + 0.055) / 1.055) ** 2.4
    return (f(r), f(g), f(b), a)


MAT_DEFAULTS = {
    'Livery_Fuselage': ('#8a8660', 0.75, 0.0, True),
    'Livery_WingTop': ('#6b6f45', 0.8, 0.0, True),
    'Livery_WingBottom': ('#c9c2a0', 0.8, 0.0, True),
    'Livery_Tail': ('#8a8660', 0.75, 0.0, True),
    'Livery_Cowling': ('#9a9a92', 0.4, 0.6, True),
    'Livery_Accent': ('#7a1c16', 0.5, 0.1, False),
    'Metal': ('#2b2b2a', 0.45, 0.85, False),
    'Wood': ('#6b4527', 0.55, 0.0, True),
    'Rubber': ('#161514', 0.9, 0.0, False),
    'Pilot': ('#4a2f1d', 0.7, 0.0, False),
    'Skin': ('#c99577', 0.6, 0.0, False),
    'Leather': ('#3a2416', 0.65, 0.0, True),
    'Glass': ('#9fc7d8', 0.05, 0.3, False),
    'Gauge': ('#e8e0c8', 0.4, 0.0, False),
    'Cloth': ('#e9e4d6', 0.9, 0.0, False),
    'Fittings': ('#b08d57', 0.45, 0.6, False),
    'Bomb': ('#50533f', 0.55, 0.25, False),
}

# The Fittings atlas, painted at runtime (fittingsTexture in aircraftVisual.ts; canvas uv, v down):
# engraved name plates in rows by nation and columns by dial, over a strip of plain brass and plain
# cream webbing that screws, belts and shock cord sample from one texel.
FIT_DIALS = ('Gauge_RPM', 'Gauge_Speed', 'Gauge_Alt')
FIT_NATIONS = ('germany', 'britain', 'france', 'usa')
FIT_BRASS = (0.25, 0.875)
FIT_CLOTH = (0.75, 0.875)


def fit_plate_uv(nation, dial):
    """The (u0, v0, u1, v1) of a name plate's face in the Fittings atlas."""
    c, r = FIT_DIALS.index(dial), FIT_NATIONS.index(nation)
    return (c / 3, r * 0.1875, (c + 1) / 3, (r + 1) * 0.1875)


def get_mat(name):
    m = bpy.data.materials.get(name)
    if m:
        return m
    col, rough, metal, dbl = MAT_DEFAULTS[name]
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = m.node_tree.nodes.get('Principled BSDF')
    bsdf.inputs['Base Color'].default_value = hex_rgba(col)
    bsdf.inputs['Roughness'].default_value = rough
    bsdf.inputs['Metallic'].default_value = metal
    if name == 'Glass':
        bsdf.inputs['Alpha'].default_value = 0.45
    m.use_backface_culling = not dbl
    m.diffuse_color = hex_rgba(col)
    return m


class MB:
    """Mesh builder with per-face material slots and per-loop canvas UVs."""

    def __init__(self, mats):
        self.mats = list(mats)
        self.v = []
        self.f = []
        self.fuv = []
        self.fm = []
        self.fill = {}  # material index -> the one atlas uv its faces take when none is given

    def vert(self, co):
        self.v.append(tuple(co))
        return len(self.v) - 1

    def face(self, idx, uvs=None, mat=0):
        if len(set(idx)) < 3:
            return
        if uvs is None and self.mats[mat] in ('Wood', 'Leather', 'Metal', 'Cloth'):
            # Repeating detail maps use metre-scaled, dominant-plane UVs.
            # Explicit livery/gauge atlases remain untouched.
            points = [Vector(self.v[i]) for i in idx]
            normal = Vector((0, 0, 0))
            for a, b in zip(points, points[1:] + points[:1]):
                normal += a.cross(b)
            axis = max(range(3), key=lambda i: abs(normal[i]))
            axes = ((1, 2), (0, 2), (0, 1))[axis]
            uvs = [(p[axes[0]], p[axes[1]]) for p in points]
        if uvs is None and mat in self.fill:
            uvs = [self.fill[mat]] * len(idx)
        self.f.append(tuple(idx))
        self.fuv.append(uvs if uvs is not None else [(0.0, 0.0)] * len(idx))
        self.fm.append(mat)

    def extend(self, other_off_verts):
        pass

    def build(self, name, parent=None, origin=(0, 0, 0), smooth=True, sharp_angle=None, recalc=True):
        ox, oy, oz = origin
        me = bpy.data.meshes.new(name)
        me.from_pydata([(x - ox, y - oy, z - oz) for x, y, z in self.v], [], self.f)
        uvl = me.uv_layers.new(name='UVMap')
        for p in me.polygons:
            uvs = self.fuv[p.index]
            for k, li in enumerate(p.loop_indices):
                u, v = uvs[k]
                uvl.data[li].uv = (u, 1.0 - v)
        for m in self.mats:
            me.materials.append(get_mat(m))
        me.polygons.foreach_set('material_index', self.fm)
        if recalc:
            bm = bmesh.new()
            bm.from_mesh(me)
            bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
            bm.to_mesh(me)
            bm.free()
        if smooth:
            me.shade_smooth()
            if sharp_angle is not None:
                me.set_sharp_from_angle(angle=math.radians(sharp_angle))
        else:
            me.shade_flat()
        me.validate()
        ob = bpy.data.objects.new(name, me)
        bpy.context.scene.collection.objects.link(ob)
        ob.location = origin
        if parent is not None:
            ob.parent = parent
            ob.location = (ox - world_loc(parent)[0], oy - world_loc(parent)[1], oz - world_loc(parent)[2])
        return ob


def world_loc(ob):
    x = y = z = 0.0
    while ob is not None:
        x += ob.location.x
        y += ob.location.y
        z += ob.location.z
        ob = ob.parent
    return (x, y, z)


def empty(name, loc=(0, 0, 0), parent=None):
    ob = bpy.data.objects.new(name, None)
    ob.empty_display_size = 0.2
    bpy.context.scene.collection.objects.link(ob)
    if parent is not None:
        ob.parent = parent
        p = world_loc(parent)
        ob.location = (loc[0] - p[0], loc[1] - p[1], loc[2] - p[2])
    else:
        ob.location = loc
    return ob


def loft(mb, rings, closed=True, uvs=None, mats=None, cap_start=False, cap_end=False, cap_mat=0):
    """rings: list of point lists; uvs same shape (u,v); mats(i, j) -> material index for quad (i,j)."""
    idx = [[mb.vert(p) for p in ring] for ring in rings]
    n = len(rings[0])
    seg = n if closed else n - 1
    for i in range(len(rings) - 1):
        for j in range(seg):
            j2 = (j + 1) % n
            q = [idx[i][j], idx[i + 1][j], idx[i + 1][j2], idx[i][j2]]
            quv = None
            if uvs is not None:
                quv = [uvs[i][j], uvs[i + 1][j], uvs[i + 1][j2], uvs[i][j2]]
                if closed and j2 == 0 and len(uvs[i]) > n:  # wrap column
                    quv[2] = uvs[i + 1][n]
                    quv[3] = uvs[i][n]
            mb.face(q, quv, mats(i, j) if mats else 0)
    if cap_start:
        mb.face(list(reversed(idx[0])), None, cap_mat)
    if cap_end:
        mb.face(idx[-1], None, cap_mat)
    return idx


def tube(mb, pts, radius=0.01, sides=4, closed_path=False, mat=0, flatten=None):
    """Sweep a small polygon along a polyline (struts, wires, coaming, pipes)."""
    rings = []
    npts = len(pts)
    for i, p in enumerate(pts):
        p = Vector(p)
        if closed_path:
            a, b = Vector(pts[i - 1]), Vector(pts[(i + 1) % npts])
        else:
            a = Vector(pts[max(0, i - 1)])
            b = Vector(pts[min(npts - 1, i + 1)])
        d = (b - a).normalized()
        ref = Vector((0, 1, 0)) if abs(d.y) < 0.9 else Vector((1, 0, 0))
        e1 = (ref - d * ref.dot(d)).normalized()
        e2 = d.cross(e1)
        ring = []
        for k in range(sides):
            ang = TAU * k / sides
            r1 = radius * (flatten if flatten else 1.0)
            ring.append(tuple(p + e1 * (math.cos(ang) * r1) + e2 * (math.sin(ang) * radius)))
        rings.append(ring)
    if closed_path:
        rings.append(rings[0])
    loft(mb, rings, closed=True, mats=lambda i, j: mat, cap_start=not closed_path, cap_end=not closed_path, cap_mat=mat)


def strut(mb, p0, p1, chord=0.07, thick=0.022, mat=0):
    """Streamlined strut: long axis of the section aligned with +Y (airflow)."""
    p0, p1 = Vector(p0), Vector(p1)
    d = (p1 - p0).normalized()
    fwd = Vector((0, 1, 0))
    e1 = (fwd - d * fwd.dot(d))
    if e1.length < 1e-4:
        e1 = Vector((1, 0, 0))
    e1.normalize()
    e2 = d.cross(e1)
    sec = [(0.5, 0), (0.25, 0.9), (-0.2, 1.0), (-0.5, 0.2), (-0.5, -0.2), (-0.2, -1.0), (0.25, -0.9)]
    rings = []
    for p in (p0, p1):
        rings.append([tuple(p + e1 * (a * chord) + e2 * (b * thick * 0.5)) for a, b in sec])
    loft(mb, rings, closed=True, mats=lambda i, j: mat, cap_start=True, cap_end=True, cap_mat=mat)


def cylinder(mb, center, axis, radius, length, sides=12, mat=0, cap=True, r2=None):
    c = Vector(center)
    a = Vector(axis).normalized()
    ref = Vector((0, 0, 1)) if abs(a.z) < 0.9 else Vector((1, 0, 0))
    e1 = (ref - a * ref.dot(a)).normalized()
    e2 = a.cross(e1)
    rings = []
    for s, rr in ((-0.5, radius), (0.5, r2 if r2 is not None else radius)):
        rings.append([tuple(c + a * (s * length) + (e1 * math.cos(TAU * k / sides) + e2 * math.sin(TAU * k / sides)) * rr) for k in range(sides)])
    loft(mb, rings, closed=True, mats=lambda i, j: mat, cap_start=cap, cap_end=cap, cap_mat=mat)


def box(mb, center, size, mat=0):
    cx, cy, cz = center
    sx, sy, sz = (s / 2 for s in size)
    vs = [mb.vert((cx + dx * sx, cy + dy * sy, cz + dz * sz)) for dx in (-1, 1) for dy in (-1, 1) for dz in (-1, 1)]
    # index = (dx,dy,dz) bits: dx*4 + dy*2 + dz
    for f in ((0, 1, 3, 2), (4, 6, 7, 5), (0, 4, 5, 1), (2, 3, 7, 6), (0, 2, 6, 4), (1, 5, 7, 3)):
        mb.face([vs[i] for i in f], None, mat)


def slab(mb, p0, p1, side, width, thick, mat=0):
    """A bar from p0 to p1, `width` across along `side` (made square to the bar) and `thick` the
    other way: straps, longerons, levers, placards."""
    p0, p1 = Vector(p0), Vector(p1)
    d = (p1 - p0).normalized()
    s = Vector(side)
    s = (s - d * s.dot(d))
    if s.length < 1e-6:
        s = Vector((1, 0, 0)) if abs(d.x) < 0.9 else Vector((0, 0, 1))
        s = (s - d * s.dot(d))
    s.normalize()
    n = d.cross(s).normalized()
    ring = lambda p: [tuple(p + s * (a * width / 2) + n * (b * thick / 2)) for a, b in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
    loft(mb, [ring(p0), ring(p1)], closed=True, mats=lambda i, j: mat, cap_start=True, cap_end=True, cap_mat=mat)


def ellipsoid(mb, center, radii, segs=10, rings=7, mat=0):
    cx, cy, cz = center
    rx, ry, rz = radii
    pts = []
    for i in range(1, rings):
        phi = math.pi * i / rings
        pts.append([(cx + rx * math.sin(phi) * math.cos(TAU * k / segs), cy + ry * math.sin(phi) * math.sin(TAU * k / segs), cz + rz * math.cos(phi)) for k in range(segs)])
    idx = loft(mb, pts, closed=True, mats=lambda i, j: mat)
    top = mb.vert((cx, cy, cz + rz))
    bot = mb.vert((cx, cy, cz - rz))
    for k in range(segs):
        k2 = (k + 1) % segs
        mb.face([top, idx[0][k], idx[0][k2]], None, mat)
        mb.face([bot, idx[-1][k2], idx[-1][k]], None, mat)


def plate(mb, outline, axis, thickness, uv_fn, mat=0):
    """Flat plate from a 2D outline. axis 'z': outline in (x, y) at z=const(outline[i][2]);
    axis 'x': outline in (y, z) at x=0. uv_fn(point3) -> canvas uv."""
    h = thickness / 2
    if axis == 'z':
        a = [(p[0], p[1], p[2] + h) for p in outline]
        b = [(p[0], p[1], p[2] - h) for p in outline]
    else:
        a = [(h, p[1], p[2]) for p in outline]
        b = [(-h, p[1], p[2]) for p in outline]
    ia = [mb.vert(p) for p in a]
    ib = [mb.vert(p) for p in b]
    mb.face(ia, [uv_fn(p) for p in a], mat)
    mb.face(list(reversed(ib)), [uv_fn(p) for p in reversed(b)], mat)
    n = len(outline)
    for i in range(n):
        j = (i + 1) % n
        mb.face([ia[i], ib[i], ib[j], ia[j]], [uv_fn(a[i]), uv_fn(b[i]), uv_fn(b[j]), uv_fn(a[j])], mat)


# ---------------------------------------------------------------------------
# Airfoil
# ---------------------------------------------------------------------------

def airfoil(f, thick, camber=0.045, p=0.4):
    """Returns (z_upper, z_lower) as fractions of chord at chord fraction f (0 = LE)."""
    t = 5 * thick * (0.2969 * math.sqrt(max(f, 0)) - 0.126 * f - 0.3516 * f ** 2 + 0.2843 * f ** 3 - 0.1036 * f ** 4)
    if f < p:
        yc = camber / p ** 2 * (2 * p * f - f * f)
    else:
        yc = camber / (1 - p) ** 2 * ((1 - 2 * p) + 2 * p * f - f * f)
    return yc + t, yc - t * 0.6  # flat-ish undersurface (RAF 15 style)


def cos_space(a, b, n):
    return [a + (b - a) * (0.5 - 0.5 * math.cos(math.pi * i / (n - 1))) for i in range(n)]


# ---------------------------------------------------------------------------
# Aircraft builder
# ---------------------------------------------------------------------------

class Aircraft:
    def __init__(self, spec):
        self.spec = spec
        self.id = spec['id']
        g = spec['geometry']
        self.g = g
        self.rotary = spec['engineType'] == 'rotary'
        self.pusher = bool(g['pusher'])
        self.two = g['crew'] >= 2
        self.twin = spec.get('engineCount', 1) >= 2
        self.nac_x = g.get('nacelleOffsetX') or 0.0
        self.stations = spec.get('stations') or []
        self.bomb_stores = spec.get('bombs') or []
        flex_idx = [i for i, m in enumerate(spec['guns']) if m['mount'] == 'flexible']
        # Guns placed where GunMount.position says (the bombers and the guns stations added);
        # the first flexible gun of the older two-seaters keeps its cockpit-relative ring.
        self.data_guns = set(flex_idx if (self.twin or self.id in REAR_SEAT_OBSERVER) else flex_idx[1:])
        # Observer ahead of the pilot (B.E.2c front seat, F.E.2b/Farman nose) when his gun sits forward.
        self.front_obs = g['crew'] == 2 and self.id not in REAR_SEAT_OBSERVER and any(m['mount'] == 'flexible' and m['position'][2] < 0 for m in spec['guns'])
        self.layout = g['layout']
        L = g['length']
        W = g['fuselageWidth']
        shape = g['fuselageShape']
        self.W = W
        self.H = W * (1.22 if shape == 'slab' else 1.15)
        if self.two:
            self.H = W * 1.25
        self.L = L
        chord = g['chord']
        lchord = g['lowerChord'] or chord
        self.chord = chord
        self.lchord = lchord
        mono = self.layout in ('monoplane', 'parasol')
        cm = chord if mono else (chord + lchord) / 2
        ref = 0.3 * cm
        st = g['stagger']
        if self.layout == 'triplane':
            self.upperLE, self.midLE, self.lowerLE = ref + st, ref, ref - st
        elif mono:
            self.upperLE = ref
            self.lowerLE = ref
            self.midLE = ref
        else:
            self.upperLE, self.lowerLE = ref + st / 2, ref - st / 2
            self.midLE = ref
        if self.pusher:
            # two-seat nacelle carries the observer in the nose, ahead of the pilot
            self.noseY = self.upperLE + (2.4 if self.two else 1.25)
            self.nacelleEnd = self.upperLE - chord - 0.35
        else:
            k = 0.16 if self.rotary else 0.2
            self.noseY = self.upperLE + k * L + (0.1 if self.two else 0.0)
            if self.twin:
                # No engine in the nose: it ends just ahead of the nose gunner's ring.
                self.noseY = max(-spec['guns'][i]['position'][2] for i in flex_idx) + 0.45
        self.tailEndY = self.noseY - L
        self.rudderChord = 0.62 if self.two else 0.55
        self.postY = self.tailEndY + self.rudderChord * 0.85
        self.cowlLen = 0.55 if self.rotary else 0.0
        self.Rc = max(W, self.H) * 0.56 if self.rotary else 0.0
        # cockpit
        upperTE = self.upperLE - chord
        if self.layout == 'triplane':
            self.cpY = self.midLE - chord - 0.05
        elif self.layout == 'parasol':
            self.cpY = upperTE - 0.05
        elif self.layout == 'monoplane':
            self.cpY = upperTE - 0.15
        else:
            self.cpY = upperTE + 0.05
        if self.pusher:
            self.cpY = self.upperLE - (0.1 if self.two else 0.2)
        self.cpY = PILOT_Y.get(self.id, self.cpY)
        self.gunY = self.cpY + 1.1 if self.front_obs else self.cpY - 1.05
        self.span = g['span']
        self.thick = THICK.get(self.id, 0.075)
        self.tip = TIP.get(self.id, 'round')
        # tail plane sizing
        self.tailSpan = max(2.2, min(4.8, 0.32 * self.span))
        self.stabChord = 0.55 if not self.two else 0.7
        self.elevChord = 0.45 if not self.two else 0.5
        if self.twin:
            big = min(1.6, self.span / 20)
            self.stabChord, self.elevChord = 0.95 * big, 0.6 * big
        self.meta = {}
        self.muzzles = []

    # ------------------------------------------------------------ fuselage
    def t_of(self, y):
        end = self.nacelleEnd if self.pusher else self.postY
        return (self.noseY - y) / (self.noseY - end)

    def y_of(self, t):
        end = self.nacelleEnd if self.pusher else self.postY
        return self.noseY - t * (self.noseY - end)

    def profile(self, t):
        """Return (halfWidth, zTop, zBot, nTop, nBot)."""
        W, H = self.W, self.H
        shape = self.g['fuselageShape']
        if self.pusher:
            # nacelle: bullet nose, boxy, cut off at the engine
            w = W / 2 * (0.55 + 0.45 * smoothstep(0.0, 0.3, t))
            top = H / 2 * (0.5 + 0.5 * smoothstep(0.0, 0.35, t))
            bot = -H / 2 * (0.6 + 0.4 * smoothstep(0.0, 0.3, t))
            return w, top, bot, 3.0, 3.0
        taper = smoothstep(0.38, 1.0, t)
        w = W / 2 * (1 - 0.92 * (taper ** 0.9))
        top = lerp(H / 2, H * 0.24, smoothstep(0.35, 1.0, t))
        bot = lerp(-H / 2, H * 0.02, smoothstep(0.42, 1.0, t) ** 0.85)
        if shape == 'plywood-oval':
            nose = smoothstep(0.0, 0.22, t)
            w *= 0.45 + 0.55 * nose
            top = lerp(0.18, top, nose)
            bot = lerp(-0.2, bot, nose)
            nt, nb = 2.1, 2.1
        elif shape == 'round':
            nt, nb = 2.0, 3.2
        else:
            nt, nb = 4.5, 4.5
        if self.twin:
            # Blunt, open nose for the gunner instead of an engine.
            nose = smoothstep(0.0, 0.07, t)
            w *= 0.62 + 0.38 * nose
            top = lerp(H * 0.22, top, nose)
            bot = lerp(-H * 0.3, bot, nose)
        if self.id in HUMP:
            top += 0.1 * smoothstep(0.05, 0.14, t) * (1 - smoothstep(0.26, 0.36, t))
        if self.id == 'fokker_dvii':
            top -= 0.04 * (1 - smoothstep(0.0, 0.15, t))
        return w, top, bot, nt, nb

    def ring(self, t, N=24):
        w, top, bot, nt, nb = self.profile(t)
        zc, hh = (top + bot) / 2, (top - bot) / 2
        y = self.y_of(t)
        pts = []
        for j in range(N):
            th = TAU * j / N
            s, c = math.sin(th), math.cos(th)
            n = nt if c > 0 else nb
            x = w * math.copysign(abs(s) ** (2 / n), s)
            z = zc + hh * math.copysign(abs(c) ** (2 / n), c)
            pts.append([x, y, z])
        # round-nose blend (rotary cowl / SPAD radiator)
        blend_r = None
        if self.rotary and not self.pusher:
            t0 = self.cowlLen / (self.noseY - self.postY)
            k = 1 - smoothstep(t0, t0 + 0.1, t)
            blend_r = (self.Rc * 0.98, k)
        elif RADIATOR_FRONT.get(self.id) == 'round':
            k = 1 - smoothstep(0.0, 0.14, t)
            blend_r = (max(self.W, self.H) * 0.5, k)
        if blend_r and blend_r[1] > 0:
            r, k = blend_r
            for j, p in enumerate(pts):
                th = TAU * j / N
                p[0] = lerp(p[0], r * math.sin(th), k)
                p[2] = lerp(p[2], r * math.cos(th), k)
        return [tuple(p) for p in pts]

    def fuselage_top(self, y):
        return self.profile(self.t_of(y))[1]

    def fuselage_bot(self, y):
        return self.profile(self.t_of(y))[2]

    def fuselage_halfw(self, y):
        return self.profile(self.t_of(y))[0]

    # Joints: parts meet the skin that was built, not the profile's bounding box. On a round or
    # oval body the box corner at 0.8 of the half-width hangs 10 cm or more off the surface.
    def skin_section(self, y):
        """The built fuselage cross-section at y: [(x, z)], interpolated between mesh rings."""
        tl, rings, _ = self.hole_rings
        t = max(tl[0], min(tl[-1], self.t_of(y)))
        i = max(k for k in range(len(tl) - 1) if tl[k] <= t + 1e-9)
        k = (t - tl[i]) / (tl[i + 1] - tl[i])
        return [(lerp(p[0], q[0], k), lerp(p[2], q[2], k)) for p, q in zip(rings[i], rings[i + 1])]

    def skin_z(self, y, x, top=True):
        """Height of the upper (or lower) skin at (x, y); x is held inside the body."""
        sec = self.skin_section(y)
        x = max(min(x, 0.98 * max(p[0] for p in sec)), 0.98 * min(p[0] for p in sec))
        zs = []
        for (x0, z0), (x1, z1) in zip(sec, sec[1:] + sec[:1]):
            if min(x0, x1) <= x <= max(x0, x1) and abs(x1 - x0) > 1e-9:
                zs.append(z0 + (z1 - z0) * (x - x0) / (x1 - x0))
        return max(zs) if top else min(zs)

    def skin_x(self, y, z):
        """Half-width of the skin at height z, or 0 where the body doesn't reach z."""
        sec = self.skin_section(y)
        xs = [0.0]
        for (x0, z0), (x1, z1) in zip(sec, sec[1:] + sec[:1]):
            if min(z0, z1) <= z <= max(z0, z1) and abs(z1 - z0) > 1e-9:
                xs.append(x0 + (x1 - x0) * (z - z0) / (z1 - z0))
        return max(xs)

    def build_fuselage(self, parent):
        N = 24
        mb = MB(['Livery_Fuselage', 'Livery_Cowling'])
        t_start = self.cowlLen / (self.noseY - (self.nacelleEnd if self.pusher else self.postY)) if self.rotary and not self.pusher else 0.0
        ts = set([t_start, t_start + 0.02, t_start + 0.05, 0.1, 0.14, 0.18, 0.22, 0.27, 0.32, 0.38, 0.44, 0.5, 0.57, 0.64, 0.72, 0.8, 0.88, 0.94, 1.0])
        holes = []
        pil = (self.t_of(self.cpY + 0.38), self.t_of(self.cpY - 0.42))
        holes.append(pil)
        for gy in self.ring_holes:
            gh = (self.t_of(gy + 0.4), self.t_of(gy - 0.45))
            if self.id in SHARED_COCKPIT:
                holes = [(pil[0], gh[1])]
            else:
                holes.append(gh)
        for a, b in holes:
            ts.update([a, b, (a + b) / 2])
        if self.pusher:
            ts = set(t for t in ts if t <= 1.0) | {0.02, 0.05}
        ts = sorted(t for t in ts if t_start - 1e-6 <= t <= 1.0)
        # dedupe near-equal
        tl = []
        for t in ts:
            if not tl or t - tl[-1] > 0.008:
                tl.append(t)
        rings = [self.ring(t, N) for t in tl]
        # UVs: u = t along length; v = arc-length based (right half / left half)
        Lf = self.noseY - (self.nacelleEnd if self.pusher else self.postY)
        perims = []
        for r in rings:
            P = sum((Vector(r[j]) - Vector(r[(j + 1) % N])).length for j in range(N))
            perims.append(P)
        Pref = max(perims)
        uvs = []
        for ti, r in zip(tl, rings):
            acc = [0.0]
            for j in range(N):
                acc.append(acc[-1] + (Vector(r[j]) - Vector(r[(j + 1) % N])).length)
            half = N // 2
            q1, q3 = acc[N // 4], acc[3 * N // 4]
            row = []
            for j in range(N + 1):
                s = acc[j]
                if j <= half:
                    v = 0.25 + (s - q1) / Pref
                else:
                    v = 0.75 + (s - q3) / Pref
                row.append((ti, v))
            uvs.append(row)
        # left-half faces use left-half v for the shared vertices at j=half and j=N(=0)
        n = N
        idx = [[mb.vert(p) for p in ring] for ring in rings]
        cowl_t = 0.16 if (not self.rotary and not self.pusher and not self.twin) else -1

        def in_hole(t0, t1, j):
            for a, b in holes:
                if t0 >= a - 1e-6 and t1 <= b + 1e-6:
                    th0 = TAU * j / N
                    th1 = TAU * (j + 1) / N
                    lim = math.radians(40)
                    d0 = min(th0, TAU - th0)
                    d1 = min(th1, TAU - th1)
                    if d0 <= lim + 1e-6 and d1 <= lim + 1e-6:
                        return True
            return False

        for i in range(len(rings) - 1):
            for j in range(n):
                if in_hole(tl[i], tl[i + 1], j):
                    continue
                j2 = (j + 1) % n
                if j < N // 2:
                    uv = [uvs[i][j], uvs[i + 1][j], uvs[i + 1][j + 1], uvs[i][j + 1]]
                else:
                    uv =[self._lv(uvs, i, j), self._lv(uvs, i + 1, j), self._lv(uvs, i + 1, j + 1), self._lv(uvs, i, j + 1)]
                m = 1 if tl[i + 1] <= cowl_t + 1e-6 else 0
                mb.face([idx[i][j], idx[i + 1][j], idx[i + 1][j2], idx[i][j2]], uv, m)
        # caps
        if not self.rotary or self.pusher:
            c0 = mb.vert((0, self.noseY, (rings[0][0][2] + rings[0][N // 2][2]) / 2))
            for j in range(n):
                mb.face([c0, idx[0][(j + 1) % n], idx[0][j]], None, 1 if not (self.pusher or self.twin) else 0)
        cE = mb.vert((0, rings[-1][0][1], (rings[-1][0][2] + rings[-1][N // 2][2]) / 2))
        for j in range(n):
            mb.face([cE, idx[-1][j], idx[-1][(j + 1) % n]], None, 0)
        self.meta['uv_fuselage_len'] = Lf
        self.meta['uv_fuselage_perim'] = Pref
        self.meta['uv_fuselage_nose_y'] = -self.noseY  # body frame z of u=0
        self.hole_rings = (tl, rings, holes)
        ob = mb.build('Fuselage', parent, smooth=True, sharp_angle=50, recalc=False)
        return ob

    def _lv(self, uvs, i, j):
        """Left-half v for vertex j of ring i (j in [N/2, N])."""
        u, v = uvs[i][j]
        N = len(uvs[i]) - 1
        if j == N // 2:
            # mirror of right-half bottom: right v = 0.25 + d  -> left v = 0.75 - d
            d = v - 0.25
            return (u, 0.75 - d)
        return (u, v)

    def build_coaming(self, parent):
        tl, rings, holes = self.hole_rings
        N = len(rings[0])
        mb = MB(['Leather'])
        jl = [N - 2, N - 1, 0, 1, 2]  # +-30deg... boundary of 40deg cut is at j=+-2 (30deg) with N=24 -> use 40 deg: j within 2.67
        for a, b in holes:
            ids = [i for i, t in enumerate(tl) if a - 1e-6 <= t <= b + 1e-6]
            if len(ids) < 2:
                continue
            path = []
            i0, i1 = ids[0], ids[-1]
            for j in jl:
                path.append(rings[i0][j])
            for i in ids[1:-1]:
                path.append(rings[i][2])
            for j in reversed(jl):
                path.append(rings[i1][j])
            for i in reversed(ids[1:-1]):
                path.append(rings[i][N - 2])
            pilot_hole = a <= self.t_of(self.cpY) <= b
            if pilot_hole:
                # Ease the four opening corners without changing the fuselage cut.
                # Padding covers the small cutback; observer rings keep their budget.
                rounded = []
                for k, p in enumerate(path):
                    p = Vector(p)
                    incoming = p - Vector(path[k - 1])
                    outgoing = Vector(path[(k + 1) % len(path)]) - p
                    if incoming.normalized().dot(outgoing.normalized()) < 0.85:
                        cut = min(0.045, incoming.length * 0.25, outgoing.length * 0.25)
                        enter = p - incoming.normalized() * cut
                        leave = p + outgoing.normalized() * cut
                        rounded.extend([enter, enter * 0.25 + p * 0.5 + leave * 0.25, leave])
                    else:
                        rounded.append(p)
                path = rounded
                # One round of corner cutting (Chaikin): the roll follows a curve, not the fuselage's
                # ring stations. A second round would double the roll's triangles,
                # which the distant version draws too.
                n = len(path)
                path = [Vector(path[k]) * w + Vector(path[(k + 1) % n]) * (1 - w) for k in range(n) for w in (0.75, 0.25)]
            # Keep the section upright along the whole rim. The general-purpose
            # tube's changing reference axis otherwise twists the padding at turns.
            sides = (8 if self.twin else 12) if pilot_hole else 6
            width, height = (0.034, 0.028) if pilot_hole else (0.024, 0.024)
            sections = []
            frames = []
            for k, p in enumerate(path):
                p = Vector(p)
                tangent = (Vector(path[(k + 1) % len(path)]) - Vector(path[k - 1])).normalized()
                up = Vector((0, 0, 1))
                up = (up - tangent * up.dot(tangent)).normalized()
                across = tangent.cross(up)
                centre = p + up * (0.008 if pilot_hole else 0.0)
                if pilot_hole:
                    frames.append((centre, up, across, width, height, sides))
                sections.append([tuple(centre + up * (height * math.cos(TAU * j / sides)) +
                                       across * (width * math.sin(TAU * j / sides))) for j in range(sides)])
            loft(mb, sections + [sections[0]], closed=True)
            if pilot_hole:
                self.pilot_rim = frames
        return mb.build('Coaming', parent, smooth=True)

    # ------------------------------------------------------------ wings
    def wing_half(self, mb, side, x0, x1, le, chord, z0, dihedral, span_ref, chord_ref,
                  top_region, bot_region, cut=None, name_tip=True):
        """Append a half-wing loft (x0..x1 in |x|), chord range cut=(f0,f1) (fractions)."""
        thick = self.thick
        f0, f1 = cut if cut else (0.0, 1.0)
        nf = 7
        fs = cos_space(f0, f1, nf) if f0 == 0.0 else [f0 + (f1 - f0) * i / (nf - 1) for i in range(nf)]
        half = self.span / 2 if span_ref is None else None
        tip_x = x1
        tip_zone = (x1 - x0) * 0.16 if self.tip == 'round' else (x1 - x0) * 0.12
        xs = [x0 + (x1 - x0) * k / 5 for k in range(6)]
        if self.tip in ('round', 'raked', 'square') and name_tip:
            xs = [x for x in xs if x < x1 - tip_zone - 1e-6]
            xs += [x1 - tip_zone * (1 - q) for q in (0.0, 0.45, 0.75, 0.92, 1.0)]
        stations = []
        for x in xs:
            q = max(0.0, (x - (x1 - tip_zone)) / tip_zone) if name_tip else 0.0
            if self.tip == 'round':
                s = math.sqrt(max(0.0, 1 - q * q))
                s = max(0.22, s)
                le_l = le - (1 - s) * chord * 0.45
                te_l = le - chord + (1 - s) * chord * 0.55
            elif self.tip == 'raked':
                le_l = le - (q ** 2) * chord * 0.08
                te_l = le - chord + q * chord * 0.35
            else:
                s = 1 - 0.15 * q ** 3
                le_l = le - (1 - s) * chord * 0.3
                te_l = le - chord + (1 - s) * chord * 0.7
            stations.append((x, le_l, te_l))
        rings, ruv, rmat = [], [], []
        sgn = 1 if side == 'R' else -1
        for x, le_l, te_l in stations:
            c_l = le_l - te_l
            ring, uvr = [], []
            pts = [(f, 'u') for f in fs] + [(f, 'l') for f in reversed(fs)]
            if f0 == 0.0:
                pts = pts[:-1]
            if f1 == 1.0:
                pts = pts[:nf] + pts[nf + 1:]
            for f, surf in pts:
                zu, zl = airfoil(f, thick)
                zz = (zu if surf == 'u' else zl) * c_l * (0.6 + 0.4 * c_l / chord)
                y = le_l - f * c_l
                z = z0 + x * math.tan(math.radians(dihedral)) + zz
                ring.append((sgn * x, y, z))
                fa = (le - y) / chord_ref
                if surf == 'u':
                    uvr.append((0.5 + sgn * x / span_ref, top_region + 0.5 * fa))
                else:
                    uvr.append((0.5 + sgn * x / span_ref, bot_region + 0.5 * fa))
            rings.append(ring)
            ruv.append(uvr)
            rmat.append([0 if s == 'u' else 1 for f, s in pts])
        n = len(rings[0])
        idx = [[mb.vert(p) for p in r] for r in rings]
        for i in range(len(rings) - 1):
            for j in range(n):
                j2 = (j + 1) % n
                # The leading-edge nose (last lower point -> upper LE) takes the top finish: it is
                # what the pilot sees looking forward over a wing, and camouflage wrapped the LE.
                le_wrap = f0 == 0.0 and j2 == 0
                m = 0 if ((rmat[i][j] == 0 and rmat[i][j2] == 0) or le_wrap) else 1
                # the trailing-edge wrap faces use bottom material with bottom uvs
                q = [idx[i][j], idx[i + 1][j], idx[i + 1][j2], idx[i][j2]]
                quv = [ruv[i][j], ruv[i + 1][j], ruv[i + 1][j2], ruv[i][j2]]
                if le_wrap:
                    quv = [(ruv[i][j][0], top_region), (ruv[i + 1][j][0], top_region), ruv[i + 1][j2], ruv[i][j2]]
                if side == 'L':
                    q = list(reversed(q))
                    quv = list(reversed(quv))
                mb.face(q, quv, m)
        # caps
        for k, rr in ((0, idx[0]), (len(idx) - 1, idx[-1])):
            cap = list(rr)
            cuv = list(ruv[k])
            if (k == 0) == (side == 'R'):
                cap.reverse()
                cuv.reverse()
            if k == 0 and x0 > 0.0:
                # Root cap against the fuselage: where it pokes above the fuselage side (Dr.I middle
                # wing) the pilot sees it, so paint it in the top finish, sampled from one spot.
                mb.face(cap, [(uv[0], top_region + 0.01) for uv in cuv], 0)
            else:
                mb.face(cap, cuv, 1)

    def build_wing(self, parent, which, span, chord, le, z0, root_x, top_region, bot_region, ailerons):
        dih = self.g['dihedralDeg']
        half = span / 2
        span_ref = self.span
        chord_ref = self.chord
        a_start = half * 0.52
        objs = []
        for side in ('L', 'R'):
            mb = MB(['Livery_WingTop', 'Livery_WingBottom'])
            if ailerons:
                self.wing_half(mb, side, root_x, a_start, le, chord, z0, dih, span_ref, chord_ref, top_region, bot_region, name_tip=False)
                self.wing_half(mb, side, a_start, half, le, chord, z0, dih, span_ref, chord_ref, top_region, bot_region, cut=(0.0, 0.74))
            else:
                self.wing_half(mb, side, root_x, half, le, chord, z0, dih, span_ref, chord_ref, top_region, bot_region)
            objs.append(mb.build(f'Wing_{which}_{side}', parent, smooth=True, sharp_angle=60, recalc=True))
            if ailerons:
                am = MB(['Livery_WingTop', 'Livery_WingBottom'])
                self.wing_half(am, side, a_start + 0.01, half, le, chord, z0, dih, span_ref, chord_ref, top_region, bot_region, cut=(0.74, 1.0))
                sgn = 1 if side == 'R' else -1
                hx = (a_start + half) / 2
                hinge = (sgn * hx, le - 0.74 * chord, z0 + hx * math.tan(math.radians(dih)))
                objs.append(am.build(f'Aileron_{side}', parent, origin=hinge, smooth=True, sharp_angle=60, recalc=True))
        return objs

    def wing_z(self):
        """Return dict of wing root z's and LEs by name."""
        yl = self.lowerLE - self.lchord * 0.5
        yu = self.upperLE - self.chord * 0.5
        W = {}
        if self.layout == 'monoplane':
            W['Main'] = (self.fuselage_top(yu) - 0.12, self.upperLE, self.chord, self.span)
        elif self.layout == 'parasol':
            W['Main'] = (self.fuselage_top(yu) + self.g['gap'], self.upperLE, self.chord, self.span)
        elif self.layout == 'triplane':
            zl = self.fuselage_bot(yl) + 0.06
            gap = self.g['gap']
            W['Lower'] = (zl, self.lowerLE, self.lchord, self.g['lowerSpan'])
            # The middle wing joins the body at the upper longerons, its crown level with the
            # decking. Halfway between the others it hung in the air above the fuselage.
            crown = max(airfoil(k / 8, self.thick)[0] for k in range(9)) * self.chord
            deck = min(self.fuselage_top(self.midLE - self.chord * k / 8) for k in range(9))
            W['Middle'] = (min(zl + gap, deck - crown), self.midLE, self.chord, self.g['middleSpan'])
            W['Upper'] = (zl + 2 * gap, self.upperLE, self.chord, self.span)
        else:
            zl = self.fuselage_bot(yl) + 0.06
            if self.pusher:
                zl = self.fuselage_bot(yl) + 0.02
            if self.id in LOWER_WING_BELOW:
                zl = self.fuselage_bot(yl) - 0.28
            gap = self.g['gap']
            W['Lower'] = (zl, self.lowerLE, self.lchord, self.g['lowerSpan'])
            W['Upper'] = (zl + gap, self.upperLE, self.chord, self.span)
        return W

    def wing_root_x(self, z0, le, ch):
        """Where a wing panel starts: just inside the skin along its whole chord. A wing level with
        the decking (Dr.I middle wing, E.III) stops at the body's side, clear of the cockpit."""
        root = self.W
        for k in range(9):
            f = k / 8
            y = le - f * ch
            deck = self.skin_z(y, 0.0) - 0.06
            root = min(root, max(self.skin_x(y, min(deck, z0 + zz * ch)) for zz in airfoil(f, self.thick)))
        return max(0.0, root - 0.03)

    def build_wings(self, parent):
        W = self.wing_z()
        self.wings = W
        names = list(W.keys())
        # top-most wing top surface & bottom-most wing bottom surface get the primary regions
        topmost = names[-1]
        botmost = names[0]
        objs = []
        for n in names:
            z0, le, ch, sp = W[n]
            if sp <= 0:
                continue
            if n == 'Upper' or self.layout == 'parasol' or self.id in LOWER_WING_BELOW or self.pusher:
                root = 0.0
            else:
                root = self.wing_root_x(z0, le, ch)
            ail = n in ('Upper', 'Main') and self.id != 'fokker_eiii'
            objs += self.build_wing(parent, n, sp, ch, le, z0, root,
                                    0.0 if n == topmost else 0.5, 0.0 if n == botmost else 0.5, ail)
        self.meta['uv_span_ref'] = self.span
        self.meta['uv_chord_ref'] = self.chord
        self.meta['uv_top_wing_chord'] = W[topmost][2]
        self.meta['uv_bottom_wing_chord'] = W[botmost][2]
        self.meta['uv_bottom_wing_span'] = W[botmost][3]
        return objs

    # ------------------------------------------------------------ struts
    def wing_surface_z(self, name, x, y):
        """(upper, lower) heights for parts that meet the wing: each is a little inside its skin."""
        z0, le, ch, sp = self.wings[name]
        f = max(0.0, min(1.0, (le - y) / ch))
        zu, zl = airfoil(f, self.thick)
        dz = abs(x) * math.tan(math.radians(self.g['dihedralDeg']))
        return z0 + dz + zu * ch * 0.8, z0 + dz + zl * ch + 0.012

    def wire(self, wm, a, b, doubled=False):
        """A streamline rigging wire with its turnbuckle near the lower end. Flying wires, which
        carry the lift, were doubled: a second wire 3 cm behind the first."""
        a, b = Vector(a), Vector(b)
        for dy in ((0.0, -0.03) if doubled else (0.0,)):
            o = Vector((0, dy, 0))
            tube(wm, [a + o, b + o], radius=0.004, sides=3)
            d = (b - a)
            lo = a if a.z < b.z else b
            c = lo + d.normalized() * (0.1 if lo is a else -0.1) + o
            cylinder(wm, c, d, 0.008, 0.07, sides=4, r2=0.008)

    def build_struts(self, parent):
        mb = MB(['Wood', 'Metal'])
        wm = MB(['Metal'])
        W = self.wings
        lay = self.layout
        fs, rs = 0.18, 0.68  # spar chord fractions

        def spar_y(name, f):
            z0, le, ch, sp = W[name]
            return le - f * ch

        # Cabane struts: fuselage top -> upper wing centre
        top_name = 'Upper' if 'Upper' in W else 'Main'
        if lay in ('biplane', 'sesquiplane', 'triplane', 'parasol') and not self.pusher:
            for f in (fs, rs):
                yu = spar_y(top_name, f)
                hw = self.fuselage_halfw(yu) * 0.8
                zt = self.skin_z(yu - 0.05, hw) - 0.03
                xw = CABANE_X if lay != 'parasol' else 0.55
                zu = self.wing_surface_z(top_name, xw, yu)[1]
                for s in (-1, 1):
                    strut(mb, (s * hw, yu - 0.05, zt), (s * xw, yu, zu), chord=0.05, thick=0.02, mat=1 if lay != 'parasol' else 0)
        if lay == 'parasol':
            # N-struts from lower longerons to wing
            for f in (fs, rs):
                yu = spar_y('Main', f)
                zb = self.fuselage_bot(yu) + 0.08
                hw = self.skin_x(yu, zb) - 0.015
                zu = self.wing_surface_z('Main', 1.25, yu)[1]
                for s in (-1, 1):
                    strut(mb, (s * hw, yu, zb), (s * 1.25, yu, zu), chord=0.06, thick=0.022, mat=1)
        if lay == 'monoplane':
            # pyramid pylon above cockpit + wires to wings (Eindecker)
            yp = self.upperLE - self.chord * 0.3
            zt = self.fuselage_top(yp)
            apex = (0, yp, zt + 0.65)
            for s in (-1, 1):
                for dy in (0.25, -0.25):
                    strut(mb, (s * 0.2, yp + dy, self.skin_z(yp + dy, 0.2) - 0.02), apex, chord=0.035, thick=0.02, mat=1)
            z0, le, ch, sp = W['Main']
            under = (0, yp, self.fuselage_bot(yp) - 0.45)
            for s in (-1, 1):
                for fx in (0.45, 0.8):
                    for f in (fs, rs):
                        y = spar_y('Main', f)
                        zu, zl = self.wing_surface_z('Main', sp / 2 * fx, y)
                        tube(wm, [apex, (s * sp / 2 * fx, y, zu)], radius=0.0045, sides=3)
                        tube(wm, [under, (s * sp / 2 * fx, y, zl)], radius=0.0045, sides=3)
        # Interplane struts
        if lay in ('biplane', 'sesquiplane', 'triplane'):
            lower = 'Lower'
            upper = 'Upper'
            lsp = W[lower][3] / 2
            stations = [0.82]
            if self.id in TWO_BAY:
                stations = [0.45, 0.85]
            if lay == 'triplane':
                stations = [0.84 if self.id == 'fokker_dri' else 0.8]
            if self.id in BAYS_M:
                stations = [m / lsp for m in BAYS_M[self.id]]
            if self.id in OVERHANG_STRUTS:
                # Raked struts from the last lower-wing strut out to the upper wing's overhang.
                x0 = lsp * stations[-1]
                x1 = x0 + 0.55 * (self.span / 2 - x0)
                for s in (-1, 1):
                    for f in (fs, rs):
                        yl = spar_y(lower, f)
                        yu = spar_y(upper, f)
                        strut(mb, (s * x0, yl, self.wing_surface_z(lower, x0, yl)[1]), (s * x1, yu, self.wing_surface_z(upper, x1, yu)[1]), chord=0.075, thick=0.026, mat=0)
            for s in (-1, 1):
                for st in stations:
                    x = lsp * st
                    if lay == 'sesquiplane':
                        # V-strut: single lower spar point to upper front/rear spars
                        yl = spar_y(lower, 0.35)
                        zl = self.wing_surface_z(lower, x, yl)[0]
                        for f in (fs, rs):
                            yu = spar_y(upper, f)
                            zu = self.wing_surface_z(upper, x + 0.15, yu)[1]
                            strut(mb, (s * x, yl, zl), (s * (x + 0.15), yu, zu), chord=0.07, thick=0.025, mat=0)
                    elif lay == 'triplane':
                        f = 0.4
                        yl = spar_y(lower, f)
                        yu = spar_y(upper, f)
                        zl = self.wing_surface_z(lower, x, yl)[0]
                        zu = self.wing_surface_z(upper, x, yu)[1]
                        wide = 0.26 if self.id == 'fokker_dri' else 0.3
                        strut(mb, (s * x, yl, zl), (s * x, yu, zu), chord=wide, thick=0.03, mat=0)
                    else:
                        pts = []
                        for f in (fs, rs):
                            yl = spar_y(lower, f)
                            yu = spar_y(upper, f)
                            zl = self.wing_surface_z(lower, x, yl)[0]
                            zu = self.wing_surface_z(upper, x, yu)[1]
                            strut(mb, (s * x, yl, zl), (s * x, yu, zu), chord=0.075, thick=0.026, mat=0)
                            pts.append(((s * x, yl, zl), (s * x, yu, zu)))
                            # Steel sockets where the strut meets each spar.
                            for e, dz in (((s * x, yl, zl), 0.02), ((s * x, yu, zu), -0.02)):
                                box(wm, (e[0], e[1], e[2] + dz), (0.05, 0.1, 0.05), mat=0)
                        if self.id in N_STRUTS:
                            strut(mb, pts[0][1], pts[1][0], chord=0.06, thick=0.024, mat=0)
                        if self.id in INTERMEDIATE_STRUTS:
                            xi = x * 0.5
                            for f in (fs, rs):
                                yl = spar_y(lower, f)
                                yu = spar_y(upper, f)
                                zl = self.wing_surface_z(lower, xi, yl)[0]
                                zu = self.wing_surface_z(upper, xi, yu)[1]
                                strut(mb, (s * xi, yl, zl), (s * xi, yu, zu), chord=0.035, thick=0.015, mat=0)
            # Rigging wires (flying + landing wires, crossing in the bay)
            if self.id not in NO_WIRES:
                for s in (-1, 1):
                    inner_x = self.fuselage_halfw(spar_y(lower, 0.3)) if not self.pusher else 0.6
                    xs = [inner_x] + [lsp * st for st in stations]
                    head = CABANE_X if not self.pusher else inner_x  # the first landing wire starts at the cabane
                    for f in (fs, rs):
                        yu = spar_y(upper, f)
                        for a, b in zip(xs[:-1], xs[1:]):
                            # A V-strut's foot is one point on the lower wing, its head 0.15 m outboard.
                            vee = lay == 'sesquiplane'
                            yl, yf = spar_y(lower, f), spar_y(lower, 0.35 if vee else f)
                            bu = b + 0.15 if vee else b
                            la = (s * a, yl, self.wing_surface_z(lower, a, yl)[0])
                            ub = (s * bu, yu, self.wing_surface_z(upper, bu, yu)[1])
                            au = head if a == inner_x else a
                            ua = (s * au, yu, self.wing_surface_z(upper, au, yu)[1])
                            lb = (s * b, yf, self.wing_surface_z(lower, b, yf)[0])
                            self.wire(wm, la, ub, doubled=True)
                            self.wire(wm, ua, lb)
        # Pusher tail booms
        if self.pusher:
            tail_y = self.postY
            # Two-seaters swing a bigger propeller: root the booms outside its disc.
            bx = self.prop_R() + 0.5 if self.two else 1.2
            tx = BOOM_TAIL_X.get(self.id, 0.25)
            zt_tail = 0.25
            for s in (-1, 1):
                for name in ('Upper', 'Lower'):
                    y = spar_y(name, rs)
                    zu, zl = self.wing_surface_z(name, bx, y)
                    z = zl if name == 'Upper' else zu
                    strut(mb, (s * bx, y, z), (s * tx, tail_y + 0.2, zt_tail if name == "Upper" else 0.02), chord=0.06 if self.two else 0.04, thick=0.045 if self.two else 0.03, mat=1)
                # interplane struts at the booms
                for f in (fs, rs):
                    y1 = spar_y('Lower', f)
                    y2 = spar_y('Upper', f)
                    strut(mb, (s * bx, y1, self.wing_surface_z('Lower', bx, y1)[0]), (s * bx, y2, self.wing_surface_z('Upper', bx, y2)[1]), chord=0.06, thick=0.022, mat=0)
                if self.two:
                    # vertical boom struts halfway back, and at the tail
                    for k in (0.5, 1.0):
                        yy = lerp(spar_y('Upper', rs), tail_y + 0.2, k)
                        xx = lerp(bx, tx, k)
                        zu_ = lerp(self.wing_surface_z('Upper', bx, spar_y('Upper', rs))[1], zt_tail, k)
                        zl_ = lerp(self.wing_surface_z('Lower', bx, spar_y('Lower', rs))[0], 0.02, k)
                        strut(mb, (s * xx, yy, zl_), (s * xx, yy, zu_), chord=0.03, thick=0.02, mat=1)
            # boom cross struts
            strut(mb, (-tx, tail_y + 0.2, zt_tail), (tx, tail_y + 0.2, zt_tail), chord=0.03, thick=0.02, mat=1)
            strut(mb, (-tx, tail_y + 0.2, 0.02), (tx, tail_y + 0.2, 0.02), chord=0.03, thick=0.02, mat=1)
        if self.id in LOWER_WING_BELOW:
            # Bristol: lower wing hangs below fuselage on short struts
            for f in (fs, rs):
                y = spar_y('Lower', f)
                zb = self.skin_z(y, 0.35, top=False)
                zl = self.wing_surface_z('Lower', 0.35, y)[0]
                for s in (-1, 1):
                    strut(mb, (s * 0.35, y, zb + 0.03), (s * 0.35, y, zl), chord=0.05, thick=0.02, mat=1)
        objs = [mb.build('Struts', parent, smooth=False)]
        if wm.f:
            objs.append(wm.build('Wires', parent, smooth=False))
        return objs

    # ------------------------------------------------------------ tail
    def tail_outlines(self):
        ts = self.g['tailShape']
        hs = self.tailSpan / 2
        hinge = self.postY
        stabLE = hinge + self.stabChord
        eTE = hinge - self.elevChord
        n = 8
        # Horizontal stabiliser (right half outline in x,y from root LE -> tip -> root hinge)
        if ts == 'triangular' or ts == 'comma':
            stab = [(0, stabLE)] + [(hs * 0.92 * k / n, stabLE - (stabLE - hinge) * (k / n) ** 1.3) for k in range(1, n + 1)] + [(0, hinge)]
            stab = [(0, stabLE), (hs * 0.92, hinge + 0.04), (hs * 0.92, hinge), (0, hinge)]
            if ts == 'comma':
                stab = [(0, stabLE)] + [(hs * 0.88 * math.sin(math.pi / 2 * k / n), stabLE - (stabLE - hinge) * (1 - math.cos(math.pi / 2 * k / n))) for k in range(1, n + 1)] + [(0, hinge)]
        elif ts == 'squared':
            stab = [(0, stabLE), (hs * 0.8, stabLE - 0.06), (hs * 0.95, hinge + 0.12), (hs * 0.95, hinge), (0, hinge)]
        else:  # rounded
            stab = [(0, stabLE)] + [(hs * 0.95 * math.sin(math.pi / 2 * k / n), hinge + (stabLE - hinge) * math.cos(math.pi / 2 * k / n)) for k in range(1, n + 1)] + [(0, hinge)]
        # Elevator (full span, both halves), with a cut-out for the rudder
        ec = 0.07
        if ts == 'squared':
            half_e = [(hs * 0.95, hinge), (hs * 0.95, eTE + 0.1), (hs * 0.85, eTE)]
        else:
            half_e = [(hs * 0.95 * math.cos(math.pi / 2 * k / n * 0.9), hinge - self.elevChord * math.sin(math.pi / 2 * k / n)) for k in range(0, n + 1)]
            half_e[0] = (hs * 0.95, hinge)
        elev = [(ec, hinge)] + half_e + [(ec, eTE)]
        elev_full = elev + [(-x, y) for x, y in reversed(elev)]
        return stab, elev_full, stabLE, eTE

    def build_tail(self, parent):
        stab, elev, stabLE, eTE = self.tail_outlines()
        hinge = self.postY
        zt = self.fuselage_top(hinge) - 0.02 if not self.pusher else 0.25
        tail_chord = stabLE - eTE
        hs = self.tailSpan / 2
        uvh = lambda p: (0.5 + p[0] / self.tailSpan, 0.5 + 0.5 * (stabLE - p[1]) / tail_chord)
        objs = []
        for side in (1, -1):
            mb = MB(['Livery_Tail'])
            outline = [(side * x, y, zt) for x, y in stab]
            if side < 0:
                outline.reverse()
            plate(mb, outline, 'z', 0.035, uvh)
            objs.append(mb.build(f'Stabilizer_{"R" if side > 0 else "L"}', parent, smooth=False, recalc=True))
        em = MB(['Livery_Tail'])
        plate(em, [(x, y, zt) for x, y in elev], 'z', 0.03, uvh)
        objs.append(em.build('Elevator', parent, origin=(0, hinge, zt), smooth=False, recalc=True))
        # Vertical: fin + rudder in (y, z)
        ts = self.g['tailShape']
        rc = self.rudderChord
        rh = max(0.75, min(1.25, 0.1 * self.span + (0.1 if self.two else 0.0)))
        zb = self.fuselage_bot(hinge) if not self.pusher else -0.15
        ztop = zt + rh * 0.95
        rud = []
        n = 10
        if ts == 'comma':
            # Fokker comma: no fin, balanced rounded rudder
            cx, cz, r = hinge - rc * 0.35, zt + rh * 0.55, rh * 0.48
            rud = [(hinge + 0.02, zb + 0.05)]
            for k in range(n + 1):
                a = -math.pi * 0.35 + math.pi * 1.5 * k / n
                rud.append((cx - math.cos(a) * rc * 0.9 * (0.9 if a < math.pi / 2 else 1.25), cz + math.sin(a) * r))
            rud = [(hinge + 0.02, zb + 0.05), (hinge - rc * 0.9, zb + 0.1), (hinge - rc * 1.0, zt + rh * 0.35)] + \
                  [(hinge - rc * 0.45 + math.cos(math.pi * k / n) * -rc * 0.55, zt + rh * 0.55 + math.sin(math.pi * k / n) * rh * 0.42) for k in range(n + 1)] + \
                  [(hinge + 0.12, zt + rh * 0.5), (hinge + 0.05, zt)]
            fin = None
        else:
            if ts == 'triangular':
                rud = [(hinge, zb + 0.05), (hinge - rc * 0.8, zb + 0.12)] + [(hinge - rc * 0.55 - rc * 0.45 * math.cos(math.pi / 2 * k / n), zt + (rh * 0.9) * math.sin(math.pi / 2 * k / n)) for k in range(n + 1)] + [(hinge + 0.08, zt + rh * 0.95), (hinge, zt + rh * 0.5)]
                fin = [(hinge, zt), (hinge + 0.55, zt), (hinge, zt + rh * 0.5)]
            elif ts == 'squared':
                rud = [(hinge, zb + 0.02), (hinge - rc, zb + 0.08), (hinge - rc, zt + rh * 0.75), (hinge - rc * 0.8, ztop), (hinge, ztop)]
                fin = [(hinge, zt), (hinge + 0.9, zt), (hinge + 0.25, zt + rh * 0.55), (hinge, ztop - 0.02)]
            else:
                rud = [(hinge, zb + 0.03), (hinge - rc * 0.85, zb + 0.08)] + [(hinge - rc * math.cos(math.pi / 2 * k / n) * 0.95, zt + rh * 0.35 + (ztop - zt - rh * 0.35) * math.sin(math.pi / 2 * k / n)) for k in range(n + 1)] + [(hinge, ztop)]
                fl = 0.55 + 0.05 * self.span / 8
                fin = [(hinge, zt), (hinge + fl, zt)] + [(hinge + fl * math.cos(math.pi / 2 * k / 6), zt + (ztop - zt) * 0.97 * math.sin(math.pi / 2 * k / 6) ** 0.8) for k in range(1, 7)]
        zs = [p[1] for p in rud] + ([p[1] for p in fin] if fin else [])
        zmin, zmax = min(zs), max(zs)
        fin_front = max(p[0] for p in fin) if fin else hinge
        rud_back = min(p[0] for p in rud)
        rud_front = max(p[0] for p in rud)
        vh = lambda z: 0.5 * (zmax - z) / (zmax - zmin)
        if fin:
            fm = MB(['Livery_Tail'])
            plate(fm, [(0, y, z) for y, z in fin], 'x', 0.035, lambda p: (0.4 * (fin_front - p[1]) / max(0.01, fin_front - hinge), vh(p[2])))
            objs.append(fm.build('Fin', parent, smooth=False, recalc=True))
        rm = MB(['Livery_Tail'])
        plate(rm, [(0, y, z) for y, z in rud], 'x', 0.035, lambda p: (0.4 + 0.6 * (rud_front - p[1]) / max(0.01, rud_front - rud_back), vh(p[2])))
        objs.append(rm.build('Rudder', parent, origin=(0, hinge, zt), smooth=False, recalc=True))
        self.meta.update({
            'uv_tail_span': self.tailSpan, 'uv_tail_chord': tail_chord,
            'uv_rudder_chord': rud_front - rud_back, 'uv_fin_chord': (fin_front - hinge) if fin else 0.0,
            'uv_vtail_height': zmax - zmin,
        })
        self.skid_y = hinge + 0.15
        self.skid_ztop = self.fuselage_bot(hinge + 0.15) if not self.pusher else -0.1
        return objs

    # ------------------------------------------------------------ engine / prop
    def nacelle(self):
        """Shared body-frame nacelle data, converted to Blender's forward +Y / up +Z."""
        n = self.g['nacelle']
        length, R = n['length'], n['radius']
        z0l = self.wings['Lower'][0]
        zl = z0l + self.nac_x * math.tan(math.radians(self.g['dihedralDeg']))
        y0 = -n['centerZ'] + length / 2
        return {'z': n['centerY'], 'zl': zl, 'y0': y0, 'y1': y0 - length, 'R': R, 'pusher': n['pusher'], 'len': length}

    def build_nacelles(self, parent):
        n = self.nacelle()
        R, zc, y0, y1 = n['R'], n['z'], n['y0'], n['y1']
        if n['pusher']:
            prof = [(0.0, 0.3), (0.06, 0.72), (0.18, 0.95), (0.35, 1.0), (0.7, 0.95), (0.9, 0.78), (1.0, 0.5)]
        else:
            prof = [(0.0, 0.9), (0.04, 0.97), (0.15, 1.0), (0.55, 0.96), (0.8, 0.72), (0.93, 0.45), (1.0, 0.22)]
        N = 12
        mercedes = self.spec['nation'] == 'germany'  # exposed Mercedes D.IVa heads
        objs = []
        for side, s in (('L', -1), ('R', 1)):
            cx = s * self.nac_x
            mb = MB(['Livery_Cowling', 'Metal'])
            rings, uvs = [], []
            for t, f in prof:
                y = y0 - t * (y0 - y1)
                rings.append([(cx + R * f * math.sin(TAU * j / N), y, zc + R * 1.12 * f * math.cos(TAU * j / N)) for j in range(N)])
                uvs.append([(j / N, t) for j in range(N + 1)])
            idx = loft(mb, rings, closed=True, uvs=uvs)
            for k, ring_i in ((0, idx[0]), (len(idx) - 1, idx[-1])):
                y = rings[k][0][1]
                c = mb.vert((cx, y + (0.08 if k == 0 and n['pusher'] else 0.0), zc))
                for j in range(N):
                    a, b = ring_i[j], ring_i[(j + 1) % N]
                    mb.face([c, b, a] if k == 0 else [c, a, b], None, 0)
            top = zc + R * 1.12

            def nacelle_z(y, dx, sgn):
                """Nacelle skin at (cx + dx, y), above (sgn 1) or below (-1) its centre line: (dx, z), dx held on the nacelle."""
                t = max(0.0, min(1.0, (y0 - y) / (y0 - y1)))
                k = max(i for i in range(len(prof) - 1) if prof[i][0] <= t)
                r = R * lerp(prof[k][1], prof[k + 1][1], (t - prof[k][0]) / (prof[k + 1][0] - prof[k][0]))
                dx = math.copysign(min(abs(dx), 0.7 * r), dx)
                return dx, zc + sgn * 1.12 * math.sqrt(r * r - dx * dx) * math.cos(math.pi / N)

            if not n['pusher']:
                # Radiator block across the nacelle front, ahead of the propeller shaft.
                box(mb, (cx, y0 + 0.03, zc + R * 0.15), (R * 1.5, 0.08, R * 1.6), mat=1)
            else:
                # Gotha: radiator standing on the nacelle's front, exhaust stubs.
                box(mb, (cx, y0 - 0.45, top + 0.22), (R * 1.2, 0.12, 0.42), mat=1)
            if mercedes:
                for k in range(6):
                    y = y0 - (0.35 if n['pusher'] else 0.5) - k * 0.2
                    box(mb, (cx, y, top - 0.02), (0.13, 0.12, 0.14), mat=1)
                pts = []
                for k in range(6):
                    dx, zz = nacelle_z(y0 - 0.45 - k * 0.2, R * 0.62, 1)
                    pts.append((cx + s * dx, y0 - 0.45 - k * 0.2, zz + 0.02))
                tube(mb, pts + [(pts[-1][0] + s * 0.1, pts[-1][1] - 0.3, pts[-1][2] + 0.25)], radius=0.035, sides=6, mat=1)
            else:
                # Rolls-Royce Eagle: cowled, with short exhaust stacks each side.
                for sx in (-1, 1):
                    for k in range(3):
                        cylinder(mb, (cx + sx * R * 0.92, y0 - 0.9 - k * 0.35, zc + R * 0.5), (sx * 0.3, -0.4, 1), 0.035, 0.35, sides=6, mat=1)
            # Bearers down to the lower wing and up to the upper wing, at the spars.
            for f in (0.18, 0.68):
                for name, sgn in (('Lower', -1), ('Upper', 1)):
                    wz, wle, wch, _ = self.wings[name]
                    yy = wle - f * wch
                    if not (y1 - 0.05 <= yy <= y0 + 0.05):
                        continue
                    zu, zlw = self.wing_surface_z(name, cx, yy)
                    end = zu if name == 'Lower' else zlw
                    for dx in (-0.22, 0.22):
                        fx, fz = nacelle_z(yy, dx, sgn)
                        strut(mb, (cx + fx, yy, fz - sgn * 0.03), (cx + dx * 1.3, yy, end), chord=0.05, thick=0.022, mat=1)
            objs.append(mb.build(f'Engine_{side}', parent, smooth=True, sharp_angle=40))
        self.meta['nacelle_offset_x'] = self.nac_x
        return objs

    def build_engine(self, parent, prop):
        if self.twin:
            return self.build_nacelles(parent)
        prop = prop[0]
        objs = []
        if self.pusher and not self.rotary:
            # inline engine at the back of the nacelle (Beardmore, Renault)
            y = self.nacelleEnd + 0.3
            mb = MB(['Metal', 'Livery_Cowling'])
            top = self.fuselage_top(y)
            box(mb, (0, y, 0.05), (0.5, 0.75, 0.5), mat=0)
            box(mb, (0, y - 0.05, top + 0.08), (0.34, 0.6, 0.26), mat=0)  # cylinder block over the nacelle line
            if self.id == 'fe2b':
                # radiator behind the pilot, standing up over the engine
                box(mb, (0, y + 0.45, top + 0.25), (0.62, 0.1, 0.61), mat=0)
                for s in (-1, 1):
                    tube(mb, [(s * 0.15, y - 0.2, top + 0.16), (s * 0.3, y - 0.45, top + 0.55)], radius=0.035, sides=6)
            else:
                # air-cooled V-8: cowled fan shroud and short exhaust stacks
                cylinder(mb, (0, y + 0.42, 0.1), (0, 1, 0), 0.3, 0.12, sides=14, mat=1)
                for s in (-1, 1):
                    for k in range(4):
                        yy = y + 0.25 - k * 0.15
                        cylinder(mb, (s * 0.17, yy, top + 0.27), (s * 0.2, 0, 1), 0.025, 0.2, sides=6)
            objs.append(mb.build('Engine', parent, smooth=False))
            return objs
        if self.pusher:
            # rotary at the back of the nacelle
            y = self.nacelleEnd - 0.05
            mb = MB(['Metal'])
            cylinder(mb, (0, y, 0.05), (0, 1, 0), 0.14, 0.2, sides=12)
            for k in range(9):
                a = TAU * k / 9
                cylinder(mb, (math.sin(a) * 0.26, y, 0.05 + math.cos(a) * 0.26), (math.sin(a), 0, math.cos(a)), 0.06, 0.26, sides=8)
            objs.append(mb.build('RotaryEngine', prop, smooth=True, sharp_angle=40))
            return objs
        if self.rotary:
            R = self.Rc
            y0 = self.noseY - 0.02
            cl = self.cowlLen
            mb = MB(['Livery_Cowling'])
            rings, uvs = [], []
            # The lip rolls round a quarter circle from the opening to the full radius: seen from the
            # cockpit, a few straight steps there read as a polygon.
            lip = 0.11
            prof = [(y0, R * 0.7), (y0 + 0.008, R * 0.76)]
            prof += [(y0 - lip + lip * math.cos(a), R - lip * 1.05 * (1 - math.sin(a)) * (R * 0.3 / lip)) for a in [math.pi / 2 * k / 6 for k in range(7)]][1:]
            prof += [(y0 - cl * 0.6, R * 1.0), (y0 - cl, R * 0.98)]
            N = 40
            zc = 0.0
            for (y, r) in prof:
                rings.append([(r * math.sin(TAU * j / N), y, zc + r * math.cos(TAU * j / N)) for j in range(N)])
                uvs.append([(j / N, (y0 - y) / cl) for j in range(N + 1)])
            loft(mb, rings, closed=True, uvs=uvs)
            objs.append(mb.build('Cowling', parent, smooth=True, sharp_angle=50))
            # inner dark engine face + rotating cylinders
            em = MB(['Metal'])
            cylinder(em, (0, y0 - 0.2, 0), (0, 1, 0), 0.13, 0.22, sides=12)
            for k in range(9):
                a = TAU * k / 9
                cylinder(em, (math.sin(a) * (0.13 + R * 0.28), y0 - 0.18, math.cos(a) * (0.13 + R * 0.28)), (math.sin(a), 0, math.cos(a)), 0.055, R * 0.56, sides=8)
            objs.append(em.build('RotaryEngine', prop, smooth=True, sharp_angle=40))
            # Cooling fins round each cylinder, the pushrod ahead of it and its induction pipe
            # behind, from the crankcase: what shows through the cowling's open bottom.
            rd = MB(['Metal'])
            r0 = 0.13
            for k in range(9):
                a = TAU * k / 9
                e = Vector((math.sin(a), 0, math.cos(a)))
                for q in (0.3, 0.5, 0.7):
                    c = Vector((0, y0 - 0.18, 0)) + e * (r0 + R * 0.56 * q)
                    cylinder(rd, c, e, 0.068, 0.008, sides=8, cap=False)
                head = Vector((0, y0 - 0.18, 0)) + e * (r0 + R * 0.53)
                tube(rd, [Vector((0, y0 - 0.1, 0)) + e * 0.1, head + Vector((0, 0.06, 0))], radius=0.006, sides=3)
                tube(rd, [Vector((0, y0 - 0.3, 0)) + e * 0.09, head + Vector((0, -0.07, 0)) - e * 0.03], radius=0.012, sides=4)
            rd.build('RotaryDetail', prop, smooth=True, sharp_angle=40)
            # back plate so you can't see into the fuselage
            bp = MB(['Metal'])
            cylinder(bp, (0, y0 - cl + 0.03, 0), (0, 1, 0), R * 0.96, 0.02, sides=16)
            objs.append(bp.build('Firewall', parent, smooth=False))
        else:
            mb = MB(['Metal', 'Livery_Cowling'])
            y0 = self.noseY
            rad = RADIATOR_FRONT.get(self.id)
            w, top, bot, _, _ = self.profile(0.0)
            if rad == 'box':
                box(mb, (0, y0 + 0.01, (top + bot) / 2), (w * 1.9, 0.06, (top - bot) * 0.92), mat=0)
            elif rad == 'round':
                cylinder(mb, (0, y0 + 0.01, 0), (0, 1, 0), max(self.W, self.H) * 0.47, 0.05, sides=20, mat=0)
            if self.id in EXPOSED_HEADS:
                ed = MB(['Metal', 'Rubber'])
                heads = []
                for k in range(6):
                    y = y0 - 0.15 - k * 0.14
                    box(mb, (0.0, y, self.fuselage_top(y) + 0.035), (0.13, 0.11, 0.15), mat=0)
                    heads.append((y, self.fuselage_top(y) + 0.11))
                    zt = self.fuselage_top(y) + 0.11
                    # A rocker crosses the centre line: where the pilot's line of aim passes that low
                    # over the heads (the Albatros C.III), it is left off.
                    rocker = zt + 0.045 < self.aim_z(y) - (y - self.pilot_eye()[1]) * math.tan(math.radians(0.25))
                    for dy in (-0.025, 0.025):
                        cylinder(ed, (0.035, y + dy, zt + 0.018), (0, 0, 1), 0.013, 0.036, sides=6)
                        if rocker:
                            slab(ed, (-0.04, y + dy, zt + 0.04), (0.045, y + dy, zt + 0.04), (0, 1, 0), 0.012, 0.01)
                    tube(ed, [(-0.061, y + 0.03, zt - 0.075), (-0.061, y + 0.03, zt - 0.015)], radius=0.004, sides=3, mat=1)
                # the camshaft housing along the heads, and the vertical shaft that drives it
                cylinder(ed, (-0.04, (heads[0][0] + heads[-1][0]) / 2, heads[0][1] + 0.02), (0, 1, 0), 0.022, heads[0][0] - heads[-1][0] + 0.1, sides=8)
                cylinder(ed, (-0.04, heads[-1][0] - 0.07, heads[-1][1] - 0.06), (0, 0, 1), 0.02, 0.14, sides=6)
                ed.build('EngineDetail', parent, smooth=True, sharp_angle=40)
                # exhaust manifold (right side), lying along the cowling
                yy = [y0 - 0.1 - k * 0.14 for k in range(6)]
                pts = []
                for y in yy:
                    zc = lerp(self.fuselage_bot(y), self.fuselage_top(y), 0.8)
                    pts.append((self.skin_x(y, zc) + 0.02, y, zc))
                tail = yy[-1] - 0.25
                tube(mb, pts + [(self.skin_x(tail, pts[-1][2]) + 0.06, tail, pts[-1][2] - 0.02)], radius=0.035, sides=6)
            else:
                # exhaust stubs both sides
                for s in (-1, 1):
                    for k in range(4 if self.id != 'spad_xiii' else 1):
                        y = y0 - 0.2 - k * 0.13
                        x = s * (self.fuselage_halfw(y) + 0.02)
                        z = (self.fuselage_top(y) + self.fuselage_bot(y)) / 2
                        cylinder(mb, (x, y, z), (s * 0.3, -1, -0.4), 0.025, 0.25 if self.id != 'spad_xiii' else 0.8, sides=6)
            if self.id in EXHAUST_STACKS:
                for s in (-1, 1):
                    tube(mb, [(s * 0.3, y0 - 0.3, self.skin_z(y0 - 0.3, 0.3) - 0.04), (s * 0.35, y0 - 0.5, self.fuselage_top(y0) + 1.3)], radius=0.05, sides=6)
            if self.id in WING_RADIATOR and 'Upper' in self.wings:
                z0, le, ch, sp = self.wings['Upper']
                box(mb, (0.3, le - ch * 0.35, z0 + 0.02), (0.55, 0.45, 0.07), mat=0)
            if mb.f:
                objs.append(mb.build('Engine', parent, smooth=False))
        return objs

    def prop_R(self):
        R = 1.3 if not self.two else 1.45
        if self.id in ('fokker_eiii', 'nieuport_11', 'sopwith_pup'):
            R = 1.25
        return PROP_RADIUS.get(self.id, R)

    def build_propeller(self, parent):
        """Returns the propeller pivots: ['Propeller'], or ['Propeller_L', 'Propeller_R'] on a twin."""
        if self.twin:
            n = self.nacelle()
            props = []
            for side, s in (('L', -1), ('R', 1)):
                if n['pusher']:
                    hub = (s * self.nac_x, n['y1'] - 0.14, n['z'])
                else:
                    hub = (s * self.nac_x, n['y0'] + 0.14, n['z'])
                # Handed propellers: the engines turn opposite ways, so neither swings the aircraft.
                props.append(self._propeller(parent, f'_{side}', hub, (-1 if n['pusher'] else 1) * s))
            self.meta['prop_hubs'] = [[p['hub'][0], p['hub'][2], -p['hub'][1]] for p in props]
            self.meta['prop_radius'] = self.prop_R()
            self.meta['prop_hub'] = self.meta['prop_hubs'][1]
            return [p['obj'] for p in props]
        if self.pusher:
            hub = (0, self.nacelleEnd - 0.25, 0.05)
            direction = -1
        else:
            hub = (0, self.noseY + 0.12, 0.0)
            direction = 1
        p = self._propeller(parent, '', hub, direction)
        self.meta['prop_radius'] = self.prop_R()
        self.meta['prop_hub'] = [hub[0], hub[2], -hub[1]]
        return [p['obj']]

    def _propeller(self, parent, suffix, hub, direction):
        R = self.prop_R()
        prop = empty('Propeller' + suffix, hub, parent)
        mb = MB(['Wood', 'Metal', 'Livery_Accent'])
        for blade in (1, -1):
            rings = []
            n = 9
            for i in range(n + 1):
                q = i / n
                r = 0.08 + (R - 0.08) * q
                c = (0.06 + 0.16 * math.sin(math.pi * min(1, q * 1.15) * 0.85)) * (1 - 0.6 * q ** 6)
                t = 0.045 * (1 - q) + 0.012
                beta = math.atan2(2.3, TAU * max(r, 0.15))
                sec = [(0.5, 0), (0.2, 0.5), (-0.3, 0.45), (-0.5, 0), (-0.3, -0.35), (0.2, -0.3)]
                ring = []
                for a, b in sec:
                    ca, cb = a * c, b * t
                    # rotate section by pitch angle: chord in the (x, y) plane
                    x = ca * math.cos(beta) * direction
                    y = ca * math.sin(beta) + cb * math.cos(beta)
                    y += 0
                    ring.append((x * blade, y, blade * r))
                rings.append(ring)
            loft(mb, rings, closed=True, mats=lambda i, j: 0, cap_end=True)
        if self.id in FOUR_BLADES:
            # Second pair of blades, a quarter turn round the shaft (+Y).
            nv, nf = len(mb.v), len(mb.f)
            base = [mb.vert((z, y, -x)) for x, y, z in mb.v[:nv]]
            for k in range(nf):
                mb.face([base[i] for i in mb.f[k]], mb.fuv[k], mb.fm[k])
        cylinder(mb, (0, 0, 0), (0, 1, 0), 0.08, 0.18, sides=10, mat=1)
        # Hub plates either side of the boss, and the six bolts that clamp the blades between them.
        for y in ((-0.075,) if self.id in SPINNER else (-0.075, 0.075)):
            cylinder(mb, (0, y, 0), (0, 1, 0), 0.105, 0.014, sides=12, mat=1)
        for k in range(6):
            a = TAU * (k + 0.5) / 6
            cylinder(mb, (0.075 * math.sin(a), 0.0, 0.075 * math.cos(a)), (0, 1, 0), 0.009, 0.178, sides=4, mat=1)
        if self.id in SPINNER:
            # Rings spaced evenly round the profile's curve, not along the axis, so the round nose
            # has as many facets as its flank; the pilot sees it all the time.
            rings = []
            for k in range(10):
                a = (math.pi / 2) * k / 9
                q, r = math.sin(a), 0.21 * math.cos(a) + 0.001
                rings.append([(r * math.sin(TAU * j / 20), -0.08 + q * 0.32, r * math.cos(TAU * j / 20)) for j in range(20)])
            loft(mb, rings, closed=True, mats=lambda i, j: 2, cap_start=True)
        verts = [(x + hub[0], y + hub[1], z + hub[2]) for x, y, z in mb.v]
        mb.v = verts
        mb.build('PropBlades' + suffix, prop, smooth=True, sharp_angle=50)
        return {'obj': prop, 'hub': hub}

    # ------------------------------------------------------------ gear
    def wheel(self, wh, cx, axleY, axleZ, r, width=0.13, N=16):
        hw = width / 2
        rings = []
        for dx, rr in ((-hw, r * 0.55), (-hw, r * 0.88), (-hw * 0.77, r), (hw * 0.77, r), (hw, r * 0.88), (hw, r * 0.55)):
            rings.append([(cx + dx, axleY + rr * math.sin(TAU * j / N), axleZ + rr * math.cos(TAU * j / N)) for j in range(N)])
        loft(wh, rings, closed=True, mats=lambda i, j: 0)
        for dx in (-hw - 0.001, hw + 0.001):
            c = wh.vert((cx + dx * 1.08, axleY, axleZ))
            ring = [wh.vert((cx + dx, axleY + r * 0.56 * math.sin(TAU * j / N), axleZ + r * 0.56 * math.cos(TAU * j / N))) for j in range(N)]
            for j in range(N):
                wh.face([c, ring[j], ring[(j + 1) % N]], None, 1)

    def build_twin_gear(self, parent):
        """Pairs of wheels under each engine nacelle, on V struts from the lower wing."""
        mb = MB(['Metal', 'Wood'])
        wh = MB(['Rubber', 'Livery_Accent'])
        contacts = self.g['gearContacts']
        ax, wheel_bottom, body_z = contacts['main']
        r = {'handley_page_o400': 0.55, 'gotha_gv': 0.5}.get(self.id, 0.45)
        axleY = -body_z
        axleZ = wheel_bottom + r
        for s in (-1, 1):
            for dx in (-0.32, 0.32):
                self.wheel(wh, s * ax + dx, axleY, axleZ, r, 0.15, N=12)
            cylinder(mb, (s * ax, axleY, axleZ), (1, 0, 0), 0.03, 0.8, sides=6)
            for sx in (-0.3, 0.3):
                x = s * ax + sx
                _, le, ch, _ = self.wings['Lower']
                for dy in (0.55, -0.6):
                    # The axle can sit ahead of the wing: both legs still rake back to its spars.
                    y = max(le - ch * 0.8, min(le - ch * 0.12, axleY + dy))
                    zw = self.wing_surface_z('Lower', x, y)[1]
                    strut(mb, (x, y, zw), (s * ax + sx * 0.2, axleY, axleZ + 0.03), chord=0.06, thick=0.035, mat=0)
        skidX, skid_bottom, skidBodyZ = contacts['tail']
        skidY = -skidBodyZ
        top = self.skid_ztop
        strut(mb, (skidX, skidY + 0.45, top + 0.02), (skidX, skidY, skid_bottom), chord=0.07, thick=0.04, mat=1)
        self.contacts = {
            'Contact_WheelL': (-ax, axleY, wheel_bottom),
            'Contact_WheelR': (ax, axleY, wheel_bottom),
            'Contact_Skid': (skidX, skidY, skid_bottom),
        }
        return [mb.build('Undercarriage', parent, smooth=False), wh.build('Wheels', parent, smooth=True, sharp_angle=50)]

    def build_gear(self, parent):
        if self.twin:
            return self.build_twin_gear(parent)
        mb = MB(['Metal', 'Wood'])
        wh = MB(['Rubber', 'Livery_Accent'])
        r = 0.33 if not self.two else 0.38
        track = self.g['wheelTrack']
        axleY = self.lowerLE + 0.25 if not self.pusher else self.upperLE - 0.1
        yb = self.fuselage_bot(axleY)
        gearH = 0.62 if not self.two else 0.78
        if self.id in LOWER_WING_BELOW:
            gearH = 0.85
        axleZ = yb - gearH
        hw = self.fuselage_halfw(axleY) * 0.8 if not self.pusher else 0.25
        ax = track / 2
        for s in (-1, 1):
            for dy in (0.45, -0.45):
                zl = self.skin_z(axleY + dy, hw, top=False) + 0.03
                strut(mb, (s * hw, axleY + dy, zl), (s * ax * 0.55, axleY, axleZ + 0.02), chord=0.05, thick=0.03, mat=0)
            # wheel
            cx = s * ax
            N = 16
            rings = []
            for k, (dx, rr) in enumerate(((-0.065, r * 0.55), (-0.065, r * 0.88), (-0.05, r), (0.05, r), (0.065, r * 0.88), (0.065, r * 0.55))):
                rings.append([(cx + dx, axleY + rr * math.sin(TAU * j / N), axleZ + rr * math.cos(TAU * j / N)) for j in range(N)])
            loft(wh, rings, closed=True, mats=lambda i, j: 0)
            for dx in (-0.066, 0.066):
                c = wh.vert((cx + dx * 1.08, axleY, axleZ))
                ring = [wh.vert((cx + dx, axleY + r * 0.56 * math.sin(TAU * j / N), axleZ + r * 0.56 * math.cos(TAU * j / N))) for j in range(N)]
                for j in range(N):
                    wh.face([c, ring[j], ring[(j + 1) % N]], None, 1)
        cylinder(mb, (0, axleY, axleZ), (1, 0, 0), 0.025, track, sides=6)
        if self.id in AXLE_WING:
            box(mb, (0, axleY - 0.1, axleZ), (track * 0.85, 0.42, 0.06), mat=1)
        if self.id in NOSE_WHEEL:
            # small anti-noseover wheel under the nacelle nose (F.E.2b oleo undercarriage)
            ny = self.noseY - 0.35
            nb = self.fuselage_bot(ny)
            nz = axleZ + 0.12
            nr = 0.17
            strut(mb, (0, ny + 0.2, nb + 0.02), (0, ny + 0.45, nz + nr * 0.3), chord=0.05, thick=0.03, mat=0)
            strut(mb, (0, axleY + 0.4, yb + 0.02), (0, ny + 0.45, nz + nr * 0.3), chord=0.05, thick=0.03, mat=0)
            N = 12
            rings = []
            for dx, rr in ((-0.04, nr * 0.6), (-0.035, nr), (0.035, nr), (0.04, nr * 0.6)):
                rings.append([(dx, ny + 0.45 + rr * math.sin(TAU * j / N), nz + rr * math.cos(TAU * j / N)) for j in range(N)])
            loft(wh, rings, closed=True, mats=lambda i, j: 0, cap_start=True, cap_end=True)
        if self.id in FOUR_WHEEL:
            # Voisin quadricycle: a second pair of wheels under the nacelle nose.
            fy = self.noseY - 0.7
            for s in (-1, 1):
                self.wheel(wh, s * ax * 0.85, fy, axleZ + 0.04, r * 0.92)
                for dy in (0.25, -0.35):
                    foot = self.skin_z(fy + dy, 0.2, top=False) + 0.03
                    strut(mb, (s * 0.2, fy + dy, foot), (s * ax * 0.55, fy, axleZ + 0.06), chord=0.05, thick=0.03, mat=0)
            cylinder(mb, (0, fy, axleZ + 0.04), (1, 0, 0), 0.025, track * 0.85, sides=6)
        # tail skid
        skidY = self.skid_y
        ground_angle = math.radians(11)
        wheel_bottom = axleZ - r
        skid_bottom = wheel_bottom + (axleY - skidY) * math.tan(ground_angle)
        top = self.skid_ztop
        if skid_bottom > top - 0.08:
            skid_bottom = top - 0.08
        skid_foot = (0, skidY + 0.25, top + 0.02) if not self.pusher else (0, self.postY + 0.2, 0.02)
        strut(mb, skid_foot, (0, skidY - 0.1, skid_bottom), chord=0.05, thick=0.03, mat=1)
        if self.id == 'fokker_dri' and 'Lower' in self.wings:
            z0, le, ch, sp = self.wings['Lower']
            for s in (-1, 1):
                x = sp / 2 * 0.93
                ends = [self.wing_surface_z('Lower', x, le - d)[1] for d in (0.1, 0.7)]
                tube(mb, [(s * x, le - 0.1, ends[0]), (s * x, le - 0.35, z0 - 0.22), (s * x, le - 0.7, ends[1])], radius=0.018, sides=5)
        objs = [mb.build('Undercarriage', parent, smooth=False), wh.build('Wheels', parent, smooth=True, sharp_angle=50)]
        # Shock cord bound round axle and leg at each vee, axle nuts, and the skid's steel shoe.
        gd = MB(['Metal', 'Fittings'])
        gd.fill[1] = FIT_CLOTH
        for s in (-1, 1):
            cx = s * ax * 0.55
            for k in range(5):
                x = cx + s * (k - 2) * 0.016
                ring = [(x, axleY + 0.027 * math.sin(a), axleZ + 0.027 * math.cos(a)) for a in [j * TAU / 6 for j in range(6)]]
                tube(gd, ring, radius=0.0045, sides=3, closed_path=True, mat=1)
            cylinder(gd, (s * (ax + 0.058), axleY, axleZ), (1, 0, 0), 0.028, 0.02, sides=6, mat=0)
        sk = (0, skidY - 0.1, skid_bottom)
        slab(gd, (0, sk[1] + 0.12, sk[2] + 0.02), (0, sk[1] - 0.02, sk[2] + 0.005), (1, 0, 0), 0.04, 0.012, mat=0)
        objs.append(gd.build('GearDetail', parent, smooth=False))
        self.contacts = {
            'Contact_WheelL': (-ax, axleY, wheel_bottom),
            'Contact_WheelR': (ax, axleY, wheel_bottom),
            'Contact_Skid': (0, skidY - 0.1, skid_bottom),
        }
        return objs

    # ------------------------------------------------------------ guns
    def gun_mesh(self, mb, gtype, muzzle, length, mat=0, drum=False):
        mx, my, mz = muzzle
        if gtype in ('vickers', 'spandau'):
            # Stepped jacket ends and a chamfered receiver read at pilot distance,
            # instead of a smooth pipe disappearing into a square breech block.
            jacket = []
            for along, radius in ((-0.7, 0.039), (-0.675, 0.047), (-0.025, 0.047), (0.0, 0.037)):
                jacket.append([(mx + radius * math.sin(TAU * j / 12), my + length * along,
                                mz + radius * math.cos(TAU * j / 12)) for j in range(12)])
            loft(mb, jacket, mats=lambda i, j: mat, cap_start=True, cap_end=True, cap_mat=mat)
            section = [(-0.72, -1), (0.72, -1), (1, -0.72), (1, 0.72),
                       (0.72, 1), (-0.72, 1), (-1, 0.72), (-1, -0.72)]
            receiver = []
            for along, halfw, halfh in ((-0.98, 0.034, 0.039), (-0.95, 0.041, 0.05),
                                       (-0.70, 0.041, 0.05), (-0.68, 0.034, 0.039)):
                receiver.append([(mx + x * halfw, my + length * along, mz - 0.01 + z * halfh)
                                 for x, z in section])
            loft(mb, receiver, mats=lambda i, j: mat, cap_start=True, cap_end=True, cap_mat=mat)
            box(mb, (mx, my - length * 0.825, mz + 0.044), (0.065, length * 0.22, 0.009), mat=mat)
            box(mb, (mx, my - length * 0.08, mz + 0.059), (0.012, 0.022, 0.03), mat=mat)
            box(mb, (mx, my - length * 0.89, mz + 0.054), (0.032, 0.025, 0.012), mat=mat)
            cylinder(mb, (mx, my + 0.02, mz), (0, 1, 0), 0.02, 0.06, sides=6, mat=mat)
            # Cooling: the air-cooled Vickers' jacket has long louvres, the LMG 08/15's rows of
            # short punched slots. Dark inserts stand for the openings.
            dark = mb.mats.index('Rubber') if 'Rubber' in mb.mats else mat
            n, slot = (6, 0.06) if gtype == 'vickers' else (8, 0.026)
            for a in (-1.2, -0.45, 0.45, 1.2):
                e = Vector((math.sin(a), 0, math.cos(a)))
                t = Vector((math.cos(a), 0, -math.sin(a)))
                for k in range(n):
                    yk = my + length * lerp(-0.63, -0.08, (k + 0.5) / n)
                    c = Vector((mx, yk, mz)) + e * 0.0475
                    slab(mb, c - Vector((0, slot / 2, 0)), c + Vector((0, slot / 2, 0)), t, 0.008 if gtype == 'vickers' else 0.011, 0.002, mat=dark)
            # Feed block on the left, cocking handle on the right of the receiver.
            box(mb, (mx - 0.05, my - length * 0.83, mz - 0.005), (0.02, 0.07, 0.05), mat=mat)
            slab(mb, (mx + 0.04, my - length * 0.76, mz - 0.01), (mx + 0.058, my - length * 0.95, mz - 0.03), (0, 0, 1), 0.012, 0.008, mat=mat)
            cylinder(mb, (mx + 0.062, my - length * 0.96, mz - 0.03), (1, 0, 0), 0.012, 0.02, sides=8, mat=mat)
        elif gtype == 'hotchkiss':
            # Finned barrel, receiver, and a 25-round strip sticking out of the left side.
            cylinder(mb, (mx, my - length * 0.28, mz), (0, 1, 0), 0.022, length * 0.56, sides=6, mat=mat)
            cylinder(mb, (mx, my - length * 0.42, mz), (0, 1, 0), 0.04, length * 0.2, sides=8, mat=mat)
            box(mb, (mx, my - length * 0.72, mz), (0.07, length * 0.34, 0.09), mat=mat)
            box(mb, (mx - 0.12, my - length * 0.66, mz + 0.01), (0.2, 0.05, 0.01), mat=mat)
            box(mb, (mx, my - length * 1.0, mz - 0.04), (0.04, 0.22, 0.1), mat=mat)
        else:  # lewis / parabellum
            cylinder(mb, (mx, my - length * 0.3, mz), (0, 1, 0), 0.05 if gtype == 'lewis' else 0.035, length * 0.55, sides=8, mat=mat)
            cylinder(mb, (mx, my - length * 0.05, mz), (0, 1, 0), 0.015, length * 0.12, sides=6, mat=mat)
            box(mb, (mx, my - length * 0.72, mz), (0.06, length * 0.35, 0.09), mat=mat)
            if drum or gtype == 'lewis':
                cylinder(mb, (mx, my - length * 0.62, mz + 0.07), (0, 0, 1), 0.12, 0.05, sides=12, mat=mat)
            box(mb, (mx, my - length * 0.88 - 0.1, mz - 0.05), (0.04, 0.2, 0.12), mat=mat)

    def gun_bracket(self, mb, x, y, z):
        """A short plate from a gun's underside at z down into the decking below it."""
        deck = self.skin_z(y, x)
        if z - deck > 0.004:
            box(mb, (x, y, (z + deck - 0.02) / 2), (0.05, 0.05, z - deck + 0.02))

    def gun_sight(self, mb, muzzles):
        """The sight on the centre line ahead of the pilot: an Aldis tube on British types, a ring
        and bead on the others, each on posts down to the decking."""
        # The line of aim (`aim_z`) must stay clear, and so must the sky round it, where the enemy is: the
        # Aldis lies 1.5 degrees under the line (on it, as pilots had it, its dark wall hid a fighter at
        # 200 m), and the bead's top stops just under it.
        y0 = self.cpY + 0.5
        y1 = min(m[1] for m in muzzles) - 0.12
        post = lambda y, zz: slab(mb, (0, y, zz), (0, y, self.skin_z(y, 0.0) - 0.01), (1, 0, 0), 0.012, 0.01)
        if self.spec['nation'] == 'britain':
            ya, yb = y0 + 0.05, min(y1, y0 + 0.7)
            under = lambda y: max(self.aim_z(y) - 0.027 - (y - self.pilot_eye()[1]) * math.tan(math.radians(1.5)),
                                  self.skin_z(y, 0.0) + 0.03)
            a, b = Vector((0, ya, under(ya))), Vector((0, yb, under(yb)))
            d = (b - a).normalized()
            e1 = Vector((1, 0, 0))
            e2 = d.cross(e1)
            L = (b - a).length
            # Section of the tube's wall, along the axis (metres from the rear) and out from it:
            # the rubber eyepiece's collar, the body, the objective's collar, and the bore back.
            prof = [(0.0, 0.027), (0.05, 0.027), (0.05, 0.022), (L - 0.04, 0.022), (L - 0.04, 0.025),
                    (L, 0.025), (L, 0.018), (0.0, 0.018)]
            N = 12
            rings = [[tuple(a + d * s + (e1 * math.cos(TAU * k / N) + e2 * math.sin(TAU * k / N)) * r) for k in range(N)]
                     for s, r in prof]
            loft(mb, rings + [rings[0]], closed=True)
            for s in (0.1, L - 0.1):
                p = a + d * s
                post(p.y, p.z - 0.021)
        else:
            yr = y0 + 0.08
            zr = self.aim_z(yr)
            ring = [(0.036 * math.sin(a), yr, zr + 0.036 * math.cos(a)) for a in [k * TAU / 24 for k in range(24)]]
            tube(mb, ring, radius=0.0025, sides=4, closed_path=True)
            post(yr, zr - 0.036)
            # The bead's top a quarter of a degree under the line: the pilot sets the target on it.
            zb = self.aim_z(y1) - (y1 - self.pilot_eye()[1]) * math.tan(math.radians(0.25)) - 0.006
            ellipsoid(mb, (0, y1, zb), (0.006, 0.006, 0.006), segs=8, rings=5)
            post(y1, zb - 0.005)

    def build_guns(self, parent, cockpit):
        mb = MB(['Metal', 'Rubber'])
        flex = None
        for i, gm in enumerate(self.spec['guns']):
            bx, by, bz = gm['position']
            mount = gm['mount']
            gt = gm['type']
            if mount == 'fixed-synchronized':
                muzzle_y = min(-bz, (self.noseY - (0.3 if self.rotary else 0.2)))
                if self.rotary:
                    muzzle_y = min(muzzle_y, self.noseY - self.cowlLen + 0.02)
                x = bx
                if len([g for g in self.spec['guns'] if g['mount'] == 'fixed-synchronized']) == 1 and abs(bx) < 1e-3:
                    x = -0.12 if self.id in ('se5a',) else 0.0
                    if self.id in ('spad_vii', 'nieuport_17', 'sopwith_pup', 'sopwith_triplane', 'halberstadt_clii', 'rumpler_civ', 'bristol_f2b', 're8', 'dh4', 'fokker_eiii'):
                        x = 0.0 if self.id not in ('nieuport_17', 'sopwith_triplane') else 0.05
                length = max(1.0, muzzle_y - (self.cpY + 0.45))
                z = self.fuselage_top(muzzle_y - 0.3) + 0.06
                if self.id in HUMP:
                    z = self.fuselage_top(muzzle_y - 0.5) - 0.02
                if self.id in ('bristol_f2b', 'dh4', 're8', 'rumpler_civ', 'halberstadt_clii') and abs(x) < 0.01:
                    x = 0.0
                muzzle = (x, muzzle_y, z)
                length = min(1.15, length)
                self.gun_mesh(mb, gt, muzzle, length)
                # Mounting brackets from the breech and the jacket down to the decking.
                for along in (-0.88, -0.55):
                    self.gun_bracket(mb, x, muzzle_y + along * length, z - 0.04)
            elif mount == 'fixed-overwing':
                top_name = 'Upper' if 'Upper' in self.wings else 'Main'
                z0, le, ch, sp = self.wings[top_name]
                z = self.wing_surface_z(top_name, 0, le - ch * 0.3)[0] + 0.13
                muzzle = (0.0, le + 0.3, z)
                self.gun_mesh(mb, 'lewis', muzzle, 1.25, drum=True)
                if self.id == 'se5a':
                    # Foster mount rail curving down to the cockpit
                    pts = [(0.0, le - ch * 0.5 + 0.3 * (1 - math.cos(a)), z - 0.05 - 0.45 * math.sin(a)) for a in [k * 0.25 for k in range(6)]]
                    tube(mb, pts, radius=0.012, sides=4)
                else:
                    strut(mb, (0, le - 0.4, z - 0.16), (0, le - 0.4, z - 0.02), chord=0.06, thick=0.02)
            elif mount == 'fixed-pusher':
                y = self.noseY - 0.05
                muzzle = (0.0, y + 0.4, self.fuselage_top(y + 0.2) - 0.05 if False else self.profile(0.1)[1] - 0.05)
                self.gun_mesh(mb, 'lewis', muzzle, 1.2, drum=True)
                for along in (-0.8, -0.5):
                    self.gun_bracket(mb, 0.0, muzzle[1] + along * 1.2, muzzle[2] - 0.03)
            else:  # flexible: built per station below
                continue
            self.muzzles.append((i, muzzle, None))
        synced = [m for i, m, _ in self.muzzles if self.spec['guns'][i]['mount'] == 'fixed-synchronized']
        if synced:
            self.gun_sight(mb, synced)
        flex = self.build_flexible(parent, mb)
        objs = [mb.build('Guns', parent, smooth=True, sharp_angle=35)] if mb.f else []
        return objs + flex

    def plan_stations(self):
        """Lay out every station's flexible guns: pivots, mount kind, fuselage openings, eyes.

        A station's guns sit on pivots named Gun_<station> (Gun_<station>_2... when guns are on
        separate mounts, like the O/400's dorsal pillars). At rest every gun points forward
        (+Y); the runtime swings them (setStationAim) and stows the aft-facing ones.
        """
        guns = self.spec['guns']
        st_of = {}
        for st in self.stations:
            for gi in st['guns']:
                st_of[gi] = st
        groups, order = {}, []
        for i, m in enumerate(guns):
            if m['mount'] != 'flexible':
                continue
            st = st_of.get(i) or {'id': 'observer', 'eye': None, 'crewIndex': 1}
            if st['id'] not in groups:
                groups[st['id']] = {'id': st['id'], 'guns': [], 'eye': st.get('eye'), 'crew': st.get('crewIndex', 1), 'posture': st.get('posture', 'standing')}
                order.append(st['id'])
            groups[st['id']]['guns'].append(i)
        self.flex = []
        self.ring_holes = []
        for sid in order:
            grp = groups[sid]
            data = any(i in self.data_guns for i in grp['guns'])
            if not data:
                # Older two-seaters: the ring at the observer's cockpit, whatever the data says.
                y = self.gunY
                ring_z = self.fuselage_top(y) + 0.04
                pivots = [{'pos': (0.0, y, ring_z), 'gun_z': ring_z + 0.32, 'guns': [(i, guns[i]['position'][0]) for i in grp['guns']]}]
                kind = 'ring'
            else:
                y = -guns[grp['guns'][0]]['position'][2]
                gz = guns[grp['guns'][0]]['position'][1]
                top = self.fuselage_top(y)
                if grp['posture'] == 'prone':
                    kind = 'ventral'
                elif self.pusher or gz - top > 0.5:
                    kind = 'pillar'
                else:
                    kind = 'ring'
                # Guns closer than 0.3 m share a mount (twin Lewis); others get their own.
                clusters = []
                for i in grp['guns']:
                    x = guns[i]['position'][0]
                    for c in clusters:
                        if abs(c[0][1] - x) < 0.3:
                            c.append((i, x))
                            break
                    else:
                        clusters.append([(i, x)])
                pivots = []
                for c in clusters:
                    cx = sum(x for _, x in c) / len(c)
                    if kind == 'ring':
                        ring_z = self.fuselage_top(y) + 0.04
                        pivots.append({'pos': (cx, y, ring_z), 'gun_z': gz, 'guns': [(i, x - cx) for i, x in c]})
                    else:
                        pivots.append({'pos': (cx, y, gz), 'gun_z': gz, 'guns': [(i, x - cx) for i, x in c]})
            if kind == 'ring' or (kind == 'pillar' and not self.pusher):
                if not any(abs(h - y) < 0.5 for h in self.ring_holes):
                    self.ring_holes.append(y)
            px, py, pz = pivots[0]['pos']
            if data and grp['eye'] is not None:
                ex, ey, ez = grp['eye']
                eye = (ex, -ez, ey)
            elif kind == 'ring':
                # Standing in the ring, at its centre: head 0.6 m over the coaming, sighting
                # along the barrel whichever way the ring is turned.
                eye = (px, py, pz + 0.58)
            else:
                eye = (px, py - 0.35, pivots[0]['gun_z'] + 0.45)
            self.flex.append({'id': sid, 'kind': kind, 'pivots': pivots, 'eye': eye, 'crew': grp['crew'], 'y': y})
            # Log actual laid-out mounts, including legacy cockpit-derived rings, in metres.
            provenance = 'data-driven' if data else 'cockpit-derived'
            location = 'ring centre' if kind == 'ring' else 'mount pivot'
            for k, pv in enumerate(pivots, 1):
                bx, by, bz = pv['pos']  # Blender -> body: (x, z, -y).
                print(f"  station {self.id}.{sid}: {kind} pivot {k}, placement {provenance}, "
                      f"{location} body x {bx:.2f} y {bz:.2f} z {-by:.2f} m, "
                      f"gun body y {pv['gun_z']:.2f} m, "
                      f"fuselage body y top {self.fuselage_top(by):.2f} bottom {self.fuselage_bot(by):.2f} m")
        if self.id in REAR_SEAT_OBSERVER:
            self.ring_holes.append(self.gunY)  # the observer's cockpit behind the pilot

    def build_flexible(self, parent, mb):
        guns = self.spec['guns']
        objs = []
        for st in self.flex:
            for k, pv in enumerate(st['pivots']):
                name = f"Gun_{st['id']}" + (f'_{k + 1}' if k else '')
                px, py, pz = pv['pos']
                fm = MB(['Metal'])
                gz = pv['gun_z']
                length = 1.1 if st['kind'] == 'ring' else 1.0
                reach = 0.9 if st['kind'] == 'ring' else 0.7
                for i, dx in pv['guns']:
                    muzzle = (px + dx, py + reach, gz)
                    self.gun_mesh(fm, guns[i]['type'], muzzle, length, drum=True)
                    self.muzzles.append((i, muzzle, name))
                if st['kind'] == 'ring':
                    # Post from the ring to the gun cradle, and the Scarff ring itself.
                    tube(fm, [(px, py - 0.1, pz), (px, py + 0.05, gz - 0.02)], radius=0.02, sides=4)
                    if len(pv['guns']) > 1:
                        xs = [px + dx for _, dx in pv['guns']]
                        tube(fm, [(min(xs), py + 0.05, gz - 0.03), (max(xs), py + 0.05, gz - 0.03)], radius=0.015, sides=4)
                    pts = [(px + 0.43 * math.sin(TAU * j / 20), py + 0.43 * math.cos(TAU * j / 20), pz) for j in range(20)]
                    tube(mb, pts, radius=0.025, sides=5, closed_path=True)
                elif st['kind'] == 'pillar':
                    base = (self.fuselage_top(py) - 0.05) if not self.pusher else self.fuselage_top(py) - 0.25
                    if self.id in REAR_SEAT_OBSERVER:
                        # Voisin tripod straddling the pilot's cockpit.
                        for fx, fy in ((-0.3, 0.25), (0.3, 0.25), (0.0, -0.3)):
                            tube(mb, [(px + fx, py + fy, base), (px, py, pz - 0.1)], radius=0.018, sides=4)
                    else:
                        tube(mb, [(px, py, base), (px, py, pz - 0.1)], radius=0.03, sides=5)
                    cylinder(fm, (px, py, pz - 0.06), (0, 0, 1), 0.04, 0.1, sides=6)
                else:  # ventral: a hatch frame in the floor, the gun hung below it
                    bz = self.fuselage_bot(py)
                    for sx in (-1, 1):
                        box(mb, (px + sx * 0.28, py + 0.1, bz - 0.02), (0.04, 0.9, 0.05))
                    for sy in (-1, 1):
                        box(mb, (px, py + 0.1 + sy * 0.45, bz - 0.02), (0.6, 0.04, 0.05))
                    tube(fm, [(px, py - 0.05, pz + 0.05), (px, py - 0.05, bz)], radius=0.02, sides=4)
                objs.append(fm.build(name, parent, origin=(px, py, pz), smooth=False))
        return objs

    # ------------------------------------------------------------ bombs
    def bomb_mesh(self, mb, c, L, D):
        """A finned bomb along +Y centred on c: ogive nose, body, tapered tail, cruciform fins."""
        cx, cy, cz = c
        sides = 8 if D >= 0.15 else 6 if D >= 0.12 else 5
        prof = [(0.5, 0.05), (0.44, 0.62), (0.34, 1.0), (-0.12, 1.0), (-0.34, 0.45), (-0.5, 0.2)]
        if D < 0.12:
            prof = [(0.5, 0.1), (0.36, 1.0), (-0.16, 1.0), (-0.5, 0.3)]  # small bombs: fewer rings
        rings = [[(cx + D / 2 * f * math.sin(TAU * j / sides), cy + L * q, cz + D / 2 * f * math.cos(TAU * j / sides)) for j in range(sides)] for q, f in prof]
        loft(mb, rings, closed=True, mats=lambda i, j: 0, cap_start=True, cap_end=True)
        fin = D * 0.62
        box(mb, (cx, cy - L * 0.42, cz), (fin * 2, L * 0.16, 0.012))
        box(mb, (cx, cy - L * 0.42, cz), (0.012, L * 0.16, fin * 2))

    def bomb_dims(self, store):
        """Length and diameter, m, from the export (bombDimensions() in src/data/aircraft.ts)."""
        return store['lengthM'], store['diameterM']

    def build_bombs(self, parent):
        """Bomb_<store>_<k> meshes on racks; the runtime merges each store and hides bombs as they go.

        Bombs are listed in release order reversed (the last one listed goes first) and in
        left/right pairs, so a part-dropped load stays nearly balanced.
        """
        if not self.bomb_stores or self.id in INTERNAL_BOMBS:
            return []
        racks = BOMB_RACKS.get(self.id, [('wing', 0.9, 0.4, 1)] * len(self.bomb_stores))
        holder = empty('Bombs', (0, 0, 0), parent)
        rm = MB(['Metal'])
        z0l, lel, chl, _ = self.wings['Lower'] if 'Lower' in self.wings else self.wings['Main']
        wing = 'Lower' if 'Lower' in self.wings else 'Main'
        for si, store in enumerate(self.bomb_stores):
            L, D = self.bomb_dims(store)
            rule = racks[min(si, len(racks) - 1)]
            spots = []
            n = store['count']
            if rule[0] == 'fuselage':
                across, spacing, yc = rule[1], rule[2], rule[3]
                along = max(1, math.ceil(n / across))
                for a in range(along):
                    y = yc + (a - (along - 1) / 2) * spacing
                    for b in range(across):
                        if len(spots) >= n:
                            break
                        x = (b - (across - 1) / 2) * (D + 0.12)
                        spots.append((x, y, self.fuselage_bot(y) - D / 2 - 0.08))
            else:
                x0, dx, rows = rule[1], rule[2], rule[3]
                per_side = max(1, math.ceil(n / 2 / rows))
                for k in range(per_side):
                    for r in range(rows):
                        y = lel - chl * 0.45 if rows == 1 else lel - chl * (0.25 + r * 0.45)
                        for s in (-1, 1):
                            if len(spots) >= n:
                                break
                            x = s * (x0 + k * dx)
                            zu, zlw = self.wing_surface_z(wing, x, y)
                            zb = zlw
                            if abs(x) < self.fuselage_halfw(y) + D / 2:
                                zb = min(zb, self.fuselage_bot(y))
                            spots.append((x, y, zb - D / 2 - 0.07))
            for k, (x, y, z) in enumerate(spots):
                bm = MB(['Bomb'])
                self.bomb_mesh(bm, (0, 0, 0), L, D)
                bm.v = [(vx + x, vy + y, vz + z) for vx, vy, vz in bm.v]
                bm.build(f'Bomb_{si}_{k}', holder, origin=(x, y, z), smooth=False, recalc=True)
            # Racks: one beam over each row of bombs (a side's row under a wing, a row under the fuselage).
            rows = {}
            for x, y, z in spots:
                rows.setdefault((round(y, 2), x > 0.05, x < -0.05), []).append((x, z))
            for (y, _, _), pts in rows.items():
                xs = [p[0] for p in pts]
                zt = max(p[1] for p in pts) + D / 2 + 0.035
                box(rm, ((min(xs) + max(xs)) / 2, y, zt), (max(xs) - min(xs) + 0.08, L * 0.5, 0.05))
        if rm.f:
            rm.build('BombRacks', parent, smooth=False)
        self.meta['bomb_stores'] = len(self.bomb_stores)
        return [holder]

    # ------------------------------------------------------------ pilot & cockpit
    def pilot_eye(self):
        """The pilot's eye (EyePoint, the cockpit camera); needs the wings."""
        top = self.fuselage_top(self.cpY)
        ez = top + 0.2  # seated eye height over the coaming (was 0.3: too high to see the panel)
        ey = self.cpY - 0.2  # head over the seat, aft in the opening
        # Keep the eye below the top wing when the pilot sits under it (Bristol, Albatros...).
        for name in ('Upper', 'Main'):
            if name in self.wings:
                z0, le, ch, sp = self.wings[name]
                if z0 > top and le + 0.1 >= ey >= le - ch - 0.1:
                    under = self.wing_surface_z(name, 0.3, max(le - ch, min(le, ey)))[1]
                    ez = min(ez, under - 0.09)
        ez = max(ez, top + 0.12)
        return (0.0, ey, ez)

    def aim_z(self, y):
        """Height of the pilot's line of aim at Blender y: from the eye to the point 150 m ahead of
        the centre of gravity, where the HUD puts the guns' convergence (hudView.ts). Nothing
        opaque may cross this line (models.test.ts checks it)."""
        _, ey, ez = self.pilot_eye()
        return ez + (y - ey) * (0.0 - ez) / (150.0 - ey)

    def build_crew(self, root):
        pilot = empty('Pilot', (0, 0, 0), root)
        self.eye = self.pilot_eye()
        _, ey, ez = self.eye
        self._figure(pilot, 'Pilot', (0, ey - 0.08, ez - 0.03), facing=1)
        # One figure per crew member at his first station: Gunner (crew 1), Gunner_2, Gunner_3.
        placed = set()
        for st in self.flex:
            c = st['crew']
            if c in placed or c < 1:
                continue
            placed.add(c)
            name = 'Gunner' if c == 1 else f'Gunner_{c}'
            g = empty(name, (0, 0, 0), root)
            data = any(i in self.data_guns for pv in st['pivots'] for i, _ in pv['guns'])
            if not data:
                gtop = self.fuselage_top(self.gunY)
                self._figure(g, name, (0, self.gunY - 0.05, gtop + 0.27), facing=1)
            else:
                ex, ey2, ez2 = st['eye']
                aft = st['id'] in ('dorsal', 'ventral', 'rear') or (st['id'] == 'observer' and not self.front_obs and not self.pusher)
                self._figure(g, name, (ex, ey2 + (0.06 if aft else -0.06), ez2 - 0.02), facing=-1 if aft else 1, lod=0 if self.twin else 1)
        return pilot

    def _figure(self, parent, name, head, facing=1, lod=1):
        """A crew figure; lod 0 (the bombers' extra gunners) uses coarser ellipsoids."""
        mb = MB(['Pilot', 'Skin', 'Glass', 'Cloth'])
        hx, hy, hz = head
        segs, rings = (10, 7) if lod else (8, 5)
        ellipsoid(mb, (hx, hy, hz), (0.1, 0.115, 0.12), segs=segs, rings=rings, mat=0)
        ellipsoid(mb, (hx, hy + 0.075 * facing, hz - 0.03), (0.075, 0.05, 0.07), segs=segs, rings=rings, mat=1)
        for s in (-1, 1):
            cylinder(mb, (hx + s * 0.042, hy + 0.115 * facing, hz + 0.01), (0, 1, 0), 0.028, 0.03, sides=8, mat=2)
        tube(mb, [(hx + 0.1 * math.sin(a), hy + 0.1 * math.cos(a), hz + 0.02) for a in [k * TAU / 12 for k in range(12)]], radius=0.008, sides=3, closed_path=True, mat=0)
        ellipsoid(mb, (hx, hy - 0.02, hz - 0.3), (0.21, 0.14, 0.17), segs=segs, rings=rings, mat=0)
        tube(mb, [(hx + 0.075 * math.sin(a), hy + 0.075 * math.cos(a), hz - 0.15) for a in [k * TAU / 10 for k in range(10)]], radius=0.03, sides=5, closed_path=True, mat=3)
        mb.build(name + '_Figure', parent, smooth=True)

    def build_cockpit(self, root):
        ck = empty('Cockpit', (0, 0, 0), root)
        mb = MB(['Wood', 'Leather', 'Metal'])
        cy = self.cpY
        top = self.fuselage_top(cy)
        bot = self.fuselage_bot(cy)
        hw = self.fuselage_halfw(cy)
        panelY = cy + 0.3
        ptop = self.fuselage_top(panelY) - 0.03
        phw = self.fuselage_halfw(panelY) * 0.92
        pbot = self.fuselage_bot(panelY) + 0.1
        # This remains a shared period-styled panel, not a type-specific replica.
        # Shaped shoulders, a bevel and a lower bearer give the existing bulkhead
        # thickness and construction while leaving every instrument centre fixed.
        pw = phw * 0.96
        # Each edge stops just inside the skin: on round bodies a square panel's corners came
        # out through the sides. The skin's own wall closes the gap to the panel.
        fit = lambda x, z: math.copysign(min(abs(x), max(0.05, self.skin_x(panelY, z) - 0.006)), x)
        half = [(pw * 0.88, pbot), (pw, pbot + 0.06)]
        half += [(pw, lerp(pbot + 0.06, ptop - 0.075, k / 4)) for k in range(1, 4)]
        half += [(pw, ptop - 0.075), (pw * 0.85, ptop - 0.025), (pw * 0.5, ptop)]
        half = [(fit(x, z), z) for x, z in half]
        outline = half + [(-x, z) for x, z in reversed(half)]
        midz = (ptop + pbot) / 2
        panel = []
        for y, inset in ((panelY + 0.01, 0.0), (panelY - 0.002, 0.0), (panelY - 0.01, 0.006)):
            panel.append([(x * (1 - inset / pw), y, z + math.copysign(inset, midz - z))
                          for x, z in outline])
        loft(mb, panel, cap_start=True, cap_end=True)
        box(mb, (0, panelY - 0.016, ptop - 0.255), (2 * fit(pw * 0.925, ptop - 0.255), 0.016, 0.018), mat=0)
        for z in (ptop - 0.09, ptop - 0.255):
            for s in (-1, 1):
                cylinder(mb, (s * (fit(pw, z) - 0.035), panelY - 0.013, z), (0, 1, 0), 0.007, 0.006, sides=6, mat=2)
        # Glare shield: closes the opening between the panel's top edge and the front coaming,
        # where the pilot otherwise looked down past the panel into the empty nose.
        front = cy + 0.39
        shield = []
        for y, drop in ((panelY - 0.004, 0.0), (front, 0.012)):
            row = []
            for x in (-1, -0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75, 1):
                x *= fit(pw * 0.85, ptop - 0.025)
                z = self.skin_z(front, x) - drop if drop else min(ptop, self.skin_z(panelY, x) - 0.006)
                row.append((x, y, z))
            shield.append(row)
        loft(mb, shield + [[(x, y, z - 0.008) for x, y, z in r] for r in reversed(shield)] + [shield[0]], closed=False, mats=lambda i, j: 1)
        # The floor lies over the lower wing's carry-through and stops at the skin.
        floor = bot + 0.12
        if 'Lower' in self.wings and not self.pusher:
            z0, le, ch, _ = self.wings['Lower']
            for y in (cy - 0.5, cy - 0.25, cy, cy + 0.25, cy + 0.5):
                if 0 <= (le - y) / ch <= 1:
                    floor = max(floor, z0 + airfoil((le - y) / ch, self.thick)[0] * ch + 0.02)
        floor = min(floor, bot + 0.24)
        fw = min(hw * 0.8, min(self.skin_x(cy + dy, floor - 0.01) for dy in (-0.55, 0, 0.55)) - 0.004)
        box(mb, (0, cy, floor), (fw * 2, 1.1, 0.02), mat=0)
        box(mb, (0, cy - 0.3, bot + 0.3), (0.42, 0.35, 0.05), mat=1)  # seat
        box(mb, (0, cy - 0.3, (floor + bot + 0.3) / 2), (0.3, 0.25, bot + 0.3 - floor), mat=0)  # its frame
        box(mb, (0, cy - 0.47, bot + 0.52), (0.42, 0.05, 0.45), mat=1)  # seat back
        tube(mb, [(0, cy + 0.08, floor), (0, cy + 0.12, top - 0.28)], radius=0.015, sides=5, mat=2)  # stick
        cylinder(mb, (0, cy + 0.12, top - 0.26), (0, 0, 1), 0.025, 0.08, sides=6, mat=1)
        box(mb, (0, cy + 0.36, floor + 0.06), (2 * min(0.275, fw), 0.05, 0.04), mat=2)  # rudder bar
        box(mb, (0, cy + 0.36, floor + 0.025), (0.05, 0.05, 0.05), mat=2)  # and its pivot
        mb.build('CockpitInterior', ck, smooth=False)
        gm = MB(['Gauge'])
        gz = ptop - 0.075  # gauges just under the coaming line, in the forward view
        rpm_unit = 0.045
        gauges = [('Gauge_RPM', -0.14, gz, 0.05), ('Gauge_Speed', 0.14, gz, 0.045), ('Gauge_Alt', 0.0, gz - 0.02, 0.045),
                  ('Gauge_Compass', 0.0, gz - 0.115, 0.04), ('Gauge_Fuel', -0.2, gz - 0.105, 0.03)]
        placed = []
        for name, x, z, r in gauges:
            if abs(x) + r > phw:
                x = math.copysign(phw - r - 0.01, x)
            g = MB(['Gauge'])
            N = 32
            c = g.vert((x, panelY - 0.013, z))
            ring = [g.vert((x + r * math.sin(TAU * j / N), panelY - 0.013, z + r * math.cos(TAU * j / N))) for j in range(N)]
            for j in range(N):
                j2 = (j + 1) % N
                g.face([c, ring[j2], ring[j]], [(0.5, 0.5), (0.5 + 0.5 * math.sin(TAU * j2 / N), 0.5 - 0.5 * math.cos(TAU * j2 / N)), (0.5 + 0.5 * math.sin(TAU * j / N), 0.5 - 0.5 * math.cos(TAU * j / N))], 0)
            # bezel
            b = MB(['Metal'])
            tube(b, [(x + r * math.sin(TAU * j / N), panelY - 0.012, z + r * math.cos(TAU * j / N)) for j in range(N)], radius=0.006, sides=4, closed_path=True)
            b.build(name + '_Bezel', ck, smooth=True)
            g.build(name, ck, origin=(x, panelY - 0.013, z), smooth=False, recalc=False)
            placed.append((x, z, r, name))
        self.build_cockpit_detail(ck, panelY, ptop, pbot, pw, fit, floor, fw, placed)
        return ck

    def build_cockpit_detail(self, ck, panelY, ptop, pbot, pw, fit, floor, fw, gauges):
        """What the pilot sees up close, on top of the shared cockpit: screws, placards, switches and
        taps on the board; the stick's grip, throttle quadrant, pedals and cables; belts; the
        fuselage frame inside; the lacing of the coaming; a windscreen on Allied tractor scouts.
        One mesh, `CockpitDetail`, baked with the fixed parts and left out of the distant version."""
        mb = MB(['Wood', 'Leather', 'Metal', 'Glass', 'Fittings', 'Rubber'])
        WOOD, LEATHER, METAL, GLASS, FIT, RUBBER = range(6)
        mb.fill[FIT] = FIT_BRASS
        cy = self.cpY
        top = self.fuselage_top(cy)
        bot = self.fuselage_bot(cy)
        face = panelY - 0.01  # the board's face toward the pilot
        german = self.spec['nation'] == 'germany'
        # --- instrument board: each dial's case has a flange on the board, held by four round
        # brass screw heads; an engraved name plate under the big dials
        nation = self.spec['nation'] if self.spec['nation'] in FIT_NATIONS else 'britain'
        for x, z, r, name in gauges:
            N = 24
            r0, r1, fy = r + 0.004, r + 0.0135, face - 0.0015
            ring = lambda rr, yy: [(x + rr * math.sin(TAU * j / N), yy, z + rr * math.cos(TAU * j / N)) for j in range(N)]
            loft(mb, [ring(r0, fy), ring(r1, fy), ring(r1 + 0.001, face + 0.001)], closed=True, mats=lambda i, j: METAL)
            for k in range(4):
                a = TAU * (k + 0.5) / 4
                cylinder(mb, (x + (r + 0.0095) * math.sin(a), fy - 0.0008, z + (r + 0.0095) * math.cos(a)), (0, 1, 0), 0.0032, 0.0016, sides=6, mat=FIT, r2=0.0021)
            pz = z - r - 0.026
            clear = lambda pz: all(math.hypot(x - ox, pz - oz) > orr + 0.035 for ox, oz, orr, _ in gauges if (ox, oz) != (x, z))
            if not clear(pz):  # the altimeter has the compass right under it: its plate goes above
                pz = z + r + 0.026
            if name in FIT_DIALS and pbot + 0.03 < pz < ptop - 0.012 and clear(pz):
                u0, v0, u1, v1 = fit_plate_uv(nation, name)
                w, h, py = 0.06, 0.015, face - 0.0018
                front = [mb.vert(p) for p in ((x - w / 2, py, pz - h / 2), (x + w / 2, py, pz - h / 2), (x + w / 2, py, pz + h / 2), (x - w / 2, py, pz + h / 2))]
                back = [mb.vert(p) for p in ((x - w / 2, face + 0.001, pz - h / 2), (x + w / 2, face + 0.001, pz - h / 2), (x + w / 2, face + 0.001, pz + h / 2), (x - w / 2, face + 0.001, pz + h / 2))]
                mb.face(front, [(u0, v1), (u1, v1), (u1, v0), (u0, v0)], FIT)
                mb.face(list(reversed(back)), None, FIT)
                for k in range(4):
                    mb.face([front[k], back[k], back[(k + 1) % 4], front[(k + 1) % 4]], None, FIT)
        gz = ptop - 0.075
        low = max(pbot + 0.05, gz - 0.2)
        # magneto switch: a brass plate and its toggle
        sx, sz = fit(-0.09, gz - 0.125), gz - 0.125
        box(mb, (sx, face - 0.003, sz), (0.036, 0.006, 0.046), mat=METAL)
        slab(mb, (sx, face - 0.005, sz), (sx, face - 0.03, sz + 0.012), (1, 0, 0), 0.008, 0.005, mat=METAL)
        cylinder(mb, (sx, face - 0.031, sz + 0.013), (0, 1, 0), 0.006, 0.01, sides=6, mat=RUBBER)
        # fuel and pressure taps, low on the board: a body, a spindle and a T handle each
        for tx in (0.11, 0.2):
            tx = math.copysign(min(abs(tx), pw - 0.04), tx)
            cylinder(mb, (tx, face - 0.012, low), (0, 1, 0), 0.014, 0.024, sides=8, mat=METAL)
            cylinder(mb, (tx, face - 0.03, low), (0, 1, 0), 0.004, 0.016, sides=6, mat=METAL)
            slab(mb, (tx - 0.028, face - 0.038, low), (tx + 0.028, face - 0.038, low), (0, 0, 1), 0.01, 0.006, mat=METAL)
        # the pressure gauge's pipe runs down the board's back to the tap
        tube(mb, [(0.2, face + 0.012, low), (0.2, face + 0.012, low - 0.08)], radius=0.004, sides=4, mat=METAL)
        if self.rotary:
            # Pulsometer: the glass in which the pilot watched the castor oil pulse.
            px, pz = fit(0.2, gz - 0.11), gz - 0.11
            cylinder(mb, (px, face - 0.008, pz), (0, 1, 0), 0.021, 0.016, sides=12, mat=METAL)
            cylinder(mb, (px, face - 0.02, pz), (0, 1, 0), 0.016, 0.012, sides=12, mat=GLASS, r2=0.011)
        # --- control column: a German two-handed bar, a British spade grip, a French knob
        sy, sz0 = cy + 0.12, top - 0.28
        if german:
            c = (0, sy, sz0 + 0.02)
            cylinder(mb, c, (1, 0, 0), 0.01, 0.2, sides=6, mat=METAL)
            for s in (-1, 1):
                cylinder(mb, (s * 0.1, sy, sz0 + 0.02), (1, 0, 0), 0.018, 0.075, sides=8, mat=WOOD)
                slab(mb, (s * 0.075, sy - 0.005, sz0 + 0.03), (s * 0.08, sy - 0.03, sz0 + 0.045), (1, 0, 0), 0.012, 0.004, mat=METAL)
        elif self.spec['nation'] == 'britain':
            loop = [(0.055 * math.sin(a), sy, sz0 + 0.06 + 0.045 * math.cos(a)) for a in [k * TAU / 14 for k in range(14)]]
            tube(mb, loop, radius=0.008, sides=5, closed_path=True, mat=METAL)
            cylinder(mb, (0, sy, sz0 + 0.105), (1, 0, 0), 0.014, 0.09, sides=8, mat=LEATHER)
            slab(mb, (0.0, sy - 0.006, sz0 + 0.1), (0.0, sy - 0.03, sz0 + 0.085), (1, 0, 0), 0.02, 0.004, mat=METAL)
        else:
            ellipsoid(mb, (0, sy, sz0 + 0.035), (0.022, 0.022, 0.03), segs=8, rings=5, mat=LEATHER)
            slab(mb, (0.0, sy - 0.015, sz0 + 0.03), (0.0, sy - 0.035, sz0 + 0.0), (1, 0, 0), 0.012, 0.004, mat=METAL)
        box(mb, (0, cy + 0.08, floor + 0.025), (0.09, 0.08, 0.03), mat=METAL)  # the column's rocker
        # --- throttle quadrant on the left wall; rotaries had a second lever, the fine adjustment
        qy, qz = cy + 0.05, lerp(bot, top, 0.62)
        qx = -(self.skin_x(qy, qz) - 0.02)
        box(mb, (qx, qy, qz), (0.03, 0.16, 0.05), mat=METAL)
        for k, dy in enumerate((0.03, -0.03) if self.rotary else (0.0,)):
            slab(mb, (qx + 0.012, qy + dy, qz + 0.02), (qx + 0.04, qy + dy + 0.05, qz + 0.11), (0, 1, 0), 0.01, 0.006, mat=METAL)
            ellipsoid(mb, (qx + 0.04, qy + dy + 0.05, qz + 0.115), (0.011, 0.011, 0.011), segs=6, rings=4, mat=WOOD if k else RUBBER)
        # --- rudder bar pedals with toe straps, and the cables from bar and column aft
        rb = min(0.275, fw)
        for s in (-1, 1):
            box(mb, (s * (rb - 0.045), cy + 0.36, floor + 0.09), (0.07, 0.02, 0.05), mat=METAL)
            slab(mb, (s * (rb - 0.08), cy + 0.345, floor + 0.1), (s * (rb - 0.01), cy + 0.345, floor + 0.1), (0, 0, 1), 0.02, 0.004, mat=LEATHER)
            tube(mb, [(s * (rb - 0.01), cy + 0.36, floor + 0.06), (s * (fw - 0.02), cy - 0.9, floor + 0.016)], radius=0.0022, sides=3, mat=METAL)
            tube(mb, [(s * 0.04, cy + 0.08, floor + 0.03), (s * 0.06, cy - 0.9, floor + 0.016)], radius=0.0022, sides=3, mat=METAL)
        # --- belts: two shoulder straps over the seat back and a lap belt with its buckle
        sb = bot + 0.325
        mb.fill[FIT] = FIT_CLOTH
        for s in (-1, 1):
            slab(mb, (s * 0.08, cy - 0.455, bot + 0.75), (s * 0.085, cy - 0.44, bot + 0.55), (1, 0, 0), 0.04, 0.006, mat=FIT)
            slab(mb, (s * 0.085, cy - 0.44, bot + 0.55), (s * 0.06, cy - 0.3, sb + 0.01), (1, 0, 0), 0.04, 0.006, mat=FIT)
            slab(mb, (s * 0.2, cy - 0.37, sb), (s * 0.03, cy - 0.27, sb + 0.012), (0, 0, 1), 0.045, 0.006, mat=FIT)
        mb.fill[FIT] = FIT_BRASS
        box(mb, (0, cy - 0.27, sb + 0.014), (0.07, 0.05, 0.012), mat=FIT)
        # --- the fuselage frame seen from inside: longerons, posts and cross-bracing wires
        ys = [cy + 0.05, cy - 0.4, cy - 0.85]  # behind the board, clear of the dials
        rows = []
        for y in ys:
            zt = self.fuselage_top(y) - 0.045
            zb = max(floor + 0.03, self.fuselage_bot(y) + 0.06)
            rows.append([(self.skin_x(y, zt) - 0.014, y, zt), (self.skin_x(y, zb) - 0.014, y, zb)])
        for s in (-1, 1):
            for k in (0, 1):
                pts = [(s * r[k][0], r[k][1], r[k][2]) for r in rows]
                tube(mb, pts, radius=0.013, sides=4, mat=WOOD)
            for a, b in zip(rows, rows[1:]):
                slab(mb, (s * a[0][0], a[0][1], a[0][2]), (s * a[1][0], a[1][1], a[1][2]), (0, 1, 0), 0.022, 0.02, mat=WOOD)
                tube(mb, [(s * a[0][0], a[0][1], a[0][2]), (s * b[1][0], b[1][1], b[1][2])], radius=0.0022, sides=3, mat=METAL)
                tube(mb, [(s * a[1][0], a[1][1], a[1][2]), (s * b[0][0], b[0][1], b[0][2])], radius=0.0022, sides=3, mat=METAL)
        # --- lacing: thongs bound round the pilot's coaming roll every few centimetres
        # Each thong is a flat strip laid on the roll's own section (the same polygon, 1 mm off it),
        # over the top from the outer side to the inner; its ends go into the roll.
        rim = getattr(self, 'pilot_rim', [])
        run = 0.0
        for k, (c, up, across, w, h, sides) in enumerate(rim):
            if k:
                run += (c - rim[k - 1][0]).length
            if k and run < 0.085:
                continue
            run = 0.0
            tangent = up.cross(across).normalized()
            rings = []
            for j in range(-sides // 4, sides // 4 + 1):
                a = TAU * j / sides
                p = c + up * (h * math.cos(a)) + across * (w * math.sin(a))
                n = (up * (math.cos(a) / h) + across * (math.sin(a) / w)).normalized()
                rings.append([tuple(p + n * g + tangent * t) for g, t in ((0.0008, -0.0024), (0.0008, 0.0024), (0.0022, 0.0))])
            loft(mb, rings, closed=True, mats=lambda i, j: RUBBER, cap_start=True, cap_end=True, cap_mat=RUBBER)
        # --- windscreen: Allied tractor types carried a small one ahead of the pilot
        if not german and not self.pusher and not self.twin:
            wy = cy + 0.43
            wz = self.fuselage_top(wy) - 0.012
            lean = 0.07
            h = min(0.15, self.aim_z(wy - lean) - wz - 0.03)
            slab(mb, (0, wy, wz), (0, wy - lean, wz + h), (1, 0, 0), 0.24, 0.004, mat=GLASS)
            frame = [(-0.122, wy, wz), (0.122, wy, wz), (0.122, wy - lean, wz + h), (-0.122, wy - lean, wz + h)]
            tube(mb, frame, radius=0.005, sides=4, closed_path=True, mat=METAL)
            for sx in (-1, 1):
                slab(mb, (sx * 0.122, wy + 0.035, wz - 0.004), (sx * 0.122, wy - 0.01, wz + 0.02), (1, 0, 0), 0.006, 0.02, mat=METAL)
        if mb.f:
            mb.build('CockpitDetail', ck, smooth=True, sharp_angle=40)

    # ------------------------------------------------------------ assemble
    def build(self):
        root = empty(f'Aircraft_{self.id}', (0, 0, 0))
        ext = empty('Exterior', (0, 0, 0), root)
        self.plan_stations()
        self.build_fuselage(ext)
        self.build_coaming(ext)
        self.build_wings(ext)
        self.build_struts(ext)
        self.build_tail(ext)
        prop = self.build_propeller(ext)
        self.build_engine(ext, prop)
        self.build_gear(ext)
        self.build_guns(ext, None)
        self.build_bombs(ext)
        self.build_crew(root)
        self.build_cockpit(root)
        empty('EyePoint', self.eye, root)
        # Eye points of the other crew stations (AircraftVisual.stationEyes).
        for st in self.flex:
            empty(f"EyePoint_{st['id']}", st['eye'], root)
        for name, p in self.contacts.items():
            empty(name, p, root)
        for i, m, holder in self.muzzles:
            par = bpy.data.objects.get(holder) if holder else root
            empty(f'Muzzle_{i}', m, par)
        for k, v in self.meta.items():
            root[k] = v
        root['aircraft_id'] = self.id
        return root


def clear_scene():
    for ob in list(bpy.data.objects):
        bpy.data.objects.remove(ob, do_unlink=True)
    for me in list(bpy.data.meshes):
        bpy.data.meshes.remove(me)
    for m in list(bpy.data.materials):
        bpy.data.materials.remove(m)
