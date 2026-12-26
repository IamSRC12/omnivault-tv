import os
from PIL import Image, ImageDraw, ImageFont, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
RES = os.path.join(HERE, "app", "src", "main", "res")
BG = (9, 10, 13, 255)
INK = (244, 246, 250, 255)


def draw_logo(draw: ImageDraw.ImageDraw, ox: float, oy: float, scale: float, color=INK) -> None:
    # Exact OmniVault SVG logo from src/components/Chrome.tsx (viewBox="0 0 32 30")
    p1 = [
        (ox + 1 * scale, oy + 0 * scale),
        (ox + 14 * scale, oy + 0 * scale),
        (ox + 4 * scale, oy + 12 * scale),
        (ox + 1 * scale, oy + 9 * scale),
    ]
    p2 = [
        (ox + 17 * scale, oy + 0 * scale),
        (ox + 31 * scale, oy + 0 * scale),
        (ox + 31 * scale, oy + 26 * scale),
    ]
    draw.polygon(p1, fill=color)
    draw.polygon(p2, fill=color)
    cx, cy, r = ox + 7 * scale, oy + 22 * scale, 6 * scale
    draw.ellipse((cx - r, cy - r, cx + r, cy + r), fill=color)


def make_icon(size: int, is_round: bool = False) -> Image.Image:
    ss = 4
    S = size * ss
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0) if is_round else BG)
    draw = ImageDraw.Draw(img)
    if is_round:
        draw.ellipse((0, 0, S - 1, S - 1), fill=BG)

    glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse((int(-S * 0.1), int(-S * 0.35), int(S * 1.1), int(S * 0.75)), fill=(28, 33, 46, 95))
    glow = glow.filter(ImageFilter.GaussianBlur(S * 0.14))

    if is_round:
        mask = Image.new("L", (S, S), 0)
        ImageDraw.Draw(mask).ellipse((0, 0, S - 1, S - 1), fill=255)
        img = Image.composite(Image.alpha_composite(img, glow), Image.new("RGBA", (S, S), (0, 0, 0, 0)), mask)
    else:
        img = Image.alpha_composite(img, glow)

    draw = ImageDraw.Draw(img)
    scale = (S * 0.50) / 32.0
    lw, lh = 32 * scale, 30 * scale
    draw_logo(draw, (S - lw) / 2.0, (S - lh) / 2.0, scale, INK)
    return img.resize((size, size), Image.Resampling.LANCZOS)


def main() -> None:
    for dname, sz in [
        ("mipmap-mdpi", 48),
        ("mipmap-hdpi", 72),
        ("mipmap-xhdpi", 96),
        ("mipmap-xxhdpi", 144),
        ("mipmap-xxxhdpi", 192),
    ]:
        d = os.path.join(RES, dname)
        os.makedirs(d, exist_ok=True)
        make_icon(sz, False).save(os.path.join(d, "ic_launcher.png"), "PNG")
        make_icon(sz, True).save(os.path.join(d, "ic_launcher_round.png"), "PNG")

    # TV Leanback Banner 320x180 (xhdpi) rendered at 4x supersampling
    W, H = 320 * 4, 180 * 4
    banner = Image.new("RGBA", (W, H), BG)
    glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse((int(-W * 0.05), int(-H * 0.5), int(W * 0.65), int(H * 1.1)), fill=(34, 42, 60, 120))
    gd.ellipse((int(W * 0.55), int(H * 0.25), int(W * 1.15), int(H * 1.45)), fill=(22, 27, 40, 110))
    glow = glow.filter(ImageFilter.GaussianBlur(H * 0.22))
    banner = Image.alpha_composite(banner, glow)

    bd = ImageDraw.Draw(banner)
    bd.rounded_rectangle((12, 12, W - 12, H - 12), radius=48, outline=(255, 255, 255, 24), width=4)

    font = None
    sub_font = None
    for bold_p, reg_p in [
        (r"C:\Windows\Fonts\segoeuib.ttf", r"C:\Windows\Fonts\segoeui.ttf"),
        (r"C:\Windows\Fonts\arialbd.ttf", r"C:\Windows\Fonts\arial.ttf"),
        (r"C:\Windows\Fonts\calibrib.ttf", r"C:\Windows\Fonts\calibri.ttf"),
    ]:
        if os.path.exists(bold_p):
            font = ImageFont.truetype(bold_p, 168)
            sub_font = ImageFont.truetype(reg_p if os.path.exists(reg_p) else bold_p, 48)
            break
    if font is None:
        font = ImageFont.load_default()
        sub_font = font

    scale = 7.0
    lw, lh = 32 * scale, 30 * scale
    title = "OmniVault"
    tb = bd.textbbox((0, 0), title, font=font)
    tw, th = tb[2] - tb[0], tb[3] - tb[1]
    gap = 56
    total_w = lw + gap + tw
    ox = (W - total_w) / 2.0
    oy = (H - lh) / 2.0 - 40
    draw_logo(bd, ox, oy, scale, INK)
    bd.text((ox + lw + gap, oy + (lh - th) / 2.0 - tb[1]), title, fill=INK, font=font)

    sub = "FIRE TV  ·  ANDROID TV"
    sb = bd.textbbox((0, 0), sub, font=sub_font)
    sw = sb[2] - sb[0]
    bd.text(((W - sw) / 2.0, oy + lh + 76), sub, fill=(168, 176, 192, 225), font=sub_font)

    out_banner_dir = os.path.join(RES, "drawable-xhdpi")
    os.makedirs(out_banner_dir, exist_ok=True)
    banner.resize((320, 180), Image.Resampling.LANCZOS).save(os.path.join(out_banner_dir, "tv_banner.png"), "PNG")
    print("Generated 10 mipmap icons and drawable-xhdpi/tv_banner.png")


if __name__ == "__main__":
    main()
