"""Step 3: the clothes. A polo and slacks are cut from a loosened copy of the body, posed in the
address stance, dropped onto the body as real cloth so they crease where a golfer's do, and
then carried back to the rest pose. Needs Blender's Python module (pip install bpy)."""
import json, sys, os
import numpy as np
import bpy, bmesh
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from scipy.spatial import cKDTree
from scipy.spatial.transform import Rotation as R
import body

HERE = os.path.dirname(os.path.abspath(__file__))

def pose_mats(m, stance):
    M = np.zeros((len(m['names']), 4, 4))
    for i, n in enumerate(m['names']):
        a = stance[n]; q = R.from_quat(a[:4]).as_matrix(); M[i, :3, :3] = q; M[i, :3, 3] = np.array(a[4:]) - q @ m['J'][i]; M[i, 3, 3] = 1
    return M
def skin(V, W, M):
    A = np.einsum('ij,jkl->ikl', W, M); return np.einsum('ikl,il->ik', A, np.c_[V, np.ones(len(V))])[:, :3]
def unskin(V, W, M):
    A = np.einsum('ij,jkl->ikl', W, M); return np.einsum('ikl,il->ik', np.linalg.inv(A), np.c_[V, np.ones(len(V))])[:, :3]

def tris(F): return np.array([[f[0], f[i], f[i + 1]] for f in F for i in range(1, len(f) - 1)])
def obj(name, V, F):
    me = bpy.data.meshes.new(name); me.from_pydata([tuple(v) for v in V], [], [tuple(int(i) for i in f) for f in F]); me.update()
    o = bpy.data.objects.new(name, me); bpy.context.scene.collection.objects.link(o); return o
def geom(o):
    d = bpy.context.evaluated_depsgraph_get(); e = o.evaluated_get(d).data
    V = np.empty(len(e.vertices) * 3); e.vertices.foreach_get('co', V); return V.reshape(-1, 3), [tuple(p.vertices) for p in e.polygons]
def apply(o, kind, **k):
    md = o.modifiers.new(kind, kind)
    for a, b in k.items(): setattr(md, a, b)
    V, F = geom(o); o.modifiers.clear(); me = bpy.data.meshes.new(o.name); me.from_pydata([tuple(v) for v in V], [], F); me.update(); o.data = me; return o

def cut(o, co, no, where=None):
    """slice the mesh with a plane and drop everything on the side the normal points to"""
    bm = bmesh.new(); bm.from_mesh(o.data)
    geo = bm.verts[:] + bm.edges[:] + bm.faces[:]
    if where: fs = [f for f in bm.faces if where(f.calc_center_median())]; geo = list({v for f in fs for v in f.verts}) + list({e for f in fs for e in f.edges}) + fs
    r = bmesh.ops.bisect_plane(bm, geom=geo, dist=1e-5, plane_co=co, plane_no=no)
    n = Vector(no); c = Vector(co)
    dead = [f for f in bm.faces if (f.calc_center_median() - c).dot(n) > 0 and (not where or where(f.calc_center_median()))]
    bmesh.ops.delete(bm, geom=dead, context='FACES'); bm.to_mesh(o.data); bm.free()
def biggest(o, weld=0.0045):
    """tidy the cut edges and keep the one piece that matters"""
    bm = bmesh.new(); bm.from_mesh(o.data); bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=weld); bm.verts.ensure_lookup_table(); seen, best = set(), []
    for v in bm.verts:
        if v in seen: continue
        st, comp = [v], []; seen.add(v)
        while st:
            a = st.pop(); comp.append(a)
            for e in a.link_edges:
                b = e.other_vert(a)
                if b not in seen: seen.add(b); st.append(b)
        if len(comp) > len(best): best = comp
    keep = set(best); bmesh.ops.delete(bm, geom=[v for v in bm.verts if v not in keep], context='VERTS'); bm.to_mesh(o.data); bm.free()

def loosen(m, amount, voxel, smooth):
    """a copy of the body, pushed out by `amount(p, part)` and remeshed into an even, folds-ready grid"""
    n = 13380; V = m['V'][:n].copy(); F = [f for f, g in zip(m['F'], m['G']) if g == 'body']
    N = __import__('glb').normals(V, tris(F))
    o = obj('loose', V + N * amount(V, m['W'][:n])[:, None], F)
    apply(o, 'REMESH', mode='VOXEL', voxel_size=voxel, use_smooth_shade=True); apply(o, 'SMOOTH', factor=0.5, iterations=smooth); return o

