// The AI companies and models of 설정 > AI (#114.5). The first model of each list is the fast,
// cheap one the dropdown tags "빠르고 싸요" and the default. Model IDs as the companies' docs listed
// them in December 2026: OpenAI developers.openai.com/api/docs/models, Anthropic's models
// overview, Google aistudio.google.com/docs/models and /docs/pricing. A model typed in by hand
// ("직접 입력…") is any name of this shape.
const PROVIDERS = Object.freeze(["openai", "anthropic", "google"]);
const CATALOG = Object.freeze({
  openai: Object.freeze(["gpt-6-luna", "gpt-6.2-sol", "gpt-6.2-astra"]),
  anthropic: Object.freeze(["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"]),
  google: Object.freeze(["gemini-3.5-flash-lite", "gemini-4-hydrogen", "gemini-4-carbon"]),
});
const NAMES = Object.freeze({
  openai: Object.freeze({ name: "GPT", corp: "OpenAI" }),
  anthropic: Object.freeze({ name: "Claude", corp: "Anthropic" }),
  google: Object.freeze({ name: "Gemini", corp: "Google" }),
});
const DEFAULT_MODELS = Object.freeze(Object.fromEntries(PROVIDERS.map((p) => [p, CATALOG[p][0]])));
const isProvider = (value) => PROVIDERS.includes(value);
// Letters, digits and . _ - : @ /, starting with a letter or digit, at most 100 characters. The
// name only goes into the JSON body (never into a URL or a header).
const validModel = (value) => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,99}$/.test(value);
const curated = (provider, model) => isProvider(provider) && CATALOG[provider].includes(model);
module.exports = { PROVIDERS, CATALOG, NAMES, DEFAULT_MODELS, isProvider, validModel, curated };
