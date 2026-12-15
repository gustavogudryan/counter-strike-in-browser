# Blender build script for "Arena": a flat 40 x 40 m square full of crates and a few walls (office LAN deathmatch).
#   "<blender.exe>" -b --python tools/build_arena_map.py   -> assets_src/dm_arena.glb   (then tools/build_arena_map.mjs: 1k + webp)
# Same materials / helpers as tools/build_map.py (its function definitions and material block are executed from that file). Coordinates: X east, Y north, Z up.
# Layout: one quadrant template rotated 4 x 90 deg (pinwheel: every spawn area has the same cover), a crate block + four
# low walls in the middle. The bot nav graph is a 3 m grid generated here: nodes and links that clear every obstacle.
import bpy, ast, os, math, random

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(REPO, 'assets_src', 'dm_arena.glb')

_src = open(os.path.join(REPO, 'tools', 'build_map.py'), encoding='utf-8').read()
_src = _src.replace('ROOT = r"C:\\Code\\cs2-dust2"', 'ROOT = r"%s"' % REPO)
_layout_line = _src[:_src.index('# ================================================================ LAYOUT')].count('\n') + 1
for _n in ast.parse(_src).body:
    if _n.lineno < _layout_line or isinstance(_n, (ast.FunctionDef, ast.Import, ast.ImportFrom)):
        try: exec(compile(ast.Module(body=[_n], type_ignores=[]), 'build_map.py', 'exec'), globals())
        except Exception as e: print('skip build_map stmt @', _n.lineno, type(e).__name__, e)
DETAIL = []; _alls = len(ALL); rnd = random.Random(5)

H = 20.0                         # half size of the play square
OBST = []                        # (x0, x1, y0, y1) footprints for the nav generation

def rot(k, x, y):
    for _ in range(k % 4): x, y = -y, x
    return x, y
def rrect(k, x0, x1, y0, y1):
    a = rot(k, x0, y0); b = rot(k, x1, y1)
    return min(a[0], b[0]), max(a[0], b[0]), min(a[1], b[1]), max(a[1], b[1])
def wall(name, x0, x1, y0, y1, h, m=M_WALL2):
    add_box(name, x0, x1, y0, y1, 0.0, h, m, bevel=0.03)
    add_box(name + '_cap', x0 - 0.05, x1 + 0.05, y0 - 0.05, y1 + 0.05, h, h + 0.12, M_TRIM, bevel=0.02)
    add_box(name + '_base', x0 - 0.06, x1 + 0.06, y0 - 0.06, y1 + 0.06, -0.3, 0.45, M_STONE, bevel=0.02)
    OBST.append((x0, x1, y0, y1))
import bmesh
from mathutils import Matrix
def crate(name, cx, cy, z0, s=1.5, rot=0.0, planks=M_PLANK, **_):
    """Light crate: one bevelled textured block (build_map.py's plank-by-plank crate was 6 MB of the 7 MB of geometry)."""
    bm = _bm_box(s, s, s, bevel=0.035, seg=1)
    bmesh.ops.rotate(bm, verts=bm.verts, cent=(0, 0, 0), matrix=Matrix.Rotation(rot, 3, 'Z'))
    return _new_obj(name, bm, (cx, cy, z0 + s / 2), planks)
def crate_at(cx, cy, s, rot_=0.0, z0=0.0, m=None):
    crate('crate', cx, cy, z0, s, rot=rot_, planks=m or (M_PLANK if rnd.random() < 0.6 else M_PLANK2))
    if z0 == 0.0: r = s * 0.62; OBST.append((cx - r, cx + r, cy - r, cy + r))
def barrel_at(cx, cy, m):
    barrel('barrel', cx, cy, 0.0, m=m); OBST.append((cx - 0.35, cx + 0.35, cy - 0.35, cy + 0.35))

# ---------------------------------------------------------------- floor + perimeter
add_box('floor', -H - 6, H + 6, -H - 6, H + 6, -1.0, 0.0, M_PAVE)
add_box('floor_inner', -9, 9, -9, 9, -0.05, 0.012, M_COBBLE)
for (x0, x1, y0, y1) in ((-H - 1, H + 1, H, H + 1), (-H - 1, H + 1, -H - 1, -H), (H, H + 1, -H, H), (-H - 1, -H, -H, H)):
    add_box('perim', x0, x1, y0, y1, -0.5, 4.5, M_WALL)
    add_box('perim_cap', x0 - 0.15, x1 + 0.15, y0 - 0.15, y1 + 0.15, 4.5, 4.75, M_TRIM, bevel=0.03)
    add_box('perim_base', x0 - 0.08, x1 + 0.08, y0 - 0.08, y1 + 0.08, -0.4, 0.8, M_STONE, bevel=0.02)

# ---------------------------------------------------------------- centre: crate block + four low walls (crouch cover)
for (cx, cy) in ((-0.8, -0.8), (0.8, -0.8), (-0.8, 0.8), (0.8, 0.8)): crate('crate', cx, cy, 0.0, 1.55, planks=M_PLANK)
crate('crate', 0.0, 0.0, 1.55, 1.3, rot=0.4, planks=M_PLANK2)
OBST.append((-1.7, 1.7, -1.7, 1.7))
for k in range(4):
    x0, x1, y0, y1 = rrect(k, -2.0, 2.0, 6.0, 6.5); wall('low', x0, x1, y0, y1, 1.15)

