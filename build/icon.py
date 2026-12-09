"""Foolscap icon: a Lora SemiBold Italic lowercase f on a flat card.
Usage: python3 build/icon.py [plum|terracotta|sage|charcoal]   (default plum)
Writes build/icons/foolscap-<color>.png/.icns for every color, copies the chosen one to build/icon.icns,
and makes the Linux icons (build/linux/icons, src/icon.png) from it."""
import sys, os, shutil
from PIL import Image, ImageDraw, ImageFilter, ImageFont
S = 2048; k = S/1024
FONT = '/usr/share/fonts/truetype/google-fonts/Lora-Italic-Variable.ttf'
PALETTE = {  # card, letter
    'terracotta': ('#C46A4A', '#FAF0E3'),
    'plum':       ('#3A2A40', '#E8C4B4'),
    'sage':       ('#8A9682', '#FAF7EE'),
    'charcoal':   ('#232323', '#EEE9DE'),
}
rgb = lambda h: tuple(int(h[i:i+2], 16) for i in (1, 3, 5))

def font(size):
    f = ImageFont.truetype(FONT, size); f.set_variation_by_name('SemiBold Italic'); return f

def render(bg, fg, height=400):
    img = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    box = [100*k, 100*k, 924*k, 924*k]; r = 196*k
    sh = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle([box[0], box[1]+12*k, box[2], box[3]+12*k], r, fill=(0, 0, 0, 60))
    img.alpha_composite(sh.filter(ImageFilter.GaussianBlur(14*k)))
    mask = Image.new('L', (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle(box, r, fill=255)
    img.paste(Image.new('RGBA', (S, S), bg+(255,)), (0, 0), mask)
    p = Image.new('L', (S, S), 0); ImageDraw.Draw(p).text((500, 300), 'f', font=font(800), fill=255)
    b = p.getbbox(); f = font(int(800 * height*k / (b[3]-b[1])))
    p = Image.new('L', (S, S), 0); off = (600, 400); ImageDraw.Draw(p).text(off, 'f', font=f, fill=255)
    b = p.getbbox()
    o = (S/2 - (b[2]-b[0])/2 - (b[0]-off[0]), S/2 - (b[3]-b[1])/2 - (b[1]-off[1]))
    m = Image.new('L', (S, S), 0); ImageDraw.Draw(m).text(o, 'f', font=f, fill=255)
    img.alpha_composite(Image.composite(Image.new('RGBA', (S, S), fg+(255,)), Image.new('RGBA', (S, S), (0, 0, 0, 0)), m))
    return img.resize((1024, 1024), Image.LANCZOS)

choice = sys.argv[1] if len(sys.argv) > 1 else 'plum'
os.makedirs('build/icons', exist_ok=True)
for name, (bg, fg) in PALETTE.items():
    out = render(rgb(bg), rgb(fg))
    out.save(f'build/icons/foolscap-{name}.png')
    out.save(f'build/icons/foolscap-{name}.icns', sizes=[(16,16),(32,32),(64,64),(128,128),(256,256),(512,512),(1024,1024)])
shutil.copy(f'build/icons/foolscap-{choice}.icns', 'build/icon.icns')
shutil.copy(f'build/icons/foolscap-{choice}.png', 'build/icon.png')
Image.open('build/icon.png').resize((256, 256), Image.LANCZOS).save('build/icon-preview.png')
# Linux: icons there fill more of the square, so crop off the Mac margin.
LINUX_CROP = (76, 76, 948, 948)
linux = Image.open('build/icon.png').crop(LINUX_CROP)
os.makedirs('build/linux/icons', exist_ok=True)
for n in (16, 24, 32, 48, 64, 128, 256, 512):
    linux.resize((n, n), Image.LANCZOS).save(f'build/linux/icons/{n}.png', optimize=True)
linux.resize((512, 512), Image.LANCZOS).save('src/icon.png', optimize=True)   # the window icon on Linux and Windows
sheet = Image.new('RGB', (4*520, 520), (255, 255, 255))
for i, name in enumerate(PALETTE):
    t = Image.open(f'build/icons/foolscap-{name}.png').resize((512, 512), Image.LANCZOS)
    sheet.paste(t.convert('RGB'), (i*520+4, 4), t)
sheet.save('build/icons/foolscap-all.png')
print('icon:', choice)
