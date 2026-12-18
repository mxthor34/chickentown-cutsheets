"""Send ZPL to a Zebra printer over raw TCP (port 9100)."""
import socket


def print_zpl(host, port, zpl, timeout=5):
    if not host:
        raise RuntimeError("Printer host is not configured")
    payload = zpl.encode("utf-8")
    with socket.create_connection((host, int(port)), timeout=timeout) as sock:
        sock.sendall(payload)
    return len(payload)
