"""Verify that every app source belongs to the shipping target, even on CLT-only Macs."""
import json
import plistlib
from pathlib import Path
import subprocess
import sys


def validate(objects, sources, info):
    if info.get("NSAppTransportSecurity", {}).get("NSAllowsArbitraryLoads") is not False:
        raise ValueError("ATS must explicitly disable arbitrary loads")
    app, = [obj for obj in objects.values()
            if obj["isa"] == "PBXNativeTarget" and obj["name"] == "BunnyACompanion"]
    compiled = []
    for phase_id in app["buildPhases"]:
        phase = objects[phase_id]
        if phase["isa"] == "PBXSourcesBuildPhase":
            for entry in phase["files"]:
                path = objects[objects[entry]["fileRef"]]["path"]
                if path.endswith(".swift"):
                    compiled.append(Path(path).name)
    if not compiled or sorted(compiled) != sorted(sources):
        raise ValueError(f"Swift target membership mismatch: expected {sorted(sources)}, got {sorted(compiled)}")


if __name__ == "__main__":
    ios = Path(sys.argv[1])
    project = ios / "BunnyACompanion.xcodeproj/project.pbxproj"
    objects = json.loads(subprocess.check_output(["plutil", "-convert", "json", "-o", "-", project]))["objects"]
    info = plistlib.loads((ios / "Info.plist").read_bytes())
    sources = [p.name for p in (ios / "Sources").rglob("*.swift")]
    validate(objects, sources, info)
    print(f"PASS ATS and target membership for {len(sources)} Swift sources")
