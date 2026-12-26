"""A small GLB writer: one skinned, vertex-coloured mesh. Bones rest unrotated, so a bone's
rotation in the game is simply how far it has turned from the rest pose."""
import json, struct
import numpy as np

def write(path, V, N, C, Z, T, WI, WW, names, parents, J, extras):
    order = {n: i for i, n in enumerate(names)}
    blobs, views, acc = [], [], []
    def add(a, comp, typ, target=None, norm=False, mm=False):
        a = np.ascontiguousarray(a); b = a.tobytes(); off = sum(len(x) for x in blobs); b += b'\0' * (-len(b) % 4)
        v = dict(buffer=0, byteOffset=off, byteLength=a.nbytes)
        if target: v['target'] = target
        if a.ndim == 2 and target == 34962: v['byteStride'] = a.strides[0]
        views.append(v); blobs.append(b)
        d = dict(bufferView=len(views) - 1, componentType=comp, count=len(a), type=typ)
        if norm: d['normalized'] = True
        if mm: d['min'] = a.min(0).tolist(); d['max'] = a.max(0).tolist()
        acc.append(d); return len(acc) - 1
    u8 = lambda a: np.clip(np.round(a * 255), 0, 255).astype(np.uint8)
    ww = np.round(WW * 255).astype(int); ww[:, 0] += 255 - ww.sum(1)
    n8 = np.zeros((len(N), 4), np.int8); n8[:, :3] = np.round(N * 127)
    prim = dict(attributes=dict(
        POSITION=add(V.astype(np.float32), 5126, 'VEC3', 34962, mm=True), NORMAL=add(n8[:, :4], 5120, 'VEC3', 34962, norm=True),
        COLOR_0=add(np.c_[u8(C), np.full(len(C), 255, np.uint8)], 5121, 'VEC4', 34962, norm=True),
        _ZONE=add(np.c_[Z, np.zeros((len(Z), 3))].astype(np.uint8), 5121, 'VEC4', 34962),
        JOINTS_0=add(WI.astype(np.uint8), 5121, 'VEC4', 34962), WEIGHTS_0=add(ww.astype(np.uint8), 5121, 'VEC4', 34962, norm=True)),
        indices=add(T.reshape(-1).astype(np.uint16 if len(V) < 65536 else np.uint32), 5123 if len(V) < 65536 else 5125, 'SCALAR', 34963))
    nodes = []
    for i, n in enumerate(names):
        t = J[i] - (J[parents[i]] if parents[i] >= 0 else 0)
        nodes.append(dict(name=n, translation=[round(float(x), 6) for x in t]))
    for i, p in enumerate(parents):
        if p >= 0: nodes[p].setdefault('children', []).append(i)
    ib = np.tile(np.eye(4, dtype=np.float32), (len(J), 1, 1)); ib[:, 3, :3] = -J
    ibm = add(ib.reshape(len(J), 16), 5126, 'MAT4')
    nodes.append(dict(name='golfer', mesh=0, skin=0))
    g = dict(asset=dict(version='2.0', generator='tour golf tools/golfer', copyright='Body: MakeHuman base mesh, CC0'), scene=0,
             scenes=[dict(nodes=[0, len(nodes) - 1])], nodes=nodes, meshes=[dict(primitives=[prim])],
             skins=[dict(joints=list(range(len(names))), inverseBindMatrices=ibm, skeleton=0)],
             accessors=acc, bufferViews=views, buffers=[dict(byteLength=sum(len(b) for b in blobs))], extras=extras)
    # NORMAL as four bytes: only the first three are read
    j = json.dumps(g, separators=(',', ':')).encode(); j += b' ' * (-len(j) % 4)
    b = b''.join(blobs)
    with open(path, 'wb') as f:
        f.write(struct.pack('<III', 0x46546C67, 2, 28 + len(j) + len(b)) + struct.pack('<II', len(j), 0x4E4F534A) + j + struct.pack('<II', len(b), 0x004E4942) + b)
    return 28 + len(j) + len(b)

def top4(W):
    i = np.argsort(-W, 1)[:, :4]; w = np.take_along_axis(W, i, 1); s = w.sum(1, keepdims=True); s[s == 0] = 1
    return i, w / s

def normals(V, T):
    a, b, c = V[T[:, 0]], V[T[:, 1]], V[T[:, 2]]; n = np.cross(b - a, c - a); N = np.zeros_like(V)
    for k in range(3): np.add.at(N, T[:, k], n)
    return N / np.maximum(1e-12, np.linalg.norm(N, axis=1, keepdims=True))
