import unittest

from ios_project import validate


class CompanionProjectTests(unittest.TestCase):
    def setUp(self):
        self.objects = {
            "app": {"isa": "PBXNativeTarget", "name": "BunnyACompanion", "buildPhases": ["sources"]},
            "sources": {"isa": "PBXSourcesBuildPhase", "files": ["build"]},
            "build": {"isa": "PBXBuildFile", "fileRef": "file"},
            "file": {"isa": "PBXFileReference", "path": "App.swift"},
        }
        self.info = {"NSAppTransportSecurity": {"NSAllowsArbitraryLoads": False}}

    def test_complete(self):
        validate(self.objects, ["App.swift"], self.info)

    def test_missing_or_allowed_loads(self):
        for info in [{}, {"NSAppTransportSecurity": {"NSAllowsArbitraryLoads": True}}]:
            with self.subTest(info=info), self.assertRaisesRegex(ValueError, "ATS"):
                validate(self.objects, ["App.swift"], info)

    def test_uncompiled_source(self):
        with self.assertRaisesRegex(ValueError, "membership"):
            validate(self.objects, ["App.swift", "Pairing.swift"], self.info)

    def test_duplicate_source(self):
        self.objects["sources"]["files"].append("build")
        with self.assertRaisesRegex(ValueError, "membership"):
            validate(self.objects, ["App.swift"], self.info)

    def test_wrong_target(self):
        self.objects["app"]["name"] = "Tests"
        with self.assertRaises(ValueError):
            validate(self.objects, ["App.swift"], self.info)