def drape(m, o, M, pin, frames, **k):
    """weights from the nearest skin, then let gravity have it in the address stance"""
    n = 13380; V, F = geom(o); t = cKDTree(m['V'][:n]); d, i = t.query(V, k=6); w = 1 / (d + 0.004); w /= w.sum(1, keepdims=True); W = np.einsum('ij,ijk->ik', w, m['W'][:n][i])
    # smooth the weights over the cloth, so it bends more gently than skin
    nb = [set() for _ in V]
    for f in F:
        for a in range(len(f)): nb[f[a]].add(f[a - 1]); nb[f[a - 1]].add(f[a])
    rows = np.concatenate([[a] * len(s) for a, s in enumerate(nb)]).astype(int); cols = np.concatenate([list(s) for s in nb]).astype(int); deg = np.bincount(rows, minlength=len(V))[:, None]
    for _ in range(k.pop('soft', 14)):
        s = np.zeros_like(W); np.add.at(s, rows, W[cols]); W = 0.5 * W + 0.5 * s / deg
    P = skin(V, W, M); c = obj('cloth', P, F)
    B = skin(m['V'][:n], m['W'][:n], M); bo = obj('body', B, [f for f, g in zip(m['F'], m['G']) if g == 'body']); bo.modifiers.new('c', 'COLLISION'); bo.collision.thickness_outer = 0.004; bo.collision.cloth_friction = 12
    vg = c.vertex_groups.new(name='pin'); pw = pin(V)
    for a in np.where(pw > 0)[0]: vg.add([int(a)], float(pw[a]), 'REPLACE')
    md = c.modifiers.new('cloth', 'CLOTH'); s = md.settings; s.quality = 7; s.mass = 0.25; s.tension_stiffness = s.compression_stiffness = k.pop('stiff', 14); s.shear_stiffness = 5; s.bending_stiffness = k.pop('bend', 0.35); s.vertex_group_mass = 'pin'; s.pin_stiffness = 1.5
    s.shrink_min = k.pop('shrink', -0.04); s.air_damping = 3; s.tension_damping = s.compression_damping = 12
    cs = md.collision_settings; cs.collision_quality = 3; cs.distance_min = 0.003; cs.use_self_collision = True; cs.self_distance_min = 0.004
    md.point_cache.frame_end = frames; sc = bpy.context.scene; sc.frame_end = frames
    sc.gravity = (0, -9.8, 0)
    for f in range(1, frames + 1): sc.frame_set(f)
    Q, F2 = geom(c); assert len(Q) == len(V)
    bpy.data.objects.remove(c); bpy.data.objects.remove(bo)
    # press it: takes out the simulation's jitter and leaves the folds
    for _ in range(k.pop('press', 3)):
        s = np.zeros_like(Q); np.add.at(s, rows, Q[cols]); free = (deg[:, 0] > 3)[:, None]; Q = np.where(free, 0.55 * Q + 0.45 * s / deg, Q)
    return dict(V=unskin(Q, W, M), P=Q, F=F, W=W, rest=V)

def main(root, out, only=None):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    m = body.make(root); J = {n: m['J'][i] for i, n in enumerate(m['names'])}; ix = {n: i for i, n in enumerate(m['names'])}
    M = pose_mats(m, json.load(open(HERE + '/stance.json'))['address'])
    part = lambda W, *names: W[:, [ix[n] for n in names]].sum(1)
    if only != 'slacks':
        def amt(V, W):
            y = V[:, 1]; waist = np.exp(-((y - 1.2) / 0.12) ** 2)
            return 0.013 + 0.012 * waist + 0.012 * part(W, 'armAL', 'armBL', 'armAR', 'armBR')
        o = loosen(m, amt, 0.0105, 22)
        WAIST = 1.055
        cut(o, (0, WAIST, 0), (0, -1, 0))
        ne = J['neckA'] + np.array([-0.012, -0.012, 0]); nn = np.array([0.42, 1, 0]); nn /= np.linalg.norm(nn)     # the neck opening dips at the front
        cut(o, tuple(ne), tuple(nn), lambda c: abs(c.z) < 0.115)
        for s, sg in (('L', -1), ('R', 1)):
            a, e = J['armA' + s], J['foreA' + s]; d = (e - a) / np.linalg.norm(e - a)
            cut(o, tuple(a + d * np.linalg.norm(e - a) * 0.72), tuple(d), lambda c: c.z * sg > 0.17 and np.linalg.norm(np.cross(np.array(c) - a, d)) < 0.13)
        biggest(o)
        def pin(V):
            w = np.clip((WAIST + 0.035 - V[:, 1]) / 0.03, 0, 1); nk = (V - ne) @ nn
            return np.maximum(w, np.where((np.abs(V[:, 2]) < 0.13), np.clip((nk + 0.03) / 0.022, 0, 1), 0))
        r = drape(m, o, M, pin, 40, shrink=-0.022, bend=1.6)
        np.savez(out + '/shirt.npz', V=r['V'], P=r['P'], W=r['W'], F=np.array(r['F'], object), rest=r['rest'], allow_pickle=True); print('shirt', len(r['V']), len(r['F']))
    if only != 'shirt':
        def amt(V, W):
            y = V[:, 1]; return 0.009 + 0.011 * part(W, 'thighAL', 'thighBL', 'thighAR', 'thighBR') + 0.024 * part(W, 'calfAL', 'calfBL', 'calfAR', 'calfBR', 'footL', 'footR')
        o = loosen(m, amt, 0.0115, 26)
        cut(o, (0, 1.112, 0), (0, 1, 0)); cut(o, (0.03, 0.068, 0), (0.42, -1, 0))
        biggest(o)
        r = drape(m, o, M, lambda V: np.clip((V[:, 1] - 1.055) / 0.03, 0, 1), 40, shrink=-0.012, bend=4, stiff=25)
        np.savez(out + '/slacks.npz', V=r['V'], P=r['P'], W=r['W'], F=np.array(r['F'], object), rest=r['rest'], allow_pickle=True); print('slacks', len(r['V']), len(r['F']))

if __name__ == '__main__': main(*sys.argv[1:])
