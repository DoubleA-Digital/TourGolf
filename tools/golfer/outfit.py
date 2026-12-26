"""Step 4: put the golfer together. Face, hair, cap, collar, belt, glove and shoes are added to
the body and the draped clothes, everything is shaded where it meets, and one skinned mesh is written.
usage: python outfit.py <mpfb2 data folder> <folder with shirt.npz and slacks.npz> <out.glb>"""
import json, sys
import numpy as np
import bpy
from PIL import Image
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from scipy.spatial import cKDTree
import body, glb, grip, clothes
from clothes import tris, skin, pose_mats, obj, geom

SKIN, SHIRT, TROUSERS, SHOE, SOLE, GLOVE, HAIR, CAP, LEATHER, PLAIN, TRIM, METAL = range(12)
NB = 13380
sm = lambda a, b, x: (lambda t: t * t * (3 - 2 * t))(np.clip((np.asarray(x, float) - a) / (b - a), 0, 1))
unit = lambda v: v / np.maximum(1e-12, np.linalg.norm(v, axis=-1, keepdims=True))

class Kit:
    """collects parts: vertices, triangles, colour (a shade, multiplied by the zone's tint in the game), zone and weights"""
    def __init__(s, m): s.m, s.p, s.tree = m, [], cKDTree(m['V'][:NB])
    def near(s, V, k=4, soft=0.004):
        d, i = s.tree.query(V, k=k); w = 1 / (d + soft); w /= w.sum(1, keepdims=True); return np.einsum('ij,ijk->ik', w, s.m['W'][:NB][i])
    def bone(s, V, n): W = np.zeros((len(V), len(s.m['names']))); W[:, s.m['names'].index(n)] = 1; return W
    def add(s, V, T, zone, col=1.0, W=None, N=None, thin=False):
        V = np.asarray(V, float); T = np.asarray(T, int); col = np.asarray(col, float)
        if col.ndim == 0: col = np.full((len(V), 3), col)
        elif col.ndim == 1: col = np.tile(col, (len(V), 1)) if len(col) == 3 else np.repeat(col[:, None], 3, 1)
        s.p.append(dict(V=V, T=T, C=col, Z=np.full(len(V), zone), W=s.near(V) if W is None else W, N=glb.normals(V, T) if N is None else N, thin=thin))
    def both(s, V, T, zone, col=1.0, W=None, **k):
        """a part for the right side and its mirror image for the left"""
        s.add(V, T, zone, col, W, **k); L = V * [1, 1, -1]; WL = None if W is None else s.swap(W); s.add(L, np.asarray(T)[:, ::-1], zone, col, WL, **k)
    def swap(s, W):
        nm = s.m['names']; o = [nm.index(n[:-1] + ('L' if n[-1] == 'R' else 'R')) if n[-1] in 'LR' and n not in ('head',) else i for i, n in enumerate(nm)]; return W[:, o]

def grid(P, closed_u=False, flip=False):
    """points P[v][u] -> vertices and triangles"""
    P = np.asarray(P, float); nv, nu = P.shape[:2]; T = []
    for a in range(nv - 1):
        for b in range(nu if closed_u else nu - 1):
            c = (b + 1) % nu; i, j, k, l = a * nu + b, a * nu + c, (a + 1) * nu + c, (a + 1) * nu + b; T += [[i, j, k], [i, k, l]]
    T = np.array(T); return P.reshape(-1, 3), T[:, ::-1] if flip else T
def face_out(V, T, c):
    """turn the triangles so they look away from c"""
    n = np.cross(V[T[:, 1]] - V[T[:, 0]], V[T[:, 2]] - V[T[:, 0]]); d = V[T].mean(1) - c; return T if (n * d).sum() > 0 else T[:, ::-1]

def refine(V, T, *attr):
    """each triangle into four, bulging a little so the finer surface stays round"""
    E, Q, out = {}, [], []; N = glb.normals(V, T)
    def mid(a, b):
        k = (min(a, b), max(a, b))
        if k not in E:
            E[k] = len(V) + len(Q); e = V[b] - V[a]; Q.append((V[a] + V[b]) / 2 + ((N[a] @ e) * N[a] - (N[b] @ e) * N[b]) * -0.125 * -1); out.append(k)
        return E[k]
    G = []
    for a, b, c in T: x, y, z = mid(a, b), mid(b, c), mid(c, a); G += [[a, x, z], [x, b, y], [z, y, c], [x, y, z]]
    o = np.array(out); return (np.vstack([V, Q]), np.array(G)) + tuple(np.concatenate([A, (A[o[:, 0]] + A[o[:, 1]]) / 2]) for A in attr)
def even_edges(V, T, n=12):
    for _ in range(n):
        for L in loops(T): Q = V[L]; V[L] = 0.5 * Q + 0.25 * (np.roll(Q, 1, 0) + np.roll(Q, -1, 0))
    return V

def loops(T):
    """open edges, joined into closed loops (in triangle order)"""
    E = {}
    for t in T:
        for a, b in ((t[0], t[1]), (t[1], t[2]), (t[2], t[0])): E[(a, b)] = E.get((a, b), 0) + 1
    nx = {a: b for (a, b) in E if (b, a) not in E}; out = []
    while nx:
        a, b = nx.popitem(); L = [a]
        while b in nx: L.append(b); b = nx.pop(b)
        if len(L) > 8: out.append(L)
    return out

def simplify(V, F, target):
    o = obj('s', V, F); md = o.modifiers.new('d', 'DECIMATE'); md.ratio = target / len(tris(F)); md.use_collapse_triangulate = True; Q, G = geom(o); bpy.data.objects.remove(o); return Q, tris(G)

