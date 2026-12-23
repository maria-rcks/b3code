// Prints pkg/speech/testdata/text.json: what the TypeScript text rules make of fixed and random input.
// Run in a T3 Code checkout's apps/server: node <this file>
const at = (file) => import(`${process.cwd()}/src/${file}`);
const { applySpeechAliases, makeSpeechTextCorrector, normalizeSpeechCustomWords } = await at("speech/customWords.ts");
const { removeSpeechFillerWords } = await at("speech/fillerWords.ts");
const { buildTranscriptionPostProcessingPrompt } = await at("textGeneration/TranscriptionPostProcessing.ts");

let state = 20261223;
const next = (n) => {
  state = (Math.imul(state, 1103515245) + 12345) >>> 0;
  return (state >>> 8) % n;
};
const pick = (list) => list[next(list.length)];
const times = (n, make) => Array.from({ length: n }, make);

const terms = ["AI", "Bob", "O'Reilly", "GitHub", "McDonald’s", "King’s Cross", "C#", "C++", "React", "Kubernetes", "T3 Code", "VSCode", "iOS", "R&D", "Ünïcode", "Straße", "東京", "naïve", "Q", "x-ray", "Мир", "e\u0301clair", "Node.js", "Tailscale", "İstanbul"];
const aliases = ["ay eye", "Robert", '"the publisher"', "瑞安特", "tee three", "cube", "are and dee", "ＡＢ", "sea sharp", "ſaint"];
const spoken = ["git", "hub", "git hub", "github", "Git Hub's", "kubernetis", "coobernetes", "CUBE", "cubes", "tee three code", "T 3 code", "VS CODE's", "vs code", "I os", "ay eye", "a i", "robert", "Roberts", "mac donald's", "king's cross", "vitamin c", "c", "C#", "r and d", "R&D's", "東京", "瑞安特", "用", "unicode", "ünïcode", "strasse", "STRASSE", "naive", "naïve", "x ray", "x-rays", "мир", "МИР", "éclair", "e\u0301clairs", "node js", "node.js", "tail scale", "tailscales", "um", "uh", "Uhm", "HMM", "ahm", "eh", "äh", "Ähm", "euh", "хм", "ммм", "umbrella", "hum", "sorry", "I mean", "i  mean", "scratch\tthat", "a_uh", "uh_b", "istanbul", "İstanbul", "ſaint", "saint", "K8s", "42", "٣", "Ⅷ"];
const between = [" ", " ", " ", " ", "  ", ", ", ". ", "\n", " \r\n ", "\t", "-", "", "\u00a0", "\u3000", "。", "'", "’", "_", "\u2028", "\ufeff", " — "];
const text = () => times(1 + next(14), () => pick(spoken) + pick(between)).join("");
const dictionary = () => {
  const seen = new Set();
  const fresh = (word) => {
    const key = word.trim().normalize("NFC").toLocaleLowerCase();
    return seen.has(key) ? false : (seen.add(key), true);
  };
  return times(next(6), () => pick(terms))
    .filter(fresh)
    .map((term) => ({ term, aliases: times(next(3), () => pick(aliases)).filter(fresh) }));
};

const corrections = times(350, () => {
  const words = dictionary();
  const input = text();
  return { words, text: input, fuzzy: makeSpeechTextCorrector(words.map(({ term }) => term), words)(input), exact: applySpeechAliases(input, words) };
});
const fillers = times(250, () => {
  const input = text();
  const language = pick([null, "en", "en-US", "de_AT", "fr", "ja", "auto"]);
  const cue = pick([null, null, "", " ", "sorry", "uh", " I  mean ", "scratch that", "a.b(", "hmm"]);
  return { text: input, language, cue, out: removeSpeechFillerWords(input, language ?? undefined, cue ?? undefined) };
});
const messy = ["  a   b ", "A B", "", " ", "x".repeat(51), "x".repeat(50), "é", "É", "tab\there", "\u00a0nb\u00a0sp\u00a0", "ß", "İ", "i\u0307"];
const normalized = times(60, () => {
  const words = times(next(8), () => ({ term: pick(messy), aliases: times(next(12), () => pick(messy)) }));
  return { words, out: normalizeSpeechCustomWords(words) };
});
const prompts = times(20, () => {
  const draft = pick(["", "hello world", "a 😀 b", "one\ntwo", "ünï"]);
  const selection = { start: pick([-1, 0, 1, 3, 99, 2.5]), end: pick([-1, 0, 2, 4, 99]) };
  const transcript = text();
  const cue = pick(["", " ", "sorry", ' say "no" ']);
  return { transcript, draft, selection, cue, out: buildTranscriptionPostProcessingPrompt("INSTRUCTIONS", transcript, { text: draft, selection }, cue) };
});
const lines = (list) => `[\n${list.map((x) => JSON.stringify(x)).join(",\n")}\n]`;
process.stdout.write(`{"corrections":${lines(corrections)},\n"fillers":${lines(fillers)},\n"normalized":${lines(normalized)},\n"prompts":${lines(prompts)}}\n`);
