"""Regularize the hand-traced Type Study fonts.
1. Smooth every contour: flatten, keep corners, smooth the runs between them, refit cubics
   with a single tolerance -> curves read as clean, even arcs (no trace wobble).
2. Datum lines: every glyph snapped to one baseline / x-height / cap line; every ascender to one
   ascender line and every descender to one descender line (tips translated, stems stretched).
3. Optical spacing: equal clipped white area on each side of every glyph (HT-Letterspacer style).
usage: regularize.py in.otf out.otf CONFIG
"""
import sys, math, json
import numpy as np
from fontTools.ttLib import TTFont
from fontTools.pens.recordingPen import RecordingPen
from fontTools.pens.t2CharStringPen import T2CharStringPen

src, dst, cfgname = sys.argv[1:4]
CFG = json.loads(open(sys.argv[4]).read())[cfgname] if len(sys.argv) > 4 else None

font = TTFont(src)
gs = font.getGlyphSet()
cmap = font.getBestCmap()
rev = {v: chr(k) for k, v in cmap.items()}
cff = font['CFF '].cff
top = cff.topDictIndex[0]
cs = top.CharStrings

# ---------- geometry helpers ----------
def bez(p0, p1, p2, p3, n):
    t = np.linspace(0, 1, n, endpoint=False)[:, None]
    return ((1-t)**3)*p0 + 3*((1-t)**2)*t*p1 + 3*(1-t)*t*t*p2 + t**3*p3

def contours_of(g):
    rp = RecordingPen(); gs[g].draw(rp)
    out, cur = [], None
    for op, args in rp.value:
        if op == 'moveTo':
            cur = {'start': np.array(args[0], float), 'segs': []}
        elif op == 'lineTo':
            cur['segs'].append(('l', [np.array(args[0], float)]))
        elif op == 'curveTo':
            cur['segs'].append(('c', [np.array(a, float) for a in args]))
        elif op == 'qCurveTo':
            raise SystemExit('quadratic not expected')
        elif op in ('closePath', 'endPath'):
            out.append(cur); cur = None
    return out

def flatten(c, step):
    """polyline + flags marking original on-curve corner points"""
    pts, corner = [], []
    p = c['start']
    segs = c['segs']
    # tangent in/out at each node to detect corners
    nodes = []
    prev = p
    for kind, a in segs:
        if kind == 'l':
            tin = a[0] - prev; tout_seg = a[0] - prev
            nodes.append((prev, a[0] - prev, a[0] - prev))
            prev = a[0]
        else:
            nodes.append((prev, a[0] - prev, a[2] - a[1] if np.linalg.norm(a[2]-a[1]) > 1e-6 else a[2]-a[0]))
            prev = a[2]
    # node i start tangent = nodes[i][1]; end tangent of segment i = nodes[i][2] ... compute angle at node i between end tangent of seg i-1 and start tangent of seg i
    n = len(segs)
    def ang(u, v):
        nu, nv = np.linalg.norm(u), np.linalg.norm(v)
        if nu < 1e-6 or nv < 1e-6: return 0
        return math.degrees(math.acos(max(-1, min(1, np.dot(u, v)/(nu*nv)))))
    endtan = []
    prev = c['start']
    for kind, a in segs:
        if kind == 'l': endtan.append(a[0]-prev); prev = a[0]
        else:
            e = a[2]-a[1]
            if np.linalg.norm(e) < 1e-6: e = a[2]-a[0]
            endtan.append(e); prev = a[2]
    prev = c['start']
    for i, (kind, a) in enumerate(segs):
        st = nodes[i][1]
        if np.linalg.norm(st) < 1e-6 and kind == 'c': st = a[1]-prev
        isc = ang(endtan[i-1], st) > CFG['corner']
        if kind == 'l':
            L = np.linalg.norm(a[0]-prev); k = max(2, int(L/step))
            seg = prev + (a[0]-prev) * np.linspace(0, 1, k, endpoint=False)[:, None]
            prev2 = a[0]
        else:
            L = np.linalg.norm(a[0]-prev)+np.linalg.norm(a[1]-a[0])+np.linalg.norm(a[2]-a[1])
            k = max(3, int(L/step))
            seg = bez(prev, a[0], a[1], a[2], k); prev2 = a[2]
        for j, q in enumerate(seg):
            pts.append(q); corner.append(isc and j == 0)
        prev = prev2
    return np.array(pts), np.array(corner)