def garment(kit, path, zone, target, keep, hem, tidy=20, press=9):
    d = np.load(path, allow_pickle=True); V, W = d['V'].astype(float), d['W'].astype(float); F = [list(f) for f in d['F']]; T = tris(F)
    # straighten the cut edges, then a light press
    for _ in range(tidy):
        for L in loops(T): Q = V[L]; V[L] = 0.5 * Q + 0.25 * (np.roll(Q, 1, 0) + np.roll(Q, -1, 0))
    E = np.vstack([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]]); E = np.unique(np.sort(E, 1), axis=0); dg = np.bincount(E.reshape(-1), minlength=len(V))[:, None]; rim = np.zeros(len(V), bool)
    for L in loops(T): rim[L] = True
    for i in range(press * 2):
        a = np.zeros_like(V); np.add.at(a, E[:, 0], V[E[:, 1]]); np.add.at(a, E[:, 1], V[E[:, 0]]); V = np.where(rim[:, None], V, V + (0.5 if i % 2 == 0 else -0.52) * (a / np.maximum(1, dg) - V))
    N0 = glb.normals(V, T)
    Q, G = simplify(V, T, target); t = cKDTree(V); dd, i = t.query(Q, k=4); w = 1 / (dd + 0.002); w /= w.sum(1, keepdims=True)
    W2 = np.einsum('ij,ijk->ik', w, W[i]); N = unit(np.einsum('ij,ijk->ik', w, N0[i]))          # the fine cloth's own normals keep the folds
    ok = keep(Q[G].mean(1)); G = G[ok]; u = np.unique(G); r = -np.ones(len(Q), int); r[u] = range(len(u)); G = r[G]; Q, W2, N = Q[u], W2[u], N[u]
    kit.add(Q, G, zone, 1.0, W2, N)
    # turn each open edge under, so cloth has a thickness and no one sees inside
    for L in loops(G):
        P = Q[L]; c = P.mean(0); inn = hem(c)
        if inn is None: continue
        rad = P - c; k = 1 - 0.0045 / np.maximum(0.02, np.linalg.norm(rad, axis=1))[:, None]; ring = [P, c + rad * k + inn * 0.002, c + rad * (k - 0.09) + inn * 0.045]
        A, H = grid(ring, True); H = H[:, ::-1]; kit.add(A, H, zone, np.repeat([0.92, 0.6, 0.3], len(L)), np.tile(W2[L], (3, 1)))
        # a stitched band round the hem
        off = N[L] * 0.0022; band = [P + off * 0.2 - inn * 0.001, P + off, P + off + inn * 0.014, P + off * 0.1 + inn * 0.0155]; A, H = grid(band, True); kit.add(A, H, zone, np.repeat([0.9, 1.03, 1.03, 0.78], len(L)), np.tile(W2[L], (4, 1)), thin=True)
    return Q, G

