"""Build closet/static/avatar.bin from MakeHuman's CC0 body assets.

Only needed to change the figure itself; the built file is in the repository.
    python tools/build_avatar.py /path/to/makehuman/data
"""

import json
import sys
from pathlib import Path

import numpy as np

KEEP = ["root", "spine05", "spine03", "spine01", "neck01", "head"] + [
    f"{b}.{s}" for s in "LR" for b in
    ("clavicle", "upperarm01", "lowerarm01", "wrist", "upperleg01", "lowerleg01", "foot")]
SHAPES = [(g, w) for g in ("female", "male") for w in ("averageweight", "minweight", "maxweight")]


def read_obj(path):
    verts, groups, group = [], {}, None
    for line in open(path):
        p = line.split()
        if not p:
            continue
        if p[0] == "v":
            verts.append([float(x) for x in p[1:4]])
        elif p[0] == "g":
            group = p[1]
        elif p[0] == "f":
            groups.setdefault(group, []).append([int(x.split("/")[0]) - 1 for x in p[1:]])
    return np.array(verts), groups


def read_target(path, n):
    delta = np.zeros((n, 3))
    for line in open(path):
        p = line.split()
        if len(p) == 4 and p[0] != "#":
            delta[int(p[0])] += [float(x) for x in p[1:]]
    return delta


def subdivide(quads, columns):
    """One linear split of every quad; columns are per-vertex arrays to extend."""
    edge, n, out = {}, len(columns[0]), []
    extra = []

    def mid(*ids):
        key = tuple(sorted(ids))
        if key not in edge:
            edge[key] = n + len(extra)
            extra.append(ids)
        return edge[key]

    for q in quads:
        c = mid(*q)
        m = [mid(q[i], q[(i + 1) % len(q)]) for i in range(len(q))]
        out += [[q[i], m[i], c, m[i - 1]] for i in range(len(q))]
    return out, [np.concatenate([c, np.array([c[list(i)].mean(0) for i in extra])]) for c in columns]


def main(data):
    data = Path(data)
    base, groups = read_obj(data / "3dobjs/base.obj")
    macro = data / "targets/macrodetails"
    shapes = []
    for gender, weight in SHAPES:
        v = base.copy()
        for race in ("african", "asian", "caucasian"):
            v += read_target(macro / f"{race}-{gender}-young.target", len(v)) / 3
        v += read_target(macro / f"universal-{gender}-young-averagemuscle-{weight}.target", len(v))
        v[:, 1] -= v[groups["body"]].reshape(-1, 3)[:, 1].min()
        shapes.append(v / 10)  # decimetres to metres

    rig = json.load(open(data / "rigs/default.mhskel"))
    weights = json.load(open(data / "rigs/default_weights.mhw"))["weights"]
    parent = {b: d["parent"] for b, d in rig["bones"].items()}

    def kept(bone):
        while bone not in KEEP:
            bone = parent[bone]
        return bone

    skin = np.zeros((len(base), len(KEEP)))
    for bone, pairs in weights.items():
        for v, w in pairs:
            skin[v, KEEP.index(kept(bone))] += w
    joints = [[s[rig["joints"][rig["bones"][b]["head"]]].mean(0) for b in KEEP] for s in shapes]
    ends = [[s[rig["joints"][rig["bones"][b]["tail"]]].mean(0) for b in KEEP] for s in shapes]

    meshes, columns_all, start = {}, [], 0
    eyes = groups["helper-l-eye"] + groups["helper-r-eye"]
    for name, faces in (("body", groups["body"]), ("eyes", eyes),
                        ("cloth", groups["helper-tights"])):
        ids = np.unique(np.concatenate([np.array(f) for f in faces]))
        index = {v: i for i, v in enumerate(ids)}
        faces = [[index[v] for v in f] for f in faces]
        columns = [s[ids] for s in shapes] + [skin[ids]]
        for _ in range(1 if name == "cloth" else 0):
            faces, columns = subdivide(faces, columns)
        tris = [t for f in faces for t in ([f[0], f[1], f[2]], [f[0], f[2], f[3]])]
        meshes[name] = {"start": start, "count": len(columns[0]), "tris": tris}
        start += len(columns[0])
        columns_all.append(columns)

    skin = np.concatenate([c[-1] for c in columns_all])
    top = np.argsort(-skin, axis=1)[:, :4]
    w = np.take_along_axis(skin, top, 1)
    w = np.round(w / w.sum(1, keepdims=True) * 255)
    w[:, 0] += 255 - w.sum(1)
    blobs, header, offset = [], {"bones": [], "meshes": {}, "scale": 12000}, 0

    def put(array, dtype):
        nonlocal offset
        raw = np.asarray(array).astype(dtype).tobytes()
        raw += b"\0" * (-len(raw) % 4)
        blobs.append(raw)
        offset += len(raw)
        return offset - len(raw)

    header["count"] = start
    header["shapes"] = [put(np.round(np.concatenate([c[i] for c in columns_all]) * 12000), "<i2")
                        for i in range(len(SHAPES))]
    header["skinIndex"], header["skinWeight"] = put(top, "u1"), put(w, "u1")
    for name, m in meshes.items():
        header["meshes"][name] = {"start": m["start"], "count": m["count"],
                                  "index": put(m["tris"], "<u2"), "indexCount": len(m["tris"]) * 3}
    for i, b in enumerate(KEEP):
        up = parent[b]
        header["bones"].append({"name": b, "parent": KEEP.index(kept(up)) if up else -1,
                                "head": [np.round(j[i], 5).tolist() for j in joints],
                                "tail": [np.round(j[i], 5).tolist() for j in ends]})
    header["mouth"] = [np.round(s[np.unique(groups["joint-mouth"])].mean(0), 5).tolist() for s in shapes]
    head = json.dumps(header, separators=(",", ":")).encode()
    head += b" " * (-len(head) % 4)
    out = Path(__file__).parent.parent / "closet/static/avatar.bin"
    out.write_bytes(len(head).to_bytes(4, "little") + head + b"".join(blobs))
    print(out, out.stat().st_size, {k: (m["count"], len(m["tris"])) for k, m in meshes.items()})
    print("heights", [round(float(s[:, 1].max()), 3) for s in shapes])
    print({b["name"]: (b["parent"], b["head"][0]) for b in header["bones"]})


if __name__ == "__main__":
    main(sys.argv[1])
