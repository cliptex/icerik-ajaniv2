"""
Blok karakterli 3B shortlar (Blender bpy, başsız). Kendi özgün karakterlerimiz: "Bloop" (sarı-mavi-yeşil blok adam) ve
"Capy" (blok kapibara). Roblox'un logo/varlıkları kullanılmaz; yalnızca blok estetiği.

Kullanım: python scene.py plan.json out_dir   → out_dir/frames/####.png + out_dir/meta.json
Plan: {"format": "time_levels"|"eras", "subject": "ice_cream", "labels": ["1 SECOND","1 MINUTE","1 HOUR"],
       "palette": "sunny", "seed": 3, "fps": 30, "seconds_per_part": 4.5, "w": 1080, "h": 1920}
"""
import json, math, os, random, sys
import bpy
from mathutils import Vector

C = bpy.context

# ───────── malzeme ─────────
def mat(name, rgb, rough=0.55, emit=0.0):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    b = m.node_tree.nodes.get("Principled BSDF")
    b.inputs["Base Color"].default_value = (*rgb, 1)
    b.inputs["Roughness"].default_value = rough
    if emit:
        b.inputs["Emission Color"].default_value = (*rgb, 1)
        b.inputs["Emission Strength"].default_value = emit
    m.diffuse_color = (*rgb, 1)        # Workbench "Material" rengi
    return m

def hexrgb(h):
    h = h.lstrip("#"); return tuple(int(h[i:i+2], 16) / 255 for i in (0, 2, 4))

def box(name, size, loc, color, parent=None, bevel=0.06, rough=0.55, emit=0.0):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    o = C.active_object; o.name = name
    o.scale = size
    bpy.ops.object.transform_apply(scale=True)
    if bevel:
        m = o.modifiers.new("bv", "BEVEL"); m.width = bevel; m.segments = 3
    o.data.materials.append(mat(f"m_{color}_{emit}", hexrgb(color), rough, emit))
    if parent: attach(o, parent)
    return o

def cyl(name, r, d, loc, color, parent=None, verts=32, emit=0.0):
    bpy.ops.mesh.primitive_cylinder_add(radius=r, depth=d, location=loc, vertices=verts)
    o = C.active_object; o.name = name
    bpy.ops.object.shade_smooth()
    o.data.materials.append(mat(f"m_{color}_{emit}", hexrgb(color), 0.5, emit))
    if parent: attach(o, parent)
    return o

def sphere(name, r, loc, color, parent=None, emit=0.0):
    bpy.ops.mesh.primitive_uv_sphere_add(radius=r, location=loc, segments=32, ring_count=16)
    o = C.active_object; o.name = name
    bpy.ops.object.shade_smooth()
    o.data.materials.append(mat(f"m_{color}_{emit}", hexrgb(color), 0.45, emit))
    if parent: attach(o, parent)
    return o

def attach(o, parent):
    """Dünya konumunu koruyarak ebeveyne bağla."""
    C.view_layer.update()
    o.parent = parent
    o.matrix_parent_inverse = parent.matrix_world.inverted()

def empty(name, loc=(0, 0, 0), parent=None):
    """loc: DÜNYA konumu (karakterler orijinde kurulur, sonra kök taşınır)."""
    o = bpy.data.objects.new(name, None); C.collection.objects.link(o)
    o.location = loc
    if parent: attach(o, parent)
    return o

# ───────── karakterler ─────────
def bloop(loc=(0, 0, 0)):
    """Blok adam: sarı baş/kollar, mavi gövde, yeşil bacaklar, basit yüz."""
    root = empty("bloop", (0, 0, 0))
    body = empty("bloop_body", (0, 0, 0), root)
    for side, x in (("L", -0.27), ("R", 0.27)):
        leg = empty(f"leg{side}", (x, 0, 1.0), body)
        box(f"legm{side}", (0.5, 0.5, 1.0), (x, 0, 0.5), "#3BA55C", leg)
    box("torso", (1.0, 0.55, 1.0), (0, 0, 1.5), "#2F6FD6", body)
    arms = {}
    for side, x in (("L", -0.78), ("R", 0.78)):
        a = empty(f"arm{side}", (x, 0, 1.95), body)
        box(f"armm{side}", (0.5, 0.5, 1.0), (x, 0, 1.5), "#F5CD30", a)
        arms[side] = a
    head = empty("head", (0, 0, 2.0), body)
    box("headm", (0.62, 0.62, 0.62), (0, 0, 2.33), "#F5CD30", head, bevel=0.12)
    eyes = [box("eye", (0.07, 0.03, 0.13), (x, -0.32, 2.4), "#1B1B1B", head, bevel=0.02) for x in (-0.13, 0.13)]
    # ifadeler: düz / mutlu (geniş gülüş) / üzgün (aşağı kıvrık) / şaşkın (O)
    faces = {"neutral": [box("m_n", (0.26, 0.03, 0.05), (0, -0.32, 2.2), "#1B1B1B", head, bevel=0.02)]}
    faces["happy"] = [box("m_h", (0.3, 0.03, 0.06), (0, -0.32, 2.18), "#1B1B1B", head, bevel=0.02),
                      box("m_hl", (0.05, 0.03, 0.08), (-0.16, -0.32, 2.22), "#1B1B1B", head, bevel=0.01),
                      box("m_hr", (0.05, 0.03, 0.08), (0.16, -0.32, 2.22), "#1B1B1B", head, bevel=0.01)]
    faces["sad"] = [box("m_s", (0.22, 0.03, 0.05), (0, -0.32, 2.2), "#1B1B1B", head, bevel=0.02),
                    box("m_sl", (0.05, 0.03, 0.08), (-0.13, -0.32, 2.16), "#1B1B1B", head, bevel=0.01),
                    box("m_sr", (0.05, 0.03, 0.08), (0.13, -0.32, 2.16), "#1B1B1B", head, bevel=0.01)]
    faces["wow"] = [box("m_o", (0.14, 0.03, 0.14), (0, -0.32, 2.19), "#1B1B1B", head, bevel=0.04)]
    shades = [box("shade", (0.5, 0.04, 0.12), (0, -0.34, 2.4), "#0B0B0B", head, bevel=0.02),
              box("shade_glint", (0.1, 0.02, 0.03), (-0.12, -0.36, 2.43), "#FFFFFF", head, bevel=0.0)]
    hat = [box("cap", (0.66, 0.66, 0.16), (0, 0, 2.7), "#E63946", head, bevel=0.06),
           box("brim", (0.5, 0.3, 0.05), (0, -0.4, 2.63), "#E63946", head, bevel=0.02)]
    root.location = loc
    return {"root": root, "body": body, "eyes": eyes, "faces": faces, "shades": shades, "hat": hat, "armL": arms["L"], "armR": arms["R"], "head": head,
            "legL": bpy.data.objects["legL"], "legR": bpy.data.objects["legR"]}

