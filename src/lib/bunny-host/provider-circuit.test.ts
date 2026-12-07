import test from "node:test";
import assert from "node:assert/strict";
import { CIRCUIT_POLICY, ProviderCircuit } from "./provider-circuit.ts";

const t0 = 1_700_000_000_000;

test("RTR-05: three health failures inside the window open the circuit; cool-down leads to half-open", () => {
  const c = new ProviderCircuit();
  c.failure("codex", "TRANSIENT_TRANSPORT", t0);
  c.failure("codex", "PROVIDER_UNAVAILABLE", t0 + 1000);
  assert.equal(c.view("codex", t0 + 1500).state, "closed");
  assert.equal(c.view("codex", t0 + 1500).failures, 2);
  c.failure("codex", "TRANSIENT_TRANSPORT", t0 + 2000);
  const open = c.view("codex", t0 + 2500);
  assert.equal(open.state, "open");
  assert.equal(open.retryAt, t0 + 2000 + CIRCUIT_POLICY.cooldownMs);
  assert.equal(c.view("codex", t0 + 2000 + CIRCUIT_POLICY.cooldownMs).state, "half_open");
  assert.equal(c.view("claude", t0).state, "closed", "circuits are per provider");
});

test("RTR-05: non-health outcomes never trip the breaker", () => {
  const c = new ProviderCircuit();
  for (const taxonomy of ["QUOTA_CONSTRAINED", "MODEL_UNAVAILABLE", "VERIFICATION_FAILED", "POLICY_DENIED", "EXECUTION_FAILED", "CONTEXT_OVERFLOW"] as const)
    for (let i = 0; i < 5; i++) c.failure("codex", taxonomy, t0 + i);
  assert.equal(c.view("codex", t0 + 10).state, "closed");
  assert.equal(c.view("codex", t0 + 10).failures, 0);
});

test("RTR-05: failures older than the window do not accumulate", () => {
  const c = new ProviderCircuit();
  c.failure("ollama", "TRANSIENT_TRANSPORT", t0);
  c.failure("ollama", "TRANSIENT_TRANSPORT", t0 + 1);
  c.failure("ollama", "TRANSIENT_TRANSPORT", t0 + CIRCUIT_POLICY.windowMs + 10);
  assert.equal(c.view("ollama", t0 + CIRCUIT_POLICY.windowMs + 20).state, "closed");
});

test("RTR-05: failed half-open probe reopens with doubled cool-down; success closes", () => {
  const c = new ProviderCircuit();
  for (let i = 0; i < 3; i++) c.failure("claude", "PROVIDER_UNAVAILABLE", t0 + i);
  const half = t0 + 2 + CIRCUIT_POLICY.cooldownMs;
  assert.equal(c.view("claude", half).state, "half_open");
  c.failure("claude", "TRANSIENT_TRANSPORT", half);
  const reopened = c.view("claude", half + 1);
  assert.equal(reopened.state, "open");
  assert.equal(reopened.retryAt, half + CIRCUIT_POLICY.cooldownMs * 2);
  c.success("claude");
  assert.equal(c.view("claude", half + 2).state, "closed");
});
