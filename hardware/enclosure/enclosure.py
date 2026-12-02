"""Parametric compass enclosure, millimetres. +Z points toward the LEDs."""
from dataclasses import dataclass
from pathlib import Path
import xml.etree.ElementTree as ET
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from manifold3d import CrossSection as CS, Error, JoinType, Manifold, OpType


@dataclass(frozen=True)
class Layout:
    # Rear shell. XY viewed from the LED side. The USB points toward -X.
    usb_y: float = 0
    usb_center_z: float = 6.2
    usb_opening: tuple = (13, 7.2)  # width in Y, height in Z
    oled_center: tuple = (12, 0)
    oled_window: tuple = (24, 13)
    button_y: float = 0
    button_center_z: float = 9.5
    button_diameter: float = 6.4
    carrier_mounts: tuple = ((-14, -15), (14, -15), (-14, 15), (14, 15))
    pcb_thickness: float = 1.6
    pocket_clearance: float = 0.20  # per side
    rear_height: float = 18


# ECAD board outline and footprint coordinates, +Y up in component-side view.
# The origin is halfway between the two middle rows and two middle columns.
PITCH_X, PITCH_Y = 129.6075 * 0.0254, 116.259 * 0.0254
BOARD = (43.942, 20.574)
BOARD_CENTER = (-0.1022, 0.4514)
ROWS = (6, 10, 12, 12, 10, 6)
LEDS = [((col - (n - 1) / 2) * PITCH_X, (2.5 - row) * PITCH_Y)
        for row, n in enumerate(ROWS) for col in range(n)]
SCREWS = ((-27.5, -22.5), (27.5, -22.5), (-27.5, 12.5), (27.5, 12.5))
LOCATORS = ((-10, 22), (8, -32))
CAPS_MIL = ((347.402, -249.5214), (90, -365), (-45, -485), (-45, -595),
            (80, -715), (359.847, -829.5214), (1455, -715))
LED_ORIGIN_MIL = (769.02225, -537.7729)
RETAINER, GRID, FACE_BASE = 1.6, 3.2, 1.6
WALL_ROOT, WALL_TOP = 0.46, 0.84


def rectangle(x, y, w, h):
    return CS.square((w, h), center=True).translate((x, y))


def disk(x, y, radius):
    return CS.circle(radius, 48).translate((x, y))


def combine(sections):
    return CS.batch_boolean(list(sections), OpType.Add)


def slab(profile, lo, hi):
    return profile.extrude(hi - lo).translate((0, 0, lo))


def ecad_xy(x, y):
    return ((x - LED_ORIGIN_MIL[0]) * 0.0254, (y - LED_ORIGIN_MIL[1]) * 0.0254)


# The working 16 × 16 face template. Periods are transparent; 0 is opaque black.
# Rows 0, 1, 14, 15 of the texture are entirely transparent. The CAD origin is
# aligned to texture row 6.5, the centreline of the real LED matrix.
ART = (
    '.....111111.....',
    '...1155434311...',
    '..034000000330..',
    '.03000000000030.',
    '.00000000000000.',
    '.00000000000000.',
    '.05000000000040.',
    '.04770000004420.',
    '.04667756643220.',
    '..056664553320..',
    '...0056455300...',
    '.....000000.....',
)
ART_PITCH = 5  # 70 × 60 mm, matching the scale of the earlier face sample


def texture(level):
    return combine(
        rectangle((col - 7.5) * ART_PITCH, (4.5 - row) * ART_PITCH, ART_PITCH, ART_PITCH)
        for row, line in enumerate(ART) for col, char in enumerate(line)
        if char != '.' and int(char) >= level
    )


OUTER = texture(0)
INNER = OUTER.offset(-2, JoinType.Miter)
SIDE_X = 7 * ART_PITCH
BOLTS = combine(disk(x, y, 1.4) for x, y in SCREWS)
DOWELS = combine(disk(x, y, 1.0) for x, y in LOCATORS)


def wells(wall):
    return combine(rectangle(x, y, PITCH_X - wall, PITCH_Y - wall) for x, y in LEDS)


