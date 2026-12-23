import argparse
import math

from PIL import Image

DEFAULT_GROOVES = [(67, 45, 24), (86, 68, 51)]

def colour(text):
    parts = [int(v) for v in text.split(",")]
    if len(parts) != 3:
        raise argparse.ArgumentTypeError("colour must be R,G,B")
    return tuple(parts)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("image")
    ap.add_argument("out")
    ap.add_argument("--groove", type=colour, action="append", help="R,G,B of a groove colour (repeatable)")
    ap.add_argument("--bevel", type=float, default=3, help="px of slope around each groove (default 3)")
    ap.add_argument("--angle", type=float, default=62.5,
                    help="tilt in degrees of the pixel next to the groove (default 62.5)")
    ap.add_argument("--profile", choices=["round", "straight"], default="round",
                    help="round: the tilt eases to flat across the bevel; straight: constant (default round)")
    args = ap.parse_args()
    grooves = set(args.groove or DEFAULT_GROOVES)

    im = Image.open(args.image).convert("RGBA")
    w, h = im.size
    px = im.load()
    groove = [[px[x, y][:3] in grooves for x in range(w)] for y in range(h)]
    count = sum(map(sum, groove))
    if not count:
        raise SystemExit("no pixels of the groove colours found")

    reach = int(math.ceil(args.bevel)) + 1
    far = reach + 1.0
    dist = [[far] * w for _ in range(h)]
    offsets = [(dx, dy, math.hypot(dx, dy)) for dy in range(-reach, reach + 1) for dx in range(-reach, reach + 1)
               if math.hypot(dx, dy) <= reach]
    for y in range(h):
        row = groove[y]
        for x in range(w):
            if not row[x]:
                continue
            for dx, dy, d in offsets:
                X, Y = x + dx, y + dy
                if 0 <= X < w and 0 <= Y < h and d < dist[Y][X]:
                    dist[Y][X] = d

    def at(x, y):
        return dist[min(max(y, 0), h - 1)][min(max(x, 0), w - 1)]

    steepest = math.sin(math.radians(args.angle))

    def tilt(d):
        """sin of the tilt at distance d (1 = next to the groove)."""
        if args.profile == "straight":
            return steepest
        return steepest * max(0.0, 1 - (d - 1) / args.bevel)

    flat = (128, 128, 255, 255)
    out = Image.new("RGBA", (w, h), flat)
    o = out.load()
    for y in range(h):
        for x in range(w):
            d = dist[y][x]
            if d == 0 or d > args.bevel:
                continue
            gx = at(x + 1, y) - at(x - 1, y)
            gy = at(x, y + 1) - at(x, y - 1)
            g = math.hypot(gx, gy)
            if g < 1e-6:
                continue  
            s = tilt(d)
            c = math.sqrt(1 - s * s)
            nx, ny_down = -gx / g * s, -gy / g * s
            ny_up = -ny_down
            o[x, y] = (round((nx + 1) * 127.5), round((ny_up + 1) * 127.5), round((c + 1) * 127.5), 255)

    out.save(args.out)
    bevelled = sum(1 for y in range(h) for x in range(w) if 0 < dist[y][x] <= args.bevel)
    print(f"{args.out}: {w}x{h}, {count} groove px, {bevelled} bevel px")


if __name__ == "__main__":
    main()
