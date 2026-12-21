#!/usr/bin/env node
/**
 * Single source of truth version synchronizer & drift checker for Bunny A.
 * Reads `versions.json` and updates (or validates with `--check`):
 *   - package.json
 *   - native/macos/build.sh
 *   - native/macos/package-dmg.sh
 *   - native/windows/BunnyA/BunnyA.csproj
 *   - native/windows/BunnyA/AppxManifest.xml
 *   - install/release-pin.candidate.json
 *   - ios/Info.plist
 *   - ios/BunnyACompanion.xcodeproj/project.pbxproj
 *   - android/app/src/main/AndroidManifest.xml
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const checkOnly = process.argv.includes("--check");

const meta = JSON.parse(readFileSync(join(root, "versions.json"), "utf8"));
const { version, build, msixVersion, release } = meta;

if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error(`Invalid semver version in versions.json: ${version}`);
  process.exit(1);
}
if (!Number.isInteger(build) || build < 1) {
  console.error(`Invalid positive integer build in versions.json: ${build}`);
  process.exit(1);
}
if (!/^\d+\.\d+\.\d+\.\d+$/.test(msixVersion)) {
  console.error(`Invalid MSIX quad version in versions.json: ${msixVersion}`);
  process.exit(1);
}

const updates = [
  {
    file: "package.json",
    transform(src) {
      const obj = JSON.parse(src);
      const out = {};
      let inserted = false;
      for (const [k, v] of Object.entries(obj)) {
        out[k] = k === "version" ? version : v;
        if (k === "version") inserted = true;
        if (k === "name" && !Object.hasOwn(obj, "version")) {
          out.version = version;
          inserted = true;
        }
      }
      if (!inserted) out.version = version;
      return JSON.stringify(out, null, 2) + "\n";
    },
  },
  {
    file: "native/macos/build.sh",
    transform(src) {
      return src
        .replace(
          /(<key>CFBundleShortVersionString<\/key>\s*<string>)[^<]+(<\/string>)/,
          `$1${version}$2`,
        )
        .replace(
          /(<key>CFBundleVersion<\/key>\s*<string>)[^<]+(<\/string>)/,
          `$1${build}$2`,
        );
    },
  },
  {
    file: "native/macos/package-dmg.sh",
    transform(src) {
      return src.replace(/^VERSION="[^"]*"/m, `VERSION="${version}"`);
    },
  },
  {
    file: "native/windows/BunnyA/BunnyA.csproj",
    transform(src) {
      return src.replace(/<Version>[^<]+<\/Version>/, `<Version>${version}</Version>`);
    },
  },
  {
    file: "native/windows/BunnyA/AppxManifest.xml",
    transform(src) {
      return src.replace(
        /(<Identity[\s\S]*?\sVersion=")[^"]+(")/,
        `$1${msixVersion}$2`,
      );
    },
  },
  {
    file: "install/release-pin.candidate.json",
    transform(src) {
      const obj = JSON.parse(src);
      obj.release = release;
      obj.version = version;
      return JSON.stringify(obj, null, 2) + "\n";
    },
  },
  {
    file: "ios/Info.plist",
    transform(src) {
      return src
        .replace(
          /(<key>CFBundleShortVersionString<\/key>\s*<string>)[^<]+(<\/string>)/,
          `$1${version}$2`,
        )
        .replace(
          /(<key>CFBundleVersion<\/key>\s*<string>)[^<]+(<\/string>)/,
          `$1${build}$2`,
        );
    },
  },
  {
    file: "ios/BunnyACompanion.xcodeproj/project.pbxproj",
    transform(src) {
      return src
        .replace(/MARKETING_VERSION = [^;]+;/g, `MARKETING_VERSION = ${version};`)
        .replace(/CURRENT_PROJECT_VERSION = [^;]+;/g, `CURRENT_PROJECT_VERSION = ${build};`);
    },
  },
  {
    file: "android/app/src/main/AndroidManifest.xml",
    transform(src) {
      return src
        .replace(/android:versionCode="[^"]+"/, `android:versionCode="${build}"`)
        .replace(/android:versionName="[^"]+"/, `android:versionName="${version}"`);
    },
  },
];

let drifted = 0;
for (const entry of updates) {
  const full = join(root, entry.file);
  const current = readFileSync(full, "utf8");
  const next = entry.transform(current);
  if (next !== current) {
    drifted++;
    if (checkOnly) {
      console.error(`DRIFT: ${entry.file} does not match versions.json (${version} / build ${build} / msix ${msixVersion})`);
    } else {
      writeFileSync(full, next, "utf8");
      console.log(`Updated ${entry.file} -> ${version} (build ${build})`);
    }
  } else if (!checkOnly) {
    console.log(`OK      ${entry.file} already at ${version} (build ${build})`);
  }
}

if (checkOnly && drifted > 0) {
  console.error(`\n${drifted} file(s) out of sync. Run: npm run versions:sync`);
  process.exit(1);
}

console.log(
  checkOnly
    ? `PASS: All ${updates.length} version manifests match ${version} (build ${build}, msix ${msixVersion}).`
    : `\nSynced all ${updates.length} version manifests to ${version} (build ${build}, msix ${msixVersion}).`,
);
