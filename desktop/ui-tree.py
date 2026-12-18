#!/usr/bin/env python3
"""Prints the AT-SPI accessibility tree of the desktop as indented text.

Each line: role "name" [states] @x,y wxh   (screen coordinates, usable by desktop_click)
Usage: ui-tree.py [max_depth]
"""
import sys

import pyatspi

MAX_DEPTH = int(sys.argv[1]) if len(sys.argv) > 1 else 12
MAX_LINES = 1500
INTERESTING = {
    pyatspi.STATE_FOCUSED: "focused",
    pyatspi.STATE_CHECKED: "checked",
    pyatspi.STATE_SELECTED: "selected",
    pyatspi.STATE_EXPANDED: "expanded",
}
lines = []


def describe(node):
    try:
        role = node.getRoleName()
        name = (node.name or "").replace("\n", " ")[:80]
        states = node.getState()
        flags = [label for st, label in INTERESTING.items() if states.contains(st)]
        if not states.contains(pyatspi.STATE_SENSITIVE):
            flags.append("disabled")
        box = ""
        try:
            ext = node.queryComponent().getExtents(pyatspi.DESKTOP_COORDS)
            if ext.width > 0 and ext.height > 0:
                box = f" @{ext.x},{ext.y} {ext.width}x{ext.height}"
        except Exception:
            pass
        label = f'{role} "{name}"' if name else role
        return label + (f" [{', '.join(flags)}]" if flags else "") + box
    except Exception as e:  # nodes vanish while we walk
        return f"(gone: {e.__class__.__name__})"


def walk(node, depth):
    if len(lines) >= MAX_LINES or depth >= MAX_DEPTH:
        return
    lines.append("  " * depth + describe(node))
    try:
        if not node.getState().contains(pyatspi.STATE_SHOWING) and depth > 1:
            return
        for i in range(min(node.childCount, 200)):
            child = node.getChildAtIndex(i)
            if child is not None:
                walk(child, depth + 1)
    except Exception:
        pass


desktop = pyatspi.Registry.getDesktop(0)
for i in range(desktop.childCount):
    app = desktop.getChildAtIndex(i)
    if app is not None:
        walk(app, 0)
if len(lines) >= MAX_LINES:
    lines.append(f"... cut at {MAX_LINES} lines; pass a smaller depth")
print("\n".join(lines) if lines else "(no accessible windows)")