def smooth_run(P, sigma_pts):
    """gaussian smoothing with fixed endpoints"""
    n = len(P)
    if n < 5 or sigma_pts < 0.5: return P
    r = int(3*sigma_pts)
    w = np.exp(-0.5*(np.arange(-r, r+1)/sigma_pts)**2)
    Q = P.copy()
    for i in range(1, n-1):
        rr = min(r, i, n-1-i)  # shrink window near fixed ends
        ww = w[r-rr:r+rr+1]
        Q[i] = (P[i-rr:i+rr+1]*ww[:, None]).sum(0)/ww.sum()
    return Q

# --- Schneider curve fitting ---
def bezier_q(ctrl, t):
    t = np.asarray(t)[:, None]
    return ((1-t)**3)*ctrl[0] + 3*((1-t)**2)*t*ctrl[1] + 3*(1-t)*t*t*ctrl[2] + t**3*ctrl[3]
def bezier_qp(ctrl, t):
    t = np.asarray(t)[:, None]
    return 3*((1-t)**2)*(ctrl[1]-ctrl[0]) + 6*(1-t)*t*(ctrl[2]-ctrl[1]) + 3*t*t*(ctrl[3]-ctrl[2])
def bezier_qpp(ctrl, t):
    t = np.asarray(t)[:, None]
    return 6*(1-t)*(ctrl[2]-2*ctrl[1]+ctrl[0]) + 6*t*(ctrl[3]-2*ctrl[2]+ctrl[1])
def norm(v):
    n = np.linalg.norm(v); return v/n if n > 1e-9 else v
def chord_param(P):
    d = np.r_[0, np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))]
    return d/d[-1] if d[-1] > 0 else d
def gen_bezier(P, u, t1, t2):
    A1 = t1[None, :]*(3*(1-u)**2*u)[:, None]
    A2 = t2[None, :]*(3*(1-u)*u**2)[:, None]
    C = np.array([[np.sum(A1*A1), np.sum(A1*A2)], [np.sum(A1*A2), np.sum(A2*A2)]])
    base = bezier_q([P[0], P[0], P[-1], P[-1]], u)
    tmp = P - base
    X = np.array([np.sum(A1*tmp), np.sum(A2*tmp)])
    det = C[0, 0]*C[1, 1]-C[0, 1]*C[1, 0]
    seg = np.linalg.norm(P[-1]-P[0])
    if abs(det) > 1e-12:
        a1 = (X[0]*C[1, 1]-X[1]*C[0, 1])/det; a2 = (C[0, 0]*X[1]-C[1, 0]*X[0])/det
    else: a1 = a2 = seg/3
    eps = 1e-6*seg
    if a1 < eps or a2 < eps: a1 = a2 = seg/3
    return [P[0], P[0]+t1*a1, P[-1]+t2*a2, P[-1]]
def reparam(ctrl, P, u):
    d = bezier_q(ctrl, u)-P; d1 = bezier_qp(ctrl, u); d2 = bezier_qpp(ctrl, u)
    num = np.sum(d*d1, 1); den = np.sum(d1*d1, 1)+np.sum(d*d2, 1)
    with np.errstate(divide='ignore', invalid='ignore'):
        nu = u - np.where(np.abs(den) > 1e-12, num/den, 0)
    return np.clip(nu, 0, 1)
def max_err(ctrl, P, u):
    d = np.linalg.norm(bezier_q(ctrl, u)-P, axis=1); i = int(np.argmax(d)); return d[i], i
def fit_cubic(P, t1, t2, err, depth=0):
    if len(P) == 2:
        dist = np.linalg.norm(P[1]-P[0])/3
        return [[P[0], P[0]+t1*dist, P[1]+t2*dist, P[1]]]
    u = chord_param(P)
    ctrl = gen_bezier(P, u, t1, t2)
    e, split = max_err(ctrl, P, u)
    if e < err: return [ctrl]
    if e < err*4:
        for _ in range(20):
            u = reparam(ctrl, P, u); ctrl = gen_bezier(P, u, t1, t2)
            e, split = max_err(ctrl, P, u)
            if e < err: return [ctrl]
    split = max(1, min(len(P)-2, split))
    tc = norm(P[split-1]-P[split+1])
    if depth > 12: return [ctrl]
    return fit_cubic(P[:split+1], t1, tc, err, depth+1) + fit_cubic(P[split:], -tc, t2, err, depth+1)

