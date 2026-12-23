"""Trees, shrubs, grass and rocks for the walkthrough's surroundings, grown procedurally in Blender.

Run (Blender in the background, no window):
    blender --background --factory-startup --python make_foliage.py -- <out foliage-data.js>

    tree_neem     a broad crown on a bent, forking trunk (the neem of Jaipur's streets)
    tree_ashoka   the tall, narrow mast tree (false ashoka) planted along boundary walls
    shrub         a rounded garden shrub
    grass         one tuft of grass, seven blades
    rock_a, _b    boulders: an icosphere pushed about by Blender's noise (Displace modifier)

Trees grow by recursion: a branch bends as it goes (fractal noise from mathutils.noise and a pull
toward the light), thins, and throws side branches; the last ones carry leaves. Leaf normals lean
out from the crown, so a crown shades as one soft volume. The walkthrough draws every plant as
instances of these few models (InstancedMesh) and sways them in the wind on the graphics card.

Units are feet, base on y = 0. The result adds to window.FURNITURE_MODELS, in the same packed form
as make_furniture.py: { role: bark | leaf | leaf2 | blade | rock }.
"""
import base64
import json
import math
import os
import random
import struct
import sys

import bpy
from mathutils import Matrix, Vector, noise

ARGS = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
OUT = ARGS[0] if ARGS else os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'js', 'foliage-data.js')
PI = math.pi
MODELS = {}


class Mesh:
    """Triangles with their own normals, collected by hand (Blender axes, z up)."""
    def __init__(self):
        self.p, self.n, self.i = [], [], []

    def vert(self, p, n):
        self.p.append((p.x, p.y, p.z))
        self.n.append(tuple(n.normalized()))
        return len(self.p) - 1

    def tri(self, a, b, c):
        self.i += [a, b, c]


def pack(name, parts):
    """parts: [(role, Mesh)] -> the walkthrough's packed form (y up)."""
    allp = [(x, z, -y) for _, m in parts for x, y, z in m.p]
    out, tris = [], 0
    for role, m in parts:
        pos = [(x, z, -y) for x, y, z in m.p]
        nor = [(x, z, -y) for x, y, z in m.n]
        lo = [min(p[k] for p in pos) for k in range(3)]
        hi = [max(p[k] for p in pos) for k in range(3)]
        sp = [max(hi[k] - lo[k], 1e-6) for k in range(3)]
        qp = b''.join(struct.pack('<3H', *[int(round((p[k] - lo[k]) / sp[k] * 65535)) for k in range(3)]) for p in pos)
        qn = b''.join(struct.pack('<3b', *[max(-127, min(127, int(round(n[k] * 127)))) for k in range(3)]) for n in nor)
        qi = struct.pack('<%dH' % len(m.i), *m.i)
        assert len(pos) < 65536
        tris += len(m.i) // 3
        out.append({'r': role, 'lo': [round(v, 4) for v in lo], 'hi': [round(v, 4) for v in hi], 'big': False,
                    'p': base64.b64encode(qp).decode(), 'n': base64.b64encode(qn).decode(), 'i': base64.b64encode(qi).decode()})
    size = [round(max(p[k] for p in allp) - min(p[k] for p in allp), 3) for k in range(3)]
    MODELS[name] = {'size': size, 'parts': out}
    print('model %-12s %5d triangles  size %s' % (name, tris, size))


def frame(d):
    a = Vector((0, 0, 1)) if abs(d.z) < 0.9 else Vector((1, 0, 0))
    u = d.cross(a).normalized()
    return u, u.cross(d).normalized()


def tube(m, pts, rad, sides, rough=0.0):
    """A tapering limb through pts; rough pushes the bark in and out with noise."""
    rings = []
    for k, (p, r) in enumerate(zip(pts, rad)):
        d = (pts[min(k + 1, len(pts) - 1)] - pts[max(k - 1, 0)]).normalized()
        u, v = frame(d)
        ring = []
        for s in range(sides):
            a = 2 * PI * s / sides
            o = u * math.cos(a) + v * math.sin(a)
            rr = r * (1 + rough * noise.noise((p + o * r) * 1.7))
            ring.append(m.vert(p + o * rr, o))
        rings.append(ring)
    for a, b in zip(rings, rings[1:]):
        for s in range(sides):
            t = (s + 1) % sides
            m.tri(a[s], b[s], b[t])     # wound to face out
            m.tri(a[s], b[t], a[t])


def leaf(m, p, d, up, L, W, centre, soft=0.65):
    """One leaf: a folded lozenge from p along d. Its normals lean out from the crown's centre."""
    side = d.cross(up).normalized()
    nrm = side.cross(d).normalized()
    out = (p - centre).normalized()
    n = (nrm * (1 - soft) + out * soft) if nrm.dot(out) > 0 else (nrm * -(1 - soft) + out * soft)
    a = m.vert(p, n)
    b = m.vert(p + d * L * 0.45 + side * W * 0.5 + nrm * W * 0.12, n + side * 0.25)
    c = m.vert(p + d * L - up * L * 0.12, n)
    e = m.vert(p + d * L * 0.45 - side * W * 0.5 + nrm * W * 0.12, n - side * 0.25)
    m.tri(a, b, c)
    m.tri(a, c, e)


