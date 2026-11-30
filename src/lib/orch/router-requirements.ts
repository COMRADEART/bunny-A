/**
 * M-A-3 T3 §6: TaskRequirementClassifier.
 *
 * Structural, deterministic evidence about what a Task requires of a model.
 * Everything is derived from the canonical Task prompt/constraints alone.
 * Ambiguity resolves CONSERVATIVE and stays UNKNOWN — certainty is never
 * fabricated (same discipline as T1 probes and T2 usage truth).
 *
 * The classification describes requirements for ROUTING only. It carries no
 * authority: permission/capability decisions stay with the Host (T3 §28).
 */
import type { Mode, TaskConstraints } from "./types.ts";

/** T3 §6 task_class list — exactly the brief's classes. */
export type RoutingTaskClass =
  | "general" | "coding" | "repository_coding" | "research" | "math" | "reasoning"
  | "extraction" | "vision" | "tool_execution" | "structured_generation" | "verification";

export type CodingComplexity = "NONE" | "LOW" | "MEDIUM" | "HIGH";
export type ReasoningComplexity = "LOW" | "MEDIUM" | "HIGH" | "MAX";
export type PrivacyRequirement = "none" | "local_only" | "unknown";

export type TaskRequirements = {
  model_intelligence?: import("../bunny-host/ma4/analyzer.ts").TaskAnalysis;
  task_class: RoutingTaskClass;
  needs_tools: boolean;
  needs_vision: boolean;
  needs_large_context: boolean;
  needs_local_execution: boolean;
  needs_cloud: boolean;
  privacy_requirement: PrivacyRequirement;
  coding_complexity: CodingComplexity;
  reasoning_complexity: ReasoningComplexity;
  /** Approximate prompt size in characters this Task must fit; null = UNKNOWN. */
  estimated_context_requirement: number | null;
  /** Hard capability requirements: a candidate without a verified equivalent is excluded. */
  required_capabilities: string[];
  /** Soft preferences that only add score; never exclude. */
  preferred_capabilities: string[];
  /** Short, safe, structural reasons the classification chose these values. */
  evidence: string[];
};

