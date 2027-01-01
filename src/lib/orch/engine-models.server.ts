import { closeSync, existsSync, lstatSync, openSync, readFileSync, readSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Which models Bunny's own engine answers for, and where their files are: those that Ollama downloaded, only ever read. */

export type EngineFile = {
  path: string; digest: string; size: number;
  /** The settings that Ollama keeps with the model and adds to each request, such as its temperature. */
  options: Record<string, unknown>;
};

const LAYER = "application/vnd.ollama.image.";
/** What only Ollama can use or would add to a request. Without it, the same name would answer as another model. */
const ONLY_OLLAMA = ["projector", "adapter", "system", "messages"];
type Manifest = { layers?: { mediaType?: string; digest?: string }[] };

/** "qwen3:30b" stands in registry.ollama.ai/library/qwen3/30b. Null for a name that could lead anywhere else. */
function manifestPath(model: string): string | null {
  const [, name, tag = "latest"] = /^([^:]+)(?::([^:]+))?$/.exec(model) ?? [];
  const parts = name?.split("/") ?? [];
  if (parts.length < 1 || parts.length > 3) return null;
  const whole = [...["registry.ollama.ai", "library"].slice(0, 3 - parts.length), ...parts, tag];
  return whole.every((part) => /^\w[\w.-]*$/.test(part) && !part.includes("..")) ? join(...whole) : null;
}

function blob(root: string, digest: string | undefined): string {
  if (!/^sha256:[0-9a-f]{64}$/.test(digest ?? "")) throw new Error("Not a digest.");
  const path = join(root, "blobs", digest!.replace(":", "-"));
  if (!lstatSync(path).isFile()) throw new Error("Not a file.");
  return path;
}

function beginning(path: string): string {
  const file = openSync(path, "r"), bytes = Buffer.alloc(4);
  try { readSync(file, bytes, 0, 4, 0); } finally { closeSync(file); }
  return bytes.toString("latin1");
}

/** The file of a model. Null when it is not one GGUF file, or when it needs something only Ollama can do. */
export function engineFile(model: string, root = process.env.OLLAMA_MODELS || join(homedir(), ".ollama", "models")): EngineFile | null {
  const manifest = manifestPath(model);
  if (!manifest) return null;
  try {
    const layers = (JSON.parse(readFileSync(join(root, "manifests", manifest), "utf8")) as Manifest).layers ?? [];
    const of = (kind: string) => layers.filter((layer) => layer.mediaType === LAYER + kind);
    const [weights, ...more] = of("model");
    if (!weights || more.length || ONLY_OLLAMA.some((kind) => of(kind).length)) return null;
    const path = blob(root, weights.digest);
    if (beginning(path) !== "GGUF") return null;
    const options: Record<string, unknown> = {};
    for (const layer of of("params")) {
      const stored: unknown = JSON.parse(readFileSync(blob(root, layer.digest), "utf8"));
      if (!stored || typeof stored !== "object" || Array.isArray(stored)) return null;
      Object.assign(options, stored);
    }
    return { path, digest: weights.digest!, size: lstatSync(path).size, options };
  } catch { return null; }
}

/** The program that `npm run build:engine` makes. */
export const engineBinary = (): string => process.env.BUNNY_ENGINE_BINARY || fileURLToPath(new URL("../../../native/engine/build/bunny-engine", import.meta.url));

type WithImages = { images?: unknown[] | null };
const tagged = (model: string) => (model.includes(":") ? model : `${model}:latest`);

/** Whether the engine answers this request. Off unless the owner named the model in BUNNY_ENGINE_MODELS, separated by commas. */
export function engineTakes(model: string, body: object): boolean {
  const named = (process.env.BUNNY_ENGINE_MODELS ?? "").split(",").map((name) => name.trim()).filter(Boolean);
  if (!named.some((name) => tagged(name) === tagged(model))) return false;
  if (process.platform !== "darwin" || process.arch !== "arm64" || !existsSync(engineBinary())) return false;
  const { messages } = body as { messages?: WithImages[] };
  return ![body as WithImages, ...(messages ?? [])].some((one) => one.images?.length) && engineFile(model) !== null;
}