def rnd_dir(R):
    while True:
        v = Vector((R.uniform(-1, 1), R.uniform(-1, 1), R.uniform(-1, 1)))
        if 0.05 < v.length < 1:
            return v.normalized()


def tree_neem(seed=5, height=17.0):
    R = random.Random(seed)
    bark, l1, l2 = Mesh(), Mesh(), Mesh()
    centre = Vector((0, 0, height * 0.62))
    tips = []

    def grow(p, d, L, r, lvl):
        segs = (7, 5, 3)[lvl]
        pts, rad = [p.copy()], [r * (1.5 if lvl == 0 else 1.0)]
        for k in range(segs):
            bend = noise.noise_vector(p * 0.35 + Vector((seed * 7.1, lvl * 3.3, k * 0.4)))
            d = (d + bend * (0.16, 0.3, 0.42)[lvl] + Vector((0, 0, (0.02, 0.10, 0.02)[lvl]))).normalized()
            p = p + d * (L / segs)
            pts.append(p.copy())
            rad.append(r * (1 - (0.5, 0.62, 0.7)[lvl] * (k + 1) / segs))
        tube(bark, pts, rad, (8, 6, 4)[lvl], (0.35, 0.2, 0.0)[lvl])
        if lvl == 2:
            tips.append((pts, d.copy()))
            return
        n = (7, 5)[lvl]
        for k in range(n):
            t = (0.45 if lvl == 0 else 0.3) + (0.55 if lvl == 0 else 0.7) * (k + 0.5) / n
            f = t * segs
            i = min(int(f), segs - 1)
            q = pts[i].lerp(pts[i + 1], f - i)
            u, v = frame(d)
            a = k * 2.39996 + R.uniform(-0.4, 0.4)
            tilt = R.uniform(0.75, 1.15) if lvl == 0 else R.uniform(0.6, 1.1)
            c = (d * math.cos(tilt) + (u * math.cos(a) + v * math.sin(a)) * math.sin(tilt)).normalized()
            grow(q, c, L * ((0.62, 0.58)[lvl]) * R.uniform(0.8, 1.15), rad[i] * 0.55, lvl + 1)

    grow(Vector((0, 0, -0.2)), Vector((0.05, 0.02, 1)), height * 0.56, height * 0.03, 0)
    for pts, d in tips:
        for k in range(50):
            t = R.uniform(0.25, 1.08)
            f = min(t, 0.999) * (len(pts) - 1)
            i = int(f)
            q = pts[i].lerp(pts[i + 1], f - i) + rnd_dir(R) * R.uniform(0.1, 1.15)
            ld = (d * 0.5 + rnd_dir(R) + Vector((0, 0, -0.35))).normalized()
            leaf(l1 if R.random() < 0.55 else l2, q, ld, Vector((0, 0, 1)), R.uniform(0.75, 1.25), R.uniform(0.34, 0.52), centre)
    pack('tree_neem', [('bark', bark), ('leaf', l1), ('leaf2', l2)])


def tree_ashoka(seed=9, height=20.0):
    R = random.Random(seed)
    bark, l1, l2 = Mesh(), Mesh(), Mesh()
    pts = [Vector((0.12 * noise.noise(Vector((k * 0.6, 1.3, 0))) * k * 0.3, 0.12 * noise.noise(Vector((k * 0.6, 7.7, 0))) * k * 0.3, -0.2 + (height + 0.2) * 0.97 * k / 9)) for k in range(10)]
    tube(bark, pts, [height * 0.017 * (1.35 if k == 0 else 1 - 0.85 * k / 9) for k in range(10)], 7, 0.25)
    n = 1350
    for k in range(n):                       # leaves hang from short, drooping twigs all the way up
        t = 0.12 + 0.88 * (k + R.random()) / n
        f = min(t, 0.999) * 9
        i = int(f)
        q = pts[i].lerp(pts[i + 1], f - i)
        prof = math.sin(min(1.0, (t - 0.08) * 3.2) * PI / 2) * (1 - t) ** 0.55 + 0.1     # a narrow spire
        a = k * 2.39996
        out = Vector((math.cos(a), math.sin(a), 0))
        r = 2.1 * prof * (0.35 + 0.65 * R.random() ** 0.5) * (1 + 0.25 * noise.noise(q * 0.5 + out))
        p = q + out * r
        ld = (out * 0.45 + Vector((0, 0, -1)) + rnd_dir(R) * 0.35).normalized()
        leaf(l1 if R.random() < 0.6 else l2, p, ld, (out + Vector((0, 0, 0.3))).normalized(), R.uniform(0.8, 1.3), R.uniform(0.28, 0.4), Vector((q.x, q.y, q.z - 1.0)))
    pack('tree_ashoka', [('bark', bark), ('leaf', l1), ('leaf2', l2)])


