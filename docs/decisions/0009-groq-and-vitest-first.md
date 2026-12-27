# 9. Groq is the first LLM provider, Vitest the first test runner

Status: accepted, 2026-12-27

## Context

The PRD wants the provider behind one interface (10.1) and leaves the choice open. It also does not name the
first ecosystem for tasks.

## Decision

- The agent talks to Groq through its chat completions API with tool calling. The default model is
  `openai/gpt-oss-120b`, at US$0.33 per million input tokens and US$0.71 per million output tokens. Source:
  https://console.groq.com/docs/models, read on 2026-12-27.
- Tasks are TypeScript or JavaScript projects tested with Vitest.
- A scripted provider replays fixed answers. It exists for tests and the local chain only, and every run made
  with it is labelled as scripted.

## Consequences

- AGN-1 is not met until a run with a real key solves a sample task.
- Another provider needs one adapter and a price entry.
