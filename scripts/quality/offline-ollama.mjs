// Preloaded only by the offline test commands. Model Lab reads OLLAMA_HOST, including
// in spawned fixtures. A test with a fake server can still set its own ephemeral port.
process.env.OLLAMA_HOST = "http://127.0.0.1:0";

// Some discovery paths intentionally use Ollama's fixed loopback port instead.
// Fail like an offline service before sending a request, even if a test clears the env.
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, ...rest) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.port === "11434" || url.origin === "http://127.0.0.1:0")
    throw new TypeError("Ollama is offline for this test. Use a fixture server.");
  return realFetch(input, ...rest);
};