def shrub(seed=3):
    R = random.Random(seed)
    bark, l1, l2 = Mesh(), Mesh(), Mesh()
    centre = Vector((0, 0, 0.9))
    for k in range(9):
        a = k * 2.39996
        d = Vector((math.cos(a) * 0.55, math.sin(a) * 0.55, 1)).normalized()
        tube(bark, [Vector((0, 0, 0)), d * 0.9, d * 1.7 + Vector((0, 0, 0.1))], [0.05, 0.035, 0.012], 4)
    for k in range(420):
        v = rnd_dir(R)
        v.z = abs(v.z) * 1.05 - 0.25
        lump = 1 + 0.3 * noise.noise(v * 2.1 + Vector((4, 1, 9)))
        p = centre + Vector((v.x * 1.55, v.y * 1.55, v.z * 1.25)) * lump * (0.55 + 0.45 * R.random() ** 0.4)
        if p.z < 0.05:
            continue
        ld = (v * 0.8 + rnd_dir(R) * 0.7 + Vector((0, 0, 0.25))).normalized()
        leaf(l1 if R.random() < 0.5 else l2, p, ld, Vector((0, 0, 1)), R.uniform(0.32, 0.55), R.uniform(0.18, 0.28), centre, 0.6)
    pack('shrub', [('bark', bark), ('leaf', l1), ('leaf2', l2)])


def grass(seed=2):
    R = random.Random(seed)
    m = Mesh()
    for k in range(7):
        a = k * 2.39996 + R.uniform(-0.3, 0.3)
        rr = 0.05 + 0.27 * (k / 7) ** 0.5
        base = Vector((math.cos(a) * rr, math.sin(a) * rr, -0.03))
        face = R.uniform(0, 2 * PI)
        side = Vector((math.cos(face), math.sin(face), 0))
        lean = Vector((math.cos(a), math.sin(a), 0)) * R.uniform(0.08, 0.3)
        h, w = R.uniform(0.36, 0.72), R.uniform(0.028, 0.042)
        up = Vector((0, 0, 1))
        n = (up * 0.8 + lean + Vector((-side.y, side.x, 0)) * 0.25)
        mid, tip = base + up * h * 0.55 + lean * 0.35, base + up * h + lean
        v = [m.vert(base - side * w, n), m.vert(base + side * w, n), m.vert(mid - side * w * 0.75, n), m.vert(mid + side * w * 0.75, n), m.vert(tip, n)]
        m.tri(v[0], v[1], v[3]); m.tri(v[0], v[3], v[2]); m.tri(v[2], v[3], v[4])
    pack('grass', [('blade', m)])


def rock(name, seed, sx, sy, sz):
    """A boulder: Blender's Displace modifier pushes an icosphere along its normals by a noise texture."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=3, radius=1.0)
    ob = bpy.context.active_object
    ob.matrix_world = Matrix.Translation((seed * 3.7, seed * 1.9, 0))
    for scale, strength, kind in ((1.1, 0.55, 'VORONOI'), (0.45, 0.16, 'CLOUDS')):
        tx = bpy.data.textures.new('n', kind)
        tx.noise_scale = scale
        mod = ob.modifiers.new('noise', 'DISPLACE')
        mod.texture, mod.texture_coords, mod.strength, mod.mid_level = tx, 'GLOBAL', strength, 0.4
    ev = ob.evaluated_get(bpy.context.evaluated_depsgraph_get())
    me = ev.to_mesh()
    me.calc_loop_triangles()
    m = Mesh()
    zlo = min(v.co.z for v in me.vertices)
    for t in me.loop_triangles:               # faceted, as split stone
        n = Vector(t.normal)
        n = Vector((n.x / sx, n.y / sy, n.z / sz))
        ids = [m.vert(Vector((me.vertices[i].co.x * sx, me.vertices[i].co.y * sy, (me.vertices[i].co.z - zlo * 0.6) * sz)), n * 0.6 + Vector(me.vertices[i].normal) * 0.4) for i in t.vertices]
        m.tri(*ids)
    ev.to_mesh_clear()
    pack(name, [('rock', m)])


tree_neem()
tree_ashoka()
shrub()
grass()
rock('rock_a', 1, 1.0, 0.75, 0.6)
rock('rock_b', 4, 0.8, 0.95, 0.75)

js = ('/* Trees, shrubs, grass and rocks grown in Blender by blender/make_foliage.py. Do not edit by hand:\n'
      '   run that script again instead. They join the furniture models (models-data.js), packed the same way. */\n'
      'window.FURNITURE_MODELS = Object.assign(window.FURNITURE_MODELS || {}, ' + json.dumps(MODELS, separators=(',', ':')) + ');\n')
with open(OUT, 'w', encoding='utf-8', newline='\n') as f:
    f.write(js)
print('wrote', OUT, len(js) // 1024, 'KB')