def straightish(P, tol):
    a, b = P[0], P[-1]; ab = b-a; L = np.linalg.norm(ab)
    if L < 1e-6: return False
    d = np.abs(ab[0]*(P-a)[:,1]-ab[1]*(P-a)[:,0])/L
    return d.max() < tol

def refit(c):
    P, corner = flatten(c, CFG['step'])
    n = len(P)
    idx = list(np.nonzero(corner)[0])
    closed_runs = []
    if not idx:
        # closed smooth loop: smooth circularly, then start at the lowest-left extreme
        k = int(3*CFG['sigma']/CFG['step'])+1
        ext = np.r_[P[-k:], P, P[:k]]
        S = smooth_run(ext, CFG['sigma']/CFG['step'])[k:k+n]
        i0 = int(np.argmin(S[:, 1]))
        S = np.r_[S[i0:], S[:i0], S[i0:i0+1]]
        t1 = norm(S[1]-S[-2]); t2 = -t1
        return S[0], fit_cubic(S, t1, t2, CFG['err'])
    runs = []
    for a, b in zip(idx, idx[1:]+[idx[0]+n]):
        R = np.array([P[i % n] for i in range(a, b+1)])
        runs.append(R)
    segs = []
    for R in runs:
        if len(R) >= 3 and straightish(R, CFG['err']):
            segs.append([R[0], R[-1]]); continue
        S = smooth_run(R, CFG['sigma']/CFG['step'])
        if len(S) < 3:
            segs.append([S[0], S[-1]]); continue
        k = min(3, len(S)-1)
        t1 = norm(S[k]-S[0]); t2 = norm(S[-1-k]-S[-1])
        segs += fit_cubic(S, t1, t2, CFG['err'])
    return runs[0][0], segs

# ---------- vertical datum remap ----------
def piecewise(y, knots):
    xs = [k[0] for k in knots]; ys = [k[1] for k in knots]
    if y <= xs[0]: return y + ys[0]-xs[0]
    if y >= xs[-1]: return y + ys[-1]-xs[-1]
    for (x0, y0), (x1, y1) in zip(knots, knots[1:]):
        if x0 <= y <= x1:
            return y0 + (y-x0)*(y1-y0)/(x1-x0) if x1 > x0 else y0
    return y

def all_points(contours):
    out = []
    for start, segs in contours:
        out.append(start)
        for s in segs: out += list(s[1:])
    return np.array(out)
def on_points(contours):
    out = []
    for start, segs in contours:
        out.append(start)
        for s in segs: out.append(s[-1])
    return np.array(out)