def capy(loc=(0, 0, 0), scale=1.0):
    """Blok kapibara: kahverengi gövde, küçük kulaklar, sakin bakış."""
    root = empty("capy", (0, 0, 0))
    box("cbody", (0.9, 1.5, 0.8), (0, 0, 0.75), "#A6714A", root, bevel=0.18)
    box("chead", (0.7, 0.7, 0.62), (0, -0.95, 1.05), "#A6714A", root, bevel=0.16)
    box("cnose", (0.5, 0.25, 0.32), (0, -1.33, 0.95), "#7E5233", root, bevel=0.1)
    for x in (-0.2, 0.2):
        box("cear", (0.14, 0.1, 0.14), (x, -0.85, 1.42), "#7E5233", root, bevel=0.04)
        box("ceye", (0.08, 0.03, 0.06), (x, -1.31, 1.17), "#1B1B1B", root, bevel=0.02)
    for x, y in ((-0.3, -0.5), (0.3, -0.5), (-0.3, 0.5), (0.3, 0.5)):
        box("cleg", (0.24, 0.24, 0.4), (x, y, 0.2), "#7E5233", root, bevel=0.05)
    root.location = loc; root.scale = (scale,) * 3
    return root

# ───────── nesneler: seviye 1 (baştan savma) → 3 (muhteşem) ─────────
SUBJECTS = ["ice_cream", "cake", "house", "snowman", "burger", "pizza", "christmas_tree", "car", "sandcastle", "tower"]

