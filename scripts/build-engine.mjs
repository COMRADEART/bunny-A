// Builds native/engine/bunny-engine from the llama.cpp source named in native/engine/llama-pin.json.
// `npm run build:engine`, with `-- --tests` for the C++ tests.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The parts of llama.cpp that are built, and the chat templates, for the tests. Its web page, tools and tests stay packed: the repository's own checks would read them. */
const PARTS = ["CMakeLists.txt", "LICENSE", "licenses", "cmake", "common", "ggml", "include", "src", "vendor", "models/templates"];
/** The shared Mac has little free memory. */
const JOBS = 4;

const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const curl = (url, file) => execFileSync("/usr/bin/curl", ["--fail", "--silent", "--show-error", "--location", "--proto", "=https", "--output", file, url], { stdio: ["ignore", 2, 2] });

export function buildEngine(root = resolve(dirname(fileURLToPath(import.meta.url)), ".."), { tests = false, download = curl, platform = process.platform, arch = process.arch } = {}) {
  if (platform !== "darwin" || arch !== "arm64") throw new Error("The Bunny engine builds only for Macs with Apple chips.");
  const engine = join(root, "native/engine");
  const pin = JSON.parse(readFileSync(join(engine, "llama-pin.json"), "utf8"));
  const vendor = join(engine, "vendor");
  const name = `llama.cpp-${pin.commit}`;
  const archive = join(vendor, `${name}.tar.gz`);
  const source = join(vendor, name);
  const check = (file) => {
    const found = sha256(file);
    if (found !== pin.source.sha256) throw new Error(`The llama.cpp source ${file} does not match the pin: SHA-256 ${found}, expected ${pin.source.sha256}.`);
  };

  mkdirSync(vendor, { recursive: true });
  const temporary = mkdtempSync(join(vendor, ".unpack-"));
  try {
    if (!existsSync(archive)) {
      const downloaded = join(temporary, "source.tar.gz");
      download(pin.source.url, downloaded);
      check(downloaded);
      renameSync(downloaded, archive);
    }
    check(archive);
    // Unpacked afresh each time, so that what is compiled is what was checked. tar keeps the file times, so nothing is rebuilt for it.
    const unpacked = join(temporary, name);
    mkdirSync(unpacked);
    execFileSync("/usr/bin/tar", ["-xzf", archive, "-C", unpacked, "--strip-components=1", ...PARTS.map((part) => `${name}/${part}`)], { stdio: "pipe" });
    rmSync(source, { recursive: true, force: true });
    renameSync(unpacked, source);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }

  const build = join(engine, "build");
  // The unpacked source has no Git history. Without the ceiling, llama.cpp and ggml would report the commit of Bunny's repository.
  const cmake = (...args) => execFileSync("cmake", args, { stdio: ["ignore", 2, 2], env: { ...process.env, GIT_CEILING_DIRECTORIES: realpathSync(vendor) } });
  cmake("-S", engine, "-B", build, "-DCMAKE_BUILD_TYPE=Release", `-DLLAMA_SOURCE_DIR=${source}`, `-DLLAMA_BUILD_COMMIT=${pin.commit}`, `-DBUNNY_ENGINE_TESTS=${tests ? "ON" : "OFF"}`);
  cmake("--build", build, "--parallel", String(JOBS));

  const binary = join(build, "bunny-engine");
  return { binary, llamaCommit: pin.commit, sourceSha256: pin.source.sha256, binarySha256: sha256(binary) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(JSON.stringify(buildEngine(undefined, { tests: process.argv.includes("--tests") })));
