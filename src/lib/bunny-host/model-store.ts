/** What the Models page knows without asking anybody: names, suggestions, and what a computer can run. */

export type Fit = "well" | "tight" | "big" | "disk";
export type ModelKind = "chat" | "coding" | "vision" | "search";
/** Bytes. `graphics` is the memory of a separate graphics card, null when the memory is shared (a Mac) or there is none. */
export interface Computer { memory: number; diskFree: number; graphics: number | null }

const GB = 1e9;
/** Kept free on the disk beside a download. */
const SPARE_DISK = 10 * GB;

export function fitOf(size: number, computer: Computer, installed = false): Fit {
  if (!installed && computer.diskFree < size + SPARE_DISK) return "disk";
  const need = size * 1.15 + GB; // the weights, the conversation and the engine
  if (computer.graphics === null ? need <= computer.memory * 0.5 : need <= computer.graphics) return "well";
  return need <= computer.memory * 0.75 ? "tight" : "big";
}

const PART = "[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?";
const TAG = "[A-Za-z0-9_][A-Za-z0-9._-]{0,79}";
const HUGGING = new RegExp(`^(?:https://)?(?:hf\\.co|huggingface\\.co)/(${PART})/(${PART})(?::(${TAG}))?/?$`, "i");
const OLLAMA = new RegExp(`^(?:https://ollama\\.com/)?(?:(library|${PART})/)?(${PART})(?::(${TAG}))?/?$`);

/** The one spelling Bunny uses for a model, or null when the text names none that can run on this computer. */
export function modelName(raw: string): string | null {
  const text = raw.trim();
  if (!text || text.length > 200 || text.includes("..")) return null;
  const hugging = HUGGING.exec(text);
  if (hugging) return `hf.co/${hugging[1]}/${hugging[2]}:${hugging[3] ?? "latest"}`;
  const found = OLLAMA.exec(text);
  if (!found) return null;
  const tag = found[3] ?? "latest";
  if (/(^|-)cloud$/i.test(tag)) return null; // runs at a hosted service
  return `${found[1] && found[1] !== "library" ? `${found[1]}/` : ""}${found[2]}:${tag}`.toLowerCase();
}

/** Where the size of a model stands. Both services answer in the same form. Takes a name from `modelName`. */
export function manifestUrl(name: string): string {
  const cut = name.lastIndexOf(":"), path = name.slice(0, cut), tag = name.slice(cut + 1);
  if (path.startsWith("hf.co/")) return `https://huggingface.co/v2/${path.slice(6)}/manifests/${tag}`;
  return `https://registry.ollama.ai/v2/${path.includes("/") ? path : `library/${path}`}/manifests/${tag}`;
}

const QUANT = /[-.]((?:UD-)?(?:I?Q\d(?:_[A-Z0-9]+)*|B?F16|F32))\.gguf$/i;
const LIKED = ["Q4_K_M", "Q4_K_S", "Q4_0", "Q5_K_M", "Q8_0"];
/** The version of a Hugging Face model to offer: a middle size, that keeps most of the quality. Files in several parts do not count. */
export function bestQuant(files: readonly string[]): string | null {
  const quants = files.filter((file) => !/-\d{5}-of-\d{5}|mmproj|imatrix/i.test(file)).flatMap((file) => QUANT.exec(file)?.[1] ?? []);
  return LIKED.find((liked) => quants.some((quant) => quant.toUpperCase() === liked)) ?? quants[0] ?? null;
}

/** Sizes are always asked, never written here. */
export const SUGGESTED: readonly { name: string; kind: ModelKind; about: string }[] = [
  { name: "qwen3.5:4b", kind: "chat", about: "Small and quick. Also understands pictures." },
  { name: "qwen3.5:9b", kind: "chat", about: "Good for daily questions. Also understands pictures." },
  { name: "gemma4:26b", kind: "chat", about: "Strong answers. Also understands pictures." },
  { name: "gpt-oss:20b", kind: "chat", about: "Thinks before it answers." },
  { name: "qwen3.8:27b", kind: "chat", about: "Strong answers, slower. Also understands pictures." },
  { name: "gpt-oss:120b", kind: "chat", about: "Very large. For computers with a lot of memory." },
  { name: "qwen3-coder:30b", kind: "coding", about: "Made for writing and repairing code." },
  { name: "devstral-small-2:24b", kind: "coding", about: "Made for agents that work on code." },
  { name: "ministral-3:8b", kind: "vision", about: "Small. Describes and reads pictures." },
  { name: "qwen3-vl:8b", kind: "vision", about: "Made for pictures, documents and screens." },
  { name: "gemma4:e4b", kind: "vision", about: "Light. Understands pictures." },
  { name: "nomic-embed-text:latest", kind: "search", about: "Bunny uses it to search the shared memory by meaning." },
];