def prop(subject, level, loc, rnd):
    root = empty(f"prop_{level}", (0, 0, 0))
    if subject == "ice_cream":
        cyl("cone", 0.32, 0.9, (0, 0, 0.45), "#D9A15B", root, verts=12)
        cols = ["#F7C6D9", "#FFF3C4", "#8B5A3C", "#B8E6C9", "#FF8FA3"]
        for i in range(level * 2 - 1 + (level == 3) * 2):
            sphere("scoop", 0.36 - i * 0.02, (rnd.uniform(-0.03, 0.03), 0, 1.05 + i * 0.48), cols[i % len(cols)], root)
        if level >= 2: sphere("cherry", 0.12, (0, 0, 1.05 + (level * 2 - 1) * 0.48 + 0.1), "#E01E37", root)
        if level == 3:
            for k in range(14):
                a = k / 14 * math.tau
                box("sprinkle", (0.04, 0.12, 0.04), (math.cos(a) * 0.37, math.sin(a) * 0.37, 1.3 + (k % 4) * 0.4), rnd.choice(["#FF4D6D", "#4DA3FF", "#FFD23F", "#7AE582"]), root, bevel=0.01)
    elif subject == "cake":
        tiers = [1, 2, 4][level - 1]
        for i in range(tiers):
            r = 1.0 - i * 0.18
            cyl("tier", r, 0.5, (0, 0, 0.25 + i * 0.5), ["#F9E0E8", "#FFF6E0", "#E8D7FF", "#D7F5FF"][i], root)
            cyl("icing", r + 0.03, 0.08, (0, 0, 0.5 + i * 0.5), "#FFFFFF", root)
        if level >= 2:
            for k in range(level * 3):
                a = k / (level * 3) * math.tau
                sphere("berry", 0.09, (math.cos(a) * 0.5, math.sin(a) * 0.5, tiers * 0.5 + 0.08), "#E01E37", root)
        if level == 3:
            cyl("candle", 0.05, 0.4, (0, 0, tiers * 0.5 + 0.2), "#7FD1FF", root, verts=8)
            sphere("flame", 0.08, (0, 0, tiers * 0.5 + 0.48), "#FFB703", root, emit=6)
    elif subject == "house":
        w = [1.2, 2.0, 3.0][level - 1]
        box("walls", (w, w * 0.8, w * 0.7), (0, 0, w * 0.35), ["#C9B79C", "#F2E3C6", "#FFFFFF"][level - 1], root)
        bpy.ops.mesh.primitive_cone_add(vertices=4, radius1=w * 0.78, depth=w * 0.55, location=(0, 0, w * 0.7 + w * 0.27))
        roof = C.active_object; roof.rotation_euler[2] = math.pi / 4; attach(roof, root)
        roof.data.materials.append(mat("roof", hexrgb(["#8B5A3C", "#C0392B", "#2C3E50"][level - 1])))
        box("door", (w * 0.2, 0.05, w * 0.35), (0, -w * 0.4, w * 0.175), "#5C3B1E", root, bevel=0.02)
        if level >= 2:
            for x in (-w * 0.3, w * 0.3):
                box("win", (w * 0.18, 0.05, w * 0.18), (x, -w * 0.4, w * 0.42), "#9ED8FF", root, bevel=0.02, emit=0.6 * (level == 3))
        if level == 3:
            cyl("pool", w * 0.45, 0.1, (w * 0.9, -w * 0.2, 0.05), "#38B6FF", root)
            box("chimney", (0.25, 0.25, 0.7), (w * 0.3, 0.1, w * 1.05), "#7F8C8D", root, bevel=0.03)
    elif subject == "snowman":
        n = [2, 3, 3][level - 1]
        for i in range(n):
            sphere("snow", 0.6 - i * 0.15, (0, 0, 0.55 + i * 0.85 - i * i * 0.05), "#F4F8FF", root)
        top = 0.55 + (n - 1) * 0.85 - (n - 1) ** 2 * 0.05
        bpy.ops.mesh.primitive_cone_add(radius1=0.07, depth=0.35, location=(0, -0.38, top), rotation=(math.pi / 2, 0, 0))
        nose = C.active_object; attach(nose, root); nose.data.materials.append(mat("carrot", hexrgb("#FF7F11")))
        if level >= 2:
            cyl("hat", 0.28, 0.4, (0, 0, top + 0.45), "#1B1B1B", root)
            cyl("brim", 0.42, 0.05, (0, 0, top + 0.26), "#1B1B1B", root)
        if level == 3:
            box("scarf", (0.95, 0.95, 0.12), (0, 0, top - 0.32), "#E63946", root, bevel=0.05)
            for k in range(3): sphere("btn", 0.06, (0, -0.48, 1.2 - k * 0.22), "#1B1B1B", root)
    elif subject == "burger":
        layers = [["#E0A458", "#6B3E26", "#E0A458"],
                  ["#E0A458", "#7BC950", "#6B3E26", "#FFD23F", "#E0A458"],
                  ["#E0A458", "#7BC950", "#E63946", "#6B3E26", "#FFD23F", "#6B3E26", "#FFD23F", "#7BC950", "#E0A458"]][level - 1]
        z = 0
        for i, c in enumerate(layers):
            h = 0.32 if i in (0, len(layers) - 1) else 0.16
            cyl("layer", 0.85 - (0.05 if c in ("#7BC950",) else 0), h, (0, 0, z + h / 2), c, root)
            z += h
        if level == 3:
            for k in range(6):
                a = k / 6 * math.tau
                sphere("sesame", 0.05, (math.cos(a) * 0.45, math.sin(a) * 0.45, z - 0.02), "#FFF6D5", root)
    elif subject == "pizza":
        cyl("crust", 1.0, 0.12, (0, 0, 0.06), "#E3A857", root)
        cyl("sauce", 0.9, 0.04, (0, 0, 0.14), "#C0392B", root)
        if level >= 2: cyl("cheese", 0.86, 0.04, (0, 0, 0.17), "#FFD966", root)
        for k in range([3, 8, 16][level - 1]):
            a = rnd.uniform(0, math.tau); r = rnd.uniform(0.15, 0.75)
            cyl("pep", 0.11, 0.03, (math.cos(a) * r, math.sin(a) * r, 0.2), rnd.choice(["#A93226", "#A93226", "#27AE60", "#1B1B1B"]) if level == 3 else "#A93226", root, verts=16)
    elif subject == "christmas_tree":
        n = [2, 3, 5][level - 1]
        cyl("trunk", 0.18, 0.5, (0, 0, 0.25), "#6B3E26", root, verts=10)
        for i in range(n):
            bpy.ops.mesh.primitive_cone_add(vertices=10, radius1=1.0 - i * 0.16, depth=0.8, location=(0, 0, 0.75 + i * 0.5))
            c = C.active_object; attach(c, root); c.data.materials.append(mat("tree", hexrgb("#1E8449")))
        top = 0.75 + (n - 1) * 0.5 + 0.45
        if level >= 2: sphere("star", 0.16, (0, 0, top), "#FFD23F", root, emit=4 if level == 3 else 0)
        if level == 3:
            for k in range(18):
                a = k / 18 * math.tau * 2.3; z = 0.7 + k * 0.11; r = max(0.15, 0.95 - k * 0.045)
                sphere("bulb", 0.07, (math.cos(a) * r, math.sin(a) * r, z), rnd.choice(["#FF4D6D", "#4DA3FF", "#FFD23F", "#FFFFFF"]), root, emit=3)
    elif subject == "car":
        L = [1.6, 2.2, 2.6][level - 1]
        box("chassis", (L, 1.0, 0.45), (0, 0, 0.5), ["#95A5A6", "#E74C3C", "#111111"][level - 1], root, bevel=0.12)
        box("cabin", (L * 0.55, 0.9, 0.45), (-L * 0.05, 0, 0.92), ["#95A5A6", "#E74C3C", "#111111"][level - 1], root, bevel=0.12)
        box("glass", (L * 0.5, 0.92, 0.3), (-L * 0.05, 0, 0.95), "#9ED8FF", root, bevel=0.05)
        for x in (-L * 0.32, L * 0.32):
            for y in (-0.52, 0.52):
                bpy.ops.mesh.primitive_cylinder_add(radius=0.26, depth=0.18, location=(x, y, 0.27), rotation=(math.pi / 2, 0, 0))
                w = C.active_object; attach(w, root); w.data.materials.append(mat("tire", hexrgb("#1B1B1B")))
        if level == 3:
            box("spoiler", (0.25, 1.1, 0.06), (L * 0.48, 0, 1.05), "#111111", root, bevel=0.02)
            for y in (-0.3, 0.3): box("neon", (L * 0.9, 0.05, 0.05), (0, y * 1.8, 0.22), "#3CD6FF", root, bevel=0.01, emit=5)
    elif subject == "sandcastle":
        n = [1, 3, 5][level - 1]
        box("base", (1.6, 1.6, 0.5), (0, 0, 0.25), "#E9C46A", root, bevel=0.1)
        for i in range(n):
            a = i / max(1, n) * math.tau
            r = 0 if n == 1 else 0.6
            cyl("towr", 0.25, 0.8 + (i == 0) * 0.4, (math.cos(a) * r, math.sin(a) * r, 0.9 + (i == 0) * 0.2), "#E9C46A", root, verts=12)
        if level == 3:
            box("flagpole", (0.04, 0.04, 0.7), (0.6, 0, 1.9), "#6B3E26", root, bevel=0)
            box("flag", (0.35, 0.03, 0.22), (0.78, 0, 2.1), "#E63946", root, bevel=0.01)
            cyl("moat", 1.25, 0.04, (0, 0, 0.02), "#38B6FF", root)
    else:  # tower / genel
        n = [3, 7, 14][level - 1]
        for i in range(n):
            box("block", (0.7, 0.7, 0.4), (rnd.uniform(-0.06, 0.06) * (4 - level), 0, 0.2 + i * 0.4),
                rnd.choice(["#FF595E", "#FFCA3A", "#8AC926", "#1982C4", "#6A4C93"]), root, bevel=0.05)
    root.location = loc
    return root

