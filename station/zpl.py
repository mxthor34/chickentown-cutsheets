"""ZPL rendering: placeholder substitution and safe field-data escaping.

Templates use {{NAME}} placeholders. All dynamic text is escaped with the ZPL
^FH convention so a stray '^' or '~' in a product name cannot inject a printer
command. Put ^FH immediately before each ^FD that contains a placeholder.
{{LOGO}} is special: it is replaced with a trusted, pre-rendered ^GF snippet.
"""
import re

PLACEHOLDER = re.compile(r"\{\{([A-Z0-9_]+)\}\}")
_SPECIAL = set("^~_\\")


def zpl_field(value):
    """Escape one value for use inside a ^FH^FD...^FS field."""
    out = []
    for char in str(value):
        code = ord(char)
        if char in _SPECIAL or code < 32 or code == 127:
            out.append("_" + format(code, "02X"))
        else:
            out.append(char)
    return "".join(out)


def render_zpl(template, fields, strict=True):
    """Fill a ZPL template. Raises KeyError for missing placeholders."""
    text = str(template)

    def substitute(match):
        name = match.group(1)
        if name not in fields:
            if strict:
                raise KeyError("Missing label field: " + name)
            return ""
        if name == "LOGO":
            return str(fields[name])  # trusted ^GF snippet from the database
        return zpl_field(fields[name])

    rendered = PLACEHOLDER.sub(substitute, text)
    if strict and "{{" in rendered:
        raise ValueError("Unresolved placeholder in rendered label")
    return rendered


def png_to_zpl_graphic(path, width_dots=None):
    """Convert a PNG to a ZPL ^GF graphic, for the label-assets editor.

    Requires Pillow (optional at runtime; only needed when changing a logo).
    The returned snippet can be stored in label_assets.zpl_snippet.
    """
    try:
        from PIL import Image
    except ImportError as exc:
        raise RuntimeError("Pillow is required to convert logos: pip install Pillow") from exc

    image = Image.open(path).convert("1")
    if width_dots:
        ratio = width_dots / image.width
        image = image.resize((width_dots, max(1, round(image.height * ratio))))
    width, height = image.size
    bytes_per_row = (width + 7) // 8
    data = []
    for y in range(height):
        bits = "".join("1" if image.getpixel((x, y)) else "0" for x in range(width))
        bits += "0" * (bytes_per_row * 8 - len(bits))
        for offset in range(0, len(bits), 8):
            data.append(format(int(bits[offset:offset + 8], 2), "02X"))
    blob = "".join(data)
    return "^GFA,%d,%d,%d,%s^FS" % (len(blob) // 2, bytes_per_row, height, blob)
