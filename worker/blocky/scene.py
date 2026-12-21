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
    for x in (-0.13, 0.13):
        box("eye", (0.07, 0.03, 0.13), (x, -0.32, 2.4), "#1B1B1B", head, bevel=0.02)
    box("mouth", (0.26, 0.03, 0.05), (0, -0.32, 2.2), "#1B1B1B", head, bevel=0.02)
    root.location = loc
    return {"root": root, "body": body, "armL": arms["L"], "armR": arms["R"], "head": head,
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
    # zemin üzerinde stud deseni hissi için birkaç blok süs
    for _ in range(18):
        x, y = rnd.uniform(-9, 9), rnd.uniform(2, 14)
        box("deco", (rnd.uniform(0.5, 1.4),) * 2 + (rnd.uniform(0.3, 1.6),), (x, y, 0.3), rnd.choice(["#FFFFFF", "#FFE066", "#B4F8C8", "#A0C4FF"]), bevel=0.08)

    bpy.ops.object.light_add(type="SUN", location=(4, -6, 10))
    sun = C.active_object; sun.data.energy = 3.2; sun.rotation_euler = (math.radians(50), 0, math.radians(30))
    sun.data.color = hexrgb(light)

    ch = bloop((-1.1, 0, 0))
    cp = capy((2.9, 0.9, 0), 0.8) if plan.get("capy", True) else None
    if cp: cp.rotation_euler[2] = math.radians(-25)

    labels = plan.get("labels") or ["1 SECOND", "1 MINUTE", "1 HOUR"]
    per = float(plan.get("seconds_per_part", 4.5))
    F = int(per * fps)
    subject = plan.get("subject", "tower")
    parts = []
    for i, lab in enumerate(labels):
        f0 = 1 + i * F
        level = i + 1
        p = prop(subject, level, (0.9, -0.3, 0), rnd)
        if plan.get("format") == "eras":
            style_era(p, i, len(labels))
        # görünürlük: yalnızca kendi bölümünde
        p.hide_render = True; p.keyframe_insert("hide_render", frame=1)
        p.hide_render = False; p.keyframe_insert("hide_render", frame=f0)
        p.hide_render = True; p.keyframe_insert("hide_render", frame=f0 + F)
        for c in p.children_recursive:
            c.hide_render = True; c.keyframe_insert("hide_render", frame=1)
            c.hide_render = False; c.keyframe_insert("hide_render", frame=f0)
            c.hide_render = True; c.keyframe_insert("hide_render", frame=f0 + F)
        work_end = f0 + int(F * 0.55)
        work_loop(ch, f0, work_end, speed=[3.5, 1.6, 1.0][min(i, 2)])
        pop_in(p, f0 + int(F * 0.15), work_end)
        cheer(ch, work_end + 2)
        if cp:
            key(cp, "location", f0, 0.0, 2); key(cp, "location", work_end + 6, 0.25 if i == len(labels) - 1 else 0.05, 2); key(cp, "location", work_end + 12, 0.0, 2)
        parts.append({"label": lab, "start": (f0 - 1) / fps, "end": (f0 - 1 + F) / fps,
                      "work": [(f0 - 1) / fps, (work_end - 1) / fps], "pop": (work_end - 1) / fps, "speed": [3.5, 1.6, 1.0][min(i, 2)]})

    # kamera: hafif yakınlaşma, dikey kadraj
    bpy.ops.object.camera_add(location=(0.4, -11, 4.2))
    cam = C.active_object; sc.camera = cam
    cam.data.lens = 35
    target = empty("cam_t", (0.4, 0, 1.6))
    t = cam.constraints.new("TRACK_TO"); t.target = target; t.track_axis = "TRACK_NEGATIVE_Z"; t.up_axis = "UP_Y"
    total = len(labels) * F
    for i in range(len(labels)):
        f0 = 1 + i * F
        key(cam, "location", f0, -11.0, 1); key(cam, "location", f0 + F - 1, -9.6, 1)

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