def style_era(p, i, n):
    """Dönem karşılaştırması: ilk dönem soluk/sepya, son dönem neon parıltı."""
    for c in p.children_recursive:
        if c.type != "MESH" or not c.data.materials: continue
        m = c.data.materials[0].copy(); c.data.materials[0] = m
        r, g, b, a = m.diffuse_color
        if i == 0:
            gray = (r + g + b) / 3
            m.diffuse_color = (gray * 0.9 + 0.1, gray * 0.8 + 0.08, gray * 0.6 + 0.05, 1)
        elif i == n - 1:
            m.diffuse_color = (min(1, r * 0.6 + 0.1), min(1, g * 0.8 + 0.25), min(1, b + 0.45), 1)

# ───────── animasyon yardımcıları ─────────
def key(o, path, frame, value, idx=None):
    if idx is None: setattr(o, path, value); o.keyframe_insert(path, frame=frame)
    else:
        getattr(o, path)[idx] = value; o.keyframe_insert(path, index=idx, frame=frame)

def pop_in(o, f0, f1):
    o.scale = (0.001,) * 3; o.keyframe_insert("scale", frame=f0)
    o.scale = (1.12,) * 3; o.keyframe_insert("scale", frame=int(f0 + (f1 - f0) * 0.8))
    o.scale = (1,) * 3; o.keyframe_insert("scale", frame=f1)

def work_loop(ch, f0, f1, speed):
    """Kollar çalışır, gövde zıplar; hız seviyeye göre."""
    step = max(3, int(10 / speed))
    up = True
    for f in range(f0, f1, step):
        key(ch["armR"], "rotation_euler", f, -1.8 if up else -0.4, 0)
        key(ch["armL"], "rotation_euler", f, -0.4 if up else -1.6, 0)
        key(ch["body"], "location", f, 0.08 if up else 0.0, 2)
        up = not up
    for o in (ch["armR"], ch["armL"]): key(o, "rotation_euler", f1, 0.0, 0)
    key(ch["body"], "location", f1, 0.0, 2)

def cheer(ch, f0):
    for i, f in enumerate(range(f0, f0 + 24, 6)):
        key(ch["armR"], "rotation_euler", f, math.pi * (0.95 if i % 2 == 0 else 0.75), 1)
        key(ch["armL"], "rotation_euler", f, -math.pi * (0.95 if i % 2 == 0 else 0.75), 1)
        key(ch["body"], "location", f, 0.35 if i % 2 == 0 else 0.0, 2)


# ───────── görünürlük ve sahne yönetimi ─────────
def vis(o, frames_on):
    """frames_on: [(başlangıç, bitiş)] aralıklarında görünür, dışında gizli (çocuklarıyla)."""
    objs = [o] + list(o.children_recursive)
    for x in objs:
        x.hide_render = True; x.keyframe_insert("hide_render", frame=0)
        for a, b in frames_on:
            x.hide_render = False; x.keyframe_insert("hide_render", frame=a)
            x.hide_render = True; x.keyframe_insert("hide_render", frame=b)

def face(ch, mood, f):
    for k, objs in ch["faces"].items():
        for o in objs:
            o.hide_render = (k != mood); o.keyframe_insert("hide_render", frame=f)

def blink(ch, f):
    for e in ch["eyes"]:
        key(e, "scale", f, 1.0, 2); key(e, "scale", f + 2, 0.15, 2); key(e, "scale", f + 5, 1.0, 2)

def assemble(p, f0, f1, fe, rnd, drop=1.6):
    """Nesnenin parçaları alttan üste sırayla yukarıdan düşüp oturur (zıplayarak)."""
    parts = sorted([c for c in p.children if c.type == "MESH"], key=lambda c: (c.matrix_world.translation.z, rnd.random()))
    n = max(1, len(parts))
    for i, c in enumerate(parts):
        t = int(f0 + (f1 - f0) * i / n)
        z = c.location.z
        c.hide_render = True; c.keyframe_insert("hide_render", frame=0)
        c.hide_render = False; c.keyframe_insert("hide_render", frame=t)
        c.hide_render = True; c.keyframe_insert("hide_render", frame=fe)
        key(c, "location", t, z + drop, 2)
        key(c, "location", t + 4, z - 0.06, 2)
        key(c, "location", t + 7, z, 2)
    return [int(f0 + (f1 - f0) * i / n) for i in range(n)]

def fail(p, f, rnd):
    """1. seviye: biter bitmez rezil olur — devrilir, ezilir ya da batar."""
    kind = rnd.choice(["topple", "squash", "sink"])
    if kind == "topple":
        key(p, "rotation_euler", f, 0.0, 1); key(p, "rotation_euler", f + 10, math.radians(rnd.choice([-80, 80])), 1)
        key(p, "location", f + 10, p.location.z, 2)
    elif kind == "squash":
        p.scale = (1, 1, 1); p.keyframe_insert("scale", frame=f)
        p.scale = (1.35, 1.35, 0.25); p.keyframe_insert("scale", frame=f + 8)
    else:
        key(p, "location", f, p.location.z, 2); key(p, "location", f + 18, p.location.z - 1.2, 2)
    return kind

def showoff(p, f, F_end):
    """Son seviye: zıplayıp kendi etrafında döner, nabız gibi büyür."""
    key(p, "rotation_euler", f, 0.0, 2); key(p, "rotation_euler", f + 24, math.tau, 2)
    key(p, "location", f, p.location.z, 2); key(p, "location", f + 8, p.location.z + 0.6, 2); key(p, "location", f + 18, p.location.z, 2)
    for k, sc_ in ((f, 1.0), (f + 6, 1.18), (f + 12, 1.0), (f + 30, 1.06), (min(F_end, f + 44), 1.0)):
        p.scale = (sc_,) * 3; p.keyframe_insert("scale", frame=k)

