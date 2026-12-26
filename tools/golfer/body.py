"""Step 1: the body. Reads the CC0 MakeHuman base mesh, rig, weights and shape targets
(as packed in the `anny` package, folder anny/data/mpfb2), shapes an adult male golfer and
reduces the 163 bone rig to the one the game uses. Everything comes out in yards, in the
golfer's own frame: facing +x, lead (left) side -z, feet on y = 0."""
import gzip, json, os, sys
import numpy as np

HEIGHT = 1.97            # yards, about 1.80 m

def load(root):
    V, F, G, cur = [], [], [], None
    for l in open(f'{root}/3dobjs/base.obj'):
        p = l.split()
        if not p: continue
        if p[0] == 'v': V.append([float(x) for x in p[1:4]])
        elif p[0] == 'g': cur = p[1]
        elif p[0] == 'f': F.append([int(a.split('/')[0]) - 1 for a in p[1:]]); G.append(cur)
    V = np.array(V)
    def target(name, k):
        with gzip.open(f'{root}/targets/{name}.target.gz', 'rt') as f:
            for l in f:
                p = l.split()
                if len(p) == 4 and p[0][0] != '#': V[int(p[0])] += k * np.array([float(x) for x in p[1:]])
    md = 'macrodetails/'
    target(md + 'universal-male-young-averagemuscle-averageweight', 0.62)
    target(md + 'universal-male-young-maxmuscle-averageweight', 0.38)
    target(md + 'caucasian-male-young', 0.5); target(md + 'african-male-young', 0.25); target(md + 'asian-male-young', 0.25)
    for n, k in EXTRA: target(n, k)
    groups = json.load(open(f'{root}/mesh_metadata/basemesh_vertex_groups.json'))
    W = json.load(open(f'{root}/rigs/standard/weights.default.json'))['weights']
    rig = json.load(open(f'{root}/rigs/standard/rig.default.json')); rig = rig.get('bones', rig)
    return V, F, G, groups, W, rig

EXTRA = []

FING = [f'finger{f}-{j}' for f in range(1, 6) for j in range(1, 4)]
def bone_list():
    """name, parent, the joint cube its head sits in, the MakeHuman bones whose weights it takes"""
    B = [('pelvis', None, 'spine05', ['root', 'pelvis.L', 'pelvis.R']),
         ('spineA', 'pelvis', 'spine04', ['spine05', 'spine04']),
         ('spineB', 'spineA', 'spine03', ['spine03']),
         ('spineC', 'spineB', 'spine02', ['spine02', 'spine01', 'breast.L', 'breast.R']),
         ('neckA', 'spineC', 'neck01', ['neck01']), ('neckB', 'neckA', 'neck02', ['neck02', 'neck03']), ('head', 'neckB', 'head', ['*head'])]
    for s in 'LR':
        B += [('clav' + s, 'spineC', 'clavicle.' + s, ['clavicle.' + s, 'shoulder01.' + s]),
              ('armA' + s, 'clav' + s, 'upperarm01.' + s, ['upperarm01.' + s]), ('armB' + s, 'armA' + s, 'upperarm02.' + s, ['upperarm02.' + s]),
              ('foreA' + s, 'armB' + s, 'lowerarm01.' + s, ['lowerarm01.' + s]), ('foreB' + s, 'foreA' + s, 'lowerarm02.' + s, ['lowerarm02.' + s]),
              ('hand' + s, 'foreB' + s, 'wrist.' + s, ['wrist.' + s] + [f'metacarpal{i}.{s}' for i in range(1, 5)])]
        for f in range(1, 6):
            for j in range(1, 4):
                B.append((f'f{f}{j}{s}', f'f{f}{j-1}{s}' if j > 1 else 'hand' + s, f'finger{f}-{j}.{s}', [f'finger{f}-{j}.{s}']))
        B += [('thighA' + s, 'pelvis', 'upperleg01.' + s, ['upperleg01.' + s]), ('thighB' + s, 'thighA' + s, 'upperleg02.' + s, ['upperleg02.' + s]),
              ('calfA' + s, 'thighB' + s, 'lowerleg01.' + s, ['lowerleg01.' + s]), ('calfB' + s, 'calfA' + s, 'lowerleg02.' + s, ['lowerleg02.' + s]),
              ('foot' + s, 'calfB' + s, 'foot.' + s, ['foot.' + s]), ('toe' + s, 'foot' + s, 'toe2-1.' + s, ['*toe.' + s])]
    return B

def make(root):
    V, F, G, groups, W, rig = load(root)
    def rng(name): return np.concatenate([np.arange(a, b + 1) for a, b in groups[name]])
    def at(end):
        if end.get('strategy') == 'CUBE': return V[rng(end['cube_name'])].mean(0)
        if end.get('strategy') == 'MEAN': return V[end['vertex_indices']].mean(0)
        if end.get('strategy') == 'VERTEX': return V[end['vertex_index']]
        raise ValueError(end)
    body = rng('body')
    yaw = np.array([[0, 0, 1], [0, 1, 0], [-1, 0, 0]], float)       # MakeHuman faces +z with its left on +x
    s = HEIGHT / np.ptp(V[body][:, 1]); lo = V[body][:, 1].min()
    joints, tails = {}, {}
    B = bone_list()
    for n, _, src, _ in B: joints[n] = at(rig[src]['head'])
    for sd in 'LR':
        for f in range(1, 6): tails[f'f{f}4{sd}'] = at(rig[f'finger{f}-3.{sd}']['tail'])
        tails['toeTip' + sd] = at(rig[f'toe2-3.{sd}']['tail'])
        tails['toeHeel' + sd] = at(rig[f'foot.{sd}']['head'])
    tails['headTop'] = at(rig['head']['tail'])
    mid = (joints['thighAL'] + joints['thighAR']) / 2
    O = np.array([mid[0], lo, mid[2]])
    T = lambda P: ((np.asarray(P) - O) * s) @ yaw.T
    names = [b[0] for b in B]; idx = {n: i for i, n in enumerate(names)}
    owner = {}
    for n, _, _, src in B:
        for q in src:
            if q[0] != '*': owner[q] = idx[n]
    par = {k: v.get('parent') for k, v in rig.items()}
    for k in rig:
        if k in owner: continue
        if k.startswith('toe'): owner[k] = idx['toe' + k[-1]]; continue
        q = k
        while q and q not in owner and q != 'head': q = par[q]
        owner[k] = idx['head'] if q == 'head' or not q else owner[q]
    M = np.zeros((len(V), len(B)))
    for k, l in W.items():
        for i, w in l: M[i, owner[k]] += w
    sm = M.sum(1); M[sm > 0] /= sm[sm > 0][:, None]
    return dict(V=T(V), F=F, G=G, groups=groups, W=M, names=names, parents=[-1 if b[1] is None else idx[b[1]] for b in B],
                J=np.array([T(joints[n]) for n in names]), tails={k: T(v) for k, v in tails.items()}, rng=rng)

if __name__ == '__main__':
    m = make(sys.argv[1])
    for n, p, j in zip(m['names'], m['parents'], m['J']): print(n, p, np.round(j, 3))
    print(m['V'][m['rng']('body')].min(0), m['V'][m['rng']('body')].max(0), (m['W'].sum(1) == 0)[:13380].sum())