def remap_glyph(ch, contours, Z):
    main = contours
    if ch in 'ij':
        main = [c for c in contours if all_points([c])[:, 1].min() < Z['xh_med']*1.15] or contours
    on = on_points(main)
    ys = on[:, 1]
    top, bot = ys.max(), ys.min()
    up = ch.isupper() or ch.isdigit()
    tip = CFG['tip']
    knots = None
    if ch.isalpha() and ch.islower():
        xh = Z['xh']
        mid = [y for y in ys if Z['xh_med']*0.75 < y < Z['xh_med']*1.25]
        has_asc = top > Z['xh_med']*1.35
        has_desc = bot < -Z['xh_med']*0.35 and ch not in Z.get('tails', '')
        xh_meas = max(mid) if (has_asc and mid) else (top if not has_asc else Z['xh_med'])
        base = [y for y in ys if -0.15*Z['xh_med'] < y < 0.15*Z['xh_med']]
        b_meas = min(base) if (has_desc and base) else (bot if not has_desc else 0)
        knots = []
        if has_desc:
            knots += [(bot, Z['desc']), (bot+tip, Z['desc']+tip)]
        knots += [(b_meas, 0)]
        dotted = ch in Z.get('dot_add', '')
        if ch in Z.get('no_desc', ''):   # traced running below the baseline: sit it on the baseline
            knots = [(bot, 0), (bot+tip, tip), (top-tip, xh-tip), (top, xh)]
        elif dotted:   # traced as a tall stem with no tittle: stem stops at x-height, dot added after
            knots += [(top-tip, xh-tip), (top, xh)]
        else:
            knots += [(xh_meas, xh)]
            if has_asc:
                knots += [(top-tip, Z['asc']-tip), (top, Z['asc'])]
        knots = sorted(set(knots))
        # keep knots monotone
        mono = []
        for k in knots:
            if not mono or (k[0] > mono[-1][0] and k[1] > mono[-1][1]): mono.append(k)
        knots = mono
    elif up:
        cap = Z['cap']
        base = [y for y in ys if -0.15*cap < y < 0.15*cap]
        b_meas = min(base) if base else bot
        knots = [(b_meas, 0), (top, cap)]
    if not knots or len(knots) < 2: return contours, None
    f = lambda p: np.array([p[0], piecewise(p[1], knots)])
    out = [(f(s), [[f(q) for q in seg] for seg in segs]) for s, segs in contours]
    if ch in Z.get('dot_add', ''):
        pts = all_points(out)
        top_pts = pts[pts[:, 1] > Z['xh'] - 80]
        cx = top_pts[:, 0].mean(); r = Z['dot_r']; cy = Z['dot']
        k = 0.5523*r
        P = lambda x, y: np.array([cx+x, cy+y], float)
        # clockwise, like the outer contours of this font
        out.append((P(0, r), [[P(0, r), P(k, r), P(r, k), P(r, 0)], [P(r, 0), P(r, -k), P(k, -r), P(0, -r)],
                              [P(0, -r), P(-k, -r), P(-r, -k), P(-r, 0)], [P(-r, 0), P(-r, k), P(-k, r), P(0, r)]]))
    return out, knots

# ---------- spacing ----------
def polyline_of(contours, step=4):
    polys = []
    for start, segs in contours:
        pts = [start]; prev = start
        for s in segs:
            if len(s) == 2: pts += list(np.linspace(prev, s[1], 6)[1:])
            else: pts += list(bez(prev, s[1], s[2], s[3], 12)[1:]) + [s[3]]
            prev = s[-1]
        polys.append(np.array(pts))
    return polys
def profile(polys, y0, y1, dy=5):
    ysamp = np.arange(y0+dy/2, y1, dy)
    L = np.full(len(ysamp), np.nan); R = np.full(len(ysamp), np.nan)
    for P in polys:
        Q = np.r_[P, P[:1]]
        for a, b in zip(Q[:-1], Q[1:]):
            if a[1] == b[1]: continue
            lo, hi = sorted([a[1], b[1]])
            m = (ysamp >= lo) & (ysamp < hi)
            if not m.any(): continue
            x = a[0] + (ysamp[m]-a[1])*(b[0]-a[0])/(b[1]-a[1])
            L[m] = np.fmin(L[m], x); R[m] = np.fmax(R[m], x)
    return L, R
def space(contours, ch, Z):
    polys = polyline_of(contours)
    allp = np.vstack(polys)
    xmin, xmax = allp[:, 0].min(), allp[:, 0].max()
    if ch.isupper() or ch.isdigit(): y0, y1, K = 0, Z['cap'], Z['K_uc']
    else: y0, y1, K = 0, Z['xh'], Z['K_lc']
    L, R = profile(polys, y0, y1)
    if not np.all(np.isnan(L)):
        xmin, xmax = np.nanmin(L), np.nanmax(R)   # extents inside the zone; ascender/descender hooks may overhang
    depth = Z['depth']
    # rows with nothing: treat as fully open to depth
    l = np.where(np.isnan(L), xmin+depth, np.minimum(L-xmin, depth) + xmin)
    r = np.where(np.isnan(R), xmax-depth, xmax - np.minimum(xmax-R, depth))
    wl = np.mean(l-xmin); wr = np.mean(xmax-r)
    lsb = max(K - wl, Z['minsb']); rsb = max(K - wr, Z['minsb'])
    return xmin, xmax, lsb, rsb

# ---------- run ----------
Z = CFG['zones']
glyphs = [g for g in font.getGlyphOrder() if g != '.notdef']

# x-height median from round/flat x-height letters (after smoothing it barely moves)
fitted = {}
for g in glyphs:
    cs_ = contours_of(g)
    if not cs_: fitted[g] = []; continue
    fitted[g] = [refit(c) for c in cs_]