# ---------------------------------------------------------------- quadrant template (NE), rotated 4 x 90 deg
for k in range(4):
    for (x0, x1, y0, y1) in ((4.0, 10.0, 12.5, 13.1), (14.5, 15.1, 3.0, 9.0)):
        wall('wall', *rrect(k, x0, x1, y0, y1), 2.6)
    for (cx, cy, s, r, top) in ((6.5, 6.5, 1.5, 0.15, 1.1), (11.0, 3.8, 1.3, -0.2, 0), (3.6, 16.6, 1.5, 0.0, 1.0), (5.2, 16.7, 1.2, 0.3, 0),
                                (16.6, 16.6, 1.6, 0.1, 1.2), (9.6, 9.6, 1.2, 0.5, 0), (13.6, 11.0, 1.0, -0.3, 0)):
        x, y = rot(k, cx, cy)
        crate_at(x, y, s, r + k * 0.37)
        if top: crate('crate', x + 0.1, y - 0.05, s, top, rot=r + 0.6, planks=M_PLANK2)
    for (cx, cy, m) in ((17.9, 9.8, M_BARREL), (18.3, 10.7, M_BARREL2), (2.2, 10.2, M_BARREL2)):
        x, y = rot(k, cx, cy); barrel_at(x, y, m)

# ---------------------------------------------------------------- a little skyline over the walls (no collision)
for i in range(10):
    a = i / 10 * math.tau + 0.3; d = 34 + rnd.uniform(0, 8)
    bg_block(math.cos(a) * d, math.sin(a) * d, rnd.uniform(9, 14), rnd.uniform(9, 14), rnd.uniform(9, 16))

# ---------------------------------------------------------------- nav grid (3 m) + markers
def blocked(x, y, pad):
    return any(x0 - pad < x < x1 + pad and y0 - pad < y < y1 + pad for (x0, x1, y0, y1) in OBST)
def seg_clear(a, b, pad=0.45):
    n = max(2, int(math.dist(a, b) / 0.25))
    return all(not blocked(a[0] + (b[0] - a[0]) * t / n, a[1] + (b[1] - a[1]) * t / n, pad) for t in range(n + 1))
nodes = {}
g = [i * 3.0 for i in range(-6, 7)]
for x in g:
    for y in g:
        if abs(x) > H - 1.2 or abs(y) > H - 1.2 or blocked(x, y, 0.7): continue
        nodes[f'g{int(x)}_{int(y)}'] = (x, y)
links = {k: [] for k in nodes}
for a, pa in nodes.items():
    for b, pb in nodes.items():
        if a < b and math.dist(pa, pb) < 4.3 and seg_clear(pa, pb): links[a].append(b); links[b].append(a)
for k, (x, y) in nodes.items():
    e = empty(f'NAV_{k}', (x, y, 0.0)); e['links'] = ','.join(links[k])
print('nav nodes', len(nodes), 'links', sum(len(v) for v in links.values()) // 2, 'isolated', [k for k, v in links.items() if not v])
# deathmatch spawns: hugging the perimeter walls and tucked behind the inner walls (the side away from the centre);
# Deathmatch.pickSpawn takes the one no living enemy can see, furthest from them
SPAWNS = []
for t in range(-16, 17, 4):
    for (x, y) in ((t, H - 1.3), (t, -H + 1.3), (H - 1.3, t), (-H + 1.3, t)): SPAWNS.append((x, y))
for k in range(4):
    for (x, y) in ((5.0, 14.2), (7.0, 14.2), (9.0, 14.2), (16.2, 4.0), (16.2, 6.0), (16.2, 8.0)): SPAWNS.append(rot(k, x, y))
SPAWNS = [p for p in SPAWNS if not blocked(p[0], p[1], 0.75)]
for i, (x, y) in enumerate(SPAWNS): empty(f'SPAWN_DM_{i}', (x, y, 0))
print('dm spawns', len(SPAWNS))
for i, (x, y) in enumerate(((-17, -17), (17, -17), (-17, 17), (17, 17), (0, -17))): empty(f'SPAWN_T_{i}', (x, y, 0))
empty('SPAWN_CT', (0, 17, 0)); empty('BOMBSITE_A', (0, 0, 0), scale=(7, 7, 1))
for k in range(4):
    x, y = rot(k, 6.5, 5.4); empty(f'COVER_c{k}', (x, y, 0), rot=(0, 0, math.radians(-90 + 90 * k)))
    x, y = rot(k, 7.0, 13.8); empty(f'COVER_w{k}', (x, y, 0), rot=(0, 0, math.radians(90 + 90 * k)))

# ---------------------------------------------------------------- UVs, smoothing, merge by material (as build_map.py)
for o in list(bpy.data.objects):
    if o.type != 'MESH' or not o.data.materials: continue
    m = o.data.materials[0]
    box_uv(o, float(m.get('uv_scale', 2.0)), cyl=bool(m.get('cyl', 0))); smooth_sharp(o); o['surface'] = m.get('surface', 'concrete')
groups = {}
for o in list(bpy.data.objects):
    if o.type == 'MESH' and o.data.materials: groups.setdefault(o.data.materials[0].name, []).append(o)
for key, objs in groups.items():
    j = join(objs, f'MAP_{key}') if len(objs) > 1 else objs[0]
    j.name = f'MAP_{key}'; j['surface'] = bpy.data.materials[key].get('surface', 'concrete')
    if bpy.data.materials[key].get('nocollide'): j['nocollide'] = 1
# unused materials would still be exported with their 2k textures: drop them
for mat in list(bpy.data.materials):
    if mat.users == 0: bpy.data.materials.remove(mat)
print('BUILD OK meshes:', len([o for o in bpy.data.objects if o.type == 'MESH']), 'faces:', sum(len(o.data.polygons) for o in bpy.data.objects if o.type == 'MESH'))
bpy.ops.export_scene.gltf(filepath=OUT, export_format='GLB', export_extras=True, export_yup=True)
print('EXPORTED', OUT)