def confetti(at, f, F_end, rnd, n=46):
    cols = ["#FF4D6D", "#FFD23F", "#4DA3FF", "#7AE582", "#C77DFF", "#FFFFFF"]
    for i in range(n):
        c = box("conf", (0.09, 0.09, 0.03), at, rnd.choice(cols), bevel=0.0)
        a = rnd.uniform(0, math.tau); r = rnd.uniform(1.2, 3.4); up = rnd.uniform(1.8, 3.6)
        x1, y1 = at[0] + math.cos(a) * r, at[1] + math.sin(a) * r * 0.6
        c.location = at; c.keyframe_insert("location", frame=f)
        c.location = ((at[0] + x1) / 2, (at[1] + y1) / 2, at[2] + up); c.keyframe_insert("location", frame=f + 10)
        c.location = (x1, y1, 0.05); c.keyframe_insert("location", frame=f + 34)
        c.rotation_euler = (0, 0, 0); c.keyframe_insert("rotation_euler", frame=f)
        c.rotation_euler = (rnd.uniform(4, 12), rnd.uniform(4, 12), 0); c.keyframe_insert("rotation_euler", frame=f + 34)
        vis(c, [(f, F_end)])

def walk_in(ch, f0, frm, to):
    key(ch["root"], "location", f0, frm, 0); key(ch["root"], "location", f0 + 14, to, 0)
    for i, f in enumerate(range(f0, f0 + 15, 4)):
        s_ = 0.5 if i % 2 else -0.5
        key(ch["legL"], "rotation_euler", f, s_, 0); key(ch["legR"], "rotation_euler", f, -s_, 0)
    key(ch["legL"], "rotation_euler", f0 + 16, 0.0, 0); key(ch["legR"], "rotation_euler", f0 + 16, 0.0, 0)

def sad_pose(ch, f):
    key(ch["head"], "rotation_euler", f, 0.0, 0); key(ch["head"], "rotation_euler", f + 8, 0.35, 0)
    key(ch["armL"], "rotation_euler", f + 2, 0.0, 1); key(ch["armR"], "rotation_euler", f + 2, 0.0, 1)
    key(ch["armL"], "rotation_euler", f + 10, -0.5, 1); key(ch["armR"], "rotation_euler", f + 10, 0.5, 1)  # omuz silkme
    key(ch["head"], "rotation_euler", f + 40, 0.0, 0)

def decorate(palette, rnd):
    """Palete göre arka plan: kar → çam/kartopu, çöl → kaktüs, gece → fener, şeker → lolipop, güneşli → yuvarlak ağaç."""
    spots = [(rnd.uniform(-9, 9), rnd.uniform(3.5, 14)) for _ in range(14)]
    for x, y in spots:
        if palette == "snow":
            if rnd.random() < 0.6:
                cyl("trunk", 0.12, 0.5, (x, y, 0.25), "#6B3E26", verts=8)
                for k in range(3):
                    bpy.ops.mesh.primitive_cone_add(vertices=8, radius1=0.8 - k * 0.2, depth=0.8, location=(x, y, 0.7 + k * 0.45))
                    C.active_object.data.materials.append(mat("pine", hexrgb("#2D6A4F")))
            else: sphere("mound", rnd.uniform(0.4, 0.9), (x, y, 0), "#FFFFFF")
        elif palette == "desert":
            cyl("cactus", 0.25, rnd.uniform(1.2, 2.4), (x, y, 0.9), "#52B788", verts=10)
        elif palette == "night":
            cyl("pole", 0.07, 2.6, (x, y, 1.3), "#2B2D42", verts=8); sphere("lamp", 0.22, (x, y, 2.7), "#FFE8A3", emit=5)
        elif palette == "candy":
            cyl("stick", 0.05, 1.5, (x, y, 0.75), "#FFFFFF", verts=8)
            sphere("pop", 0.45, (x, y, 1.6), rnd.choice(["#FF8FAB", "#B8F2E6", "#FFD6A5", "#CDB4DB"]))
        else:
            cyl("trunk", 0.15, 0.9, (x, y, 0.45), "#8B5A3C", verts=8)
            sphere("leaves", rnd.uniform(0.6, 1.0), (x, y, 1.3), rnd.choice(["#52B788", "#74C69D", "#95D5B2"]))
    # birkaç renkli blok her sahnede (blok dünyası hissi)
    for _ in range(6):
        x, y = rnd.uniform(-8, 8), rnd.uniform(2.5, 9)
        box("deco", (rnd.uniform(0.5, 1.2),) * 2 + (rnd.uniform(0.3, 1.2),), (x, y, 0.3), rnd.choice(["#FFE066", "#B4F8C8", "#A0C4FF", "#FFADAD"]), bevel=0.08)


# ───────── bölüm türleri: her bölüm farklı bir mini sahne ─────────
PART_SKIES = {   # bölüm bölüm değişen ortam (gök, zemin): sabah / gündüz / gün batımı / gece neon
    "dull": ("#B8C0C8", "#9AA5A0"), "day": ("#9FD8FF", "#7ED957"), "sunset": ("#FFB385", "#E9A86B"),
    "night": ("#1B2A49", "#2E4057"), "neon": ("#2A1B49", "#3A2E57"), "snowday": ("#CFE8FF", "#F4F8FF"), "candy": ("#FFD6E8", "#FFB3C6"),
}

def set_env(world, ground_mat, sky, ground, f):
    world.color = hexrgb(sky); world.keyframe_insert("color", frame=f)
    ground_mat.diffuse_color = (*hexrgb(ground), 1); ground_mat.keyframe_insert("diffuse_color", frame=f)

def tool(ch, kind):
    """Bloop'un elindeki alet: çekiç / boya fırçası / kepçe."""
    arm = ch["armR"]
    loc = arm.matrix_world.translation
    if kind == "hammer":
        h = box("t_handle", (0.08, 0.08, 0.6), (loc.x, loc.y - 0.35, loc.z - 1.15), "#8B5A3C", bevel=0.01)
        hd = box("t_head", (0.3, 0.16, 0.16), (loc.x, loc.y - 0.35, loc.z - 0.85), "#7F8C8D", bevel=0.02)
        objs = [h, hd]
    elif kind == "brush":
        objs = [box("t_handle", (0.07, 0.07, 0.55), (loc.x, loc.y - 0.35, loc.z - 1.15), "#F4A261", bevel=0.01),
                box("t_tip", (0.14, 0.14, 0.18), (loc.x, loc.y - 0.35, loc.z - 0.82), "#E63946", bevel=0.03)]
    else:
        objs = [box("t_handle", (0.07, 0.07, 0.55), (loc.x, loc.y - 0.35, loc.z - 1.15), "#BDC3C7", bevel=0.01),
                sphere("t_scoop", 0.14, (loc.x, loc.y - 0.35, loc.z - 0.82), "#BDC3C7")]
    for o in objs: attach(o, arm)
    return objs

