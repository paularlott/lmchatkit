// Tests for the chat's answers to a tool's questions (MCP elicitation) in
// web/src/chat.js: building the form from a requestedSchema, checking the
// values, keeping open forms out of saved conversations, and the
// executeToolCall loop that answers input_required and calls the tool again.
//
//   npm test   (node --test web/test/*.test.mjs)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

// Load chat.js the way a page does, with just enough of a browser around it.
function loadChat(fetchImpl) {
  const listeners = {};
  const context = {
    console,
    setTimeout,
    clearTimeout,
    sessionStorage: { getItem: () => null, setItem: () => {} },
    localStorage: { getItem: () => null, setItem: () => {} },
    document: {
      addEventListener: (name, fn) => { listeners[name] = fn; },
      createElement: () => ({ set textContent(v) { this.innerHTML = String(v); }, innerHTML: "" }),
      body: { style: {} },
    },
    fetch: fetchImpl,
  };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(readFileSync(new URL("../src/chat.js", import.meta.url), "utf8"), context, { filename: "chat.js" });
  return context;
}

const schema = {
  type: "object",
  properties: {
    env: { type: "string", title: "Environment", enum: ["staging", "prod"], enumNames: ["Staging", "Production"] },
    count: { type: "integer", title: "Count", minimum: 1, maximum: 5 },
    rate: { type: "number", title: "Rate" },
    notify: { type: "boolean", title: "Notify", default: true },
    email: { type: "string", format: "email", title: "Email", maxLength: 20 },
    tags: { type: "array", title: "Tags", items: { anyOf: [{ const: "a", title: "A" }, { const: "b", title: "B" }] }, minItems: 1 },
    owner: { type: "string", oneOf: [{ const: "u1", title: "Alice" }] },
  },
  required: ["env", "count"],
};

test("toolInputFields builds a field per property", () => {
  const { toolInputFields } = loadChat();
  const fields = Object.fromEntries(toolInputFields(schema).map((f) => [f.name, f]));
  assert.equal(fields.env.kind, "select");
  assert.deepEqual(JSON.parse(JSON.stringify(fields.env.options)), [{ value: "staging", label: "Staging" }, { value: "prod", label: "Production" }]);
  assert.equal(fields.env.required, true);
  assert.equal(fields.count.kind, "integer");
  assert.equal(fields.rate.kind, "number");
  assert.equal(fields.notify.kind, "boolean");
  assert.equal(fields.notify.initial, true);
  assert.equal(fields.email.inputType, "email");
  assert.equal(fields.tags.kind, "multi");
  assert.equal(fields.tags.options.length, 2);
  assert.equal(fields.owner.kind, "select");
  assert.equal(fields.owner.options[0].label, "Alice");
  assert.equal(toolInputFields(undefined).length, 0);
});

test("toolInputValue checks and converts values", () => {
  const { toolInputFields, toolInputValue } = loadChat();
  const f = Object.fromEntries(toolInputFields(schema).map((x) => [x.name, x]));
  assert.match(toolInputValue(f.env, "").error, /required/);
  assert.equal(toolInputValue(f.env, "prod").value, "prod");
  assert.equal(toolInputValue(f.count, "3").value, 3);
  assert.match(toolInputValue(f.count, "2.5").error, /whole number/);
  assert.match(toolInputValue(f.count, "9").error, /at most 5/);
  assert.match(toolInputValue(f.count, "0").error, /at least 1/);
  assert.match(toolInputValue(f.rate, "abc").error, /a number/);
  assert.equal(toolInputValue(f.rate, "").value, undefined); // optional and empty: left out
  assert.equal(toolInputValue(f.notify, false).value, false);
  assert.match(toolInputValue(f.email, "x".repeat(21)).error, /at most 20/);
  assert.equal(toolInputValue(f.tags, []).value, undefined); // optional and empty: left out
  assert.match(toolInputValue({ ...f.tags, required: true }, []).error, /required/);
  assert.match(toolInputValue({ ...f.tags, minItems: 2 }, ["a"]).error, /at least 2/);
  assert.deepEqual([...toolInputValue(f.tags, ["a"]).value], ["a"]);
});