def rear(p):
    h = p.rear_height
    floor = OUTER - rectangle(*p.oled_center, *p.oled_window)
    for x, y in p.carrier_mounts:
        # Each oval accepts an M2.5 screw, with 4 mm adjustment along X.
        slot = rectangle(x, y, 4, 2.8) + disk(x - 2, y, 1.4) + disk(x + 2, y, 1.4)
        floor -= slot
    for dy in (-11.3, 11.3):
        floor -= rectangle(-SIDE_X + 13, p.usb_y + dy, 3.2, 1.6)
    bosses = combine(disk(x, y, 3.7) for x, y in SCREWS)
    pads = combine(rectangle(x, y, 5, 4) for x, y in LOCATORS)
    body = slab(floor, 0, 2) + slab(((OUTER - INNER) + bosses + pads) ^ OUTER, 2, h)
    body -= slab(combine(disk(x, y, 1.05) for x, y in SCREWS), h - 6.5, h + 1)
    body -= slab(DOWELS, h - 1.4, h + 1)
    # Board rests on two rails. Side fences and a rear stop locate the USB socket.
    for side in (-1, 1):
        body += slab(rectangle(-SIDE_X + 13.4, p.usb_y + side * 6, 21, 1.5), 2, 4)
        body += slab(rectangle(-SIDE_X + 14, p.usb_y + side * 9.8, 14, 1.2), 2, 5)
    body += slab(rectangle(-SIDE_X + 26.4, p.usb_y, 1.2, 12), 2, 5)
    width, height = p.usb_opening
    body -= slab(rectangle(-SIDE_X + 1, p.usb_y, 4, width),
                 p.usb_center_z - height / 2, p.usb_center_z + height / 2)
    button = CS.circle(p.button_diameter / 2, 48).extrude(4).rotate((0, 90, 0))
    return body - button.translate((SIDE_X - 3, p.button_y, p.button_center_z))


def retainer():
    # Flat crossbars touch only four short stretches of the PCB's long edges.
    profile = OUTER - OUTER.offset(-4, JoinType.Miter)
    profile += combine(disk(x, y, 3.7) for x, y in SCREWS)
    for side in (-1, 1):
        edge = BOARD_CENTER[1] + side * BOARD[1] / 2
        profile += rectangle(0, edge + side * 1.5, 2 * SIDE_X, 2.6)
        for x in (-7, 7):
            profile += rectangle(x, edge + side * 0.15, 4, 2.4)
    for x, y in LOCATORS:
        profile += rectangle(x, y, 5, 4)
    return slab((profile ^ OUTER) - BOLTS - DOWELS, 0, RETAINER)


def cartridge(p):
    depth = p.pcb_thickness + 0.2
    pocket = rectangle(*BOARD_CENTER, *(n + 2 * p.pocket_clearance for n in BOARD))
    outline = OUTER - BOLTS - DOWELS
    # Recesses are blind from the PCB side, leaving a black roof above each.
    reliefs = combine(rectangle(*ecad_xy(x, y), 1.9, 1.9) for x, y in CAPS_MIL)
    header = rectangle(*ecad_xy(1410, -850), 11, 3.3)
    lower = outline - wells(WALL_ROOT) - reliefs - header
    upper = outline - wells(WALL_TOP)
    return (slab(outline - pocket, 0, depth) + slab(lower, depth, depth + 1.2)
            + slab(upper - header, depth + 1.2, depth + 2.8)
            + slab(upper, depth + 2.8, depth + GRID))


def face():
    outline = OUTER - BOLTS - wells(WALL_TOP)
    body = slab(outline, 0, FACE_BASE) - slab(DOWELS, -0.1, 0.8)
    for level in range(1, 8):
        pixels = texture(level)
        body += slab(pixels ^ outline, FACE_BASE + 0.2 * (level - 1), FACE_BASE + 0.2 * level)
    return body


def swatch():
    # Eight steps including bare black; print alone to compare actual filaments.
    body = slab(rectangle(0, 0, 32, 6), 0, FACE_BASE)
    for level in range(1, 8):
        body += slab(rectangle((level - 3.5) * 4, 0, 4, 6),
                     FACE_BASE, FACE_BASE + level * 0.2)
    return body


def make_parts(p):
    return {'face': face(), 'grid': cartridge(p), 'retainer': retainer(), 'rear': rear(p)}