def laptop(ch):
    b = ch["root"].matrix_world.translation
    base = box("lap_base", (0.8, 0.5, 0.06), (b.x, b.y - 0.75, 1.55), "#2B2D42", bevel=0.02)
    scr = box("lap_scr", (0.8, 0.05, 0.5), (b.x, b.y - 0.52, 1.82), "#2B2D42", bevel=0.02)
    glow = box("lap_glow", (0.7, 0.02, 0.4), (b.x, b.y - 0.55, 1.82), "#3CD6FF", bevel=0.0, emit=4)
    objs = [base, scr, glow]
    for o in objs: attach(o, ch["root"])
    return objs

def typing(ch, f0, f1):
    for f in range(f0, f1, 3):
        up = (f // 3) % 2
        key(ch["armR"], "rotation_euler", f, -1.2 - 0.15 * up, 0); key(ch["armL"], "rotation_euler", f, -1.2 - 0.15 * (1 - up), 0)
    for o in (ch["armR"], ch["armL"]): key(o, "rotation_euler", f1, 0.0, 0)

def beam_in(p, f0, f1, fe):
    """Parlak halka büyür, nesne ışınlanıyormuş gibi alttan büyüyerek belirir."""
    ring = cyl("beam", 1.4, 0.05, (p.location.x, p.location.y, 0.03), "#3CD6FF", emit=6)
    col = cyl("beam_col", 0.9, 4.0, (p.location.x, p.location.y, 2.0), "#9EF0FF", emit=3)
    for o, a, b in ((ring, f0, fe), (col, f0 + 4, f1 + 6)):
        o.hide_render = True; o.keyframe_insert("hide_render", frame=0)
        o.hide_render = False; o.keyframe_insert("hide_render", frame=a)
        o.hide_render = True; o.keyframe_insert("hide_render", frame=b)
    ring.scale = (0.1, 0.1, 1); ring.keyframe_insert("scale", frame=f0)
    ring.scale = (1.2, 1.2, 1); ring.keyframe_insert("scale", frame=f0 + 10)
    col.scale = (1, 1, 0.05); col.keyframe_insert("scale", frame=f0 + 4)
    col.scale = (1, 1, 1); col.keyframe_insert("scale", frame=f0 + 12)
    for c in p.children:
        if c.type != "MESH": continue
        c.hide_render = True; c.keyframe_insert("hide_render", frame=0)
        c.hide_render = False; c.keyframe_insert("hide_render", frame=f0 + 8)
        c.hide_render = True; c.keyframe_insert("hide_render", frame=fe)
    p.scale = (1, 1, 0.01); p.keyframe_insert("scale", frame=f0 + 8)
    p.scale = (1, 1, 1); p.keyframe_insert("scale", frame=f1)

def throw_lazy(ch, p, f0, f1, fe, rnd):
    """Tembel versiyon: Bloop esner, nesne tek hamlede fırlatılır gibi gelir (yay çizerek)."""
    for c in p.children:
        if c.type != "MESH": continue
        c.hide_render = True; c.keyframe_insert("hide_render", frame=0)
        c.hide_render = False; c.keyframe_insert("hide_render", frame=f0 + 6)
        c.hide_render = True; c.keyframe_insert("hide_render", frame=fe)
    x, z = p.location.x, p.location.z
    key(p, "location", f0 + 6, x - 2.0, 0); key(p, "location", f1, x, 0)
    key(p, "location", f0 + 6, z + 1.5, 2); key(p, "location", (f0 + 6 + f1) // 2, z + 3.0, 2); key(p, "location", f1, z, 2)
    key(ch["armR"], "rotation_euler", f0, 0.0, 0); key(ch["armR"], "rotation_euler", f0 + 4, -2.4, 0); key(ch["armR"], "rotation_euler", f0 + 9, -0.3, 0)
    # esneme: başını yana eğip kollarını gerer
    key(ch["head"], "rotation_euler", f0 + 10, 0.0, 1); key(ch["head"], "rotation_euler", f0 + 16, 0.3, 1); key(ch["head"], "rotation_euler", f1 + 2, 0.0, 1)

def capy_helps(cp, p, f0, f1):
    """Capy bir parçayı sırtında taşıyıp getirir."""
    piece = box("capy_crate", (0.5, 0.5, 0.4), (cp.location.x, cp.location.y, 1.05), "#FFCA3A", bevel=0.05)
    attach(piece, cp)
    key(cp, "location", f0, cp.location.x, 0); key(cp, "location", (f0 + f1) // 2, cp.location.x - 1.2, 0); key(cp, "location", f1, cp.location.x, 0)
    piece.hide_render = True; piece.keyframe_insert("hide_render", frame=0)
    piece.hide_render = False; piece.keyframe_insert("hide_render", frame=f0)
    piece.hide_render = True; piece.keyframe_insert("hide_render", frame=(f0 + f1) // 2)

def score_sign(cp, text, f_on, f_off):
    """Capy jüri: tabela kaldırır (2/10 → 10/10)."""
    base = cp.matrix_world.translation
    post = box("sign_post", (0.06, 0.06, 1.0), (base.x, base.y - 0.6, 1.2), "#8B5A3C", bevel=0.01)
    board = box("sign_board", (1.0, 0.06, 0.6), (base.x, base.y - 0.6, 1.9), "#FFFFFF", bevel=0.03)
    bpy.ops.object.text_add(location=(base.x, base.y - 0.66, 1.9), rotation=(math.pi / 2, 0, 0))
    t = C.active_object; t.data.body = text; t.data.align_x = "CENTER"; t.data.align_y = "CENTER"; t.data.size = 0.38
    t.data.extrude = 0.01
    t.data.materials.append(mat("sign_txt", hexrgb("#E63946" if text.startswith(("1/", "2/", "3/")) else "#1B1B1B")))
    for o in (post, board, t):
        attach(o, cp)
        o.hide_render = True; o.keyframe_insert("hide_render", frame=0)
        o.hide_render = False; o.keyframe_insert("hide_render", frame=f_on)
        o.hide_render = True; o.keyframe_insert("hide_render", frame=f_off)
        z = o.location.z
        key(o, "location", f_on, z - 0.8, 2); key(o, "location", f_on + 6, z + 0.1, 2); key(o, "location", f_on + 9, z, 2)

CAM_ANGLES = [((0.4, -11, 4.2), 35), ((-6.5, -9.0, 3.6), 35), ((3.5, -8.0, 1.5), 30), ((0.4, -10.5, 7.5), 32), ((6.0, -8.5, 4.0), 35)]

# ───────── sahne ─────────
PALETTES = {
    "sunny": ("#9FD8FF", "#7ED957", "#FFFFFF"),
    "candy": ("#FFD6E8", "#FFB3C6", "#FFFFFF"),
    "night": ("#1B2A49", "#2E4057", "#9AD1FF"),
    "desert": ("#FFE3A3", "#E9B872", "#FFFFFF"),
    "snow": ("#CFE8FF", "#F4F8FF", "#FFFFFF"),
}

def build(plan, out):
    rnd = random.Random(int(plan.get("seed", 1)))
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = C.scene
    fps = int(plan.get("fps", 30)); sc.render.fps = fps
    W, H = int(plan.get("w", 1080)), int(plan.get("h", 1920))
    sc.render.resolution_x, sc.render.resolution_y = W, H
    sc.render.resolution_percentage = 100
    sky, ground, light = PALETTES.get(plan.get("palette", "sunny"), PALETTES["sunny"])

    # dünya ve zemin
    world = bpy.data.worlds.new("w"); sc.world = world
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs[0].default_value = (*hexrgb(sky), 1)
    world.node_tree.nodes["Background"].inputs[1].default_value = 1.0
    world.color = hexrgb(sky)
    bpy.ops.mesh.primitive_plane_add(size=60, location=(0, 0, 0))
    g = C.active_object; g.data.materials.append(mat("ground", hexrgb(ground), 0.9))
    decorate(plan.get("palette", "sunny"), rnd)

    bpy.ops.object.light_add(type="SUN", location=(4, -6, 10))
    sun = C.active_object; sun.data.energy = 3.2; sun.rotation_euler = (math.radians(50), 0, math.radians(30))
    sun.data.color = hexrgb(light)

    ch = bloop((-1.1, 0, 0))
    cp = capy((2.4, -1.3, 0) if plan.get("format") == "attempts" else (3.1, -0.9, 0), 0.8) if plan.get("capy", True) else None
    if cp: cp.rotation_euler[2] = math.radians(-25)

    labels = plan.get("labels") or ["1 SECOND", "1 MINUTE", "1 HOUR"]
    per = float(plan.get("seconds_per_part", 4.5))
    F = int(per * fps)
    subject = plan.get("subject", "tower")
    n = len(labels)
    total = n * F
    parts = []
    face(ch, "neutral", 0)
    vis(ch["shades"][0], []); vis(ch["shades"][1], [])
    for o in ch["hat"]: vis(o, [])
    angles = rnd.sample(CAM_ANGLES[1:], k=min(n - 1, len(CAM_ANGLES) - 1))
    # bölüm türleri: ilk her zaman "tembel/acemi", son "hacker/ışınlama" ya da gösterişli usta, ortadakiler usta
    final_mode = "hacker" if (plan.get("format") == "eras" or rnd.random() < 0.6) else "craft"
    modes = ["lazy"] + ["craft"] * max(0, n - 2) + [final_mode]
    base = plan.get("palette", "sunny")
    mid = {"snow": "snowday", "candy": "candy"}.get(base, "day")
    env_plan = ["dull"] + [mid] * max(0, n - 2) + [rnd.choice(["sunset", "neon"] if final_mode == "hacker" else ["sunset", mid])]
    ground_mat = g.data.materials[0]
    bpy.ops.object.camera_add(location=CAM_ANGLES[0][0])
    cam = C.active_object; sc.camera = cam
    target = empty("cam_t", (0.4, 0, 1.6))
    t = cam.constraints.new("TRACK_TO"); t.target = target; t.track_axis = "TRACK_NEGATIVE_Z"; t.up_axis = "UP_Y"

    for i, lab in enumerate(labels):
        f0 = 1 + i * F
        fe = f0 + F
        last = i == n - 1
        level = 1 if i == 0 else (3 if last else 2)
        big = subject in ("house", "car", "sandcastle", "christmas_tree", "tower")
        p = prop(subject, level, (1.5, 0.5, 0) if (big and level == 3) else (0.9, -0.3, 0), rnd)
        if plan.get("format") == "eras":
            style_era(p, i, n)

        # kamera: her bölüm farklı açı; ilk karede kesme, bölüm boyunca yavaş itme
        loc, lens = CAM_ANGLES[0] if i == 0 else angles[(i - 1) % len(angles)]
        if last:   # final: geniş kahraman açısı, nesne ve Bloop birlikte kadrajda
            loc, lens = ((1.0, -14.5 if big else -12.0, 2.4), 32)
        for k, (dx, f) in enumerate(((0.0, f0), (0.08, fe - 1))):
            cam.location = (loc[0] * (1 - dx), loc[1] * (1 - dx), loc[2]); cam.keyframe_insert("location", frame=f)
            cam.data.lens = lens; cam.data.keyframe_insert("lens", frame=f)

        # ortam her bölümde değişir (gök/zemin rengi): ilk bölüm soluk, final gün batımı ya da neon gece
        env_keys = env_plan[i]
        set_env(world, ground_mat, *PART_SKIES[env_keys], f0)
        set_env(world, ground_mat, *PART_SKIES[env_keys], fe - 1)

        mode = modes[i]
        key(ch["root"], "location", f0, -1.1, 0)
        key(ch["root"], "location", fe - 1, -1.1, 0)      # bölüm sonuna kadar yerinde kalsın (sonraki girişe kaymasın)
        blink(ch, f0 + 20)
        face(ch, "neutral", f0)
        build0 = f0 + 14
        build1 = f0 + int(F * (0.35 if level == 1 else 0.55))
        times = []
        if mode == "lazy":                     # tembel: fırlatır, nesne yay çizerek gelir
            throw_lazy(ch, p, f0, build1, fe, rnd)
            times = [(build1)]
        elif mode == "hacker":                 # dizüstü bilgisayarla yazar, nesne ışınlanır
            lap = laptop(ch)
            for o in lap: vis(o, [(f0, fe)])
            typing(ch, f0 + 4, build1)
            beam_in(p, build0, build1, fe)
            times = [build0 + 8]
        else:                                  # usta: koşarak gelir, aletle parça parça kurar (Capy yardım edebilir)
            walk_in(ch, f0, rnd.choice([-4.5, -3.8]), -1.1)
            t_objs = tool(ch, rnd.choice(["hammer", "brush", "scoop"]))
            for o in t_objs: vis(o, [(f0, build1 + 2)])
            work_loop(ch, build0, build1, speed=[3.5, 1.6, 1.0][min(i, 2)])
            times = assemble(p, build0, build1, fe, rnd, drop=1.8)
            if cp and rnd.random() < 0.6: capy_helps(cp, p, build0, build1)
        done = build1 + 4

        if level == 1:
            kind = fail(p, done + 6, rnd)
            face(ch, "wow", done + 6); face(ch, "sad", done + 16)
            sad_pose(ch, done + 16)
            if cp:  # Capy kafasını sallar
                key(cp, "rotation_euler", done + 16, math.radians(-25), 2)
                key(cp, "rotation_euler", done + 22, math.radians(-5), 2)
                key(cp, "rotation_euler", done + 28, math.radians(-40), 2)
                key(cp, "rotation_euler", done + 34, math.radians(-25), 2)
            event = {"fail": (done + 6 - 1) / fps, "fail_kind": kind}
        elif not last:
            face(ch, "happy", done)
            cheer(ch, done + 2)
            if cp:
                key(cp, "location", done, 0.0, 2); key(cp, "location", done + 6, 0.3, 2); key(cp, "location", done + 12, 0.0, 2)
            event = {}
        else:
            face(ch, "wow", done); face(ch, "happy", done + 14)
            # final: gözlük/şapka takılır, nesne şov yapar, konfeti, kamera vuruşu
            vis(ch["shades"][0], [(done + 10, fe)]); vis(ch["shades"][1], [(done + 10, fe)])
            for o in ch["hat"]: vis(o, [(done + 10, fe)])
            showoff(p, done + 4, fe)
            confetti((p.location.x, p.location.y, 2.2), done + 6, fe, rnd)
            cheer(ch, done + 10); cheer(ch, done + 34)
            if cp:
                for k in range(3):
                    key(cp, "location", done + 6 + k * 12, 0.0, 2); key(cp, "location", done + 12 + k * 12, 0.55, 2)
                key(cp, "location", done + 42, 0.0, 2)
                key(cp, "rotation_euler", done + 6, math.radians(-25), 2); key(cp, "rotation_euler", done + 30, math.radians(-25) + math.tau, 2)
            cam.data.lens = lens; cam.data.keyframe_insert("lens", frame=done + 4)
            cam.data.lens = lens * 1.15; cam.data.keyframe_insert("lens", frame=done + 10)
            cam.data.lens = lens * 1.08; cam.data.keyframe_insert("lens", frame=fe - 1)
            event = {"reveal": (done + 4 - 1) / fps}

        if cp and plan.get("format") == "attempts":
            sc_txt = (plan.get("scores") or ["2/10", "6/10", "10/10"])[min(i, 2)]
            score_sign(cp, sc_txt, done + 14, fe)
            event["score"] = (done + 14 - 1) / fps
        parts.append({"label": lab, "start": (f0 - 1) / fps, "end": (fe - 1) / fps,
                      "work": [(build0 - 1) / fps, (build1 - 1) / fps], "pop": (done - 1) / fps,
                      "pieces": [(x - 1) / fps for x in times], "speed": [3.5, 1.6, 1.0][min(i, 2)], "level": level, **event})

    sc.frame_start, sc.frame_end = 1, total
    # Workbench: CPU'da hızlı, blok estetiğine uygun (stüdyo ışığı, gölge, kenar boşluğu)
    engine = plan.get("engine", "WORKBENCH")
    if engine == "EEVEE":
        sc.render.engine = "BLENDER_EEVEE"
        ee = sc.eevee
        ee.taa_render_samples = int(plan.get("samples", 16))
        for attr, val in (("use_shadows", True), ("use_raytracing", False), ("use_gtao", True)):
            if hasattr(ee, attr): setattr(ee, attr, val)
    else:
        sc.render.engine = "BLENDER_WORKBENCH"
    sc.view_settings.view_transform = "Standard"     # renkler soluk çıkmasın
    sh = sc.display.shading
    sh.light = plan.get("light", "STUDIO"); sh.color_type = "MATERIAL"
    sh.show_object_outline = True; sh.object_outline_color = (0.05, 0.05, 0.08)
    sh.show_shadows = True; sh.shadow_intensity = 0.45
    sh.show_cavity = True; sh.cavity_type = "BOTH"
    sh.show_specular_highlight = True
    sc.display.render_aa = "16"
    sh.background_type = "WORLD"
    sc.render.film_transparent = False
    sc.render.image_settings.file_format = "PNG"
    os.makedirs(os.path.join(out, "frames"), exist_ok=True)
    sc.render.filepath = os.path.join(out, "frames", "")
    json.dump({"fps": fps, "frames": total, "parts": parts, "seconds": total / fps}, open(os.path.join(out, "meta.json"), "w"))
    return sc

if __name__ == "__main__":
    argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else sys.argv[1:]
    plan = json.load(open(argv[0]))
    out = argv[1]
    sc = build(plan, out)
    if len(argv) > 2 and argv[2] == "--still":
        for f in [int(x) for x in argv[3].split(",")]:
            sc.frame_set(f); sc.render.filepath = os.path.join(out, f"still_{f}.png")
            bpy.ops.render.render(write_still=True)
    else:
        bpy.ops.render.render(animation=True)
    print("OK", out)
