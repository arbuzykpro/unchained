# Unchained

A private desktop assistant for Windows that builds things with a local model through Ollama, plus an iPhone companion that reaches the PC over Tailscale and can fall back to free cloud models.

- `npm install`, then `npm start` to run it, `npm run dist` to package it.
- `node test/ui.mjs` and `node test/phone.mjs` run the tests.
- The iPhone app is compiled by the "Build iPhone app" workflow and must be signed when sideloaded.

Not affiliated with Anthropic, Ollama, Tailscale or OpenRouter.