def check_parts(parts, p):
    for name, solid in parts.items():
        if solid.status() != Error.NoError or solid.volume() <= 0 or len(solid.decompose()) != 1:
            raise ValueError(f'{name}: expected one closed, connected solid')
        if (solid.project() - OUTER).area() > 1e-5:
            raise ValueError(f'{name}: extends outside the texture outline')
    # Changing a rear cutout must keep its opening in a flat wall, above the floor.
    for y, z, width, height in ((p.usb_y, p.usb_center_z, *p.usb_opening),
                                (p.button_y, p.button_center_z, p.button_diameter, p.button_diameter)):
        if y-width/2 < -20 or y+width/2 > 10 or z-height/2 < 2 or z+height/2 > p.rear_height:
            raise ValueError('Side opening leaves the flat side wall')
    if (rectangle(*p.oled_center, *p.oled_window) - INNER).area() > 1e-5:
        raise ValueError('OLED window crosses the case wall')
    for x, y in p.carrier_mounts:
        for offset in (-2, 2):
            bolt = slab(disk(x + offset, y, 1.35), -0.1, 2.1)
            if (bolt ^ parts['rear']).volume() > 1e-6:
                raise ValueError('Carrier mounting slot is obstructed')
    depth = p.pcb_thickness + 0.2
    for solid, height in ((parts['grid'], depth + 0.5), (parts['grid'], depth + 2.9),
                          (parts['face'], 1.0)):
        section = solid.slice(height)
        for x, y in LEDS:
            if (section ^ rectangle(x, y, 2.02, 2.02)).area() > 1e-5:
                raise ValueError(f'Blocked LED at {(x, y)}')
    root_section = parts['grid'].slice(depth + 0.1)
    for i, a in enumerate(LEDS):
        for b in LEDS[i + 1:]:
            dx, dy = abs(a[0] - b[0]), abs(a[1] - b[1])
            if (dx < 1e-6 and abs(dy - PITCH_Y) < 1e-6 or
                    dy < 1e-6 and abs(dx - PITCH_X) < 1e-6):
                wall = rectangle((a[0] + b[0])/2, (a[1] + b[1])/2, 0.3, 0.3)
                if (wall - root_section).area() > 1e-6:
                    raise ValueError('Gap between adjacent LEDs')


MODEL_NS = 'http://schemas.microsoft.com/3dmanufacturing/core/2015/02'


def export_3mf(path, objects):
    # All meshes use mm. Each physical part is one object, including the relief.
    root = ET.Element('model', unit='millimeter', xmlns=MODEL_NS)
    resources = ET.SubElement(root, 'resources')
    palette = ET.SubElement(resources, 'basematerials', id='1')
    for name, color in [('Black', '#222427FF'), ('Gray', '#8F9499FF'), ('White', '#F1F0EBFF')]:
        ET.SubElement(palette, 'base', name=name, displaycolor=color)
    build = ET.SubElement(root, 'build')
    for i, (name, solid, xy) in enumerate(objects, 2):
        mesh = solid.to_mesh()
        obj = ET.SubElement(resources, 'object', id=str(i), type='model', name=name, pid='1', pindex='0')
        shape = ET.SubElement(obj, 'mesh')
        verts = ET.SubElement(shape, 'vertices')
        coords = mesh.vert_properties[:, :3]
        for x, y, z in coords:
            ET.SubElement(verts, 'vertex', x=f'{x:.6f}', y=f'{y:.6f}', z=f'{z:.6f}')
        triangles = ET.SubElement(shape, 'triangles')
        for ids in mesh.tri_verts:
            props = dict(zip(('v1', 'v2', 'v3'), map(str, ids)))
            if name in ('face', 'swatch'):
                z = coords[ids, 2].mean()
                color = 2 if z > FACE_BASE + 0.801 else int(z > FACE_BASE + 0.001)
                props.update(pid='1', p1=str(color))
            ET.SubElement(triangles, 'triangle', props)
        ET.SubElement(build, 'item', objectid=str(i), transform=f'1 0 0 0 1 0 0 0 1 {xy[0]} {xy[1]} 0')
    files = {
        '[Content_Types].xml': (
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>'
            '</Types>'
        ),
        '_rels/.rels': (
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="r1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" '
            'Target="/3D/3dmodel.model"/></Relationships>'
        ),
        '3D/3dmodel.model': ET.tostring(root, encoding='utf-8', xml_declaration=True),
    }
    with ZipFile(path, 'w') as zf:
        for entry, contents in files.items():
            zf.writestr(ZipInfo(entry), contents, compress_type=ZIP_DEFLATED)


if __name__ == '__main__':
    config = Layout()
    parts = make_parts(config)
    check_parts(parts, config)
    dest = Path(__file__).resolve().parent
    export_3mf(dest / 'face.3mf', [('face', parts['face'], (40, 40)),
               ('swatch', swatch(), (40, 72))])
    inverted = parts['grid'].rotate((180, 0, 0))
    inverted = inverted.translate((0, 0, -inverted.bounding_box()[2]))
    export_3mf(dest / 'housing.3mf', [('rear', parts['rear'], (40, 40)),
               ('grid', inverted, (115, 33)), ('retainer', parts['retainer'], (40, 106))])