test("withoutToolInput keeps open forms out of saved messages", () => {
  const { withoutToolInput } = loadChat();
  const m = { role: "assistant", showThinking: true, tool_calls: [{ id: "1", input: { token: "t" } }, { id: "2" }] };
  const saved = withoutToolInput(m);
  assert.equal(saved.showThinking, undefined);
  assert.equal(saved.tool_calls[0].input, undefined);
  assert.equal(m.tool_calls[0].input.token, "t", "the live message keeps its form");
});

// A fake /api/tools/call: asks once, then answers from what it got back.
function fakeServer(log) {
  return async (url, init) => {
    const body = JSON.parse(init.body);
    log.push(body);
    const reply = !body.request_state
      ? { input_required: { state: "S1", requests: { pick: { message: "Which?", requested_schema: schema } } } }
      : { content: "done " + JSON.stringify(body.input_responses) };
    return { ok: true, json: async () => reply };
  };
}

function newChat(fetchImpl) {
  const ctx = loadChat(fetchImpl);
  const chat = ctx.lmchatkit({ prefix: "/chat" });
  chat.messages = [];
  chat.jumpToBottom = () => {};
  chat.persist = () => {};
  chat.hydrateAppResource = async () => {};
  chat.focusComposer = () => {};
  return chat;
}