xs = []
for ch in 'acemnorsuvwxz':
    g = cmap.get(ord(ch))
    if g and fitted[g]: xs.append(on_points(fitted[g])[:, 1].max())
Z['xh_med'] = float(np.median(xs))

# i / j dots: put both tittles on the same line
new = {}
for g in glyphs:
    ch = rev.get(g, '')
    c = fitted[g]
    if not c: new[g] = c; continue
    c2, knots = remap_glyph(ch, c, Z)
    new[g] = c2

dot_c = []
for ch in 'ij':
    g = cmap.get(ord(ch))
    if not g: continue
    for start, segs in new[g]:
        pts = all_points([(start, segs)])
        if pts[:, 1].min() > Z['xh'] + 20: dot_c.append(pts[:, 1].mean())
if dot_c and not Z.get('dot_add'):
    target = float(np.mean(dot_c)) if 'dot' not in Z else Z['dot']
    for ch in 'ij':
        g = cmap.get(ord(ch))
        if not g: continue
        out = []
        for start, segs in new[g]:
            pts = all_points([(start, segs)])
            if pts[:, 1].min() > Z['xh'] + 20:
                dy = target - pts[:, 1].mean()
                sh = np.array([0, dy])
                start = start+sh; segs = [[q+sh for q in s] for s in segs]
            out.append((start, segs))
        new[g] = out

hm = font['hmtx']
priv = top.Private
report = []
for g in glyphs:
    ch = rev.get(g, '')
    c = new[g]
    if not c:
        continue
    if ch.isalnum():
        xmin, xmax, lsb, rsb = space(c, ch, Z)
    else:
        allp = all_points(c); xmin, xmax = allp[:, 0].min(), allp[:, 0].max()
        old = hm[g][0]
        bp = font['CFF '].cff  # keep original sidebearings for punctuation
        from fontTools.pens.boundsPen import BoundsPen
        b = BoundsPen(gs); gs[g].draw(b); ox0, _, ox1, _ = b.bounds
        lsb, rsb = ox0, old-ox1
    dx = lsb - xmin
    adv = int(round(lsb + (xmax-xmin) + rsb))
    pen = T2CharStringPen(adv, None)
    for start, segs in c:
        pen.moveTo(tuple(np.round(start+[dx, 0]).astype(int)))
        for s in segs:
            if len(s) == 2: pen.lineTo(tuple(np.round(s[1]+[dx, 0]).astype(int)))
            else: pen.curveTo(*[tuple(np.round(q+[dx, 0]).astype(int)) for q in s[1:]])
        pen.closePath()
    newcs = pen.getCharString(private=cs[g].private, globalSubrs=cs[g].globalSubrs)
    cs[g] = newcs
    hm[g] = (adv, int(round(all_points(c)[:, 0].min() + dx)))
    report.append((ch or g, adv, int(round(lsb)), int(round(rsb))))

# space glyph keeps its width; metrics
os2 = font['OS/2']
os2.sxHeight = int(Z['xh']); os2.sCapHeight = int(Z['cap'])
font['hhea'].ascent = max(font['hhea'].ascent, int(Z['asc'])+40)
font['hhea'].descent = min(font['hhea'].descent, int(Z['desc'])-40)
os2.sTypoAscender = font['hhea'].ascent; os2.sTypoDescender = font['hhea'].descent
os2.usWinAscent = font['hhea'].ascent; os2.usWinDescent = -font['hhea'].descent
priv.BlueValues = [int(Z['desc']), int(Z['desc'])+1, 0, 0, int(Z['xh']), int(Z['xh'])+1, int(Z['cap']), int(Z['cap'])+1, int(Z['asc']), int(Z['asc'])+1] if False else getattr(priv, 'BlueValues', [])
for n in (3, 5):
    rec = font['name'].getName(n, 3, 1, 0x409)
font['head'].fontRevision = 1.1
for rec in font['name'].names:
    if rec.nameID == 5: rec.string = 'Version 1.100; regularized'
font['CFF '].cff.topDictIndex[0].FontBBox = None
font.recalcBBoxes = True
font.save(dst)
print('xh_med', round(Z['xh_med']), 'glyphs', len(report))
