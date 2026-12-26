"""Step 2: the hands. Finds how each hand sits on the club and how far every finger joint curls
until its skin touches the grip, so the pose can be stored with the model.
Club frame: the shaft runs down -y from the butt at y = 0.02, +x is the top of the grip as the
golfer looks down at it, the target is along -z."""
import sys, json
import numpy as np
from scipy.optimize import minimize
from scipy.spatial.transform import Rotation as R

GRIP_R = 0.0138
TILT = 0.26
# small turns of the hand (radians about the hand's length, palm and knuckle line) and how deep the grip sits, found by search()
TUNE = [0.1429, 0.1617, 0.0144, 0.0017, -0.0015]
unit = lambda v: v / np.linalg.norm(v)

def solve(m, tune=None, extra_r={}, score=False):
    tune = tune or TUNE; total = 0
    V, W, J, names = m['V'], m['W'], m['J'], m['names']; ix = {n: i for i, n in enumerate(names)}
    out = {}
    for s, sg in (('L', 1), ('R', -1)):
        j = lambda n: J[ix[n + s]]
        wr = j('hand'); a = unit(j('f31') - wr); k = j('f51') - j('f21'); k = unit(k - a * (k @ a))
        p = np.cross(a, k); curl = (j('f33') - j('f31')); curl -= a * (curl @ a)
        if p @ curl < 0: p = -p                                       # out of the palm: the way fingers curl
        # where that frame has to be on the club
        ph = np.radians(20)
        pt = np.array([-np.sin(ph), 0, np.cos(ph)]) if s == 'L' else np.array([np.sin(ph), 0, -np.cos(ph)])
        d = np.array([0, -1., 0]); u = np.cross(d, pt); u = u if u[0] < 0 else -u
        # the row of knuckles runs along the shaft, the index finger reaching a little further round
        e1 = unit(j('f21') - j('f51')); ps = unit(p - e1 * (p @ e1)); t1 = unit(d + u * TILT); ps_t = unit(pt - t1 * (pt @ t1))
        H = np.c_[t1, ps_t, np.cross(t1, ps_t)] @ np.c_[e1, ps, np.cross(e1, ps)].T
        # turns about a mirrored axis run the other way; the knuckle line, a cross product, has already flipped
        for v, x, mir in zip((H @ a, H @ p, H @ np.cross(p, a)), tune[:3], (1, 1, 0)): H = R.from_rotvec(v * x * (-1 if mir and s == 'R' else 1)).as_matrix() @ H
        at = H @ a; pt = H @ p; kt = np.cross(pt, at)
        # thickness of flesh from the knuckle joints to the palm side
        kn = np.mean([j(f'f{f}1') for f in range(2, 6)], 0)
        hv = np.where(W[:, ix['hand' + s]] > 0.4)[0]; near = hv[np.linalg.norm(V[hv] - kn, axis=1) < 0.045]
        th = np.percentile((V[near] - kn) @ p, 92)
        r = GRIP_R + extra_r.get(s, 0)
        c = np.array([0, -0.052 if s == 'L' else -0.131, 0])
        w = c - H @ (kn + a * tune[3] + p * (th + r * 0.96 + tune[4]) - wr)
        pos = lambda X: (X - wr) @ H.T + w
        # close the fingers, base joint first, until each stretch of finger touches
        q = {}
        for f in range(2, 6):
            org = pos(j(f'f{f}1'))
            pts = [j(f'f{f}1'), j(f'f{f}2'), j(f'f{f}3'), m['tails'][f'f{f}4{s}']]
            ax = kt * (1 if np.cross(kt, at) @ pt > 0 else -1); segs = [(pts[n] - pts[n - 1]) @ H.T for n in range(1, 4)]
            rad = [GRIP_R + t * (0.88 if f == 5 else 1) for t in (0.0115, 0.0092, 0.0072)]             # bone to skin, thinner towards the tip
            def fk(x):
                P, rt, o = [], np.eye(3), org
                for n in range(3): rt = R.from_rotvec(ax * x[n]).as_matrix() @ rt; o = rt @ segs[n] + o; P.append(o)
                return P
            def fcost(x):
                e = sum((900 * min(0, np.hypot(P[0], P[2]) - rr)) ** 2 + (180 * (np.hypot(P[0], P[2]) - rr)) ** 2 for P, rr in zip(fk(x), rad))
                return e + 0.25 * ((x - np.radians([45, 62, 40])) ** 2).sum()
            x = min((minimize(fcost, np.radians(x0), method='L-BFGS-B', bounds=np.radians([[10, 45], [15, 100], [10, 74]] if f == 5 else [[12, 88], [15, 100], [10, 74]])) for x0 in ([30, 50, 40], [60, 60, 50], [15, 80, 60])), key=lambda o: o.fun); total += x.fun; x = x.x
            for n, P in enumerate(fk(x)): q[f'f{f}{n+1}{s}'] = (H.T @ R.from_rotvec(ax * x[n]).as_matrix() @ H, np.degrees(x[n]), round(float(np.hypot(P[0], P[2]) - rad[n]), 4))
        if score: return total
        # the thumb lies down the grip, just off the top towards the other side of the shaft
        T = [j('f11'), j('f12'), j('f13'), m['tails']['f14' + s]]; T = [pos(t) for t in T]
        a0 = np.radians(30 if s == 'L' else -20); rr = GRIP_R + 0.0105 + (0 if s == 'L' else 0.004)
        def chain(x):
            r1 = R.from_rotvec(x[:3]); r2 = r1 * R.from_rotvec(x[3:6]); r3 = r2 * R.from_rotvec(x[6:9])
            p1 = T[0] + r1.apply(T[1] - T[0]); p2 = p1 + r2.apply(T[2] - T[1]); return p1, p2, p2 + r3.apply(T[3] - T[2]), (r1, r2, r3)
        def cost(x):
            p1, p2, p3, _ = chain(x); e = 0
            for P, wt, rad in ((p1, 0.05, rr + 0.02), (p2, 1, rr), (p3, 1.4, rr - 0.0035)):
                e += wt * ((np.hypot(P[0], P[2]) - rad) * 90) ** 2
                an = np.arctan2(P[2], P[0]) - a0; e += 0.8 * wt * (np.arctan2(np.sin(an), np.cos(an))) ** 2
            e += 1.2 * (1 - unit(p3 - p1) @ d); return e + 0.45 * (x[:3] @ x[:3]) + 0.5 * (x[3:] @ x[3:])
        x = minimize(cost, np.zeros(9), method='Powell', options=dict(maxiter=20000, xtol=1e-5, ftol=1e-8)).x
        for n in range(3): q[f'f1{n+1}{s}'] = (H.T @ R.from_rotvec(x[n * 3:n * 3 + 3]).as_matrix() @ H, np.degrees(np.linalg.norm(x[n * 3:n * 3 + 3])))
        print(s, 'thumb radii', [round(float(np.hypot(P[0], P[2])), 4) for P in chain(x)[:3]], {k_: (round(float(v[1])),) + tuple(v[2:]) for k_, v in q.items()})
        out[s] = dict(hand=R.from_matrix(H).as_quat().round(5).tolist(), wrist=w.round(5).tolist(), fingers={k_: R.from_matrix(v[0]).as_quat().round(5).tolist() for k_, v in q.items()})
    return out

def search(m):
    best = min((minimize(lambda t: solve(m, list(t), score=True) + 3 * (t[:3] @ t[:3]) + (t[4] * 60) ** 2, x0, method='Nelder-Mead',
               options=dict(maxfev=170, initial_simplex=np.array(x0) + np.vstack([np.zeros(5), np.diag([.15, .15, .15, .008, .004])]))) for x0 in ([0, 0, 0, .012, 0],)), key=lambda o: o.fun)
    return best

if __name__ == '__main__':
    import body
    m = body.make(sys.argv[1]); b = search(m); print(b.fun, b.x.round(4).tolist()); solve(m, list(b.x))