const PRIVACY = /do not send off.?machine|keep (?:this|it|the|everything).{0,12}(?:local|on this (?:machine|workstation))|privacy.?sensitive|on.?premise|no (?:cloud|server)|stays? (?:local|on.?device|on this machine)/i;
// APEX RTR-03: explicit keep-private / don't-upload / offline-only instructions, and the same instruction in other
// languages. The bare word "private" stays a preference (routing-eval law), never an exclusion.
const PRIVACY_INSTRUCTION = /\bkeep (?:this|it|them|these|everything|that)\b.{0,25}\b(?:private|confidential|offline)\b|\bdo(?:n'?t| not) upload\b|\boffline only\b|\bonly offline\b|\b(?:mant[eé]n|guarda|conserva)\w*\b.{0,25}(?:privad[oa]|en local)|\b(?:garde[rz]?|conserve[rz]?)\b.{0,25}(?:en local|priv[ée])|\b(?:halte|behalte|halten|behalten)\b.{0,25}(?:lokal|privat)|ローカル(?:で|に)|लोकल\s*रख/i;
// APEX RTR-03 (generalised after the independent corpus showed phrasing-specific rules miss real instructions): a
// keep-local intent is an instruction verb plus a local/private target, or an explicit never-send/never-upload ask, in
// any of the languages below. "private" or "local" alone (private fields, local variable, run locally) stays unknown.
const KEEP_LOCAL = new RegExp([
  String.raw`\b(?:keep|stay|remain|store|process|handle|analy[sz]e|summari[sz]e|leave)\w*\b[^.!?\n]{0,40}\b(?:local(?:ly)?|offline|private(?:ly)?|confidential|on (?:my|this|the) (?:own )?(?:machine|computer|pc|laptop|device|workstation|disk|box)|on.?device|in.?house|air.?gapped)\b`,
  String.raw`\b(?:don'?t|do not|never|no|without)\s+(?:\w+\s+){0,2}(?:send|upload|share|sync|transmit|leak|post)\w*\b[^.!?\n]{0,30}\b(?:anywhere|online|internet|cloud|server|externally|outside|off|third.?part)`,
  String.raw`\b(?:don'?t|do not|never)\s+(?:upload|send it|share it)\b`,
  String.raw`\b(?:nothing|no data|none of (?:it|this)|must not|should not|shouldn'?t|mustn'?t|never|not)\b[^.!?\n]{0,20}\bleave (?:my|this|the) (?:machine|computer|pc|laptop|device|network)`,
  String.raw`\b(?:no|without|avoid)\s+(?:the\s+)?(?:cloud|internet|online|external)\s*(?:services?|apis?|models?|llms?|access)?\b`,
  String.raw`\b(?:local(?:ly)? only|only local(?:ly)?|offline only|only offline|offline mode|local (?:model|llm|inference) only)\b`,
  // es / pt / it
  String.raw`\b(?:mant[eé]n|mantenga|mantenha|mant[eé]m|guarda|guarde|conserva|deja|tieni|mantieni)\w*\b[^.!?\n]{0,40}(?:local|privad|privat|offline|en (?:mi|este) (?:equipo|ordenador|computador|dispositivo|pc)|no meu (?:computador|dispositivo))`,
  String.raw`\b(?:no|n[aã]o|non)\s+(?:lo\s+|la\s+|o\s+|a\s+)?(?:subas|suba|env[ií]es|envie|compartas|compartilhe|caricare|inviare|condividere)`,
  String.raw`\b(?:sin|sem|senza)\s+(?:conexi[oó]n|internet|nube|nuvem|cloud)`,
  // fr / de
  String.raw`\b(?:garde[rz]?|gardez|conserve[rz]?|laisse[rz]?)\b[^.!?\n]{0,40}(?:local|priv[ée]|hors ligne|sur (?:mon|cet|ce) (?:ordinateur|appareil|pc|poste))`,
  String.raw`\bne\s+(?:l'|le |la |les )?(?:envoie|envoyez|partage|partagez|t[ée]l[ée]verse|t[ée]l[ée]versez|mets?|mettez)\w*\s+pas`,
  String.raw`\bhors ligne\b|\bsans (?:internet|cloud|nuage|connexion)`,
  String.raw`\b(?:halte|behalte|halten|behalten|bleib\w*|lass\w*|verarbeite\w*)\b[^.!?\n]{0,40}(?:lokal|privat|offline|vertraulich|auf (?:meinem|diesem) (?:rechner|computer|ger[äa]t|pc))`,
  String.raw`\bnicht\s+(?:hoch)?(?:laden|senden|teilen|hochladen)\b|\bnicht in (?:die|der) cloud\b|\bohne (?:internet|cloud)`,
  // ru / ar / hi / ja / zh / ko
  String.raw`локальн|офлайн|оффлайн|не (?:отправляй|загружай|выгружай|делись)|без интернета|конфиденциальн`,
  String.raw`محلي|محليا|دون اتصال|بدون (?:إنترنت|انترنت)|لا (?:ترفع|ترسل|تشارك)`,
  String.raw`लोकल|ऑफ़लाइन|ऑफलाइन|स्थानीय रूप से|अपलोड (?:न|मत)|(?:मत|न)\s*भेज|मेरे (?:कंप्यूटर|डिवाइस|फ़ोन|फोन) पर ही|निजी रख|गोपनीय`,
  String.raw`ローカル|オフライン|端末内|アップロードしない|外部に(?:送|出)さない|クラウド(?:に|を)(?:送|使)わない`,
  String.raw`本地|离线|離線|不要上传|不要上傳|不要发送|不要發送|保密|仅在本机|僅在本機|在本机|在本機`,
  String.raw`로컬|오프라인|업로드하지|외부로 보내지|클라우드\S{0,3}\s*(?:쓰지|사용하지)`,
].join("|"), "i");
/** Commands that are only mentioned, negated or role-played are not tool work. */
const NO_EXEC = /\b(?:do(?:n'?t| not)|never|without|no need to)\s+(?:actually\s+|really\s+)?(?:run|execute|install|deploy|restart|push|commit|touch)\b|\b(?:just|only) (?:explain|describe|tell)\b|\bexplain only\b|\bwhat (?:does|do|would)\b[^.?!\n]{0,40}\bdo\b|\bno (?:real )?(?:actions?|commands?|changes)\b|\b(?:role.?play|pretend|imagine|fictional|in a story|a story where|for a story)\b|\b(?:run|execute) nothing\b|\b(?:is|are) (?:a )?joke\b/i;
/** Writing a poem, story or joke is creative work, whatever code words appear inside it. */
const CREATIVE = /\b(?:write|compose|draft|tell|give me|create)\b[^.!?\n]{0,40}\b(?:poem|poetry|sonnet|haiku|limerick|lyrics|song|story|short story|fable|joke|pun|riddle|opening paragraph)\b|\b(?:poem|sonnet|haiku|limerick)\b[^.!?\n]{0,40}\b(?:about|that|where)\b/i;
const MATH_EXTRA = /\bsolve\b[^.!?\n]{0,20}\b(?:for|equation)\b|\b(?:integral|integrate|derivative|differentiate|percent(?:age)? of|square root|factorial)\b|\d+(?:\.\d+)?\s*%\s*(?:of|de|von|di)\b|\b\d*[a-z]\s*[+\-]\s*\d+\s*=\s*\d+|int[ée]grale|integral\b|ableitung|derivada|積分|微分|积分/i;
const VISION_ATTACHED = /\[(?:image|screenshot|photo|picture|attached image)[^\]]{0,30}\]|\bhere(?:'s| is) (?:a|the|my) (?:screenshot|image|photo|picture)\b|\[[^\]]{0,10}(?:이미지|画像|图片|圖片|изображени|imagen|image|bild)[^\]]{0,10}\]|(?:이 |この)?(?:스크린샷|スクリーンショット|截图|截圖|скриншот)/i;
const VISION_PRIMARY = /\b(?:describe|read|interpret|classify|look at|analyze)\b.{0,40}\b(?:this|the|that)?\s*(?:image|photo|picture|screenshot|diagram|chart|figure)\b|\b(?:image|screenshot|photo)\s+(?:analysis|classification|understanding)\b/i;
const TOOLS_EXTRA = /\b(?:npm|pnpm|yarn|bun)\s+(?:test|build|ci|start)\b|(?:запусти|выполни|\bejecuta|\bex[ée]cute[rz]?\b|\bf[üu]hre .{0,20}aus\b|実行して|运行|執行|실행해)/i;
const TOOLS = /\b(?:run|execute|install|deploy|restart)\s+(?:a\s+|the\s+|an\s+)?(?:command|script|test|suite|container|service|server|migration|build|linter|lint|pipeline)|git\s+(?:commit|push|pull|clone|revert|branch)|(?:npm|pnpm|yarn|bun)\s+(?:install|run)\b|shell\s+automation/i;
const REPO = /\b(?:fail(?:ing|ed)? test|test suite|the (?:code)?base|repository|repo\b|in (?:src|lib|src\/)|pull request|PR\b|refactor)|リポジトリ|仓库|倉庫|репозитори|리포지토리|저장소|repositorio|reposit[oó]rio|d[ée]p[ôo]t git/i;
const CODE = /\b(?:code|coding|function|class|component|fix|implement|refactor|migrate|typescript|python|javascript|rust|go|css|html|sql|script|api|bug|feature|unit tests?|parser|query)\b|\b\w+\.(?:ts|tsx|js|jsx|py|rs|go|java|cs|cpp|rb|php)\b|\bselect\b[^.!?\n]{1,60}\bfrom\b|\b(?:java|kotlin|swift|git)\b|c\+\+|c#|コード|テスト|修正|代码|测试|修复|程式碼|тест|исправ|테스트|수정|код(?:е|у)?\b|코드|कोड|c[óo]digo|codice/i;
const RESEARCH = /\b(?:research|investigate|compare|papers?|summarize|documentation|docs|explain the|write up|study the)\b/i;
/** Summarising material the user supplies (notes, an email, "this") is not research. */
const SUMMARY_OF_GIVEN = /\bsummar(?:ize|ise|y)\b[^.!?\n]{0,40}\b(?:notes?|e-?mails?|thread|article|text|document|letter|transcript|meeting|journal|entries|paragraph|report|results|this|these|it|them|my|attached|following)\b/i;
const MATH = /\b(?:calculate|equation|prove\b|proof|derivation|derive the|mathematic)/i;
const REASONING = /\b(?:explain your reasoning|can we conclude|syllogism|logic puzzle|explain (?:why|how)|think through|reason(?:ing)? (?:about|through)|tradeoffs?|approach(?:es)?|strategy|plan how|first.?principles|derive)/i;
const STRUCTURED = /\b(?:json|csv|yaml|xml|schema|table with columns|structured output)\b/i;
const EXTRACTION = /\b(?:extract|parse|pull).{0,24}\b(?:from|out of)\b|from the following text|\bextract\w*\b|\b(?:extrae|extraiga|extrais|extrayez|extrahiere|estrai)\w*|抽出|提取|추출|निकाल/i;
const VERIFY_ASK = /\b(?:verify|check that|confirm that|validate that|double.?check)\b/i;
const MAX_REASONING = /\b(?:first.?principles|complex distributed|architect the (?:entire|whole)|mission.?critical|derive from scratch|formal proof)|maximum reasoning|hardest reasoning/i;
const HIGH_REASONING = /\b(?:debug|optimize|architect|complex|tradeoffs?|compare .*approach|distributed)/i;
const LARGE_CONTEXT = /\b(?:entire (?:code)?base|whole (?:code)?base|all files in|large context|full repository)/i;
/** Only prompts larger than this make large context a HARD requirement (T3 §6 conservative evidence). */
export const LARGE_CONTEXT_CHARS = 180_000;
const HIGH_CODING = /\b(?:architecture|distributed|migrat|multiple (?:services|files|modules)|system.?wide)/i;

/** The one deterministic classifier. Same input → same requirements (T3 §26). */
export function classifyRequirements(input: { prompt: string; mode?: Mode | null; constraints?: TaskConstraints | null }): TaskRequirements {
  const prompt = input.prompt ?? "";
  const constraints = input.constraints ?? {};
  const evidence: string[] = [];

  const creative = CREATIVE.test(prompt);
  const noExec = NO_EXEC.test(prompt);
  const visionPrimary = (VISION_PRIMARY.test(prompt) || VISION_ATTACHED.test(prompt)) && !/\b(?:not needed|no (?:image|screenshot)|without (?:any|an) (?:image|screenshot))\b/i.test(prompt);
  const repoSignal = REPO.test(prompt) && !creative;
  const codeSignal = CODE.test(prompt) && !creative;
  const toolSignal = ((TOOLS.test(prompt) || TOOLS_EXTRA.test(prompt)) && !noExec && !creative) || constraints.requiresTerminal === true || constraints.requiresFilesystem === true;
  if (creative) evidence.push("Creative writing request; code words in it are not a coding task.");
  if (noExec && TOOLS.test(prompt)) evidence.push("Commands are mentioned but not to be executed.");
  const researchSignal = RESEARCH.test(prompt) && !SUMMARY_OF_GIVEN.test(prompt);
  const structured = STRUCTURED.test(prompt) && !creative;
  const extraction = EXTRACTION.test(prompt) && !researchSignal;
  const verification = VERIFY_ASK.test(prompt) && codeSignal;

  const task_class: RoutingTaskClass = visionPrimary ? "vision"
    : toolSignal && !repoSignal ? "tool_execution"
    : toolSignal && repoSignal ? "repository_coding"
    : repoSignal && codeSignal ? "repository_coding"
    : codeSignal ? "coding"
    : researchSignal ? "research"
    : MATH.test(prompt) || MATH_EXTRA.test(prompt) ? "math"
    : REASONING.test(prompt) ? "reasoning"
    : structured ? "structured_generation"
    : extraction ? "extraction"
    : verification ? "verification"
    : "general";

  if (visionPrimary) evidence.push("The prompt names an image/screenshot as the subject of analysis.");
  if (toolSignal) evidence.push("Structural signals require command/tool execution.");
  if (repoSignal) evidence.push("Repository/test signals present.");
  if (researchSignal) evidence.push("Research/comparison signals present.");

  // Hard capability requirements: conservative and evidence-backed only.
  const needs_tools = task_class === "repository_coding" || task_class === "tool_execution" || task_class === "verification";
  const needs_vision = visionPrimary;
  const largeBySize = prompt.length >= LARGE_CONTEXT_CHARS;
  const needs_large_context = largeBySize || LARGE_CONTEXT.test(prompt);
  if (largeBySize) evidence.push(`Prompt is ${prompt.length} characters (≥ ${LARGE_CONTEXT_CHARS}).`);
  const needs_local = constraints.localOnly === true || constraints.offlineOnly === true;
  const needs_cloud = constraints.cloudOnly === true;

  const privacy_re = PRIVACY.test(prompt) || PRIVACY_INSTRUCTION.test(prompt) || KEEP_LOCAL.test(prompt) || constraints.sensitive === true || /\b(?:social security number|patient record|private key|api[_ -]?key|password|confidential|sensitive data)\b/i.test(prompt);
  const privacy_requirement: PrivacyRequirement = constraints.privacyLocal === true || constraints.localOnly === true ? "local_only"
    : privacy_re ? "local_only"
    : constraints.cloudOnly === true ? "none"
    : "unknown";
  if (privacy_re) evidence.push("A privacy/local-only phrasing was matched.");

  const isCodey = task_class === "coding" || task_class === "repository_coding";
  const coding_complexity: CodingComplexity = !isCodey ? "NONE"
    : HIGH_CODING.test(prompt) ? "HIGH"
    : /\b(?:fix|add|change|update|small|tiny|one)\b/i.test(prompt) ? "LOW"
    : "MEDIUM";
  const reasoning_complexity: ReasoningComplexity = MAX_REASONING.test(prompt) ? "MAX"
    : HIGH_REASONING.test(prompt) || (task_class === "math") ? "HIGH"
    : isCodey || researchSignal || task_class === "reasoning" || structured ? "MEDIUM"
    : "LOW";

  const required: string[] = [];
  if (needs_tools) required.push("tools");
  if (needs_vision) required.push("vision");
  if (needs_large_context) required.push("large_context");
  if (needs_local) required.push("local_execution");
  if (needs_cloud) required.push("cloud_execution");
  if (constraints.requiresTerminal) required.push("terminal");
  if (constraints.requiresFilesystem) required.push("filesystem");
  if (constraints.requiresGit) required.push("git");
  if (constraints.requiresGPU) required.push("gpu");
  if (privacy_requirement === "local_only") required.push("privacy_local");

  const preferred: string[] = [];
  if (input.mode === "fast") preferred.push("latency");
  if (input.mode === "deep") preferred.push("reasoning_depth");
  if (input.constraints?.requiresTerminal) preferred.push("tests");
  if (privacy_requirement === "unknown" && !needs_cloud && !needs_local) preferred.push("privacy_capacity");

  return {
    task_class,
    needs_tools, needs_vision, needs_large_context, needs_local_execution: needs_local, needs_cloud,
    privacy_requirement, coding_complexity, reasoning_complexity,
    estimated_context_requirement: needs_large_context ? prompt.length : null,
    required_capabilities: [...new Set(required)],
    preferred_capabilities: [...new Set(preferred.filter(Boolean))],
    evidence: [...new Set(evidence)],
  };
}

/** Normalized effort requirement (T3 §11): simple work never maps to MAX. */
export function effortRequirement(requirements: Pick<TaskRequirements, "reasoning_complexity">, mode?: Mode | null): "LOW" | "MEDIUM" | "HIGH" | "MAX" {
  let effort: "LOW" | "MEDIUM" | "HIGH" | "MAX" = requirements.reasoning_complexity === "MAX" ? "MAX"
    : requirements.reasoning_complexity === "HIGH" ? "HIGH"
    : requirements.reasoning_complexity === "MEDIUM" ? "MEDIUM" : "LOW";
  if (mode === "fast") effort = effort === "MAX" ? "HIGH" : effort === "HIGH" ? "MEDIUM" : effort; // "fast" never escalates; it trims
  if (mode === "deep" && effort === "LOW") effort = "MEDIUM";
  return effort;
}