async function waitForForm(call) {
  for (let i = 0; i < 100 && !call.input; i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(call.input, "the form never opened");
}

test("executeToolCall answers the question and calls the tool again", async () => {
  const log = [];
  const chat = newChat(fakeServer(log));
  const call = { id: "c1", name: "deploy", arguments: { x: 1 }, approval: "approved" };
  chat.messages.push({ role: "assistant", tool_calls: [call] });
  const running = chat.executeToolCall(call);
  await waitForForm(call);
  assert.equal(call.running, false, "not shown as running while waiting for the person");
  assert.equal(call.input.questions[0].message, "Which?");

  // Submitting with a required field empty shows an error and keeps the form.
  chat.submitToolInput(call);
  assert.match(call.input.error, /required/);

  call.input.values.pick.env = "prod";
  call.input.values.pick.count = "2";
  call.input.values.pick.tags = ["b"];
  chat.submitToolInput(call);
  await running;

  assert.equal(log.length, 2);
  assert.equal(log[0].accepts_input, true, "the chat says it can answer");
  assert.equal(log[1].request_state, "S1");
  assert.deepEqual(log[1].arguments, { x: 1 });
  const answer = log[1].input_responses.pick;
  assert.equal(answer.action, "accept");
  assert.deepEqual(answer.content, { env: "prod", count: 2, notify: true, tags: ["b"] });
  assert.match(call.result, /^done /);
  assert.equal(call.approval, "approved");
  assert.equal(call.input, undefined);
  assert.equal(chat.messages.at(-1).role, "tool");
});

test("decline and cancel reach the tool", async () => {
  for (const [how, action] of [["decline", "decline"], ["cancel", "cancel"]]) {
    const log = [];
    const chat = newChat(fakeServer(log));
    const call = { id: "c1", name: "deploy", arguments: {}, approval: "approved" };
    chat.messages.push({ role: "assistant", tool_calls: [call] });
    const running = chat.executeToolCall(call);
    await waitForForm(call);
    if (how === "decline") chat.declineToolInput(call);
    else chat.cancelStream();
    await running;
    assert.equal(log[1].input_responses.pick.action, action, how);
    assert.equal(log[1].input_responses.pick.content, undefined, how);
  }
});

test("a tool that keeps asking is stopped", async () => {
  const log = [];
  const chat = newChat(async (url, init) => {
    log.push(1);
    return { ok: true, json: async () => ({ input_required: { state: "S", requests: { q: { message: "?", requested_schema: { type: "object", properties: {} } } } } }) };
  });
  const call = { id: "c1", name: "loop", arguments: {}, approval: "approved" };
  chat.messages.push({ role: "assistant", tool_calls: [call] });
  const running = chat.executeToolCall(call);
  for (let i = 0; i < 20; i++) {
    await waitForForm(call);
    chat.submitToolInput(call);
    await new Promise((r) => setTimeout(r, 5));
    if (call.result != null) break;
  }
  await running;
  assert.equal(call.isError, true);
  assert.match(call.result, /kept asking/);
  assert.equal(log.length, 11);
});

test("a reloaded conversation drops a form nobody is waiting on", () => {
  const { lmchatkit } = loadChat();
  const chat = lmchatkit({ prefix: "/chat" });
  const out = chat.normalizeMessages([{ role: "assistant", tool_calls: [{ id: "c1", input: { token: "stale" } }] }]);
  assert.equal(out[0].tool_calls[0].input, undefined);
});

test("date-time answers are sent as RFC 3339", () => {
  const { toolInputFields, toolInputValue } = loadChat();
  const [f] = toolInputFields({ type: "object", properties: { at: { type: "string", format: "date-time" } } });
  assert.equal(f.inputType, "datetime-local");
  assert.match(toolInputValue(f, "2026-11-28T10:30").value, /^2026-11-2\dT\d\d:30:00\.000Z$/);
  assert.match(toolInputValue(f, "nonsense").error, /date and time/);
});

// The server refuses an answer the form let through: the question is shown
// again, with what was typed and why, instead of ending the call.
test("a refused answer is asked again", async () => {
  const log = [];
  let refused = false;
  const chat = newChat(async (url, init) => {
    const body = JSON.parse(init.body);
    log.push(body);
    if (!body.request_state) {
      return { ok: true, json: async () => ({ input_required: { state: "S1", requests: { pick: { message: "Which?", requested_schema: { type: "object", properties: { code: { type: "string" } } } } } } }) };
    }
    if (!refused) {
      refused = true;
      return { ok: false, status: 400, json: async () => ({ error: "invalid elicitation result: code must match pattern" }) };
    }
    return { ok: true, json: async () => ({ content: "done " + body.input_responses.pick.content.code }) };
  });
  const call = { id: "c1", name: "t", arguments: {}, approval: "approved" };
  chat.messages.push({ role: "assistant", tool_calls: [call] });
  const running = chat.executeToolCall(call);
  await waitForForm(call);
  call.input.values.pick.code = "bad";
  chat.submitToolInput(call);
  await waitForForm(call);
  assert.match(call.input.error, /must match pattern/);
  assert.equal(call.input.values.pick.code, "bad", "what was typed is kept");
  call.input.values.pick.code = "AB-12";
  chat.submitToolInput(call);
  await running;
  assert.equal(call.result, "done AB-12");
  assert.equal(call.isError, false);
});

test("an expired question is asked afresh", async () => {
  const log = [];
  let expired = false;
  const chat = newChat(async (url, init) => {
    const body = JSON.parse(init.body);
    log.push(body);
    if (!body.request_state) {
      return { ok: true, json: async () => ({ input_required: { state: "S" + log.length, requests: { q: { message: "Go?", requested_schema: { type: "object", properties: {} } } } } }) };
    }
    if (!expired) {
      expired = true;
      return { ok: false, status: 400, json: async () => ({ error: "invalid elicitation result: Invalid requestState: requestState has expired" }) };
    }
    return { ok: true, json: async () => ({ content: "done" }) };
  });
  const call = { id: "c1", name: "t", arguments: {}, approval: "approved" };
  chat.messages.push({ role: "assistant", tool_calls: [call] });
  const running = chat.executeToolCall(call);
  await waitForForm(call);
  chat.submitToolInput(call);
  await waitForForm(call);
  chat.submitToolInput(call);
  await running;
  assert.equal(call.result, "done");
  assert.equal(log[2].request_state, undefined, "started again without the expired state");
});

test("switching conversation cancels an open question, and sending waits for it", async () => {
  const log = [];
  const chat = newChat(fakeServer(log));
  chat.cancelToolInputs = chat.cancelToolInputs.bind(chat);
  const call = { id: "c1", name: "deploy", arguments: {}, approval: "approved" };
  chat.messages.push({ role: "assistant", tool_calls: [call] });
  const running = chat.executeToolCall(call);
  await waitForForm(call);
  assert.equal(chat.hasOpenToolInput(), true);
  chat.draft = "hello";
  chat.streaming = false;
  await chat.send();
  assert.equal(chat.draft, "hello", "a message was sent while a tool waited for an answer");
  chat.messages = []; // what loading another conversation does, after cancelling
  chat.cancelToolInputs();
  await running;
  assert.equal(log[1].input_responses.pick.action, "cancel");
  assert.equal(chat.hasOpenToolInput(), false);
});
