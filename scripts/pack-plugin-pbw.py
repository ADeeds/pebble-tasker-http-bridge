#!/usr/bin/env python3
# Copyright 2026 ADeeds
# SPDX-License-Identifier: Apache-2.0
"""Package and validate a plugin-only Pebble project into a manifestVersion 2 .pbw."""

import json
import os
import re
import sys
import uuid
import zipfile

MANIFEST_VERSION = 2
PERMISSION_KINDS = {"read", "write", "exfiltrating", "dangerous"}
PERMISSION_NAME = re.compile(r"[A-Za-z][A-Za-z0-9]*")
RESERVED_PERMISSION_NAMES = {"InvokeAction"}


def permission_errors(plugin):
    """Validate definesPermissions against host resolvePermissions rules."""
    errors = []
    for d in plugin.get("definesPermissions", []):
        name = d.get("name", "")
        if not PERMISSION_NAME.fullmatch(name):
            errors.append(f"permission name '{name}' must be alphanumeric")
        if name in RESERVED_PERMISSION_NAMES:
            errors.append(f"permission name '{name}' is reserved")
        if not str(d.get("label", "")).strip():
            errors.append(f"permission '{name}' has no label")
        if d.get("kind") not in PERMISSION_KINDS:
            errors.append(f"permission '{name}' needs a kind: one of {', '.join(sorted(PERMISSION_KINDS))}")
    return errors


def check_plugin(appinfo):
    """Verify required plugin manifest fields before packaging."""
    try:
        uuid.UUID(str(appinfo.get("uuid", "")))
    except ValueError:
        sys.exit("bad plugin manifest: pebble.uuid must be a valid UUID")

    plugin = appinfo.get("plugin")
    if not isinstance(plugin, dict):
        sys.exit("bad plugin manifest: pebble.plugin must be an object")
    if not str(plugin.get("script", "")).strip():
        sys.exit("bad plugin manifest: pebble.plugin.script is required")
    errors = permission_errors(plugin)
    if errors:
        sys.exit("bad plugin manifest:\n  " + "\n  ".join(errors))


def files_named_by(appinfo):
    """Return loose files referenced by appinfo that must be bundled in the .pbw."""
    names = []
    plugin = appinfo.get("plugin")
    if isinstance(plugin, dict) and plugin.get("script"):
        names.append(plugin["script"])
    config = appinfo.get("configPage")
    if isinstance(config, str) and not config.startswith(("http://", "https://")):
        names.append(config)
    return names


def appinfo_from_package(pkg):
    """Build appinfo.json matching Pebble SDK manifestVersion 2 conventions."""
    pebble = pkg.get("pebble", {})
    display = pebble.get("displayName") or pkg.get("name", "")
    appinfo = dict(pebble)
    appinfo["manifestVersion"] = MANIFEST_VERSION
    appinfo.setdefault("shortName", display)
    appinfo.setdefault("longName", display)
    appinfo.setdefault("companyName", pkg.get("author", ""))
    appinfo.setdefault("versionLabel", pkg.get("version", "1.0.0"))
    appinfo.setdefault("sdkVersion", "3")
    appinfo.setdefault("resources", {"media": []})
    appinfo.setdefault("watchapp", {"watchface": False})
    return appinfo


def pack_plugin(project_dir):
    """Validate package.json and write build/<name>.pbw."""
    pkg_path = os.path.join(project_dir, "package.json")
    with open(pkg_path, encoding="utf-8") as f:
        pkg = json.load(f)

    name = pkg.get("name")
    if not name:
        sys.exit("package.json needs a 'name'")

    appinfo = appinfo_from_package(pkg)
    check_plugin(appinfo)

    pbw = os.path.join(project_dir, "build", f"{name}.pbw")
    os.makedirs(os.path.dirname(pbw), exist_ok=True)
    with zipfile.ZipFile(pbw, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("appinfo.json", json.dumps(appinfo, indent=2) + "\n")
        for rel_path in files_named_by(appinfo):
            full_path = os.path.join(project_dir, rel_path)
            if not os.path.isfile(full_path):
                sys.exit(f"appinfo names '{rel_path}' but {full_path} does not exist")
            z.write(full_path, rel_path)
            print(f"added {rel_path}")
    print(f"packaged {pbw}")
    return pbw


def main(argv):
    if len(argv) != 2:
        sys.exit("usage: pack-plugin-pbw.py <project-dir>")
    pack_plugin(argv[1])


if __name__ == "__main__":
    main(sys.argv)