def build(root, cl, out):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    m = body.make(root); J = {n: m['J'][i] for i, n in enumerate(m['names'])}; ix = {n: i for i, n in enumerate(m['names'])}; kit = Kit(m)
    BV, BW = m['V'][:NB], m['W'][:NB]; bf = [f for f, g in zip(m['F'], m['G']) if g == 'body']; BT = tris(bf); BN = glb.normals(BV, BT)
    bvh = BVHTree.FromPolygons([tuple(v) for v in BV], [tuple(map(int, t)) for t in BT])
    part = lambda *n: BW[:, [ix[k] for k in n]].sum(1)
    def hit(o, d, t=bvh, far=3.0): r = t.ray_cast(Vector(o), Vector(d).normalized(), far); return None if r[0] is None else np.array(r[0])

    # ================= skin =================
    mask = lambda n: np.asarray(Image.open(f'{root}/textures/mpfb_{n}.jpg').convert('L').resize((512, 512), Image.LANCZOS), float) / 255
    uv, first = [], {}
    for l in open(f'{root}/3dobjs/base.obj'):
        if l.startswith('vt '): uv.append([float(x) for x in l.split()[1:3]])
        elif l.startswith('f '):
            for a in l.split()[1:]: v, t = a.split('/')[:2]; first.setdefault(int(v) - 1, int(t) - 1)
    uv = np.array(uv); UV = uv[[first[i] for i in range(NB)]]
    at = lambda M: M[np.clip(((1 - UV[:, 1]) * 511).astype(int), 0, 511), np.clip((UV[:, 0] * 511).astype(int), 0, 511)]
    x, y, z = BV.T; head = part('head')
    col = np.ones((NB, 3)); mix = lambda c, w: col.__setitem__(slice(None), col * (1 - w[:, None]) + col * np.array(c) * w[:, None])
    lips, nails, ears = at(mask('lips')), at(mask('fingernails')), at(mask('ears'))
    EY = m['V'][m['rng']('helper-r-eye')]; ec = (EY.min(0) + EY.max(0)) / 2; er = np.ptp(EY[:, 1]) / 2
    fr = lambda px, py, pz, s: np.exp(-(((x - px) ** 2 + (y - py) ** 2 + (np.abs(z) - pz) ** 2) / s ** 2)) * head
    nose = BV[(head > 0.5) & (np.abs(z) < 0.02) & (y < ec[1]) & (y > ec[1] - 0.06)]; nose = nose[nose[:, 0].argmax()]
    ly = y[lips > 0.6].mean(); chin = y[(head > 0.5) & (x > 0.13)].min()
    mix([1.06, 0.86, 0.82], fr(nose[0], nose[1], 0, 0.02) * 0.8 + fr(ec[0] + 0.005, nose[1], 0.045, 0.03) * 0.55 + np.clip(ears, 0, 1) * 0.6 * head)
    mix([0.9, 0.62, 0.6], np.clip(lips * 1.2, 0, 1) * head)
    # a day's stubble over jaw, chin and lip, and the soft shadow of the eye sockets
    beard = sm(nose[1] - 0.012, ly - 0.01, y) * 0 + sm(nose[1] - 0.004, nose[1] - 0.022, y) * sm(0.075, 0.105, x) * (1 - np.clip(lips * 1.5, 0, 1)) * head * sm(chin - 0.045, chin - 0.012, y)
    mix([0.66, 0.68, 0.72], beard * 0.62)
    mix([0.72, 0.62, 0.6], fr(ec[0] + 0.012, ec[1] + 0.006, abs(ec[2]), 0.021) * 0.55)
    mix([1.12, 0.96, 0.94], np.clip(nails, 0, 1) * 0.9)
    knuck = np.zeros(NB)
    for f in range(2, 6):
        for j in (1, 2): knuck += np.exp(-(np.linalg.norm(np.abs(BV - J[f'f{f}{j}R'] * [1, 1, 1]) if False else BV * [1, 1, 1] - np.where(z[:, None] > 0, J[f'f{f}{j}R'], J[f'f{f}{j}L']), axis=1) / 0.009) ** 2)
    mix([1.04, 0.86, 0.82], np.clip(knuck, 0, 1) * 0.5)
    hand = {s: part('hand' + s, *[f'f{a}{b}{s}' for a in range(1, 6) for b in range(1, 4)]) for s in 'LR'}
    along = lambda s: ((BV - J['armA' + s]) @ unit(J['foreA' + s] - J['armA' + s])) / np.linalg.norm(J['foreA' + s] - J['armA' + s])
    arm = {s: (part('armA' + s, 'armB' + s, 'foreA' + s, 'foreB' + s) + hand[s] > 0.6) & ((along(s) > 0.42) | (part('foreA' + s, 'foreB' + s) + hand[s] > 0.5)) for s in 'LR'}
    neck = (part('head') > 0.5) | ((y > 1.47) & (np.abs(z) < 0.16) & (part('neckA', 'neckB', 'head', 'spineC', 'clavL', 'clavR') > 0.6))
    # how far from the wrist, up the forearm: the glove covers the lead hand to just past it
    fa = lambda s: ((BV - J['hand' + s]) @ unit(J['hand' + s] - J['foreA' + s]))
    glove = (fa('L') > -0.034) & (part('foreB' + 'L') + hand['L'] > 0.5) & (z < 0)
    sock = (y < 0.36) & (y > 0.075) & (part('calfBR', 'calfAR', 'calfBL', 'calfAL', 'footL', 'footR') > 0.6)
    def take(sel, zone, colr, push=0.0):
        T = BT[sel[BT].all(1)]; u = np.unique(T); r = -np.ones(NB, int); r[u] = range(len(u)); kit.add(BV[u] + BN[u] * push, r[T], zone, colr[u] if np.ndim(colr) else colr, BW[u], BN[u])
    take(neck | (arm['L'] & (fa('L') < 0.016)) | arm['R'], SKIN, col)
    gc = np.ones(NB) * 1.0
    gc *= 1 - 0.25 * np.exp(-((fa('L') + 0.013) / 0.003) ** 2) - 0.12 * np.clip(knuck, 0, 1)          # stitched cuff, creased knuckles
    T = BT[glove[BT].all(1)]; u = np.unique(T); r = -np.ones(NB, int); r[u] = range(len(u)); GV, GT, gn, gg, gw = refine(BV[u], r[T], BN[u], gc[u], BW[u]); GV = even_edges(GV, GT, 25); kit.add(GV + unit(gn) * 0.0016, GT, GLOVE, gg, gw, unit(gn))
    take(sock, PLAIN, 0.93, 0.0015)
    # the glove's closing tab, in the player's colour, on the back of the wrist
    hb = J['handL']; bk = unit(np.cross(J['f31L'] - hb, J['f51L'] - J['f21L'])); mid = hb + (J['f31L'] - hb) * 0.13
    if (BV[np.argmin(np.linalg.norm(BV - (mid + bk * 0.02), axis=1))] - mid) @ bk < 0.004: bk = -bk
    ax, si = unit(J['f31L'] - hb), unit(J['f51L'] - J['f21L']); P = []
    for a in np.linspace(-0.009, 0.009, 4):
        row = []
        for b in np.linspace(-0.024, 0.016, 8): h = hit(mid + ax * a + si * b + bk * 0.06, -bk); row.append((h if h is not None else mid + ax * a + si * b) + bk * 0.0034)
        P.append(row)
    A, T = grid(P); T = face_out(A, T, mid); kit.add(A, T, TRIM, 1.0)

    # ---- eyes ----
    for sg in (1, -1):
        c = ec * [1, 1, sg]; P, C = [], []; tilt = 0.05 * sg
        for a in np.radians([0, 5, 10, 11, 17, 24, 26, 28, 34, 46, 62, 85, 110]):
            P.append([c + er * 0.985 * np.array([np.cos(a), np.sin(a) * np.sin(b), np.sin(a) * np.cos(b)]) for b in np.linspace(0, 2 * np.pi, 20, endpoint=False)])
            d = np.degrees(a); k = [0.015] * 3 if d < 10.5 else ([0.16, 0.1, 0.055] if d < 20 else [0.1, 0.06, 0.035]) if d < 25 else [0.2, 0.17, 0.15] if d < 27 else [0.78, 0.74, 0.7] if d < 40 else [0.7, 0.62, 0.58]
            C += [k] * 20
        A, T = grid(P, True); T = face_out(A, T, c); kit.add(A, T, PLAIN, np.array(C), kit.bone(A, 'head'))
        # eyebrow: a tapering strip laid on the brow
        P, C = [], []
        for t in np.linspace(0, 1, 15):
            zz = sg * (0.0125 + 0.043 * t); yy = ec[1] + 0.0215 + 0.0045 * np.sin(np.pi * min(1, t * 0.8)) - 0.004 * sm(0.62, 1, t); wd = 0.0036 * (1 - 0.72 * sm(0.35, 1, t)) * sm(-0.12, 0.12, t); row = []
            for q in (-1.15, -0.45, 0.45, 1.15):
                h = hit([0.32, yy + q * wd, zz], [-1, 0, -0.0 * sg]); row.append(h + np.array([0.0013 if abs(q) < 1 else -0.001, 0, 0]))
            P.append(row); C += [0.75, 0.62 + 0.3 * (len(P) % 2), 0.72 + 0.2 * (len(P) % 3 == 0), 0.75]
        A, T = grid(P); T = face_out(A, T, ec * [0, 1, 0]); kit.add(A, T, HAIR, np.array(C), kit.bone(A, 'head'), thin=True)
        # upper lash line
    # ---- hair: short sides and back, showing under the cap ----
    ear = np.array([0.052, 1.838]); hx, hy = x, y
    line = np.where(hx < ear[0] - 0.012, 1.772 + 0.02 * sm(-0.03, 0.04, hx), np.where(hx < ear[0] + 0.022, 1.892, 1.838))      # nape, over the ear, sideburn
    front = 0.094 - 0.25 * np.clip(1.88 - hy, 0, 0.08)
    hm = head * sm(-0.004, 0.012, hy - line) * sm(0.0, -0.010, hx - front) * (1 - np.clip(ears * 3, 0, 1)); rs = np.random.default_rng(4)
    sel = (hm > 0.0) & (y < 1.915); T = BT[sel[BT].any(1) & (head[BT] > 0.5).all(1) & (ears[BT] < 0.5).all(1)]; u = np.unique(T); r = -np.ones(NB, int); r[u] = range(len(u))
    HV, HT, hn, hh, hw_ = refine(BV[u], r[T], BN[u], hm[u], BW[u]); ok = (hh[HT] > 0.16).all(1); HT = HT[ok]; q = np.unique(HT); r = -np.ones(len(HV), int); r[q] = range(len(q)); HV, HT, hn, hh, hw_ = HV[q], r[HT], unit(hn[q]), hh[q], hw_[q]
    HV = even_edges(HV, HT, 20); edge = np.ones(len(HV)); [edge.__setitem__(L, 0.0) for L in loops(HT)]
    for _ in range(3): e2 = edge.copy(); np.minimum.at(e2, HT[:, 0], (edge[HT].sum(1) + 0) / 3); np.minimum.at(e2, HT[:, 1], edge[HT].sum(1) / 3); np.minimum.at(e2, HT[:, 2], edge[HT].sum(1) / 3); edge = e2
    kit.add(HV + hn * (0.0007 + 0.0058 * edge)[:, None], HT, HAIR, (0.72 + 0.5 * rs.random(len(HV))) * (0.75 + 0.25 * edge), hw_, thin=True)

    # ---- cap ----
    cc = np.array([0.07, 1.872, 0]); NA = 64; az = np.linspace(-np.pi, np.pi, NA, endpoint=False)
    rim_y = lambda a: 1.906 - 0.052 * (0.5 - 0.5 * np.cos(a)) ** 0.8 - cc[1]; P, C = [], []
    fine = [0, 0.015, 0.05, 0.1, 0.2, 0.32, 0.45, 0.58, 0.7, 0.81, 0.9, 0.96, 1]
    R = np.zeros((len(fine), NA)); D = np.zeros((len(fine), NA, 3))
    for i, f in enumerate(fine):
        for j, a in enumerate(az):
            e0 = np.arctan2(rim_y(a), 0.1); e = e0 + (np.pi / 2 - e0) * f; d = np.array([np.cos(e) * np.cos(a), np.sin(e), np.cos(e) * np.sin(a)]); D[i, j] = d
            h = hit(cc + d * 0.4, -d); R[i, j] = np.linalg.norm(h - cc)
    for _ in range(3): R = (R * 2 + np.roll(R, 1, 1) + np.roll(R, -1, 1)) / 4
    fr3 = np.cos(az); seam = np.minimum(np.abs((az / (np.pi / 3)) % 1), 1 - np.abs((az / (np.pi / 3)) % 1))
    for i, f in enumerate(fine):
        puff = 0.0085 + 0.007 * np.sin(np.pi * min(1, f * 1.15)) + 0.008 * np.clip(fr3, 0, 1) * np.sin(np.pi * np.clip(f * 1.3, 0, 1)); P.append(cc + D[i] * (R[i] + puff - (0.0012 * (seam < 0.05)))[:, None])
        C.append(np.where(seam < 0.05, 0.9, 1.0) * (0.86 if 0.01 < f < 0.06 else 1))
    P.insert(0, cc + D[0] * (R[0] + 0.0015)[:, None] + [0, 0.004, 0]); C.insert(0, np.full(NA, 0.5))
    A, T = grid(P, True); T = face_out(A, T, cc); kit.add(A, T, CAP, np.concatenate(C), kit.bone(A, 'head'))
    top = P[-1].mean(0); B = [[top + np.array([np.cos(b) * r, h, np.sin(b) * r]) for b in np.linspace(0, 2 * np.pi, 12, endpoint=False)] for r, h in ((0.0085, -0.001), (0.0075, 0.0025), (0.004, 0.004), (0.0002, 0.0044))]
    A, T = grid(B, True); T = face_out(A, T, top); kit.add(A, T, TRIM, 1.0, kit.bone(A, 'head'))
    # the peak: curved side to side, stiff, dark underneath
    ba = np.radians(np.linspace(-68, 68, 27)); K = [0, 0.18, 0.4, 0.62, 0.82, 0.96, 1.0]
    rimp = np.array([cc + (lambda d: d * (np.interp(a, az, R[0]) + 0.007))(np.array([np.cos(np.arctan2(rim_y(a), 0.1)) * np.cos(a), np.sin(np.arctan2(rim_y(a), 0.1)), np.cos(np.arctan2(rim_y(a), 0.1)) * np.sin(a)])) for a in ba])
    Lb = 0.083 * np.cos(ba * 90 / 69) ** 0.55
    peak = lambda k, o: np.array([p + np.array([L * k, o - 0.016 * k * L / 0.083 - 2.6 * (p[2] * (1 + 0.1 * k)) ** 2 * min(1, k * 1.6 + 0.12), p[2] * 0.10 * k]) for p, L in zip(rimp, Lb)])
    A, T = grid([peak(k, 0.0016 if k < 1 else 0) for k in K]); T = T if np.cross(A[T[:, 1]] - A[T[:, 0]], A[T[:, 2]] - A[T[:, 0]])[:, 1].sum() > 0 else T[:, ::-1]
    c2 = np.concatenate([np.full(27, c) for c in (0.8, 1, 1, 1, 0.97, 1, 0.9)]); kit.add(A, T, CAP, c2, kit.bone(A, 'head'))
    A2, T2 = grid([peak(k, -0.0016 if k < 1 else 0) for k in K]); T2 = T2 if np.cross(A2[T2[:, 1]] - A2[T2[:, 0]], A2[T2[:, 2]] - A2[T2[:, 0]])[:, 1].sum() < 0 else T2[:, ::-1]; kit.add(A2, T2, CAP, 0.55, kit.bone(A2, 'head'))
    # a badge on the front panel: a flag over a small green
    capb = BVHTree.FromPolygons([tuple(v) for v in kit.p[-4]['V']], [tuple(map(int, t)) for t in kit.p[-4]['T']])
    def patch(poly, lift, zone, c=1.0):
        Q = [hit([0.5, 1.934 + b, a], [-1, 0, 0], capb) for a, b in poly]; Q = np.array(Q) + [lift, 0, 0]; k = Q.mean(0); A = np.vstack([Q, k]); n = len(Q); T = np.array([[i, (i + 1) % n, n] for i in range(n)]); kit.add(A, face_out(A, T, cc), zone, c, kit.bone(A, 'head'), thin=True)
    el = lambda r1, r2, y0, n=18: [(np.cos(t) * r1, y0 + np.sin(t) * r2) for t in np.linspace(0, 2 * np.pi, n, endpoint=False)]
    patch(el(0.0165, 0.0135, 0), 0.0012, TRIM); patch([(-0.0012, -0.008), (0.0004, -0.008), (0.0004, 0.0085), (-0.0012, 0.0085)], 0.002, CAP); patch([(0.0004, 0.0085), (0.0004, 0.0015), (0.0085, 0.005)], 0.002, CAP); patch(el(0.0075, 0.002, -0.008, 12), 0.002, CAP)

    # ================= clothes =================
    BELT0, BELT1 = 1.071, 1.109; amid = lambda s: J['foreA' + s] - J['armA' + s]
    def shirt_hem(c):
        if abs(c[2]) > 0.15: s = 'L' if c[2] < 0 else 'R'; return -unit(amid(s))
        return None
    SV, ST = garment(kit, cl + '/shirt.npz', SHIRT, 10500, lambda c: c[:, 1] > BELT0 + 0.012, shirt_hem)
    TV, TT = garment(kit, cl + '/slacks.npz', TROUSERS, 11500, lambda c: c[:, 1] < BELT1 - 0.012, lambda c: unit(J['calfA' + ('L' if c[2] < 0 else 'R')] - J['foot' + ('L' if c[2] < 0 else 'R')]) if c[1] < 0.3 else None)
    both = np.vstack([SV, TV]); band = both[(both[:, 1] > BELT0 - 0.012) & (both[:, 1] < BELT1 + 0.012)]
    bc = np.array([(band[:, 0].min() + band[:, 0].max()) / 2, (BELT0 + BELT1) / 2, 0]); ba2 = np.arctan2(band[:, 2], band[:, 0] - bc[0]); br = np.hypot(band[:, 2], band[:, 0] - bc[0]); NBt = 72; an = np.linspace(-np.pi, np.pi, NBt, endpoint=False)
    rr = np.array([br[np.abs(np.angle(np.exp(1j * (ba2 - a)))) < 0.09].max() for a in an])
    for _ in range(4): rr = np.maximum((rr * 2 + np.roll(rr, 1) + np.roll(rr, -1)) / 4, rr * 0.996)
    prof = [(BELT0 + 0.001, -0.012), (BELT0, 0.001), (BELT0 + 0.003, 0.0042), (BELT1 - 0.003, 0.0042), (BELT1, 0.001), (BELT1 - 0.001, -0.012)]
    P = [[[bc[0] + np.cos(a) * (r + o), yy, np.sin(a) * (r + o)] for a, r in zip(an, rr)] for yy, o in prof]; A, T = grid(P, True); T = face_out(A, T, bc); kit.add(A, T, LEATHER, np.repeat([0.4, 0.9, 1, 1, 0.9, 0.4], NBt), kit.near(A, 12, 0.03))
    # buckle: a frame round a dark tongue
    r0 = np.interp(0, an, rr) + 0.0062; f0 = bc[0] + r0
    def box(cx, cy, cz, sx, sy, sz, zone, c=1.0):
        o = np.array([[a, b, d] for a in (-1, 1) for b in (-1, 1) for d in (-1, 1)], float) * [sx, sy, sz] + [cx, cy, cz]; F = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [0, 2, 6, 4], [1, 5, 7, 3]]; A = np.concatenate([o[f] for f in F]); T = np.array([[i * 4, i * 4 + 1, i * 4 + 2] for i in range(6)] + [[i * 4, i * 4 + 2, i * 4 + 3] for i in range(6)]); T = np.array([face_out(A, t[None], np.array([cx, cy, cz]))[0] for t in T]); return A, T, zone, c
    ym = (BELT0 + BELT1) / 2
    for b in (box(f0, BELT1 - 0.002, 0, 0.0025, 0.003, 0.021, METAL), box(f0, BELT0 + 0.002, 0, 0.0025, 0.003, 0.021, METAL), box(f0, ym, 0.019, 0.0025, 0.02, 0.0028, METAL), box(f0, ym, -0.019, 0.0025, 0.02, 0.0028, METAL), box(f0 + 0.0005, ym, 0.007, 0.002, 0.0017, 0.012, METAL)):
        A, T, zn, c = b; kit.add(A, T, zn, c, np.tile(kit.near(np.array([[f0, ym, 0]]), 12, 0.03), (len(A), 1)))
    # ---- collar: stands up round the neck, turns over and lies down in two points ----
    L = max((l for l in loops(ST) if SV[l][:, 1].mean() > 1.5), key=len); lp = SV[L]; c0 = lp.mean(0); la = np.arctan2(lp[:, 2], lp[:, 0] - c0[0]); o = np.argsort(la); la, lp = la[o], lp[o]
    nu = 61; op = 0.1; ua = np.linspace(op, 2 * np.pi - op, nu); wrap = np.angle(np.exp(1j * ua)); base = np.array([[np.interp(a, la, lp[:, k], period=2 * np.pi) for k in range(3)] for a in wrap])
    out_ = unit((base - c0) * [1, 0, 1]); frt = np.cos(wrap); point = np.exp(-((np.abs(wrap) - 0.34) / 0.3) ** 2)            # the points, either side of the opening
    sbv = BVHTree.FromPolygons([tuple(v) for v in SV], [tuple(map(int, t)) for t in ST]); rows, shade = [], []
    def lay(P, k):                                                                                   # keep the fall resting on the shirt, not in it
        Q = []
        for p in P:
            h, n, _, dd = sbv.find_nearest(Vector(p)); h, n = np.array(h), np.array(n); e = (p - h) @ n; Q.append(p + n * max(0, k - e))
        return np.array(Q)
    rise = (0.034 - 0.012 * np.clip(frt, 0, 1))[:, None] * [0, 1, 0]
    rows.append(base - out_ * 0.004 + [0, -0.006, 0]); shade.append(0.6)
    rows.append(base * 1 - out_ * 0.008 + rise * 0.55); shade.append(0.62)
    rows.append(base - out_ * 0.0115 + rise); shade.append(0.8)
    rows.append(base - out_ * 0.0085 + rise * 1.12); shade.append(1.02)
    rows.append(base - out_ * 0.004 + rise * 0.98); shade.append(1.02)
    dn = (0.018 + 0.03 * point)[:, None]
    for k, t in enumerate((0.35, 0.7, 1.0)): rows.append(lay(base + out_ * (0.006 + 0.016 * t) + rise * 0.98 * (1 - t) - [0, 1, 0] * dn * t + np.array([1, 0, 0]) * (0.012 * point * t)[:, None], 0.0055)); shade.append([1, 1, 0.92][k])
    rows.append(lay(rows[-1] - out_ * 0.002, 0.0015)); shade.append(0.55)
    A, T = grid(np.array(rows)); n = np.cross(A[T[:, 1]] - A[T[:, 0]], A[T[:, 2]] - A[T[:, 0]]); q = len(T) * 5 // 8; T = T if (n[q:] * (A[T[q:]].mean(1) - c0)).sum() > 0 else T[:, ::-1]
    kit.add(A, T, SHIRT, np.repeat(shade, nu), kit.near(base.repeat(1, 0), 10, 0.02)[np.tile(np.arange(nu), len(rows))])
    A2 = A.copy(); kit.add(A2, T[:, ::-1], SHIRT, np.repeat(shade, nu) * 0.7, kit.near(base, 10, 0.02)[np.tile(np.arange(nu), len(rows))])
    # ---- placket and buttons ----
    fy = np.linspace(base[0][1] - 0.004, base[0][1] - 0.135, 12); P, C = [], []
    for i, yy in enumerate(fy):
        row = []
        for zz, k in ((-0.0135, 0.0004), (-0.0125, 0.0022), (-0.0095, 0.0028), (0, 0.003), (0.0095, 0.0028), (0.0125, 0.0022), (0.0135, 0.0004)): h = hit([0.5, yy, zz], [-1, 0, 0], sbv); row.append(h + [k if 0 < i < 11 else k * 0.4, 0, 0])
        P.append(row); C += [0.72, 0.95, 0.9, 1.03, 0.9, 0.95, 0.72]
    A, T = grid(P); T = face_out(A, T, np.array([0, 1.45, 0])); kit.add(A, T, SHIRT, np.array(C), thin=True)
    for yy in (fy[2], fy[5], fy[9] + 0.004):
        h = hit([0.5, yy, 0], [-1, 0, 0], sbv) + [0.003, 0, 0]; P = [[h + np.array([e, np.sin(b) * r, np.cos(b) * r]) for b in np.linspace(0, 2 * np.pi, 12, endpoint=False)] for r, e in ((0.0052, 0), (0.005, 0.0018), (0.0038, 0.0022), (0.0002, 0.0014))]
        A, T = grid(P, True); T = face_out(A, T, h); kit.add(A, T, PLAIN, np.repeat([0.75, 0.95, 0.9, 0.6], 12), kit.near(np.tile(h, (len(A), 1)), 8, 0.02), thin=True)

    # ================= shoes =================
    ft = BV[(part('footR', 'toeR') > 0.6)]; x0, x1 = ft[:, 0].min() - 0.012, ft[:, 0].max() + 0.013; LX = x1 - x0
    S = np.array([0, .012, .035, .07, .12, .19, .27, .35, .43, .51, .59, .67, .75, .82, .88, .93, .965, .988, 1])
    hw = np.interp(S, [0, .012, .035, .07, .12, .19, .27, .35, .43, .51, .59, .67, .75, .82, .88, .93, .965, .988, 1], [.0004, .0125, .0215, .0285, .0335, .036, .0355, .0355, .0375, .041, .0445, .0465, .0465, .044, .039, .0315, .023, .0135, .0004])
    zc = np.array([(lambda q: (q[:, 2].min() + q[:, 2].max()) / 2)(ft[np.abs(ft[:, 0] - np.clip(x0 + s * LX, x0 + 0.03, x1 - 0.06)) < 0.02]) for s in S]); zc = np.convolve(np.pad(zc, 3, 'edge'), np.ones(7) / 7, 'valid')
    toph = np.interp(S, [0, .035, .07, .12, .2, .3, .38, .45, .53, .62, .72, .82, .9, .96, 1], [.024, .078, .088, .094, .099, .104, .101, .091, .077, .065, .0555, .049, .043, .035, .031])
    spring = 0.011 * sm(0.72, 1, S) + 0.004 * sm(0.1, 0, S); U = 26; th = np.linspace(0, np.pi, U); P, C, X = [], [], []
    se = lambda c, p: np.sign(c) * np.abs(c) ** p
    for s, w, zz, tp, sp in zip(S, hw, zc, toph, spring):
        b = 0.019 + sp; row = []
        for t in th:
            c, q = np.cos(t), np.sin(t); lean = 1 - 0.34 * sm(0.3, 1, q) * sm(0.45, 0.2, s)
            yy = b + (tp - 0.019) * se(q, 0.72 if s > 0.4 else 0.85); row.append([x0 + s * LX, yy, zz + w * se(c, 0.62) * (1.0 + 0.035 * np.sin(np.pi * min(1, (yy - b) / 0.05))) * lean])
        P.append(row)
    P = np.array(P); A, T = grid(P); T = face_out(A, T, np.array([x0 + LX / 2, 0.03, zc.mean()])); wf = kit.near(A, 6, 0.02)
    fw = np.zeros_like(wf); tb = sm(0.6, 0.76, (A[:, 0] - x0) / LX); fw[:, ix['footR']] = 1 - tb; fw[:, ix['toeR']] = tb
    s_ = np.repeat(S, U); t_ = np.tile(np.degrees(th), len(S)); C = np.ones(len(A)) * 0.98
    C *= 1 - 0.3 * np.exp(-((s_ - 0.79) / 0.012) ** 2) * (np.abs(t_ - 90) < 62)                              # toe cap seam
    C *= 1 - 0.28 * np.exp(-((s_ - 0.155) / 0.012) ** 2) * (np.abs(t_ - 90) > 35)                            # heel counter
    face = T; sc_ = s_[face].mean(1); tc_ = t_[face].mean(1); hgt = A[face][:, :, 1].mean(1)
    # a saddle in the player's colour, a darker tongue, white leather everywhere else
    lat = np.minimum(tc_, 180 - tc_); saddle = (sc_ > 0.351) & (sc_ < 0.589) & (lat < 58) & (lat > 8); tongue = (np.abs(tc_ - 90) < 25.5) & (sc_ > 0.351) & (sc_ < 0.589)
    for sel, zone, c in ((saddle, TRIM, C * 0.92), (tongue, SHOE, C * 0.62), (~saddle & ~tongue, SHOE, C)): kit.both(A, face[sel], zone, c, fw, N=None)
    # shared normals across the three panels
    fullN = glb.normals(A, T)
    for p in kit.p[-6:]: p['N'] = fullN * ([1, 1, 1] if p['V'][0][2] > 0 else [1, 1, -1])
    # laces
    ubv = BVHTree.FromPolygons([tuple(v) for v in A], [tuple(map(int, t)) for t in T])
    for i, s in enumerate(np.linspace(0.36, 0.575, 6)):
        w = 0.0175 - 0.0012 * i; cz = np.interp(s, S, zc); P = []
        for zz in np.linspace(-w, w, 9):
            xx = x0 + (s + 0.006 * zz / w * (1 if i % 2 else -1)) * LX; h = ubv.ray_cast(Vector((xx, 0.3, cz + zz)), Vector((0, -1, 0)), 1); h = np.array(h[0]); n = np.array([0.35, 0.9, zz * 14]); n = unit(n); e = 0.0012 if abs(zz) < w * 0.9 else -0.0012
            P.append([h + n * (e + 0.0019 * np.sin(b)) + np.array([1, 0, 0]) * 0.0026 * np.cos(b) for b in np.linspace(0, 2 * np.pi, 6, endpoint=False)])
        a, t = grid(P, True); t = face_out(a, t, a.mean(0) - [0, 0.0, 0]); fwL = np.zeros((len(a), len(m['names']))); fwL[:, ix['footR']] = 1; kit.both(a, t, SHOE, 0.86, fwL, thin=True)
    # sole: a pale midsole over a dark, slightly wider tread
    def ring(k, yy): return np.array([[x0 + LX / 2 + (x0 + s * LX - x0 - LX / 2) * (1 + 0.012 * k), yy + sp, z0 + sg * w * (1 + 0.045 * k)] for sg, rng in ((1, range(len(S))), (-1, range(len(S) - 2, 0, -1))) for s, w, z0, sp in [(S[i], max(hw[i], 0.004), zc[i], spring[i]) for i in rng]])
    lev = [(0.0, 0.0215, .8), (1.3, 0.0205, 1), (1.7, 0.017, 1), (1.6, 0.0105, 1)]; lev2 = [(1.6, 0.0105, .5), (1.9, 0.0092, .9), (1.8, 0.002, .8), (1.0, 0.0002, .6)]
    for lv, zone in ((lev, SHOE), (lev2, SOLE)):
        P = np.array([ring(k, yy) for k, yy, _ in lv]); a, t = grid(P, True); t = face_out(a, t, np.array([x0 + LX / 2, 0.01, zc.mean()])); fs = np.zeros((len(a), len(m['names']))); tb = sm(0.6, 0.76, (a[:, 0] - x0) / LX); fs[:, ix['footR']] = 1 - tb; fs[:, ix['toeR']] = tb; kit.both(a, t, zone, np.repeat([c for *_, c in lv], P.shape[1]), fs)
    a = ring(1.0, 0.0003); n = len(a); h = len(S); t = [[i, i + 1, n - i] for i in range(1, h - 1) if n - i < n] + [[i + 1, n - i - 1, n - i] for i in range(1, h - 2) if n - i < n] + [[0, 1, n - 1]]; t = face_out(a, np.array(t), a.mean(0) + [0, 0.05, 0]); fs = np.zeros((n, len(m['names']))); tb = sm(0.6, 0.76, (a[:, 0] - x0) / LX); fs[:, ix['footR']] = 1 - tb; fs[:, ix['toeR']] = tb; kit.both(a, t, SOLE, 0.6, fs)

    # ================= shade it where parts crowd each other, in the address stance =================
    st = json.load(open(clothes.HERE + '/stance.json'))['address']; M = pose_mats(m, st); off = 0; VV, TT_, CC, ZZ, WW, NN, thin = [], [], [], [], [], [], []
    for p in kit.p: VV.append(p['V']); TT_.append(p['T'] + off); CC.append(p['C']); ZZ.append(p['Z']); WW.append(p['W']); NN.append(p['N']); thin.append(np.full(len(p['V']), p['thin'])); off += len(p['V'])
    V, T, C, Z, W, N = map(np.concatenate, (VV, TT_, CC, ZZ, WW, NN)); thin = np.concatenate(thin); W = W / W.sum(1, keepdims=True)
    P = skin(V, W, M); A = np.einsum('ij,jkl->ikl', W, M)[:, :3, :3]; NP = unit(np.einsum('ikl,il->ik', A, N))
    wb = BVHTree.FromPolygons([tuple(v) for v in P], [tuple(map(int, t)) for t in T]); K = 40; g = (np.arange(K) + 0.5) / K; ph = np.arange(K) * 2.39996; dirs = np.c_[np.sqrt(g) * np.cos(ph), np.sqrt(1 - g), np.sqrt(g) * np.sin(ph)]; ao = np.ones(len(P))
    for i in range(len(P)):
        n = NP[i]; t = unit(np.cross(n, [0.3, 0.1, 1.0])); b = np.cross(n, t); o = Vector(P[i] + n * 0.004); s = 0
        for d in dirs @ np.array([t, n, b]):
            r = wb.ray_cast(o, Vector(d), 0.32)
            if r[0] is not None: s += 1 - (r[3] / 0.32) ** 0.7
        ao[i] = 1 - s / K
    # evened out over neighbours, and never so deep that a different pose looks dirty
    E = np.vstack([T[:, [0, 1]], T[:, [1, 2]], T[:, [2, 0]]])
    for _ in range(2):
        s, k = np.zeros(len(P)), np.zeros(len(P)); np.add.at(s, E[:, 0], ao[E[:, 1]]); np.add.at(k, E[:, 0], 1); np.add.at(s, E[:, 1], ao[E[:, 0]]); np.add.at(k, E[:, 1], 1); ao = np.where(k > 0, (ao + s / np.maximum(1, k)) / 2, ao)
    C = np.clip(C * (0.42 + 0.58 * np.clip(ao * 1.12, 0, 1))[:, None] * 0.8, 0, 1)          # room above 1: the game multiplies back by 1.25
    wi, ww = glb.top4(W); size = glb.write(out, V, N, C, Z, T, wi, ww, m['names'], m['parents'], m['J'], dict(grip=grip.solve(m)))
    print('golfer', len(V), 'vertices', len(T), 'triangles', size, 'bytes')

if __name__ == '__main__': build(*sys.argv[1:])
