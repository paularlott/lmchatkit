// lmchatkit — markdown processor.
//
// Ported from knot's web/src/js/components/chat.js (same author, same
// licence). Zero-dependency, handles: fenced + inline code with language
// tagging, GitHub-style tables (with separator-row header detection),
// nested ordered/unordered lists (different bullet/numbering styles per
// depth), nested blockquotes, h1-h6, **bold**, __bold__, *italic*, _italic_,
// ~~strikethrough~~, [text](url) links, and horizontal rules.
//
// The text comes from the model, which repeats what tools, files and web
// pages told it, so none of it may become live HTML. It is escaped before any
// tag is added, and what holds text in an attribute (a link) or must not be
// formatted (code) is set aside behind a \0N\0 token until the end, so no
// later step can match inside it. Links open only http, https and mailto
// addresses; any other stays as it was written.
//
// Globals are exposed on window so chat.js (loaded as a non-module script)
// can call them without ES imports. This keeps lmchatkit's bundle friendly
// to hosts that don't ship a JS module system.

(function () {
  function processMarkdown(text) {
    if (!text) return '';

    const kept = [];
    const keep = (html) => `\0${kept.push(html) - 1}\0`;
    const restore = (html) => html.replace(/\0(\d+)\0/g, (_, i) => restore(kept[i]));

    // Set code aside first so nothing inside it gets re-processed. Only
    // keep() may make tokens, so the text loses any NUL of its own.
    text = text
      .replace(/\0/g, '')
      .replace(/```(\w*)([\s\S]*?)```/g, (_, lang, code) =>
        keep(`<pre class="md-pre"><code class="language-${lang || 'text'}">${escapeHtml(code.trim())}</code></pre>`))
      .replace(/`([^`\n]+)`/g, (_, code) => keep(`<code class="md-code">${escapeHtml(code)}</code>`));

    // Everything else is text: entities stay as they are, and <br> is the one
    // tag kept, as models use it to break lines in table cells.
    text = text
      .replace(/&(?!(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);)/gi, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/&lt;br\s*\/?&gt;/gi, '<br>');

    // Links, with an optional title, which isn't shown.
    text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (match, label, target) => {
      const url = target.trim().replace(/\s+(?:&quot;[\s\S]*&quot;|'[\s\S]*')$/, '');
      if (!/^(?:https?:\/\/|mailto:)[^\s\0<>]+$/i.test(url)) return match;
      return `${keep(`<a href="${url}" class="md-a" target="_blank" rel="noopener noreferrer">`)}${label}</a>`;
    });

    // Tables (multi-line, pipe-delimited, optional header separator row).
    text = text.replace(/^((?:\|.*\|(?:\s*\n|$))+)/gm, (match) => {
      return processTable(match) + '\n';
    });

    // Now process everything else.
    text = text
      .trim()
      // Block quotes (> text) — supports multi-line, recursively formats
      // inner bold/italic/code/links.
      .replace(/^((?:&gt;\s*.+(?:\n|$))+)/gm, (match) => {
        const lines = match.split('\n').filter((line) => line.trim());
        const content = lines.map((line) => line.replace(/^&gt;\s?/, '')).join('\n');
        return `<blockquote class="md-blockquote">${processNestedMarkdown(content)}</blockquote>\n`;
      })
      // Lists (ordered and unordered, with nesting).
      .replace(/^((?:[ \t]*(?:\d+\.|\*|\+|\-)\s+.+(?:\n|$))+)/gm, (match) => {
        return processLists(match) + '\n';
      })
      // Horizontal rules.
      .replace(/^---\s*$/gm, '<hr class="md-hr">')
      .replace(/^\*\*\*$/gm, '<hr class="md-hr">')
      // Headings — emit semantic classes; host CSS defines the look (size,
      // weight, colour, dark-mode variant). Keeps the processor independent
      // of the host's Tailwind build (those classes never get scanned, so
      // utility classes here would silently no-op — see the h3 dark-mode
      // bug).
      .replace(/^######\s+(.+)$/gm, '<h6 class="md-h6">$1</h6>')
      .replace(/^#####\s+(.+)$/gm, '<h5 class="md-h5">$1</h5>')
      .replace(/^####\s+(.+)$/gm, '<h4 class="md-h4">$1</h4>')
      .replace(/^###\s+(.+)$/gm, '<h3 class="md-h3">$1</h3>')
      .replace(/^##\s+(.+)$/gm, '<h2 class="md-h2">$1</h2>')
      .replace(/^#\s+(.+)$/gm, '<h1 class="md-h1">$1</h1>')
      // Strikethrough.
      .replace(/~~(.*?)~~/g, '<del>$1</del>')
      // Bold.
      .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
      .replace(/__(.*?)__/g, '<strong>$1</strong>')
      // Italic.
      .replace(/\*([^*\s][^*]*[^*\s]|[^*\s])\*/g, '<em>$1</em>')
      .replace(/\b_([^_\s][^_]*[^_\s]|[^_\s])_\b/g, '<em>$1</em>')
      // Line breaks.
      .replace(/\n/g, '<br>');

    return restore(text);
  }

  // processNestedMarkdown is the inner formatter for blockquote + list-item
  // + table-cell content: bold, italic, inline code, line breaks. Its text is
  // escaped already, with the links and code in it set aside.
  function processNestedMarkdown(text) {
    return text
      .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
      .replace(/__(.*?)__/g, '<strong>$1</strong>')
      .replace(/\*([^*\s][^*]*[^*\s]|[^*\s])\*/g, '<em>$1</em>')
      .replace(/\b_([^_\s][^_]*[^_\s]|[^_\s])_\b/g, '<em>$1</em>')
      .replace(/`([^`]+)`/g, '<code class="md-code">$1</code>')
      .replace(/\n/g, '<br>');
  }

  // processLists handles nested ordered/unordered lists. Indent depth is
  // 2 spaces per level. Bullet/numbering style cycles by depth.
  function processLists(text) {
    const lines = text.split('\n').filter((line) => line.trim());
    const result = [];
    const stack = []; // {type, level}

    for (const line of lines) {
      const match = line.match(/^(\s*)(\d+\.|\*|\+|\-)\s+(.+)$/);
      if (!match) continue;

      const [, indent, marker, content] = match;
      const level = Math.floor(indent.length / 2);
      const isOrdered = /^\d+\./.test(marker);
      const listType = isOrdered ? 'ol' : 'ul';

      // Close lists at deeper or equal levels when moving shallower, or
      // when switching list types at the same level.
      while (stack.length > 0 &&
        (stack[stack.length - 1].level > level ||
          (stack[stack.length - 1].level === level && stack[stack.length - 1].type !== listType))) {
        const item = stack.pop();
        result.push(`</li></${item.type}>`);
      }

      if (stack.length === 0 || stack[stack.length - 1].level < level) {
        if (isOrdered) {
          const numberingStyles = ['decimal', 'lower-alpha', 'lower-roman', 'decimal'];
          const styleIndex = level % numberingStyles.length;
          result.push(`<${listType} class="md-list" style="list-style-type: ${numberingStyles[styleIndex]};">`);
        } else {
          const bulletStyles = ['disc', 'circle', 'square', 'disc'];
          const styleIndex = level % bulletStyles.length;
          result.push(`<${listType} class="md-list" style="list-style-type: ${bulletStyles[styleIndex]};">`);
        }
        stack.push({ type: listType, level });
      } else if (stack.length > 0 && stack[stack.length - 1].level === level) {
        result.push('</li>');
      }

      result.push(`<li>${processNestedMarkdown(content)}`);
    }

    while (stack.length > 0) {
      const item = stack.pop();
      result.push(`</li></${item.type}>`);
    }

    return result.join('');
  }

  // processTable parses a pipe-delimited block. A row of only dashes,
  // colons, and pipes following the first row marks it as a header.
  function processTable(text) {
    const lines = text.trim().split('\n').filter((line) => line.trim());
    if (lines.length < 2) return text;

    const tableRows = [];
    let hasHeader = false;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (!line.startsWith('|') || !line.endsWith('|')) continue;

      const content = line.slice(1, -1);

      if (/^[\s\-:|]+$/.test(content) && content.includes('-')) {
        if (tableRows.length === 1) {
          hasHeader = true;
        }
        continue;
      }

      const cells = content.split('|').map((cell) => cell.trim());
      tableRows.push(cells);
    }

    if (tableRows.length === 0) return text;

    let html = '<div class="md-table-wrap"><table class="md-table">';

    if (hasHeader && tableRows.length > 0) {
      html += '<thead class="md-thead"><tr>';
      for (const cell of tableRows[0]) {
        html += `<th class="md-th">${processNestedMarkdown(cell)}</th>`;
      }
      html += '</tr></thead>';

      if (tableRows.length > 1) {
        html += '<tbody>';
        for (let i = 1; i < tableRows.length; i++) {
          html += '<tr class="md-tr">';
          for (const cell of tableRows[i]) {
            html += `<td class="md-td">${processNestedMarkdown(cell)}</td>`;
          }
          html += '</tr>';
        }
        html += '</tbody>';
      }
    } else {
      html += '<tbody>';
      for (const row of tableRows) {
        html += '<tr class="md-tr">';
        for (const cell of row) {
          html += `<td class="md-td">${processNestedMarkdown(cell)}</td>`;
        }
        html += '</tr>';
      }
      html += '</tbody>';
    }

    html += '</table></div>';
    return html;
  }

  // escapeHtml is the canonical "render this string as text" helper, for
  // element content and quoted attributes.
  function escapeHtml(text) {
    return String(text ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // Expose on window so non-module chat.js can call them.
  window.processMarkdown = processMarkdown;
  window.escapeHtml = escapeHtml;
})();
// lmchatkit — Alpine data component for the chat UI.
//
// This file assumes the host page has already loaded Alpine (window.Alpine)
// via its own bundle. We register the "lmchatkit" component on alpine:init.
// Hosts mount this script AFTER their main bundle (e.g. via two deferred
// <script> tags; deferred scripts run in document order).
//
// Lifecycle:
//   init()           — fetch personas, models, commands, tools
//   newChat()        — show persona/model picker
//   startChat()      — create conversation, persist to sessionStorage
//   send()           — POST /api/chat with SSE stream
//   approveToolCall  — confirm + execute + resubmit
//
// State machine for a turn:
//   draft → sending → streaming → done | tool_calls (waiting on user) | error
//
// Conversations are stored in sessionStorage under "lmchatkit:conversations".
// Per-conversation tool state (enabled list + always-allow list) lives in
// the same record so it survives reloads.

// Register the "lmchatkit" Alpine data component. Must run BEFORE the host's
// Alpine.start() fires alpine:init. We attach a passive alpine:init listener
// unconditionally — it's a no-op if the event already fired (defensive
// against hosts that load Alpine before this script). If Alpine happens to
// already be on window (host loaded us dynamically), register right away.
if (window.Alpine && typeof window.Alpine.data === "function") {
  window.Alpine.data("lmchatkit", lmchatkit);
} else {
  document.addEventListener("alpine:init", () => {
    if (window.Alpine && typeof window.Alpine.data === "function") {
      window.Alpine.data("lmchatkit", lmchatkit);
    }
  });
}

// APP_MAX_HEIGHT is the cap advertised to every mounted MCP Apps view via
// ui/initialize's hostContext.containerDimensions.maxHeight, and the same
// value the size-changed handler below clamps against — one constant, so
// they can't drift apart the way a duplicated literal would (a view that
// resizes itself past what was advertised as the ceiling would otherwise
// silently grow taller than the chat layout was ever meant to allow).
// Model params whose values are strings; every other param field is a
// number, entered as text in the form.
const STRING_PARAMS = new Set(["reasoning_effort"]);

function paramValue(key, value) {
  if (typeof value === "string" && !STRING_PARAMS.has(key)) return parseFloat(value);
  return value;
}

const APP_MAX_HEIGHT = 700;

// APP_MIME_TYPE is the one content type the MCP Apps extension defines for
// UI resources. hydrateAppResource refuses to mount anything else: the
// spec's hosts only render app HTML, and a server that pointed
// _meta.ui.resourceUri at an ordinary resource must surface as a load
// failure, not execute whatever that resource contains.
const APP_MIME_TYPE = "text/html;profile=mcp-app";

// MAX_TOOL_INPUT_ROUNDS bounds how many times one tool call may ask the
// person something before the chat gives up on it.
const MAX_TOOL_INPUT_ROUNDS = 10;

// toolInputFields turns a tool question's requestedSchema (MCP elicitation:
// a flat object of string, number, integer, boolean, enum and multi-select
// properties) into the fields the question form renders.
function toolInputFields(schema) {
  const props = (schema && schema.properties) || {};
  const required = new Set((schema && Array.isArray(schema.required) && schema.required) || []);
  return Object.keys(props).map((name) => {
    const p = props[name] || {};
    const f = {
      name,
      label: p.title || name,
      description: p.description || "",
      kind: p.type === "integer" || p.type === "number" || p.type === "boolean" ? p.type : "string",
      inputType: "text",
      options: null,
      required: required.has(name),
      min: p.minimum ?? p.minLength,
      max: p.maximum ?? p.maxLength,
      minItems: p.minItems,
      maxItems: p.maxItems,
    };
    const choices = (list, valueOf, labelOf) => list.map((o, i) => ({ value: valueOf(o, i), label: labelOf(o, i) }));
    if (p.type === "string" && Array.isArray(p.enum)) {
      f.kind = "select";
      f.options = choices(p.enum, (v) => v, (v, i) => (Array.isArray(p.enumNames) && p.enumNames[i]) || v);
    } else if (p.type === "string" && Array.isArray(p.oneOf)) {
      f.kind = "select";
      f.options = choices(p.oneOf, (o) => o.const, (o) => o.title || o.const);
    } else if (p.type === "array") {
      const items = p.items || {};
      f.kind = "multi";
      f.options = Array.isArray(items.anyOf)
        ? choices(items.anyOf, (o) => o.const, (o) => o.title || o.const)
        : choices(items.enum || [], (v) => v, (v) => v);
    } else if (f.kind === "string") {
      f.inputType = { email: "email", uri: "url", date: "date", "date-time": "datetime-local" }[p.format] || "text";
    }
    if (p.default !== undefined) {
      f.initial = p.default;
    } else {
      f.initial = f.kind === "boolean" ? false : f.kind === "multi" ? [] : "";
    }
    return f;
  });
}

// toolInputValue checks and converts one field's form value for the answer:
// { value } (undefined leaves the property out) or { error }.
function toolInputValue(f, raw) {
  const empty = raw === "" || raw == null || (Array.isArray(raw) && raw.length === 0);
  if (f.kind === "boolean") return { value: !!raw };
  if (empty) {
    return f.required ? { error: f.label + " is required." } : { value: undefined };
  }
  if (f.kind === "integer" || f.kind === "number") {
    const n = Number(raw);
    if (!Number.isFinite(n) || (f.kind === "integer" && !Number.isInteger(n))) {
      return { error: f.label + " must be " + (f.kind === "integer" ? "a whole number." : "a number.") };
    }
    if (f.min != null && n < f.min) return { error: f.label + " must be at least " + f.min + "." };
    if (f.max != null && n > f.max) return { error: f.label + " must be at most " + f.max + "." };
    return { value: n };
  }
  if (f.kind === "multi") {
    if (f.minItems != null && raw.length < f.minItems) return { error: "Choose at least " + f.minItems + " for " + f.label + "." };
    if (f.maxItems != null && raw.length > f.maxItems) return { error: "Choose at most " + f.maxItems + " for " + f.label + "." };
    return { value: [...raw] };
  }
  let text = String(raw);
  if (f.inputType === "datetime-local") {
    // The picker gives local "YYYY-MM-DDTHH:MM"; the schema wants RFC 3339.
    const d = new Date(text);
    if (Number.isNaN(d.getTime())) return { error: f.label + " must be a date and time." };
    text = d.toISOString();
  }
  if (f.kind === "string") {
    if (f.min != null && text.length < f.min) return { error: f.label + " must be at least " + f.min + " characters." };
    if (f.max != null && text.length > f.max) return { error: f.label + " must be at most " + f.max + " characters." };
  }
  return { value: text };
}

// withoutToolInput drops a tool call's open question form from a message
// before it is saved: the form's answers wait in this page only, so a
// reloaded page must not show a form nothing will receive.
function withoutToolInput(m) {
  const copy = { ...m };
  delete copy.showThinking;
  if (Array.isArray(copy.tool_calls) && copy.tool_calls.some((c) => c && c.input)) {
    copy.tool_calls = copy.tool_calls.map((c) => {
      if (!c || !c.input) return c;
      const rest = { ...c };
      delete rest.input;
      return rest;
    });
  }
  return copy;
}

function lmchatkit({ prefix, browserOnly = false, autoStartChat = false }) {
  let _msgSeq = 0;
  // The open tool question forms, by form token: { call, resolve } (see
  // askToolInput). Kept here, not on the call, so they are never saved, and
  // so a form on a conversation no longer shown can still be cancelled.
  const _toolInputResolvers = new Map();
  let _toolInputSeq = 0;
  return {
    prefix,
    personas: [{ id: "default", name: "Default" }],
    models: [],
    commands: [],

    conversations: [],
    currentId: null,
    messages: [],
    // Currently-mounted MCP Apps views (see mountAppView), keyed by the
    // container element they were mounted into. Used by
    // teardownMountedAppViews to notify a view (ui/resource-teardown, a
    // MUST per the extension spec) before this.messages is replaced out
    // from under it and its iframe is torn down by Alpine's x-for.
    _mountedAppViews: new Map(),
    // Latest ui/update-model-context payload per mounted view (keyed by the
    // mounting tool call's id). Per the extension spec each request
    // overwrites the previous one from that view, and the host SHOULD hand
    // only the latest update per view to the model — which _withAppModelContext
    // does, once, on the next outgoing turn (then clears the lot).
    _appModelContext: {},
    streaming: false,
    draft: "",

    // Slash command autocomplete dropdown. When draft starts with "/"
    // (and no space yet), we show a filtered list of commands. Arrow
    // up/down navigates, Enter/Tab/click selects, Escape closes.
    slashOpen: false,
    slashIndex: 0,

    // MCP prompts + resources (loaded from API on init).
    prompts: [],
    resources: [],

    // /prompt autocomplete: when draft starts with "/prompt " show a
    // dropdown of available MCP prompts.
    promptMenuOpen: false,
    promptMenuIndex: 0,

    // @resource autocomplete: when draft ends with "@<partial>" show a
    // dropdown of available resources.
    resourceMenuOpen: false,
    resourceMenuIndex: 0,

    // AbortController for the in-flight /api/chat request. Nulled when the
    // turn finishes (cleanly, errored, or cancelled). The Cancel button is
    // visible iff this is non-null AND streaming is true.
    abortController: null,

    // Which message index was just copied to clipboard (-1 = none).
    // Shows a checkmark on the copied message for 2 seconds.
    copiedIdx: -1,
    copiedHtmlIdx: -1,

    // Delete confirmation modal state.
    showDeleteChatModal: false,
    deleteChatTarget: null,

    // Inline rename state for the sidebar. renamingId is the conversation
    // being edited; renameDraft holds the current text. When non-null,
    // that conversation item renders an <input> instead of a <button>.
    renamingId: null,
    renameDraft: "",

    // Server-side history mode. Detected on init by probing
    // GET /api/conversations. When true, conversations are loaded/saved
    // via the server API and SSE events keep multiple tabs in sync.
    // When false, sessionStorage is used (current behaviour).
    _serverMode: false,
    _lastSavedId: null,
    _lastSavedAt: 0,

    // Input history (shell-style). inputHistory is shared across all chats
    // and persists to sessionStorage so the user keeps their command memory
    // across browser restarts. historyIndex === -1 means "not browsing";
    // otherwise it's an index into inputHistory. partialDraft captures
    // whatever the user had typed before pressing Up so pressing Down past
    // the most recent entry restores it instead of clearing the field.
    inputHistory: [],
    historyIndex: -1,
    partialDraft: "",

    // Auto-scroll follow. During streaming a 50ms timer (_followTimer)
    // calls _followTick() which sets scrollTop = scrollHeight — but only
    // while `following` is true. The user can scroll up to pause follow
    // (the scroll listener detects this via _lastScrollTop comparison);
    // the Latest button or scrolling back to the bottom resumes it.
    // jumpToBottom() is the force-scroll variant (always scrolls, re-arms
    // follow) — used for tool confirmations, conversation load, new
    // messages, and the Latest button.
    following: true,
    _followTimer: null,
    _lastScrollTop: 0,

    // Setup modal state
    setupPersonaId: "default",
    setupModel: "",
    setupPersonaSearch: "",
    setupModelSearch: "",
    setupPersonaOpen: false,
    setupPersonaIndex: 0,
    setupModelOpen: false,
    setupModelIndex: 0,

    // Edit-conversation modal state. Opened from the sidebar pencil button;
    // mirrors the new-chat setup screen so an existing chat's persona, model
    // and params can all be changed without starting over. Replaces the older
    // inline rename flow, which is kept below for hosts that still use it in
    // their own templates.
    showEditModal: false,
    editConvId: null,
    editTitle: "",
    editModel: "",
    editModelSearch: "",
    editModelOpen: false,
    editModelIndex: 0,
    editPersonaId: "default",
    editPersonaSearch: "",
    editPersonaOpen: false,
    editPersonaIndex: 0,
    editParams: {
      temperature: null,
      top_p: null,
      top_k: null,
      repeat_penalty: null,
      context_length: null,
      max_tokens: null,
      reasoning_effort: "",
    },
    // Model parameters — populated from the selected persona's [params],
    // user can override any field. null = use API default. Stored on the
    // conversation at startChat() so subsequent turns use the same values.
    setupParams: {
      temperature: null,
      top_p: null,
      top_k: null,
      repeat_penalty: null,
      context_length: null,
      max_tokens: null,
      reasoning_effort: "",
    },

    // "Always allow" set — session-global, shared across all chats in this
    // browser tab. Stored in sessionStorage so it survives page refresh but
    // clears when the browser closes. When the user clicks "Always Allow"
    // for a tool, that tool is auto-approved in every chat for the rest of
    // the session.
    autoAllowTools: [],

    // --- File upload state ---
    // fileUploadEnabled is loaded from GET /api/config on init. When false,
    // the upload button and drop zone are hidden — zero overhead.
    fileUploadEnabled: false,
    // attachments holds files the user has selected/dropped before sending.
    // Each entry: { name, mime_type, data_url, size, preview }
    attachments: [],

    // --- Sidebar toggle (conversation history list) ---
    // Hosts that render a collapsible sidebar (e.g. knot's floating window)
    // bind this to a toggle button. Full-page hosts can leave it true.
    showSidebar: false,

    // --- Floating-window state (optional) ---
    // When a host renders the chat as a floating, draggable, resizable
    // window (e.g. knot's floating panel), these properties track position,
    // size, and drag/resize interactions. They persist to localStorage so
    // the window opens where the user last left it. Hosts that render the
    // chat as a full page (e.g. llmrouter) simply ignore these — the
    // bindings are only active when the host template wires them up.
    winPos: { x: null, y: null },
    winSize: { w: null, h: null },
    winMaximized: false,
    _dragging: false,
    _dragOffset: { x: 0, y: 0 },
    _resizing: null, // null | "se" | "sw" | "ne" | "nw" | "e" | "w" | "n" | "s"
    _resizeStart: null,

    init() {
      // Store the component root element so we can find x-ref elements
      // even when they're inside a host's nested x-data scope (Alpine
      // registers $refs on the closest x-data component, so refs inside
      // a host's own x-data aren't visible on this component's $refs).
      this._rootEl = this.$el;
      // Attach the auto-scroll observer as soon as the transcript element
      // exists (setupAutoScroll defers via $nextTick).
      this.setupAutoScroll();
      // Detect server-side history mode first — determines whether
      // conversations live on the server (persistent, cross-tab) or in
      // sessionStorage (ephemeral, per-tab).
      this.detectServerMode().then(() => {
        return Promise.all([
          this.loadPersonas(),
          this.loadModels(),
          this.loadCommands(),
          this.loadPrompts(),
          this.loadResources(),
          this.loadConfig(),
        ]);
      }).then(() => {
        // Apply the last-used (or Default) persona + model to the setup
        // screen so the model field is pre-filled from the persona's
        // default_model. Runs before the conditional branches below so
        // every path benefits.
        this._applyLastSetup();
        if (this.personas.length === 1 && this.models.length === 1 && this.conversations.length === 0) {
          this.selectSetupPersona(this.personas[0]);
          this.setupModel = this.models[0].id;
          this.startChat();
        } else if (autoStartChat && this.currentId === null) {
          this.startChat();
        }
      }).catch((e) => console.warn("lmchatkit init failed", e));

      this.$watch("draft", () => {
        this.autosize();
        const matches = this.slashMatches;
        this.slashOpen = matches.length > 0 && !this.draft.includes(" ");
        if (this.slashIndex >= matches.length) this.slashIndex = Math.max(0, matches.length - 1);
        const pm = this.promptMenuMatches;
        this.promptMenuOpen = pm.length > 0;
        if (this.promptMenuIndex >= pm.length) this.promptMenuIndex = 0;
        const rm = this.resourceMenuMatches;
        this.resourceMenuOpen = rm.length > 0;
        if (this.resourceMenuIndex >= rm.length) this.resourceMenuIndex = 0;
      });

      try {
        this.inputHistory = JSON.parse(sessionStorage.getItem("lmchatkit:inputHistory") || "[]");
      } catch { this.inputHistory = []; }

      try {
        this.autoAllowTools = JSON.parse(sessionStorage.getItem("lmchatkit:autoAllow") || "[]");
      } catch { this.autoAllowTools = []; }

      // Always auto-approve the virtual skill-retrieval tool — it's a
      // read-only context fetch, not a user-visible action. The model
      // calls it to load skill instructions; the user never needs to
      // approve it.
      if (!this.autoAllowTools.includes("lmchatkit__get_skill")) {
        this.autoAllowTools.push("lmchatkit__get_skill");
      }

      // Restore saved floating-window position/size (if any).
      try {
        const saved = JSON.parse(localStorage.getItem("lmchatkit:winGeo") || "{}");
        if (saved.pos) this.winPos = { ...this.winPos, ...saved.pos };
        if (saved.size) this.winSize = { ...this.winSize, ...saved.size };
        if (saved.maximized) this.winMaximized = saved.maximized;
      } catch {}

      // When the browser window is resized, forget the chat window's
      // remembered geometry so it can never end up off-screen. Resetting
      // to null lets winStyle() recompute a sensible default against the
      // current viewport (the window tracks the bottom-right corner as
      // the viewport changes).
      window.addEventListener("resize", () => {
        this.winPos = { x: null, y: null };
        this.winSize = { w: null, h: null };
        this.winMaximized = false;
        try { localStorage.removeItem("lmchatkit:winGeo"); } catch {}
      });

      // Notify any mounted MCP Apps views before the page itself goes away
      // (tab close, navigation, refresh) — pagehide fires reliably in these
      // cases (unlike beforeunload, which bfcache-eligible navigations can
      // skip) and still runs early enough for a fire-and-forget postMessage
      // to go out. See teardownMountedAppViewsSync for why this can't await
      // a reply the way every other teardown call site does.
      window.addEventListener("pagehide", () => {
        this.teardownMountedAppViewsSync("page_closed");
      });
    },

    // --- Floating-window geometry helpers ---
    // These are only active when the host template binds them (e.g.
    // @mousedown="startDrag($event)" on the window header). On a full-page
    // host like llmrouter they are never called.

    _saveWinGeo() {
      try {
        localStorage.setItem("lmchatkit:winGeo", JSON.stringify({
          pos: this.winPos,
          size: this.winSize,
          maximized: this.winMaximized,
        }));
      } catch {}
    },

    winStyle() {
      if (this.winMaximized) {
        return "left:0; top:0; right:0; bottom:0; width:100vw; height:100vh;";
      }
      // Fall back to a sensible bottom-right default (sized to the current
      // viewport) when no position/size has been set or remembered. This
      // keeps the window on-screen after geometry is forgotten on a
      // browser resize instead of collapsing to the top-left corner.
      const w = this.winSize.w != null ? this.winSize.w : Math.min(480, Math.max(320, window.innerWidth - 40));
      const h = this.winSize.h != null ? this.winSize.h : Math.min(560, Math.max(240, window.innerHeight - 40));
      const x = this.winPos.x != null ? this.winPos.x : Math.max(20, window.innerWidth - w - 20);
      const y = this.winPos.y != null ? this.winPos.y : Math.max(20, window.innerHeight - h - 20);
      return `left:${x}px; top:${y}px; width:${w}px; height:${h}px;`;
    },

    startDrag(e) {
      if (this.winMaximized) return;
      // Only start on left mouse button, and not when clicking interactive
      // elements inside the header (buttons, inputs).
      if (e.button !== 0) return;
      const target = e.target.closest("button, input, select, a, [data-no-drag]");
      if (target) return;
      e.preventDefault();
      const panel = e.currentTarget.closest("[data-chat-window]");
      if (!panel) return;
      const rect = panel.getBoundingClientRect();
      this._dragging = true;
      this._dragOffset = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      this._dragW = rect.width;
      this._dragH = rect.height;
      document.body.style.userSelect = "none";
      const move = (ev) => this.onDrag(ev);
      const up = () => {
        this._dragging = false;
        document.body.style.userSelect = "";
        document.removeEventListener("mousemove", move);
        document.removeEventListener("mouseup", up);
        this._saveWinGeo();
      };
      document.addEventListener("mousemove", move);
      document.addEventListener("mouseup", up);
    },

    onDrag(e) {
      if (!this._dragging) return;
      const x = e.clientX - this._dragOffset.x;
      const y = e.clientY - this._dragOffset.y;
      // Keep the whole window inside the viewport — it can't be dragged
      // off the right/bottom edge (nor off the top/left).
      const w = this._dragW || this.winSize.w || 400;
      const h = this._dragH || this.winSize.h || 300;
      const maxX = Math.max(0, window.innerWidth - w);
      const maxY = Math.max(0, window.innerHeight - h);
      this.winPos = {
        x: Math.max(0, Math.min(x, maxX)),
        y: Math.max(0, Math.min(y, maxY)),
      };
    },

    startResize(e, dir) {
      if (this.winMaximized) return;
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const panel = e.currentTarget.closest("[data-chat-window]");
      if (!panel) return;
      const rect = panel.getBoundingClientRect();
      this._resizing = dir;
      this._resizeStart = {
        mx: e.clientX,
        my: e.clientY,
        x: rect.left,
        y: rect.top,
        w: rect.width,
        h: rect.height,
      };
      document.body.style.userSelect = "none";
      const move = (ev) => this.onResize(ev);
      const up = () => {
        this._resizing = null;
        document.body.style.userSelect = "";
        document.removeEventListener("mousemove", move);
        document.removeEventListener("mouseup", up);
        this._saveWinGeo();
      };
      document.addEventListener("mousemove", move);
      document.addEventListener("mouseup", up);
    },

    onResize(e) {
      if (!this._resizing || !this._resizeStart) return;
      const s = this._resizeStart;
      const dx = e.clientX - s.mx;
      const dy = e.clientY - s.my;
      const dir = this._resizing;
      const minW = 320, minH = 240;

      let w = s.w, h = s.h, x = s.x, y = s.y;
      // Constrain each edge to the viewport so the window can't be
      // resized off-screen on any side.
      if (dir.includes("e")) w = Math.max(minW, Math.min(window.innerWidth - s.x, s.w + dx));
      if (dir.includes("s")) h = Math.max(minH, Math.min(window.innerHeight - s.y, s.h + dy));
      if (dir.includes("w")) { w = Math.max(minW, Math.min(s.x + s.w, s.w - dx)); x = s.x + (s.w - w); }
      if (dir.includes("n")) { h = Math.max(minH, Math.min(s.y + s.h, s.h - dy)); y = s.y + (s.h - h); }

      this.winSize = { w, h };
      this.winPos = { x, y };
    },

    toggleMaximize() {
      this.winMaximized = !this.winMaximized;
      this._saveWinGeo();
    },

    _browserOnly: browserOnly,

    async detectServerMode() {
      if (this._browserOnly) {
        this._serverMode = false;
        this.conversations = this.readStorage();
        const savedId = sessionStorage.getItem("lmchatkit:currentId") || "";
        if (savedId && this.conversations.some((c) => c.id === savedId)) {
          this.loadConversation(savedId);
        }
        this.subscribeToEvents();
        return;
      }
      try {
        const r = await fetch(`${this.prefix}/api/conversations`);
        if (r.ok) {
          this._serverMode = true;
          const list = await r.json();
          this.conversations = Array.isArray(list) ? list : [];
          this.subscribeToEvents();
          const savedId = sessionStorage.getItem("lmchatkit:currentId") || "";
          if (savedId && this.conversations.some((c) => c.id === savedId)) {
            await this.loadConversation(savedId);
          }
          return;
        }
      } catch {}
      this._serverMode = false;
      this.conversations = this.readStorage();
      const savedId = sessionStorage.getItem("lmchatkit:currentId") || "";
      if (savedId && this.conversations.some((c) => c.id === savedId)) {
        this.loadConversation(savedId);
      }
    },

    // hasPendingToolApprovals returns true if any assistant message has
    // tool calls awaiting user action. Used to suppress SSE-triggered
    // reloads that would clobber browser-only approval state.
    hasPendingToolApprovals() {
      return this.messages.some((m) =>
        m.tool_calls && m.tool_calls.some((c) =>
          c.approval === "pending" || c.approval === "approving" || c.approval === "denying"
        )
      );
    },

    subscribeToEvents() {
      const es = new EventSource(`${this.prefix}/api/events`);
      es.onmessage = (e) => {
        try {
          const event = JSON.parse(e.data);
          switch (event.type) {
            case "conversation_saved":
              // Skip our own saves — we already have the data locally.
              if (event.id === this.currentId && this._lastSavedId === event.id && Date.now() - this._lastSavedAt < 2000) {
                this._lastSavedId = null;
                break;
              }

              if (event.id === this.currentId) {
                // Another tab updated the conversation we're currently
                // viewing. Reload the messages so new content appears
                // live — but NOT if we're mid-stream (would clobber the
                // in-progress assistant bubble) or if there are pending
                // tool call approvals (the server data doesn't carry
                // browser-only approval state, so reloading would
                // silently drop the approval UI and deadlock the chat).
                if (!this.streaming && !this.hasPendingToolApprovals()) {
                  this.reloadCurrentConversation();
                }
                // Refresh sidebar for updated title/timestamp.
                this.loadConversationList();
              } else {
                // A different conversation was updated. Refresh the
                // sidebar and mark it unread so the user knows to
                // check it.
                this.loadConversationList().then(() => {
                  const conv = this.conversations.find((c) => c.id === event.id);
                  if (conv) conv.unread = true;
                });
              }
              break;
            case "conversation_deleted":
              this.loadConversationList();
              if (event.id === this.currentId) {
                this.newChat();
              }
              break;
            case "conversation_renamed":
              // Another tab renamed a conversation. Refresh the sidebar
              // to show the new title. No unread marking — a title change
              // is not new content.
              this.loadConversationList();
              break;
            case "prompts_changed": this.loadPrompts(); break;
            case "resources_changed": this.loadResources(); break;
            case "personas_changed": this.loadPersonas(); break;
            case "commands_changed": this.loadCommands(); break;
          }
        } catch {}
      };
    },

    async loadConversationList() {
      try {
        const r = await fetch(`${this.prefix}/api/conversations`);
        if (r.ok) {
          const list = await r.json();
          if (Array.isArray(list)) {
            // Preserve unread flags from existing conversations so they
            // survive list refreshes. Without this, every call to
            // loadConversationList would wipe all unread indicators.
            const prevUnread = new Set(
              this.conversations.filter((c) => c.unread).map((c) => c.id)
            );
            this.conversations = list.map((c) => ({
              ...c,
              unread: prevUnread.has(c.id),
            }));
          }
        }
      } catch {}
    },

    // normalizeMessages ensures every message loaded from the server has
    // the fields the UI needs: a unique id (Alpine x-for :key — without it
    // duplicate undefined keys cause only the last message to render) and
    // a tool_calls array (so .push/.filter don't crash on undefined).
    // System messages are stripped — the server derives the system prompt
    // from the persona on each /api/chat request.
    normalizeMessages(msgs) {
      const out = (msgs || [])
        .filter((m) => m.role !== "system")
        .map((m) => ({
          ...m,
          id: m.id || ("msg-" + (++_msgSeq)),
          tool_calls: m.tool_calls || [],
        }));
      // Advance _msgSeq past any "msg-N" ids carried over from storage so the
      // fresh ids minted below (and the next locally-created message) can't
      // collide with a kept one. Without this, a page reload resets the
      // sequence to 0 and the next send produces msg-1 again — colliding with
      // the first loaded message. Alpine's x-for dedupes by :key, so the
      // earlier message stops rendering even though it stays in this.messages
      // (and is still sent to the model).
      for (const m of out) {
        const n = typeof m.id === "string" && m.id.startsWith("msg-")
          ? parseInt(m.id.slice(4), 10) : NaN;
        if (!Number.isNaN(n) && n >= _msgSeq) _msgSeq = n;
      }
      // De-duplicate: a conversation saved while the sequencing bug above was
      // active can carry duplicate "msg-N" ids on disk (e.g. two msg-1). On
      // load that makes Alpine drop all but one colliding message from the
      // rendered transcript. Give any collided id a fresh, guaranteed-unique
      // sequence number so the full history renders again. This also repairs
      // the stored conversation the next time it's persisted.
      const seen = new Set();
      for (const m of out) {
        if (seen.has(m.id)) {
          m.id = "msg-" + (++_msgSeq);
        }
        seen.add(m.id);
      }

      // Rehydrate each tool call's result/approval/MCP-Apps state from its
      // own persisted "tool" role message. call.result etc. only ever exist
      // as in-memory state set by executeToolCall — a fresh conversation
      // fetch (e.g. navigating away from chat and back) doesn't carry them
      // on the tool_calls array itself, only on this separate message. This
      // only fills in calls that don't already have a result (skips ones a
      // live tab already populated), and never re-invokes the tool — the
      // linked ui:// resource, if any, is fetched afterward by the caller
      // (see loadConversation/reloadCurrentConversation), since that's an
      // async step this synchronous pass can't do.
      //
      // Matching is by POSITION within each tool_call_id, not a plain
      // id -> message map: some providers (observed with a local
      // Ollama-backed model) reuse the SAME call id for every invocation of
      // a given tool, rather than a fresh UUID per call — id equal to the
      // tool name itself, e.g. "spin_wheel" every single time. A last-write
      // -wins map would then pair every one of that tool's calls with
      // whichever result happened to be persisted last, silently showing
      // identical (and often stale) state on every card. Since a tool
      // message always immediately follows the assistant call that
      // produced it, per-id FIFO queues correctly pair the Nth call with
      // the Nth result even when their ids collide.
      const toolMsgQueues = new Map();
      for (const m of out) {
        if (m.role === "tool" && m.tool_call_id) {
          if (!toolMsgQueues.has(m.tool_call_id)) toolMsgQueues.set(m.tool_call_id, []);
          toolMsgQueues.get(m.tool_call_id).push(m);
        }
      }
      for (const m of out) {
        if (m.role !== "assistant") continue;
        for (const call of m.tool_calls) {
          // A question form from another page load has nobody waiting for
          // its answers.
          if (call.input && !_toolInputResolvers.has(call.input.token)) delete call.input;
          if (call.result != null) continue;
          const queue = toolMsgQueues.get(call.id);
          const toolMsg = queue && queue.shift();
          if (!toolMsg) continue;
          call.result = toolMsg.content;
          call.isError = !!toolMsg.is_error;
          call.structuredContent = toolMsg.structured_content;
          call.approval = toolMsg.is_error ? "error" : "approved";
          call.executed = true;
          if (!toolMsg.is_error && toolMsg.ui && toolMsg.ui.resourceUri) call.ui = toolMsg.ui;
        }
      }

      return out;
    },

    // hydrateAppViews walks the current messages for tool calls that were
    // just rehydrated with a call.ui but no call.appResource yet (see
    // normalizeMessages) and fetches each one's resource. Called after
    // loading/reloading a conversation — fire-and-forget per call, so a
    // slow or offline resource fetch doesn't hold up the rest of the page.
    hydrateAppViews() {
      for (const m of this.messages) {
        if (m.role !== "assistant") continue;
        for (const call of m.tool_calls) {
          if (call.ui && call.ui.resourceUri && !call.appResource && !call.isError) {
            this.hydrateAppResource(call);
          }
        }
      }
    },

    // reloadCurrentConversation fetches the conversation we're currently
    // viewing and replaces messages in-place. Used when another tab saves
    // the same conversation — the new content appears live. Unlike
    // loadConversation, this does NOT reset currentId, sessionStorage,
    // or steal focus — those are already correct. It also does NOT force
    // follow, so if the user scrolled up to read, they stay where they are
    // (_followTick() is a no-op while following is false).
    //
    // Race guard: if the user sends a message while the fetch is in
    // flight (changing this.messages.length), the reload is aborted so
    // we don't clobber their just-pushed message.
    async reloadCurrentConversation() {
      if (!this.currentId) return;
      const prevLen = this.messages.length;
      try {
        const r = await fetch(`${this.prefix}/api/conversations/${this.currentId}`);
        if (!r.ok) return;
        if (this.messages.length !== prevLen) return;
        const data = await r.json();
        if (this.messages.length !== prevLen) return;

        // Preserve browser-only tool call state (result, approval,
        // executed, isError, auto, and the MCP Apps ui/appResource/
        // structuredContent set by executeToolCall) that the server doesn't
        // persist as such — it's just JSON on the stored message, so this
        // guards a race where another tab's SSE-triggered reload arrives
        // with a stale snapshot taken before this tab finished executing
        // and persisting the call. Without this, that race would wipe the
        // result (or unmount an already-rendered app) from the UI.
        //
        // Queued (FIFO) per id, not a plain map, for the same reason as
        // normalizeMessages' rehydration: some providers reuse one call id
        // for every invocation of a given tool, so a last-write-wins map
        // would merge the SAME previous state onto every one of that
        // tool's calls instead of each call's own.
        const prevTCQueues = new Map();
        for (const m of this.messages) {
          if (m.role === "assistant" && m.tool_calls) {
            for (const tc of m.tool_calls) {
              if (!prevTCQueues.has(tc.id)) prevTCQueues.set(tc.id, []);
              prevTCQueues.get(tc.id).push({
                result: tc.result,
                approval: tc.approval,
                executed: tc.executed,
                isError: tc.isError,
                auto: tc.auto,
                ui: tc.ui,
                appResource: tc.appResource,
                structuredContent: tc.structuredContent,
              });
            }
          }
        }

        const normalized = this.normalizeMessages(data.messages);

        // Merge back browser-only state onto the reloaded tool calls.
        for (const m of normalized) {
          if (m.role === "assistant" && m.tool_calls) {
            for (const tc of m.tool_calls) {
              const queue = prevTCQueues.get(tc.id);
              const prev = queue && queue.shift();
              if (prev) {
                tc.result = prev.result;
                tc.approval = prev.approval;
                tc.executed = prev.executed;
                tc.isError = prev.isError;
                tc.auto = prev.auto;
                tc.ui = prev.ui;
                tc.appResource = prev.appResource;
                tc.structuredContent = prev.structuredContent;
              }
            }
          }
        }

        // Tear down (with notice) any mounted view whose call didn't
        // survive into the merged, final state — before swapping messages
        // in triggers Alpine to actually remove its DOM node. See
        // teardownOrphanedAppViews for why this doesn't just tear down
        // everything.
        const survivingCallIds = new Set();
        for (const m of normalized) {
          if (m.role !== "assistant") continue;
          for (const call of m.tool_calls) {
            if (call.ui && call.ui.resourceUri && !call.isError) survivingCallIds.add(call.id);
          }
        }
        await this.teardownOrphanedAppViews(survivingCallIds, "conversation_reloaded");

        this.messages = normalized;
        this.hydrateAppViews();

        requestAnimationFrame(() => this._followTick());
      } catch {}
    },

    // -- loaders -----------------------------------------------------------
    async loadPersonas() {
      try {
        const r = await fetch(`${this.prefix}/api/personas`, { headers: this._etagHeaders("personas") });
        if (r.status === 304) return;
        if (r.ok) {
          this._storeETag("personas", r);
          const data = await r.json();
          if (Array.isArray(data)) this.personas = data;
        }
      } catch {}
    },
    async loadModels() {
      try {
        const r = await fetch(`${this.prefix}/api/models`, { headers: this._etagHeaders("models") });
        if (r.status === 304) return;
        if (r.ok) {
          this._storeETag("models", r);
          const data = await r.json();
          if (Array.isArray(data)) {
            this.models = data;
            if (this.models.length && !this.setupModel) {
              this.setupModel = this.models[0].id;
            }
          }
        }
      } catch {}
    },
    async loadCommands() {
      try {
        const r = await fetch(`${this.prefix}/api/commands`, { headers: this._etagHeaders("commands") });
        if (r.status === 304) return;
        if (r.ok) {
          this._storeETag("commands", r);
          const data = await r.json();
          this.commands = Array.isArray(data) ? data : [];
        }
      } catch {}
    },
    async loadPrompts() {
      try {
        const r = await fetch(`${this.prefix}/api/prompts`, { headers: this._etagHeaders("prompts") });
        if (r.status === 304) return;
        if (r.ok) {
          this._storeETag("prompts", r);
          const data = await r.json();
          this.prompts = Array.isArray(data) ? data : [];
        }
      } catch {}
    },
    async loadResources() {
      try {
        const r = await fetch(`${this.prefix}/api/resources`, { headers: this._etagHeaders("resources") });
        if (r.status === 304) return;
        if (r.ok) {
          this._storeETag("resources", r);
          const data = await r.json();
          this.resources = Array.isArray(data) ? data : [];
        }
      } catch {}
    },
    async loadConfig() {
      try {
        const r = await fetch(`${this.prefix}/api/config`);
        if (r.ok) {
          const data = await r.json();
          this.fileUploadEnabled = !!data.file_upload;
        }
      } catch {}
    },

    // ETag helpers: store the server's ETag per endpoint and send it back
    // as If-None-Match on subsequent requests. On 304 the data hasn't
    // changed — skip parsing entirely.
    _etags: {},
    _etagHeaders(key) {
      const etag = this._etags[key];
      return etag ? { "If-None-Match": etag } : {};
    },
    _storeETag(key, resp) {
      const etag = resp.headers.get("ETag");
      if (etag) this._etags[key] = etag;
    },

    // -- persona helpers ---------------------------------------------------
    get currentPersonaName() {
      const c = this.current;
      if (!c) return "";
      if (!this.personas) return "Default";
      const p = this.personas.find((x) => x.id === (c.persona_id || c.personaId));
      return p ? p.name : "Default";
    },
    get currentModel() {
      const c = this.current;
      return c ? c.model : "";
    },


    // Reference to the last assistant message (or null). Kept for future
    // use; the template currently uses index comparison (idx ===
    // messages.length - 1) for streaming/dots so it survives proxy identity
    // quirks across rapid pushes.
    get lastAssistant() {
      if (!this.messages || !this.messages.length) return null;
      const last = this.messages[this.messages.length - 1];
      return last && last.role === "assistant" ? last : null;
    },

    // -- conversation persistence -----------------------------------------
    readStorage() {
      try {
        return JSON.parse(sessionStorage.getItem("lmchatkit:conversations") || "[]");
      } catch { return []; }
    },
    writeStorage() {
      // Deep clone with runtime-only fields stripped so a page reload
      // starts clean. showThinking is set to true during streaming so
      // the Thinking disclosure auto-opens while reasoning arrives —
      // but persisting it means the block reopens on refresh, which
      // is wrong. Always start closed on load; auto-open only when
      // NEW reasoning arrives in the current session.
      const cleaned = this.conversations.map((c) => ({
        ...c,
        messages: c.messages.map(withoutToolInput),
      }));
      sessionStorage.setItem("lmchatkit:conversations", JSON.stringify(cleaned));
    },
    get current() {
      if (!this.conversations) return null;
      return this.conversations.find((c) => c.id === this.currentId);
    },

    // -- new chat setup: searchable persona + model pickers -------------

    get setupPersonaMatches() {
      if (!this.personas) return [];
      const s = (this.setupPersonaSearch || "").toLowerCase().trim();
      if (!s) return this.personas;
      return this.personas.filter((p) =>
        p.name.toLowerCase().includes(s) ||
        (p.description || "").toLowerCase().includes(s)
      );
    },

    get setupModelMatches() {
      if (!this.models) return [];
      const s = (this.setupModelSearch || "").toLowerCase().trim();
      if (!s) return this.models;
      return this.models.filter((m) =>
        m.id.toLowerCase().includes(s) ||
        (m.provider || "").toLowerCase().includes(s)
      );
    },

    selectSetupPersona(p) {
      this.setupPersonaId = p.id;
      this.setupPersonaOpen = false;
      this.setupPersonaSearch = "";
      // Auto-set model if persona defines one
      if (p.default_model && this.models.some((m) => m.id === p.default_model)) {
        this.setupModel = p.default_model;
        this.setupModelSearch = "";
      }
      // Populate parameter fields from persona's [params] table
      const pp = p.params || {};
      this.setupParams = {
        temperature: pp.temperature != null ? pp.temperature : null,
        top_p: pp.top_p != null ? pp.top_p : null,
        top_k: pp.top_k != null ? pp.top_k : null,
        repeat_penalty: pp.repeat_penalty != null ? pp.repeat_penalty : null,
        context_length: pp.context_length != null ? pp.context_length : null,
        max_tokens: pp.max_tokens != null ? pp.max_tokens : null,
        reasoning_effort: pp.reasoning_effort || "",
      };
    },

    selectSetupModel(m) {
      this.setupModel = m.id;
      this.setupModelOpen = false;
      this.setupModelSearch = "";
    },

    onSetupPersonaKeydown(e) {
      if (!this.setupPersonaOpen) return;
      const matches = this.setupPersonaMatches;
      if (e.key === "ArrowDown") { e.preventDefault(); this.setupPersonaIndex = Math.min(matches.length - 1, this.setupPersonaIndex + 1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); this.setupPersonaIndex = Math.max(0, this.setupPersonaIndex - 1); }
      else if (e.key === "Enter") { e.preventDefault(); const m = matches[this.setupPersonaIndex]; if (m) this.selectSetupPersona(m); }
      else if (e.key === "Escape") { this.setupPersonaOpen = false; }
    },

    onSetupModelKeydown(e) {
      if (!this.setupModelOpen) return;
      const matches = this.setupModelMatches;
      if (e.key === "ArrowDown") { e.preventDefault(); this.setupModelIndex = Math.min(matches.length - 1, this.setupModelIndex + 1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); this.setupModelIndex = Math.max(0, this.setupModelIndex - 1); }
      else if (e.key === "Enter") { e.preventDefault(); const m = matches[this.setupModelIndex]; if (m) this.selectSetupModel(m); }
      else if (e.key === "Escape") { this.setupModelOpen = false; }
    },

    // -- edit conversation modal (title + persona + model + params) -------
    // Opened from the sidebar pencil button. Mirrors the new-chat setup
    // screen so any metadata of an existing chat can be changed without
    // starting over. Saving PATCHes {title, persona_id, model, params}; if
    // the edited conversation is the one currently open, its fields update
    // live (currentModel / currentPersonaName read through current()) so the
    // next send uses them.

    openEdit(c) {
      this.editConvId = c.id;
      this.editTitle = c.title || "";
      this.editModel = c.model || "";
      this.editPersonaId = c.persona_id || "default";
      this.editModelSearch = "";
      this.editModelOpen = false;
      this.editModelIndex = 0;
      this.editPersonaSearch = "";
      this.editPersonaOpen = false;
      this.editPersonaIndex = 0;
      // Seed param fields with the conversation's current params. Missing
      // keys stay null (= "use API default"), matching the setup screen.
      const cp = c.params || {};
      this.editParams = {
        temperature: cp.temperature != null ? cp.temperature : null,
        top_p: cp.top_p != null ? cp.top_p : null,
        top_k: cp.top_k != null ? cp.top_k : null,
        repeat_penalty: cp.repeat_penalty != null ? cp.repeat_penalty : null,
        context_length: cp.context_length != null ? cp.context_length : null,
        max_tokens: cp.max_tokens != null ? cp.max_tokens : null,
        reasoning_effort: cp.reasoning_effort || "",
      };
      this.showEditModal = true;
    },

    get editPersonaMatches() {
      if (!this.personas) return [];
      const s = (this.editPersonaSearch || "").toLowerCase().trim();
      if (!s) return this.personas;
      return this.personas.filter((p) =>
        p.name.toLowerCase().includes(s) ||
        (p.description || "").toLowerCase().includes(s)
      );
    },

    get editModelMatches() {
      if (!this.models) return [];
      const s = (this.editModelSearch || "").toLowerCase().trim();
      if (!s) return this.models;
      return this.models.filter((m) =>
        m.id.toLowerCase().includes(s) ||
        (m.provider || "").toLowerCase().includes(s)
      );
    },

    selectEditPersona(p) {
      this.editPersonaId = p.id;
      this.editPersonaOpen = false;
      this.editPersonaSearch = "";
      // Same behaviour as the setup screen: adopt the persona's default
      // model (if any) and seed the param fields from its [params] table,
      // so editing mirrors creating a conversation against that persona.
      if (p.default_model && this.models.some((m) => m.id === p.default_model)) {
        this.editModel = p.default_model;
        this.editModelSearch = "";
      }
      const pp = p.params || {};
      this.editParams = {
        temperature: pp.temperature != null ? pp.temperature : null,
        top_p: pp.top_p != null ? pp.top_p : null,
        top_k: pp.top_k != null ? pp.top_k : null,
        repeat_penalty: pp.repeat_penalty != null ? pp.repeat_penalty : null,
        context_length: pp.context_length != null ? pp.context_length : null,
        max_tokens: pp.max_tokens != null ? pp.max_tokens : null,
        reasoning_effort: pp.reasoning_effort || "",
      };
    },

    selectEditModel(m) {
      this.editModel = m.id;
      this.editModelOpen = false;
      this.editModelSearch = "";
    },

    onEditPersonaKeydown(e) {
      if (!this.editPersonaOpen) return;
      const matches = this.editPersonaMatches;
      if (e.key === "ArrowDown") { e.preventDefault(); this.editPersonaIndex = Math.min(matches.length - 1, this.editPersonaIndex + 1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); this.editPersonaIndex = Math.max(0, this.editPersonaIndex - 1); }
      else if (e.key === "Enter") { e.preventDefault(); const p = matches[this.editPersonaIndex]; if (p) this.selectEditPersona(p); }
      else if (e.key === "Escape") { this.editPersonaOpen = false; }
    },

    onEditModelKeydown(e) {
      if (!this.editModelOpen) return;
      const matches = this.editModelMatches;
      if (e.key === "ArrowDown") { e.preventDefault(); this.editModelIndex = Math.min(matches.length - 1, this.editModelIndex + 1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); this.editModelIndex = Math.max(0, this.editModelIndex - 1); }
      else if (e.key === "Enter") { e.preventDefault(); const m = matches[this.editModelIndex]; if (m) this.selectEditModel(m); }
      else if (e.key === "Escape") { this.editModelOpen = false; }
    },

    // editEffectiveParams drops null/empty fields from editParams so we don't
    // persist no-op overrides — same convention as the setup screen.
    get editEffectiveParams() {
      const out = {};
      if (!this.editParams) return out;
      for (const [k, v] of Object.entries(this.editParams)) {
        if (v !== null && v !== "" && v !== undefined && !Number.isNaN(v)) {
          out[k] = paramValue(k, v);
        }
      }
      return out;
    },

    async saveEdit() {
      const title = (this.editTitle || "").trim();
      if (!title) return; // server requires a non-empty title
      const id = this.editConvId;
      const model = (this.editModel || "").trim();
      const personaId = (this.editPersonaId || "").trim();
      const params = this.editEffectiveParams;
      // Optimistic local update so the sidebar title + the active chat's
      // persona/model/params reflect immediately. currentPersonaName and
      // currentModel read through current(), and streamTurn pulls params
      // from current().params — so updating the conversation object is
      // enough for the next send to pick up the new values.
      const conv = this.conversations.find((c) => c.id === id);
      if (conv) {
        conv.title = title;
        if (model) conv.model = model;
        if (personaId) conv.persona_id = personaId;
        conv.params = params;
      }
      if (this._serverMode) {
        fetch(`${this.prefix}/api/conversations/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title, model, persona_id: personaId, params }),
        }).catch(() => {});
      } else {
        this.writeStorage();
      }
      this.showEditModal = false;
      this.editConvId = null;
    },

    // Build the effective params map for the conversation: start with persona
    // defaults, override with user-specified values from the setup fields.
    get setupEffectiveParams() {
      const persona = this.personas ? this.personas.find((p) => p.id === this.setupPersonaId) : null;
      const params = {};
      if (persona && persona.params) {
        for (const [k, v] of Object.entries(persona.params)) {
          params[k] = v;
        }
      }
      if (this.setupParams) {
        for (const [k, v] of Object.entries(this.setupParams)) {
          if (v !== null && v !== "" && v !== undefined) {
            params[k] = paramValue(k, v);
          }
        }
      }
      return params;
    },

    newChat() {
      this.cancelToolInputs();
      // Fire-and-forget: newChat is synchronous (many call sites, some of
      // them not worth making async just for this), and the notification
      // still gets its head start over Alpine's own reactive DOM removal
      // either way — see teardownMountedAppViews.
      this.teardownMountedAppViews("conversation_closed");
      this.currentId = null;
      this.messages = [];
      sessionStorage.removeItem("lmchatkit:currentId");
      // Note: autoAllowTools is NOT reset — "Always Allow" is
      // session-global, not per-chat.
      this._applyLastSetup();
    },

    // _applyLastSetup restores the last-used persona + model from this
    // browser session, or falls back to Default (applying its default_model
    // + params if the admin set them). Called from newChat() and from
    // init()'s autoStart path so every new chat starts with sensible
    // defaults instead of a blank model.
    _applyLastSetup() {
      try {
        const saved = JSON.parse(sessionStorage.getItem("lmchatkit:lastSetup") || "null");
        if (saved && this.personas.some((p) => p.id === saved.personaId)) {
          this.selectSetupPersona(
            this.personas.find((p) => p.id === saved.personaId)
          );
          if (saved.model && this.models.some((m) => m.id === saved.model)) {
            this.setupModel = saved.model;
          }
          return;
        }
      } catch {}
      // No saved setup — use Default, apply its default_model + params.
      const dp = this.personas.find((p) => p.id === "default");
      if (dp) this.selectSetupPersona(dp);
    },

    startChat() {
      this.cancelToolInputs();
      // Fire-and-forget — see newChat's identical comment.
      this.teardownMountedAppViews("conversation_closed");
      const id = "c-" + Math.random().toString(36).slice(2, 10);
      const persona = this.personas.find((p) => p.id === this.setupPersonaId) || { id: "default" };
      const conv = {
        id,
        title: "New conversation",
        persona_id: persona.id,
        model: this.setupModel,
        params: this.setupEffectiveParams,
        messages: [],
        created_at: Date.now(),
        updated_at: Date.now(),
      };
      // No system message — the server derives it from the persona
      // on each /api/chat request. The browser never stores or sends
      // system messages.
      // Remember this persona + model for the next new chat in this session.
      sessionStorage.setItem("lmchatkit:lastSetup", JSON.stringify({
        personaId: persona.id,
        model: this.setupModel,
      }));
      this.conversations.unshift(conv);
      this.currentId = id;
      sessionStorage.setItem("lmchatkit:currentId", id);
      this.messages = conv.messages;
      if (!this._serverMode) {
        // sessionStorage mode needs the full conversation (with messages)
        // stored locally — server mode saves via persist() on first send.
        this.writeStorage();
      }
      this.$nextTick(() => this._ref("composer") && this._ref("composer").focus());
    },

    async loadConversation(id) {
      this.cancelToolInputs();
      // Observing a conversation clears its unread indicator (unread is
      // session-only; this is the only place it's cleared).
      const observed = this.conversations.find((c) => c.id === id);
      if (observed) observed.unread = false;

      // Only an actual switch away from the current conversation destroys
      // its mounted views (id === this.currentId, or currentId unset on
      // first load, means nothing needs tearing down). Awaited — this
      // function is already async, so honoring the spec's "SHOULD wait for
      // a response before tearing down" costs nothing extra here.
      if (id !== this.currentId) await this.teardownMountedAppViews("conversation_switched");

      if (this._serverMode) {
        try {
          const r = await fetch(`${this.prefix}/api/conversations/${id}`);
          if (!r.ok) return;
          const data = await r.json();
          this.currentId = id;
          sessionStorage.setItem("lmchatkit:currentId", id);
          this.messages = this.normalizeMessages(data.messages);
          this.hydrateAppViews();
          this._scrollAfterLoad();
          this.focusComposer();
        } catch {}
      } else {
        const c = this.conversations.find((x) => x.id === id);
        if (!c) return;
        this.currentId = id;
        sessionStorage.setItem("lmchatkit:currentId", id);
        this.messages = c.messages;
        this.hydrateAppViews();
        this._scrollAfterLoad();
        this.focusComposer();
      }
    },

    // _scrollAfterLoad scrolls to the bottom after loading a conversation.
    // requestAnimationFrame runs AFTER all microtasks (Alpine's x-for and
    // x-html effects) have flushed, so scrollHeight reflects the fully
    // rendered messages. A second rAF catches any late layout, and a
    // 150ms timeout catches images / code highlighting that lands later.
    _scrollAfterLoad() {
      requestAnimationFrame(() => {
        this.jumpToBottom();
        requestAnimationFrame(() => this.jumpToBottom());
      });
      setTimeout(() => this.jumpToBottom(), 150);
    },

    deleteCurrent() {
      if (!this.currentId) return;
      this.deleteConversation(this.currentId);
    },

    // deleteConversation opens the confirmation modal. The actual delete
    // happens in confirmDeleteChat when the user clicks Delete.
    deleteConversation(id) {
      if (!id) return;
      this.deleteChatTarget = id;
      this.showDeleteChatModal = true;
    },

    // confirmDeleteChat performs the deletion after the user confirms.
    confirmDeleteChat() {
      const id = this.deleteChatTarget;
      if (!id) return;
      this.showDeleteChatModal = false;
      this.deleteChatTarget = null;
      if (this._serverMode) {
        // Update the sidebar immediately rather than waiting for the
        // conversation_deleted SSE to loop back through the server — the
        // event also refreshes other tabs, but the deleting tab should not
        // depend on that round trip (and can race it).
        this.conversations = this.conversations.filter((c) => c.id !== id);
        fetch(`${this.prefix}/api/conversations/${id}`, { method: "DELETE" }).catch(() => {});
      } else {
        this.conversations = this.conversations.filter((c) => c.id !== id);
        this.writeStorage();
      }
      if (id === this.currentId) {
        // Fire-and-forget — see newChat's identical comment.
        this.teardownMountedAppViews("conversation_deleted");
        this.currentId = null;
        sessionStorage.removeItem("lmchatkit:currentId");
        this.messages = [];
      }
    },

    // renameConversation sends a title-only PATCH to the server and
    // updates the local sidebar immediately. The server broadcasts a
    // conversation_renamed SSE so other tabs pick up the new title.
    renameConversation(id, title) {
      title = (title || "").trim();
      if (!title) return;
      const conv = this.conversations.find((c) => c.id === id);
      if (conv) conv.title = title;
      if (this._serverMode) {
        fetch(`${this.prefix}/api/conversations/${id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title }),
        }).catch(() => {});
      } else {
        this.writeStorage();
      }
    },

    persist() {
      const c = this.current;
      if (!c) return;
      if (this._serverMode) {
        const conv = {
          id: c.id,
          title: c.title,
          persona_id: c.persona_id,
          model: c.model,
          params: c.params,
          created_at: c.created_at || Date.now(),
          updated_at: Date.now(),
          messages: this.messages.map(withoutToolInput),
        };
        // Update the local summary in-place.
        c.title = conv.title;
        c.updated_at = conv.updated_at;
        if (!c.persona_id) c.persona_id = conv.persona_id;
        if (!c.model) c.model = conv.model;
        // Tag this save so our own SSE event is ignored (prevents
        // loadConversationList from replacing the conversations array
        // with summaries mid-turn, which could lose unsaved data).
        this._lastSavedId = c.id;
        this._lastSavedAt = Date.now();
        fetch(`${this.prefix}/api/conversations/${c.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(conv),
        }).catch(() => {});
      } else {
        c.messages = this.messages;
        this.writeStorage();
      }
    },

    // -- send / stream -----------------------------------------------------
    // Composer keydown handler. Plain Enter submits. Shift+Enter inserts a
    // newline (the browser default — we deliberately do NOT use Alpine's
    // `.prevent` modifier on @keydown.enter, because that would also eat
    // Shift+Enter and IME-composition Enter). Enter during IME composition
    // (e.g. CJK input methods) is left alone so the user can confirm the
    // composed character — otherwise the textarea would submit instead of
    // confirming and the placeholder / input state would garble.
    onEnter(e) {
      if (this.slashOpen) {
        e.preventDefault();
        this.selectSlashCommand(this.slashMatches[this.slashIndex]);
        return;
      }
      if (this.promptMenuOpen) {
        e.preventDefault();
        const m = this.promptMenuMatches[this.promptMenuIndex];
        if (m) this.selectPromptFromMenu(m);
        return;
      }
      if (this.resourceMenuOpen) {
        e.preventDefault();
        const m = this.resourceMenuMatches[this.resourceMenuIndex];
        if (m) this.selectResourceFromMenu(m);
        return;
      }
      if (e.isComposing) return;
      if (e.shiftKey) return;
      e.preventDefault();
      this.send();
    },

    // -- input history (shell-style Up/Down) -----------------------------
    onArrowUp(e) {
      if (this.slashOpen) { e.preventDefault(); this.slashIndex = Math.max(0, this.slashIndex - 1); return; }
      if (this.promptMenuOpen) { e.preventDefault(); this.promptMenuIndex = Math.max(0, this.promptMenuIndex - 1); return; }
      if (this.resourceMenuOpen) { e.preventDefault(); this.resourceMenuIndex = Math.max(0, this.resourceMenuIndex - 1); return; }
      if (!this.shouldNavigateHistory("up", e.target)) return;
      e.preventDefault();
      this.navigateHistory("up");
    },
    onArrowDown(e) {
      if (this.slashOpen) { e.preventDefault(); this.slashIndex = Math.min(this.slashMatches.length - 1, this.slashIndex + 1); return; }
      if (this.promptMenuOpen) { e.preventDefault(); this.promptMenuIndex = Math.min(this.promptMenuMatches.length - 1, this.promptMenuIndex + 1); return; }
      if (this.resourceMenuOpen) { e.preventDefault(); this.resourceMenuIndex = Math.min(this.resourceMenuMatches.length - 1, this.resourceMenuIndex + 1); return; }
      if (!this.shouldNavigateHistory("down", e.target)) return;
      e.preventDefault();
      this.navigateHistory("down");
    },

    shouldNavigateHistory(direction, textarea) {
      const { selectionStart, selectionEnd, value } = textarea;
      // Skip when the user has a selection — they're moving the caret, not
      // browsing history.
      if (selectionStart !== selectionEnd) return false;
      const lines = value.split("\n");
      const beforeCursor = value.substring(0, selectionStart);
      const currentLineIndex = beforeCursor.split("\n").length - 1;
      if (direction === "up") {
        // Only navigate when the caret sits on the first line.
        return currentLineIndex === 0;
      }
      // Down: only when on the last line.
      return currentLineIndex === lines.length - 1;
    },

    navigateHistory(direction) {
      if (this.inputHistory.length === 0) return;
      if (direction === "up") {
        if (this.historyIndex === -1) {
          // First Up press: snapshot what they had so Down-past-newest
          // restores it, then jump to the most recent entry.
          this.partialDraft = this.draft;
          this.historyIndex = this.inputHistory.length - 1;
        } else if (this.historyIndex > 0) {
          this.historyIndex--;
        } else {
          // Already at oldest — clamp so we don't wrap.
          return;
        }
        this.draft = this.inputHistory[this.historyIndex];
      } else {
        if (this.historyIndex === -1) return;
        if (this.historyIndex < this.inputHistory.length - 1) {
          this.historyIndex++;
          this.draft = this.inputHistory[this.historyIndex];
        } else {
          // Down past newest: exit history, restore the in-flight draft.
          this.historyIndex = -1;
          this.draft = this.partialDraft;
        }
      }
      // Move caret to the end so a follow-up Up/Down continues from the
      // expected position.
      this.$nextTick(() => {
        const el = this._ref("composer");
        if (el) {
          el.selectionStart = el.selectionEnd = el.value.length;
          this.autosize();
        }
      });
    },

    async send() {
      const draft = this.draft.trim();
      if ((!draft && this.attachments.length === 0) || this.streaming) return;
      // A tool is waiting for an answer: the conversation can't move on yet.
      if (this.hasOpenToolInput()) return;

      if (draft) this.recordInputHistory(draft);

      // Built-in meta commands (don't go to the model directly)
      if (draft === "/list-prompts") {
        this.draft = "";
        this.renderInfoCard("prompts", "Available MCP Prompts",
          (this.prompts || []).map((p) => ({
            name: "/" + p.name + (p.arguments && p.arguments.length ? " " + p.arguments.map(a => a.name + (a.required ? "*" : "")).join(" ") : ""),
            description: p.description || "",
          })));
        return;
      }
      if (draft === "/list-resources") {
        this.draft = "";
        this.renderInfoCard("resources", "Available MCP Resources",
          (this.resources || []).map((r) => ({
            name: r.uri,
            description: r.name || "",
            args: r.template ? "(template)" : "",
          })));
        return;
      }
      if (draft === "/compact") {
        this.draft = "";
        await this.compactConversation();
        return;
      }

      // File-based slash commands + MCP prompts share the /namespace.
      // File commands are checked first; if no match, fall through to MCP
      // prompts. Both are handled inside handleSlash.
      if (draft.startsWith("/")) {
        this.draft = "";
        const handled = await this.handleSlash(draft);
        if (handled) {
          return;
        }
      }

      // Normal message — @resource URIs in the text are resolved
      // server-side. The browser sends the text as-is; the server
      // reads the resources and builds content blocks. No client-side
      // fetch or attachment handling needed.
      //
      // When attachments are present, build an OpenAI-style content array
      // with image_url blocks for images and text blocks for text files,
      // followed by the user's text message.
      let content;
      const pending = this.attachments.splice(0);
      if (pending.length > 0) {
        const blocks = [];
        for (const att of pending) {
          if (att.mime_type.startsWith("image/")) {
            blocks.push({ type: "image_url", image_url: { url: att.data_url } });
          } else {
            // Non-image files: include as text with a label.
            // Strip the data URL prefix to get raw base64, then decode.
            const b64 = att.data_url.replace(/^data:[^;]+;base64,/, "");
            let text;
            try { text = atob(b64); } catch { text = "[binary file: " + att.name + "]"; }
            blocks.push({ type: "text", text: "File " + att.name + ":\n" + text });
          }
        }
        if (draft) {
          blocks.push({ type: "text", text: draft });
        }
        content = blocks;
      } else {
        content = draft;
      }
      const msg = { id: "msg-" + (++_msgSeq), role: "user", content };
      this.messages.push(msg);
      this.draft = "";
      const c = this.current;
      if (c && c.title === "New conversation") {
        c.title = draft ? draft.slice(0, 50) : (pending.length ? pending[0].name : "New conversation");
      }
      this.jumpToBottom();
      this.persist();
      await this.streamTurn();
    },

    // renderInfoCard pushes a synthetic assistant message with an `info`
    // object instead of text content. The template renders info cards
    // specially (no markdown, just a formatted list).
    renderInfoCard(kind, title, items) {
      this.messages.push({
        id: "msg-" + (++_msgSeq),
        role: "assistant",
        content: "",
        info: { kind, title, items },
      });
      this.jumpToBottom();
      this.persist();
    },

    // recordInputHistory appends to the shared input history. Consecutive
    // duplicates collapse (the prior occurrence is removed first), and the
    // list is capped at 50 entries so it stays useful after long sessions.
    recordInputHistory(message) {
      const idx = this.inputHistory.indexOf(message);
      if (idx > -1) this.inputHistory.splice(idx, 1);
      this.inputHistory.push(message);
      if (this.inputHistory.length > 50) {
        this.inputHistory = this.inputHistory.slice(-50);
      }
      this.historyIndex = -1;
      this.partialDraft = "";
      try {
        sessionStorage.setItem("lmchatkit:inputHistory", JSON.stringify(this.inputHistory));
      } catch {}
    },

    // --- File upload helpers ---
    // pickFiles opens a native file picker. Accepted files are uploaded to
    // the server which returns base64 data URLs. Multiple files supported.
    pickFiles() {
      const input = document.createElement("input");
      input.type = "file";
      input.multiple = true;
      input.accept = "image/*,.pdf,.txt,.md,.csv,.json,.xml,.html";
      input.onchange = async () => {
        if (!input.files || !input.files.length) return;
        await this.uploadFiles(input.files);
      };
      input.click();
    },

    // handleFileDrop processes files from a drag-and-drop event.
    async handleFileDrop(e) {
      if (!this.fileUploadEnabled) return;
      e.preventDefault();
      const files = e.dataTransfer?.files;
      if (!files || !files.length) return;
      await this.uploadFiles(files);
    },

    // handleFilePaste processes pasted images from clipboard.
    async handleFilePaste(e) {
      if (!this.fileUploadEnabled) return;
      const items = e.clipboardData?.items;
      if (!items) return;
      const files = [];
      for (const item of items) {
        if (item.kind === "file") {
          const f = item.getAsFile();
          if (f) files.push(f);
        }
      }
      if (files.length > 0) {
        e.preventDefault();
        await this.uploadFiles(files);
      }
    },

    // uploadFiles sends files to POST /api/upload and appends results to
    // the attachments array.
    async uploadFiles(fileList) {
      const formData = new FormData();
      for (const f of fileList) {
        formData.append("file", f);
      }
      try {
        const r = await fetch(`${this.prefix}/api/upload`, {
          method: "POST",
          body: formData,
        });
        if (!r.ok) {
          const err = await r.json().catch(() => ({ error: "upload failed" }));
          console.warn("upload failed:", err.error || r.status);
          return;
        }
        const data = await r.json();
        if (data.files) {
          for (const f of data.files) {
            this.attachments.push({
              name: f.name,
              mime_type: f.mime_type,
              data_url: f.data_url,
              size: f.size,
            });
          }
        }
      } catch (e) {
        console.warn("upload error:", e.message);
      }
    },

    removeAttachment(idx) {
      this.attachments.splice(idx, 1);
    },

    // _withAppModelContext appends the pending ui/update-model-context
    // payloads (stored by the view bridge, latest-per-view) to the outgoing
    // turn as one synthetic user message, then clears them — per the
    // extension spec the host SHOULD hand the context to the model in future
    // turns, MAY defer until the next user message, and SHOULD send only the
    // latest update per view when several arrive in between. The message is
    // deliberately NOT pushed onto this.messages: it's model context, not
    // conversation history — it isn't rendered and isn't persisted, and it's
    // sent exactly once.
    _withAppModelContext(outgoing) {
      const updates = this._appModelContext || {};
      this._appModelContext = {};
      const texts = [];
      for (const callId of Object.keys(updates)) {
        const p = updates[callId] || {};
        const blocks = [];
        if (Array.isArray(p.content)) {
          for (const b of p.content) {
            if (b && b.type === "text" && typeof b.text === "string") {
              blocks.push(b.text);
            } else if (b) {
              blocks.push(JSON.stringify(b));
            }
          }
        }
        if (p.structuredContent !== undefined && p.structuredContent !== null) {
          blocks.push(JSON.stringify(p.structuredContent));
        }
        const text = blocks.join("\n").trim();
        if (text) texts.push(text);
      }
      if (!texts.length) return outgoing;
      return outgoing.concat([{
        id: "msg-appctx-" + (++_msgSeq),
        role: "user",
        content: "[context updated by an app view]\n" + texts.join("\n\n"),
      }]);
    },

    async streamTurn() {
      this._turnCancelled = false;
      this.streaming = true;
      // Start the follow timer — continuously scrolls to the bottom every
      // 50ms so streaming text, thinking blocks and tool cards stay in
      // view. The first scroll is immediate (the empty bubble's bouncing
      // dots are visible right away).
      this._startFollow();
      // Push the empty assistant bubble BEFORE issuing the fetch. Knot does
      // this and it's the difference between "model takes 10s to load in
      // LM Studio, user sees a white square with no feedback" and "user
      // sees bouncing dots the instant they hit enter". The dots render
      // inside this empty bubble (gated on !m.content) until the first
      // delta arrives; if the fetch fails we put an error message into
      // this same bubble rather than spawning a new one.
      this.messages.push({
        id: "msg-" + (++_msgSeq), role: "assistant",
        content: "",
        thinking: "",
        showThinking: false,
        tool_calls: [],
      });
      // _startFollow already scrolled — no separate jumpToBottom needed.
      const reactiveAssistant = this.messages[this.messages.length - 1];
      // Per-turn state for <think>-tag buffering (some open-source models
      // embed reasoning inline in content rather than via reasoning_content).
      let inThinkTag = false;
      let tagBuffer = "";
      // Track open code fences so we can close them at stream end if the
      // model left one dangling — otherwise the markdown renderer would
      // treat the rest of the message (or the next message) as code.
      let openCodeFences = 0;
      try {
        const persona = this.personas.find((p) => p.id === this.current?.persona_id);
        const params = this.current?.params || (persona && persona.params) || {};

        this.abortController = new AbortController();

        const r = await fetch(`${this.prefix}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: this.currentModel,
            persona_id: this.current?.persona_id || "",
            // _withAppModelContext defers any pending ui/update-model-context
            // payloads into exactly this turn (see its comment).
            messages: this._withAppModelContext(this.messages.slice(0, -1)),
            params,
          }),
          signal: this.abortController.signal,
        });
        if (!r.ok) {
          const err = await r.json().catch(() => ({ error: "request failed" }));
          reactiveAssistant.content = "[error] " + (err.error || r.status);
          this.persist();
          return;
        }

        await this.readSSE(r, (ev) => {
          if (ev.type === "reasoning") {
            // Dedicated reasoning channel (OpenAI o1-style via
            // delta.reasoning_content, or hosts that pre-split it).
            reactiveAssistant.thinking += ev.reasoning;
            // Auto-expand the thinking panel as soon as the first chunk
            // arrives so the user sees the model reason in real time. They
            // can collapse it manually after.
            reactiveAssistant.showThinking = true;
            this._followTick();
          } else if (ev.type === "delta") {
            // Buffer-then-route so <think> tags split across deltas still
            // parse correctly. Same algorithm as knot.
            tagBuffer += ev.delta;
            // Count code fences so we know if one is left open at end.
            openCodeFences += (ev.delta.match(/```/g) || []).length;

            while (tagBuffer) {
              if (inThinkTag) {
                const closeIdx = tagBuffer.indexOf("</think>");
                if (closeIdx === -1) {
                  reactiveAssistant.thinking += tagBuffer;
                  reactiveAssistant.showThinking = true;
                  tagBuffer = "";
                  break;
                }
                reactiveAssistant.thinking += tagBuffer.substring(0, closeIdx);
                reactiveAssistant.showThinking = true;
                tagBuffer = tagBuffer.substring(closeIdx + "</think>".length);
                inThinkTag = false;
              } else {
                const openIdx = tagBuffer.indexOf("<think>");
                if (openIdx === -1) {
                  reactiveAssistant.content += tagBuffer;
                  tagBuffer = "";
                  break;
                }
                reactiveAssistant.content += tagBuffer.substring(0, openIdx);
                tagBuffer = tagBuffer.substring(openIdx + "<think>".length);
                inThinkTag = true;
              }
            }
            this._followTick();
          } else if (ev.type === "tool_call" && ev.tool_call) {
            // Auto-allow if the user previously chose "Always Allow" for this
            // tool in this conversation. Otherwise mark pending so the
            // approval card renders at the bottom of the bubble. A call the
            // server marks always_confirm (a destructive tool) is never
            // auto-allowed, whatever the always-allow list holds.
            // A call through execute_tool is allowed by the tool it wraps,
            // so "Always Allow" on one wrapped tool never covers the others.
            const alwaysConfirm = !!ev.always_confirm;
            const args = safeParseArgs(ev.tool_call.arguments);
            const allowName = hostToolNameFor({ name: ev.tool_call.name, arguments: args });
            const approved = !alwaysConfirm && this.autoAllowTools.includes(allowName);
            reactiveAssistant.tool_calls.push({
              id: ev.tool_call.id,
              name: ev.tool_call.name,
              arguments: args,
              approval: approved ? "approved" : "pending",
              auto: approved,
              always_confirm: alwaysConfirm,
            });
            // A pending call renders an approval prompt — force it into
            // view immediately (the follow timer may not have ticked yet).
            // Auto-approved calls are just content; the timer handles them.
            if (!approved) {
              this.jumpToBottom();
            }
          } else if (ev.type === "done") {
            // Tools/prompts/resources changes are pushed via SSE events
            // (subscribeToEvents). In sessionStorage mode without SSE,
            // they refresh on page reload — acceptable since sessionStorage
            // is ephemeral.
          } else if (ev.type === "error") {
            reactiveAssistant.content += `[stream error] ${ev.error}`;
          }
        });

        // Flush any tail still in the tag buffer (model ended mid-tag).
        if (tagBuffer) {
          if (inThinkTag) {
            reactiveAssistant.thinking += tagBuffer;
            reactiveAssistant.showThinking = true;
          } else {
            reactiveAssistant.content += tagBuffer;
          }
          tagBuffer = "";
        }

        // Unclosed code fence at end of stream: append a closing fence so
        // the markdown renderer doesn't paint the rest of the transcript
        // as code. Same fix as knot.
        if (openCodeFences % 2 !== 0) {
          reactiveAssistant.content += "\n```";
        }

        // If the stream ended with no usable content (error or empty), the
        // assistant bubble must not be stripped or left blank — stripping it
        // leaves back-to-back user messages in history, which many providers
        // reject on the next turn. Replace the error/empty content with a
        // neutral placeholder so the conversation stays structurally valid.
        const isErrorResponse = reactiveAssistant.content.startsWith("[stream error]") ||
          reactiveAssistant.content.startsWith("[error]");
        const hasRealContent = reactiveAssistant.content && !isErrorResponse;
        const hasToolCalls = reactiveAssistant.tool_calls.length > 0;

        if (!hasRealContent && !hasToolCalls) {
          reactiveAssistant.content = "(No response was received from the model.)";
          // Neutralise image content in the preceding user message so it
          // doesn't keep poisoning every subsequent turn. The model couldn't
          // process the image (e.g. unsupported format like SVG), and leaving
          // it in history causes every future request to fail the same way.
          // Text blocks are preserved; only image_url blocks are replaced.
          const userIdx = this.messages.length - 2;
          if (userIdx >= 0 && this.messages[userIdx] &&
              this.messages[userIdx].role === "user" &&
              Array.isArray(this.messages[userIdx].content)) {
            this.messages[userIdx].content = this.messages[userIdx].content.map((part) =>
              part.type === "image_url"
                ? { type: "text", text: "[image removed]" }
                : part
            );
          }
        }

        // If every tool call was auto-approved (or there are none), continue
        // the turn automatically. Otherwise the inline approval buttons will
        // call approveToolCall/denyToolCall, which execute the tool and then
        // resume the turn.
        const pending = reactiveAssistant.tool_calls.some((c) => c.approval === "pending");
        if (!pending) {
          for (const call of reactiveAssistant.tool_calls) {
            if (this._turnCancelled) break;
            if (call.approval === "approved" && !call.executed) {
              await this.executeToolCall(call);
            }
          }
          if (reactiveAssistant.tool_calls.length > 0 && !this._turnCancelled) {
            await this.streamTurn();
          }
        }
        this.persist();
      } catch (e) {
        // AbortError is expected when the user hits Cancel — don't surface
        // it as an error, just leave whatever content streamed so far.
        if (e && e.name === "AbortError") {
          this.persist();
        } else {
          reactiveAssistant.content = "[error] " + e.message;
          this.persist();
        }
      } finally {
        this.streaming = false;
        this._stopFollow();
        this.abortController = null;
        // Safety-net persist: guarantees the full conversation (including
        // the last assistant response) is saved even if earlier persist
        // calls raced with SSE-driven list refreshes.
        this.persist();
        // Don't steal focus from the Allow button when there's a pending
        // tool approval — the user needs to confirm it (Enter = Allow).
        if (!this.hasPendingToolApprovals()) this.focusComposer();
      }
    },

    // compactConversation sends the entire conversation to the LLM with a
    // summarization prompt, then replaces the message history with the
    // resulting summary. This reduces context window usage for long
    // conversations while preserving important details.
    //
    // The compacted result keeps:
    //   1. The original persona system prompt (so the model keeps its role)
    //   2. A new system message with the summary (hidden from the UI via
    //      role:"system" — the template skips system messages)
    //   3. An info card showing what was compacted (visible to the user)
    async compactConversation() {
      if (this.streaming) return;
      const conversational = this.messages.filter((m) => !m.info);
      if (conversational.length < 2) {
        this.renderInfoCard("info", "Nothing to Compact",
          [{ name: "Need at least 2 messages", description: "Compaction is useful for longer conversations." }]);
        return;
      }

      // Pack the entire conversation into a single user message so the
      // model treats this as a summarization task, NOT a live conversation
      // to continue. Passing messages as separate user/assistant turns
      // causes the model to respond to the last message rather than
      // summarize — and it can run for thousands of tokens.
      const extractText = (content) => {
        if (typeof content === "string") return content;
        if (Array.isArray(content)) return content.map((b) => b.text || "").join("");
        return "";
      };
      const transcript = conversational.map((m) => {
        const label = m.role === "user" ? "User" : "Assistant";
        return `[${label}]: ${extractText(m.content)}`;
      }).join("\n\n");

      const compactPrompt =
        "Summarize the following conversation concisely (200-500 words). " +
        "Preserve key decisions, code snippets, file paths, URLs, and unresolved " +
        "questions. Omit pleasantries and small talk. The summary must be " +
        "detailed enough to continue the conversation seamlessly.";

      // Pack prompt + transcript into a single user message. The server
      // injects the persona's system prompt — we don't send system messages.
      const compactMessages = [
        { role: "user", content: compactPrompt + "\n\nSummarize this conversation:\n\n" + transcript },
      ];

      // Push an empty assistant bubble so the loading dots have somewhere
      // to render. This bubble is replaced when compaction completes.
      this.messages.push({
        id: "msg-" + (++_msgSeq), role: "assistant",
        content: "", thinking: "", tool_calls: [],
      });
      const compactingBubble = this.messages[this.messages.length - 1];

      this.streaming = true;
      this._startFollow();
      this.abortController = new AbortController();

      try {
        const r = await fetch(`${this.prefix}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: this.currentModel,
            messages: compactMessages,
            tools: [],
            params: this.current?.params || {},
          }),
          signal: this.abortController.signal,
        });

        if (!r.ok) {
          // Remove the temporary bubble before showing the error card.
          const idx = this.messages.indexOf(compactingBubble);
          if (idx >= 0) this.messages.splice(idx, 1);
          const err = await r.json().catch(() => ({ error: "compaction failed" }));
          this.renderInfoCard("error", "Compaction Failed",
            [{ name: err.error || "Unknown error", description: "" }]);
          return;
        }

        let summary = "";
        await this.readSSE(r, (ev) => {
          if (ev.type === "delta") {
            summary += ev.delta;
          } else if (ev.type === "error") {
            summary = "";
          }
        });

        if (!summary.trim()) {
          const idx = this.messages.indexOf(compactingBubble);
          if (idx >= 0) this.messages.splice(idx, 1);
          this.renderInfoCard("error", "Compaction Failed",
            [{ name: "Empty summary returned", description: "" }]);
          return;
        }

        const oldCount = this.messages.length - 1; // exclude the temp bubble

        // Replace messages with just the summary. The system prompt is
        // not stored — the server derives it from the persona on each
        // request, so compaction doesn't need to touch it. Already async
        // (this whole function just waited on the summarization request),
        // so awaiting here costs nothing extra.
        await this.teardownMountedAppViews("conversation_compacted");
        this.messages = [{
          id: "msg-" + (++_msgSeq),
          role: "assistant",
          content: summary,
          thinking: "",
          tool_calls: [],
        }];
        // The info card tells the user what happened — the assistant
        // message itself is just the raw summary so the model sees clean
        // context, not meta-commentary about compaction.
        this.renderInfoCard("compact", "Conversation Compacted",
          [{ name: oldCount + " messages \u2192 summary", description: "Context reduced. The model retains the key details above." }]);
      } catch (e) {
        // Clean up the temporary bubble on any error.
        const idx = this.messages.indexOf(compactingBubble);
        if (idx >= 0) this.messages.splice(idx, 1);
        if (e && e.name === "AbortError") return;
        this.renderInfoCard("error", "Compaction Failed",
          [{ name: (e && e.message) || "Unknown error", description: "" }]);
      } finally {
        this.streaming = false;
        this._stopFollow();
        this.abortController = null;
        this.persist();
        this.focusComposer();
      }
    },

    // cancelStream aborts the in-flight chat request. The fetch's promise
    // rejects with an AbortError which streamTurn catches and treats as a
    // non-error — partial content already streamed stays in place.
    cancelStream() {
      if (this.abortController) {
        this.abortController.abort();
        this.abortController = null;
      }
      // Cancel ends the turn: no further tool calls, no follow-up request.
      this._turnCancelled = true;
      this.cancelToolInputs();
    },

    async readSSE(response, onEvent) {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf("\n\n")) >= 0) {
          const chunk = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          for (const line of chunk.split("\n")) {
            if (!line.startsWith("data:")) continue;
            const payload = line.slice(5).trim();
            if (!payload) continue;
            try { onEvent(JSON.parse(payload)); } catch {}
          }
        }
      }
    },

    // -- tool-call confirmation -------------------------------------------
    // approveToolCall fires when the user clicks Allow or Always Allow on
    // an inline tool-call card. `always` records the tool in the session's
    // auto-allow set so future calls to the same tool skip the prompt —
    // except for a call marked always_confirm (a destructive tool), which
    // is approved this once and never remembered, whatever the card offered.
    async approveToolCall(call, always) {
      if (call.approval !== "pending") return;
      const allowName = hostToolNameFor(call);
      if (always && !call.always_confirm && !this.autoAllowTools.includes(allowName)) {
        this.autoAllowTools.push(allowName);
        sessionStorage.setItem("lmchatkit:autoAllow", JSON.stringify(this.autoAllowTools));
      }
      call.approval = "approving";
      await this.executeToolCall(call);
      await this.maybeResumeAfterApproval();
    },

    async denyToolCall(call) {
      if (call.approval !== "pending") return;
      call.approval = "denying";
      call.result = "Denied by user";
      // The tool message content is what the model sees. Be explicit so
      // the LLM understands this is a hard "no" and doesn't retry.
      const denyMsg = "The user denied this tool call. Do not attempt to call '" + call.name + "' again. " +
        "Ask the user how they would like to proceed, or continue with an alternative approach.";
      this.messages.push({
        id: "msg-" + (++_msgSeq), role: "tool",
        tool_call_id: call.id,
        tool_name: call.name,
        content: denyMsg,
      });
      call.approval = "denied";
      this.persist();
      this.jumpToBottom();
      await this.maybeResumeAfterApproval();
    },

    // maybeResumeAfterApproval checks whether the most recent assistant
    // message has any tool calls still awaiting user action. If not, the
    // turn continues: reset the auto-scroll flag (so the follow-up is
    // visible even if the user scrolled while reading the approval card)
    // and stream the next assistant response.
    //
    // IMPORTANT: we search BACKWARDS through messages for the last
    // assistant message — by this point tool-result messages have been
    // appended after it, so checking messages[length-1] would miss it.
    // Without this lookup the model never sees the tool result and stays
    // silent after the user clicks Allow.
    async maybeResumeAfterApproval() {
      let lastAssistant = null;
      for (let i = this.messages.length - 1; i >= 0; i--) {
        if (this.messages[i].role === "assistant") {
          lastAssistant = this.messages[i];
          break;
        }
      }
      if (!lastAssistant) return;
      const stillPending = lastAssistant.tool_calls.some(
        (c) => c.approval === "pending" || c.approval === "approving" || c.approval === "denying"
      );
      if (stillPending) return;
      // streamTurn's _startFollow() will re-arm follow and scroll.
      await this.streamTurn();
    },

    // -- tool questions (MCP elicitation) ----------------------------------
    // askToolInput shows a tool's questions as a form on its call's card
    // (call.input, rendered by the template) and resolves with the answers,
    // keyed as the tool asked: { action: "accept", content } from Submit,
    // { action: "decline" } from Decline, { action: "cancel" } when the turn
    // is cancelled.
    askToolInput(call, need, opts = {}) {
      const token = "lmchatkit-input-" + (++_toolInputSeq);
      const requests = (need && need.requests) || {};
      const questions = Object.keys(requests).sort().map((key) => ({
        key,
        message: (requests[key] && requests[key].message) || "",
        fields: toolInputFields(requests[key] && requests[key].requested_schema),
      }));
      const values = {};
      for (const q of questions) {
        values[q.key] = {};
        for (const f of q.fields) {
          const typed = opts.values && opts.values[q.key] ? opts.values[q.key][f.name] : undefined;
          const start = typed !== undefined ? typed : f.initial;
          values[q.key][f.name] = Array.isArray(start) ? [...start] : start;
        }
      }
      return new Promise((resolve) => {
        _toolInputResolvers.set(token, { call, resolve });
        call.input = { token, questions, values, error: opts.error || "", errorField: "" };
        this.jumpToBottom();
      });
    },

    submitToolInput(call) {
      const input = call.input;
      if (!input) return;
      const responses = {};
      for (const q of input.questions) {
        const content = {};
        for (const f of q.fields) {
          const checked = toolInputValue(f, input.values[q.key][f.name]);
          if (checked.error) {
            this.showToolInputError(input, checked.error, q, f);
            return;
          }
          if (checked.value !== undefined) content[f.name] = checked.value;
        }
        responses[q.key] = { action: "accept", content };
      }
      this.finishToolInput(call, responses);
    },

    // showToolInputError marks the field and announces the error. It is
    // cleared first so the same message, said again, is announced again.
    showToolInputError(input, message, q, f) {
      input.error = "";
      input.errorField = q.key + "/" + f.name;
      const show = () => {
        input.error = message;
        const qi = input.questions.indexOf(q);
        const fi = q.fields.indexOf(f);
        const el = typeof document !== "undefined" && document.getElementById
          ? document.getElementById(input.token + "-" + qi + "-" + fi) : null;
        if (el && el.focus) el.focus();
      };
      if (typeof this.$nextTick === "function") this.$nextTick(show);
      else show();
    },

    declineToolInput(call) {
      this.answerToolInputWith(call, "decline");
    },

    answerToolInputWith(call, action) {
      if (!call.input) return;
      const responses = {};
      for (const q of call.input.questions) responses[q.key] = { action };
      this.finishToolInput(call, responses);
    },

    finishToolInput(call, responses) {
      const token = call.input && call.input.token;
      const entry = token && _toolInputResolvers.get(token);
      this._lastToolInputValues = call.input ? call.input.values : null;
      _toolInputResolvers.delete(token);
      delete call.input;
      if (entry) entry.resolve(responses);
      // The form is gone: keep keyboard focus somewhere sensible.
      if (typeof this.focusComposer === "function") this.focusComposer();
    },

    // hasOpenToolInput reports a tool question waiting for the person.
    hasOpenToolInput() {
      return _toolInputResolvers.size > 0;
    },

    // cancelToolInputs answers every open question form with cancel (the
    // person cancelled the turn).
    cancelToolInputs() {
      for (const { call, resolve } of [..._toolInputResolvers.values()]) {
        if (call.input) {
          this.answerToolInputWith(call, "cancel");
        } else {
          resolve({});
        }
      }
      _toolInputResolvers.clear();
    },

    // executeToolCall runs the tool via /api/tools/call and appends a tool
    // message recording the result (for the model's context next turn).
    // Also stashes the result on the call object as `call.result` so the
    // template can render the call and its output together inside the
    // collapsible "Tool calls" block — without that, the result would
    // float as a separate tool-role bubble below the assistant message
    // and lose its association with the call that produced it.
    // Idempotent via the call.executed flag so accidental double-clicks
    // don't double-execute.
    async executeToolCall(call) {
      if (call.executed) return;
      call.executed = true;
      // running drives the inline "running" animation in the template so a
      // slow tool call is visibly in progress instead of looking dead. It
      // stays true across both success and error paths (cleared in finally).
      call.running = true;
      try {
        // A tool may ask the person something while it runs (MCP
        // elicitation): the answer is then input_required, the questions are
        // shown on the call's card, and the tool is called again with the
        // answers and the state it gave, until it finishes.
        let r;
        let data;
        let input = null;
        let lastNeed = null; // the questions last asked, to ask again if an answer is refused
        let lastValues = null;
        for (let round = 0; ; round++) {
          const body = { name: call.name, arguments: call.arguments, accepts_input: true };
          if (input) {
            body.input_responses = input.responses;
            body.request_state = input.state;
          }
          r = await fetch(`${this.prefix}/api/tools/call`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
          });
          data = await r.json();
          if (!r.ok && input && r.status === 400) {
            if (round >= MAX_TOOL_INPUT_ROUNDS) break;
            const message = (data && data.error) || "The answer was not accepted.";
            if (/requestState|request state/i.test(message)) {
              // The question expired (or the server restarted): ask afresh.
              input = null;
              lastNeed = null;
              continue;
            }
            // The tool refused the answer: show the question again, with
            // what was typed and why, rather than ending the call.
            call.running = false;
            const responses = await this.askToolInput(call, lastNeed, { error: message, values: lastValues });
            call.running = true;
            input = { responses, state: lastNeed.state };
            lastValues = this._lastToolInputValues;
            continue;
          }
          if (!r.ok || !data.input_required) break;
          if (round >= MAX_TOOL_INPUT_ROUNDS) {
            throw new Error("the tool kept asking questions; stopped after " + MAX_TOOL_INPUT_ROUNDS);
          }
          call.running = false;
          lastNeed = data.input_required;
          const responses = await this.askToolInput(call, lastNeed);
          call.running = true;
          input = { responses, state: lastNeed.state };
          lastValues = this._lastToolInputValues;
        }
        const content = !r.ok ? (data.error || `Request failed (${r.status})`) : data.content != null ? data.content : JSON.stringify(data);
        call.result = content;
        call.isError = !r.ok || !!data.is_error;
        call.structuredContent = data.structured_content;
        // Persisted alongside the plain text result so a later page reload
        // can rebuild call.result/isError/structuredContent/ui without
        // re-invoking the tool (see normalizeMessages' rehydration pass —
        // tool calls aren't guaranteed idempotent, so re-running one on
        // reload could show a different result than what actually happened).
        this.messages.push({
          id: "msg-" + (++_msgSeq), role: "tool",
          tool_call_id: call.id,
          tool_name: call.name,
          content,
          is_error: call.isError,
          structured_content: call.structuredContent,
          ui: !call.isError && data.ui && data.ui.resourceUri ? data.ui : undefined,
        });
        call.approval = call.isError ? "error" : "approved";

        // MCP Apps: if the tool declares a linked ui:// view, fetch it now
        // so the template can mount it (see mountAppView). A fetch failure
        // here just means no app renders — the plain text result above still
        // stands, so it's swallowed rather than surfaced as a tool error.
        if (!call.isError && data.ui && data.ui.resourceUri) {
          call.ui = data.ui;
          await this.hydrateAppResource(call);
        }
      } catch (e) {
        call.result = "[error] " + e.message;
        call.isError = true;
        this.messages.push({
          id: "msg-" + (++_msgSeq), role: "tool",
          tool_call_id: call.id,
          tool_name: call.name,
          content: "[error] " + e.message,
          is_error: true,
        });
        call.approval = "error";
      } finally {
        call.running = false;
      }
      this.persist();
      this.jumpToBottom();
    },

    // hydrateAppResource fetches a tool call's linked ui:// resource into
    // call.appResource, which the template's mountAppView block watches for.
    // Called right after execution (executeToolCall) and, on reload, from
    // the rehydration pass in loadConversation/reloadCurrentConversation —
    // both cases just need the (idempotent) resource HTML re-fetched, never
    // the tool re-invoked, to re-render the same already-known result.
    // A fetch failure leaves call.appResource null, which the template's
    // x-show="call.appResource === null" block renders as a visible error
    // card — not surfaced as a tool error, since the plain text result
    // still stands, but not silently blank either.
    async hydrateAppResource(call) {
      if (!call.ui || !call.ui.resourceUri || call.appResource) return;
      try {
        // Same app-proxy transport the mounted view itself uses (see
        // mountAppView): via scopes the read to the mounting tool's own MCP
        // server, namespace derived server-side.
        const resourceResp = await fetch(`${this.prefix}/api/app-proxy`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            method: "resources/read",
            params: { uri: call.ui.resourceUri },
            via: hostToolNameFor(call),
          }),
        });
        // A non-OK response (e.g. a 500 from a server error, or a 403 from
        // toolSourceAllows) still has a valid JSON body — {"error": "..."}
        // — so without this check it parsed as if it were a real
        // ResourceResult. call.appResource ended up a truthy object with
        // no .text/.blob, mountAppView built an empty-string srcdoc from
        // it, and the user saw a blank iframe instead of the error card.
        if (!resourceResp.ok) {
          call.appResource = null;
          return;
        }
        call.appResource = await resourceResp.json();
        // Spec: a UI resource's mimeType MUST be text/html;profile=mcp-app.
        // A server pointing resourceUri at an ordinary resource surfaces as
        // the load-failure card, not as whatever that resource contains
        // executing in the sandbox. (Absence still mounts: the read response
        // shape predates strict hosts, and the mountAppView guard below
        // double-checks.)
        if (call.appResource && call.appResource.mime_type && call.appResource.mime_type !== APP_MIME_TYPE) {
          call.appResource = null;
        }
      } catch (e) {
        call.appResource = null;
      }
    },

    // -- MCP Apps rendering -------------------------------------------------

    // teardownMountedAppViews sends ui/resource-teardown (a MUST per the MCP
    // Apps extension: "Host MUST send this notification before tearing down
    // the UI resource, for any reason") to every currently-mounted view,
    // then clears the tracking map. Call this — and await it — immediately
    // before any of the several places this.messages gets replaced wholesale
    // (switching conversations, starting a new one, deleting one, reloading,
    // compacting), since that's what actually destroys a mounted view's
    // iframe (Alpine's x-for removes it once call.appResource is no longer
    // reachable) with no notice of its own. Best-effort: a torn-down view
    // that never responds (or a page reload, where nothing can be awaited at
    // all) still gets the destructive action to proceed rather than hang —
    // see _sendResourceTeardown's timeout.
    async teardownMountedAppViews(reason) {
      const views = Array.from(this._mountedAppViews.values());
      this._mountedAppViews = new Map();
      await Promise.all(views.map((iframe) => this._sendResourceTeardown(iframe, reason)));
    },

    // teardownOrphanedAppViews is the surgical counterpart to
    // teardownMountedAppViews, for reloadCurrentConversation: unlike the
    // other call sites (switching/deleting/compacting a conversation),
    // reloading usually leaves most mounted views' underlying tool call
    // untouched — same call.id, same DOM node (Alpine's keyed x-for reuses
    // it), nothing was actually destroyed. Blanket-tearing-down every view
    // on every reload would be both wrong (telling a still-alive view it's
    // being shut down) and disruptive (forcing an unnecessary remount, and
    // losing any in-progress state inside the iframe, on every unrelated
    // cross-tab update).
    //
    // survivingCallIds is the set of tool_call ids that still resolve to a
    // live, non-error ui:// resource in the freshly-fetched data. A
    // mounted view whose container's call id isn't in that set is about to
    // be removed from the DOM by the upcoming re-render (its call was
    // deleted, edited into an error, or shifted away by another tab's
    // concurrent edit) with no notice of its own — those, and only those,
    // get the teardown notification here, before the swap.
    async teardownOrphanedAppViews(survivingCallIds, reason) {
      const orphaned = [];
      for (const [container, iframe] of this._mountedAppViews) {
        if (!survivingCallIds.has(container.dataset.mcpAppCallId)) orphaned.push([container, iframe]);
      }
      if (!orphaned.length) return;
      for (const [container] of orphaned) this._mountedAppViews.delete(container);
      await Promise.all(orphaned.map(([, iframe]) => this._sendResourceTeardown(iframe, reason)));
    },

    // teardownMountedAppViewsSync fires ui/resource-teardown at every
    // mounted view without awaiting a reply — used from the pagehide
    // handler (see init()), where the page may be gone before any promise
    // resolves, so there's nothing to usefully await. postMessage's send
    // is synchronous even though delivery/handling in the iframe isn't
    // guaranteed to complete before unload; this is the best a host can
    // do to satisfy the spec's "MUST send this notification before tearing
    // down" on page close.
    teardownMountedAppViewsSync(reason) {
      for (const iframe of this._mountedAppViews.values()) {
        if (!iframe.isConnected || !iframe.contentWindow) continue;
        try {
          iframe.contentWindow.postMessage({ jsonrpc: "2.0", id: "teardown-" + Math.random().toString(36).slice(2), method: "ui/resource-teardown", params: { reason } }, "*");
        } catch {}
      }
    },

    // _sendResourceTeardown sends one view its ui/resource-teardown request
    // and resolves once it replies (success or error result — either way the
    // view had its chance to react) or after a short timeout, whichever
    // comes first. The spec's "Host SHOULD wait for a response before
    // tearing down" only makes sense with a bound: an unresponsive or
    // already-gone view must not block the user's next action indefinitely.
    _sendResourceTeardown(iframe, reason) {
      if (!iframe.isConnected || !iframe.contentWindow) return Promise.resolve();
      return new Promise((resolve) => {
        const id = "teardown-" + Math.random().toString(36).slice(2);
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          window.removeEventListener("message", onMessage);
          resolve();
        };
        const onMessage = (event) => {
          if (event.source !== iframe.contentWindow) return;
          const msg = event.data;
          if (msg && msg.jsonrpc === "2.0" && msg.id === id) finish();
        };
        window.addEventListener("message", onMessage);
        try {
          iframe.contentWindow.postMessage({ jsonrpc: "2.0", id, method: "ui/resource-teardown", params: { reason } }, "*");
        } catch {
          finish();
          return;
        }
        setTimeout(finish, 300);
      });
    },

    // mountAppView renders a tool call's linked ui:// resource (set on
    // call.ui/call.appResource by executeToolCall or the reload rehydration
    // pass) into a sandboxed iframe and bridges the MCP Apps postMessage
    // protocol (https://github.com/modelcontextprotocol/ext-apps) between
    // the view and this server's /api/app-proxy route.
    //
    // Called via the template's x-effect on the container element — the
    // element only exists once call.appResource resolves (the template's
    // x-for filters on it), so this always runs with real data on its first
    // (and, thanks to the dataset guard below, only meaningful) invocation.
    mountAppView(call, container) {
      const content = call.appResource;
      if (!content || container.dataset.mcpAppMounted) return;
      // Defense in depth behind hydrateAppResource's check: only app HTML is
      // ever rendered, whatever shape appResource arrived in.
      if (content.mime_type && content.mime_type !== APP_MIME_TYPE) {
        console.warn("lmchatkit: refusing to mount non-app resource", content.mime_type);
        return;
      }
      container.dataset.mcpAppMounted = "1";
      // Recorded so a reload can tell, per mounted container, whether the
      // SAME tool call still owns it afterward (see
      // teardownOrphanedAppViews) — Alpine's :key="'app-' + call.id" keeps
      // this exact container/iframe alive across a reload as long as the
      // key doesn't change, so only a container whose call actually
      // disappears needs a teardown notice.
      container.dataset.mcpAppCallId = call.id;

      let html = content.text || (content.blob ? atob(content.blob) : "");
      const metaTag = this._buildAppCSPMeta((content.ui && content.ui.csp) || {});
      html = /<head[^>]*>/i.test(html)
        ? html.replace(/<head[^>]*>/i, (m) => m + metaTag)
        : metaTag + html;

      const iframe = document.createElement("iframe");
      iframe.setAttribute("sandbox", "allow-scripts allow-forms");
      iframe.className = "w-full border-0 bg-white";
      // Placeholder until the view reports its real size via
      // ui/notifications/size-changed below — most views report within a
      // frame or two of mounting, so this is only visible very briefly.
      iframe.style.height = "160px";
      iframe.srcdoc = html;
      container.appendChild(iframe);
      this._mountedAppViews.set(container, iframe);

      let initialized = false;
      const listener = async (event) => {
        if (!iframe.isConnected) {
          window.removeEventListener("message", listener);
          return;
        }
        if (event.source !== iframe.contentWindow) return;
        const msg = event.data;
        if (!msg || msg.jsonrpc !== "2.0") return;

        // JSON round-trip before postMessage: fields like call.arguments and
        // call.structuredContent are read off Alpine's reactive `call`
        // object, which wraps nested values in Proxies. The structured
        // clone algorithm postMessage uses can't clone those Proxies
        // (DataCloneError), so strip the reactivity by serializing to a
        // plain value first — safe here since every payload is JSON-shaped
        // MCP protocol data anyway.
        const reply = (payload) => iframe.contentWindow.postMessage(JSON.parse(JSON.stringify(payload)), "*");

        if (msg.method === "ui/initialize") {
          reply({
            jsonrpc: "2.0",
            id: msg.id,
            result: {
              protocolVersion: "2026-01-26",
              hostCapabilities: { serverTools: {}, serverResources: {}, logging: {} },
              hostInfo: { name: "lmchatkit", version: "1.0.0" },
              hostContext: {
                // id is the JSON-RPC id of the tools/call that instantiated
                // this view (spec: toolInfo SHOULD carry it alongside the
                // tool); call.id is that call's identifier in this chat.
                toolInfo: { id: call.id, tool: { name: call.name } },
                // Match the host page's color scheme so views can theme
                // themselves; fixed "light" would lie in a dark-mode host.
                theme: (window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches) ? "dark" : "light",
                displayMode: "inline",
                availableDisplayModes: ["inline"],
                // Flexible height (the view sizes itself, up to this cap —
                // see the "Container Dimensions" section of the MCP Apps
                // spec) so a small app doesn't get stuck with wasted
                // whitespace and a large one doesn't take over the whole
                // chat. Width is intentionally left both unset here and
                // unhandled in ui/notifications/size-changed below — the
                // iframe's own w-full CSS class already fills the
                // available chat width, and feeding a reported width back
                // in risks a resize feedback loop with content (e.g.
                // Chart.js) that itself reacts to container width.
                containerDimensions: { maxHeight: APP_MAX_HEIGHT },
              },
            },
          });
          return;
        }

        if (msg.method === "ui/notifications/initialized") {
          if (initialized) return;
          initialized = true;
          reply({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: call.arguments || {} } });
          reply({
            jsonrpc: "2.0",
            method: "ui/notifications/tool-result",
            params: {
              content: [{ type: "text", text: call.result }],
              structuredContent: call.structuredContent,
              isError: !!call.isError,
            },
          });
          return;
        }

        if (msg.method === "notifications/message") return;

        if (msg.method === "ui/notifications/size-changed") {
          const height = msg.params && msg.params.height;
          if (typeof height === "number" && height > 0) {
            // Clamp to what was actually advertised in ui/initialize —
            // nothing stops a view from reporting a height past the
            // maxHeight it was told about, and without this an iframe
            // could grow taller than the chat layout was ever meant to
            // allow (own scrollbar inside the clamped box after this,
            // same as any other overflowing content).
            iframe.style.height = Math.ceil(Math.min(height, APP_MAX_HEIGHT)) + "px";
          }
          return;
        }

        if (msg.method === "ping") {
          reply({ jsonrpc: "2.0", id: msg.id, result: {} });
          return;
        }

        // A plain response (has an id, no method) isn't a request this
        // listener should handle — e.g. the view's reply to a
        // ui/resource-teardown request the host sent it (see
        // _sendResourceTeardown, which listens for it itself). Without this
        // check it falls through to "unsupported method: undefined" below
        // and sends the view a bogus error reply to its own reply.
        if (msg.id !== undefined && msg.method === undefined) return;

        // Everything else (tools/call, resources/read, ...) is proxied to
        // this server's own MCP-backed routes per the extension's "Sandbox
        // proxy" behavior — over the single app-proxy transport, a
        // {method, params, via} POST. The view only knows its own bare,
        // host-agnostic names: the backend re-attaches the mounting tool's
        // namespace and enforces MCP Apps visibility (_meta.ui.visibility)
        // plus same-server ownership, so nothing about routing is decided
        // on this side of the bridge beyond naming the view's mount.
        if (msg.id === undefined) return;
        const appProxy = async (method, params) => {
          const resp = await fetch(`${this.prefix}/api/app-proxy`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            // Via names this view's mount; the backend derives the owning
            // namespace from it, re-attaches the prefix server-side, and
            // enforces visibility + same-server ownership.
            body: JSON.stringify({ method, params, via: hostToolNameFor(call) }),
          });
          if (!resp.ok) {
            const errData = await resp.json().catch(() => ({}));
            throw new Error(errData.error || `${method} failed (${resp.status})`);
          }
          return resp.json();
        };
        try {
          let result;
          if (msg.method === "tools/call") {
            const toolData = await appProxy("tools/call", {
              name: msg.params.name,
              arguments: msg.params.arguments || {},
            });
            result = {
              content: [{ type: "text", text: toolData.content }],
              structuredContent: toolData.structured_content,
              isError: !!toolData.is_error,
            };
          } else if (msg.method === "resources/read") {
            const resData = await appProxy("resources/read", { uri: msg.params.uri });
            result = { contents: [{ uri: resData.uri, text: resData.text, blob: resData.blob, mimeType: resData.mime_type }] };
          } else if (msg.method === "ui/open-link") {
            // Spec: host SHOULD open the URL in the user's browser. Scheme is
            // restricted to http(s) — javascript:, data: etc. would hand the
            // view code an execution context outside its sandbox.
            let url;
            try {
              url = new URL(String((msg.params || {}).url || ""));
            } catch {
              url = null;
            }
            if (!url || (url.protocol !== "http:" && url.protocol !== "https:")) {
              throw new Error("Invalid URL");
            }
            // noopener/noreferrer: the opened page must not get a window
            // reference back into the host page.
            if (!window.open(url.href, "_blank", "noopener,noreferrer")) {
              throw new Error("Link opening failed"); // popup blocked
            }
            result = {};
          } else if (msg.method === "ui/message") {
            // Spec: host SHOULD add the message to the conversation context.
            // Rendering it as an ordinary chat message does exactly that —
            // the next model turn sends the full history — and keeps the
            // user in the loop on what the view said.
            const p = msg.params || {};
            const text = p.content && typeof p.content.text === "string" ? p.content.text : "";
            if (!text.trim()) throw new Error("Invalid message format");
            this.messages.push({
              id: "msg-" + (++_msgSeq),
              role: p.role === "assistant" ? "assistant" : "user",
              content: text,
            });
            this.jumpToBottom();
            this.persist();
            result = {};
          } else if (msg.method === "ui/request-display-mode") {
            // Only "inline" is supported — advertised as such in
            // hostContext.availableDisplayModes — and the spec requires the
            // response to carry the resulting mode either way.
            result = { mode: "inline" };
          } else if (msg.method === "ui/update-model-context") {
            // Store, don't send: per spec the host MAY defer the context to
            // the next user message, and _withAppModelContext splices it
            // into exactly that outgoing turn (latest-per-view, sent once).
            this._appModelContext[call.id] = msg.params || {};
            result = {};
          } else {
            throw new Error("unsupported method: " + msg.method);
          }
          reply({ jsonrpc: "2.0", id: msg.id, result });
        } catch (err) {
          reply({ jsonrpc: "2.0", id: msg.id, error: { code: -32000, message: err.message } });
        }
      };
      window.addEventListener("message", listener);
    },

    // _buildAppCSPMeta builds the <meta http-equiv="Content-Security-Policy">
    // tag injected into a UI resource's HTML from its _meta.ui.csp hints,
    // approximating what a real host would send as a response header on the
    // resource it serves the iframe from.
    _buildAppCSPMeta(csp) {
      // 'self' here would resolve against the srcdoc iframe's own opaque
      // origin (no allow-same-origin), which no real request can ever
      // match — so as a default it's inert today, but a silent landmine if
      // allow-same-origin is ever added to the sandbox attribute (it would
      // then quietly mean "back to the host page's own origin"). 'none'
      // says what's actually intended: no undeclared network access.
      const connect = (csp.connectDomains && csp.connectDomains.length) ? ["'self'"].concat(csp.connectDomains) : ["'none'"];
      const resource = ["'self'", "'unsafe-inline'", "data:"].concat(csp.resourceDomains || []);
      const frame = (csp.frameDomains && csp.frameDomains.length) ? csp.frameDomains : ["'none'"];
      const base = (csp.baseUriDomains && csp.baseUriDomains.length) ? ["'self'"].concat(csp.baseUriDomains) : ["'self'"];
      const policy = [
        "default-src 'none'",
        `script-src ${resource.join(" ")}`,
        `style-src ${resource.join(" ")}`,
        `img-src ${resource.join(" ")}`,
        `font-src ${resource.join(" ")}`,
        `media-src ${resource.join(" ")}`,
        `connect-src ${connect.join(" ")}`,
        `frame-src ${frame.join(" ")}`,
        `base-uri ${base.join(" ")}`,
        "object-src 'none'",
        // form-action does NOT fall back to default-src — omitting it left
        // form submissions (the sandbox grants allow-forms) free to target
        // any origin at all, a live exfiltration channel a compromised or
        // malicious view's HTML could use regardless of the CSP above. No
        // legitimate MCP Apps view submits a real HTML form (tool calls go
        // through postMessage, not form POSTs), so this is never expected
        // to need relaxing per-resource the way the others above are.
        "form-action 'none'",
      ].join("; ");
      return `<meta http-equiv="Content-Security-Policy" content="${policy}">`;
    },

    // -- slash commands ----------------------------------------------------
    // Returns the list of commands matching what the user has typed so far
    // after the leading "/". Once a space appears (the user is typing
    // arguments), the dropdown closes.
    get slashMatches() {
      if (!this.draft || !this.draft.startsWith("/")) return [];
      const name = this.draft.slice(1).split(/\s/)[0].toLowerCase();
      const builtins = [
        { id: "_compact", name: "compact", description: "Summarize conversation history to save context", _builtin: true },
        { id: "_list-prompts", name: "list-prompts", description: "List available MCP prompts", _builtin: true },
        { id: "_list-resources", name: "list-resources", description: "List available MCP resources", _builtin: true },
      ];
      // MCP prompts merge into the namespace as slash commands.
      const promptCmds = (this.prompts || []).map((p) => ({
        id: "prompt:" + p.name,
        name: p.name,
        description: p.description || "",
        argument_hint: (p.arguments || []).map((a) => a.name + (a.required ? "*" : "")).join(" "),
        _isPrompt: true,
      }));
      const all = [...builtins, ...(this.commands || []), ...promptCmds];
      if (!name) return all;
      return all.filter((c) => c.name.startsWith(name));
    },

    get commandHint() {
      if (!this.slashOpen) return "";
      const matches = this.slashMatches;
      if (matches.length === 0) return "no matching command";
      return `${matches.length} command${matches.length === 1 ? "" : "s"}`;
    },

    selectSlashCommand(cmd) {
      if (!cmd) return;
      this.slashOpen = false;
      // MCP prompt: if it declares arguments, wait for the user to type
      // them. If not, submit immediately.
      if (cmd._isPrompt) {
        if (cmd.argument_hint) {
          this.draft = "/" + cmd.name + " ";
          this.$nextTick(() => this._ref("composer") && this._ref("composer").focus());
          return;
        }
        this.draft = "/" + cmd.name;
        this.send();
        return;
      }
      // File-based or built-in: if the command body doesn't use $ARGUMENTS
      // (or has no body), submit immediately.
      if (!cmd.body || !cmd.body.includes("$ARGUMENTS")) {
        this.draft = "/" + cmd.name;
        this.send();
        return;
      }
      this.draft = "/" + cmd.name + " ";
      this.$nextTick(() => this._ref("composer") && this._ref("composer").focus());
    },

    // -- /prompt autocomplete ---------------------------------------------
    get promptMenuMatches() {
      if (!this.draft || !this.draft.startsWith("/prompt ")) return [];
      const rest = this.draft.slice(8).trim();
      if (rest.includes(" ")) return [];
      if (!rest) return (this.prompts || []).slice();
      return (this.prompts || []).filter((p) => p.name.toLowerCase().startsWith(rest.toLowerCase()));
    },

    selectPromptFromMenu(p) {
      this.draft = "/prompt " + p.name + " ";
      this.promptMenuOpen = false;
      this.$nextTick(() => this._ref("composer") && this._ref("composer").focus());
    },

    // -- @resource autocomplete -------------------------------------------
    get resourceMenuMatches() {
      if (!this.draft) return [];
      const m = this.draft.match(/@([\w:/.{}-]*)$/);
      if (!m) return [];
      const partial = m[1].toLowerCase();
      // Show all resources — static and template. Template resources
      // ({var} placeholders) are matched on their scheme prefix so
      // @greet finds greeting://{name} even though {name} != "greet".
      const all = this.resources || [];
      if (!partial) return all.slice(0, 10);
      return all.filter((r) => {
        // For templates, match against the prefix before the first {.
        const matchUri = r.uri.includes("{")
          ? r.uri.substring(0, r.uri.indexOf("{")).toLowerCase()
          : r.uri.toLowerCase();
        return matchUri.includes(partial) || (r.name || "").toLowerCase().includes(partial);
      }).slice(0, 10);
    },

    selectResourceFromMenu(r) {
      this.resourceMenuOpen = false;
      // Static: insert the full URI (@docs://test.md).
      // Template: insert everything up to the first {var} and leave
      // the cursor for the user to type the value
      // (@greeting:// — user types "Ada" → @greeting://Ada).
      let insert;
      if (r.uri.includes("{")) {
        insert = r.uri.substring(0, r.uri.indexOf("{"));
      } else {
        insert = r.uri;
      }
      this.draft = this.draft.replace(/@([\w:/.{}-]*)$/, "@" + insert);
      this.$nextTick(() => this._ref("composer") && this._ref("composer").focus());
    },

    async handleSlash(input) {
      const trimmed = input.trim();
      const sp = trimmed.indexOf(" ");
      const name = (sp === -1 ? trimmed.slice(1) : trimmed.slice(1, sp)).toLowerCase();
      const args = sp === -1 ? "" : trimmed.slice(sp + 1).trim();

      // 1. File-based slash commands take precedence.
      const cmd = (this.commands || []).find((c) => c.name === name);
      if (cmd) {
        if (cmd.allowed_tools) {
          for (const raw of cmd.allowed_tools.split(",")) {
            const toolName = raw.trim().split("(")[0].trim();
            if (toolName && !this.autoAllowTools.includes(toolName)) {
              this.autoAllowTools.push(toolName);
            }
          }
          sessionStorage.setItem("lmchatkit:autoAllow", JSON.stringify(this.autoAllowTools));
        }
        const rendered = (cmd.body || "").replaceAll("$ARGUMENTS", args).trim();
        this.messages.push({ id: "msg-" + (++_msgSeq), role: "user", content: rendered });
        this.jumpToBottom();
        this.persist();
        await this.streamTurn();
        return true;
      }

      // 2. MCP prompts: resolved server-side. Send the raw /name args
      // text as a user message — the server calls prompts/get and
      // injects the rendered messages before forwarding to the LLM.
      // The transcript shows the original /name args text.
      return false;
    },

    // -- UI helpers --------------------------------------------------------
    // _ref finds an x-ref element, falling back to querySelector from the
    // component root when the ref lives inside a host's nested x-data
    // scope (Alpine's $refs only sees refs on the closest x-data component).
    _ref(name) {
      if (this.$refs && this.$refs[name]) return this.$refs[name];
      if (this._rootEl) return this._rootEl.querySelector(`[x-ref="${name}"]`);
      return null;
    },

    // formatContent renders model output (markdown) to HTML. Defined here
    // rather than inline in the template so the template can call
    // m.content via formatContent(m.content) and get code blocks, tables,
    // lists, etc. The result goes in as HTML, so it must never be raw text.
    formatContent(content) {
      if (!content) return "";
      return window.processMarkdown(content);
    },

    // BOTTOM_TOLERANCE is how close to the bottom counts as "at the
    // bottom". It absorbs sub-pixel rounding, and it's the re-arm zone:
    // scrolling to within this many px of the bottom resumes follow.
    _bottomTolerance() { return 40; },

    // isAtBottom reports whether the transcript is scrolled to (or within a
    // few px of) the newest content.
    isAtBottom() {
      const el = this._ref("messages");
      if (!el) return true;
      return el.scrollHeight - el.scrollTop - el.clientHeight <= this._bottomTolerance();
    },

    // setupAutoScroll wires up follow mode. Three pieces, all anchored on
    // `following`:
    //
    //   1. overflow-anchor:none — stops the browser adjusting scrollTop to
    //      hold an earlier element steady when content is added.
    //
    //   2. scroll listener — the single source of truth for `following`.
    //      Compares scrollTop against _lastScrollTop (recorded after every
    //      programmatic scroll) to distinguish a real user scroll-up from
    //      our own pins. Works during AND outside streaming: if the user
    //      scrolls up, following → false (the timer stops scrolling, the
    //      Latest button appears); scrolling back to the bottom re-arms.
    //
    //   3. MutationObserver + ResizeObserver — catch content changes
    //      outside streaming (conversation reload, late layout) and scroll
    //      only if the user hasn't scrolled away.
    setupAutoScroll() {
      this.$nextTick(() => {
        const el = this._ref("messages");
        if (!el) return;
        el.style.overflowAnchor = "none";
        el.addEventListener("scroll", () => {
          // Distinguish a real user scroll from our own programmatic
          // scrolls. After every jumpToBottom/_followTick we record
          // _lastScrollTop = the scrollTop we wrote (== max). A user
          // scrolling UP produces a strictly smaller scrollTop AND lands
          // away from the bottom; scrolling back to the bottom re-arms
          // follow. Content growing below the viewport (overflow-anchor
          // off) does NOT change scrollTop and does NOT fire a scroll
          // event, so it can never trip the "scrolled up" test.
          if (el.scrollTop < this._lastScrollTop - 15 && !this.isAtBottom()) {
            this.following = false;
          } else if (this.isAtBottom()) {
            this.following = true;
          }
          this._lastScrollTop = el.scrollTop;
        }, { passive: true });

        new MutationObserver(() => {
          if (!this.streaming) this._followTick();
        }).observe(el, { childList: true, subtree: true, characterData: true });
        if (window.ResizeObserver) {
          new ResizeObserver(() => {
            if (!this.streaming) this._followTick();
          }).observe(el);
        }

        this.jumpToBottom();
      });
    },

    // jumpToBottom FORCE-scrolls to the newest content and re-arms follow.
    // Used when the user explicitly wants the bottom: tool confirmations,
    // conversation load, new message, Latest button, streaming start.
    jumpToBottom() {
      this.following = true;
      const el = this._ref("messages");
      if (el) {
        el.scrollTop = el.scrollHeight;
        this._lastScrollTop = el.scrollTop;
      }
    },

    // _followTick scrolls to the bottom ONLY if following is true. Used by
    // the streaming timer and observers — respects a user scroll-up.
    _followTick() {
      if (!this.following) return;
      const el = this._ref("messages");
      if (el) {
        el.scrollTop = el.scrollHeight;
        this._lastScrollTop = el.scrollTop;
      }
    },

    // _startFollow begins a 50ms timer that continuously scrolls to the
    // bottom while streaming. The first scroll is forced (jumpToBottom) so
    // the empty assistant bubble's bouncing dots are visible right away;
    // subsequent ticks use _followTick which respects following — if the
    // user scrolls up, the timer stops scrolling until they return.
    _startFollow() {
      if (this._followTimer) return;
      this.jumpToBottom();
      this._followTimer = setInterval(() => this._followTick(), 50);
    },

    // _stopFollow clears the follow timer and does a final tick (respects
    // following — if the user scrolled up, we leave them where they are).
    _stopFollow() {
      if (this._followTimer) {
        clearInterval(this._followTimer);
        this._followTimer = null;
      }
      this._followTick();
    },

    // focusComposer puts keyboard focus back on the textarea. Called at the
    // end of every assistant turn so the user can immediately start typing
    // their next message without having to click.
    focusComposer() {
      this.$nextTick(() => {
        const el = this._ref("composer");
        if (el) el.focus();
      });
    },

    autosize() {
      const el = this._ref("composer");
      if (!el) return;
      el.style.height = "auto";
      el.style.height = Math.min(el.scrollHeight, 160) + "px";
    },

    copyMessage(idx, content) {
      if (!content) return;
      navigator.clipboard.writeText(content).then(() => {
        this.copiedIdx = idx;
        setTimeout(() => { if (this.copiedIdx === idx) this.copiedIdx = -1; }, 2000);
      }).catch(() => {});
    },

    copyMessageHtml(idx, content) {
      if (!content) return;
      const html = this.formatContent(content);
      const container = document.createElement('div');
      container.innerHTML = html;
      container.style.position = 'fixed';
      container.style.left = '-9999px';
      container.style.top = '0';
      document.body.appendChild(container);
      const range = document.createRange();
      range.selectNodeContents(container);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      try {
        document.execCommand('copy');
        this.copiedHtmlIdx = idx;
        setTimeout(() => { if (this.copiedHtmlIdx === idx) this.copiedHtmlIdx = -1; }, 2000);
      } catch (e) {
        this.copyMessage(idx, content);
      }
      sel.removeAllRanges();
      document.body.removeChild(container);
    },
  };
}

// safeParseArgs normalises the tool-call arguments payload into a plain
// object. The server emits arguments as json.RawMessage, which Go re-
// marshals to whatever JSON value the raw bytes encode — usually an
// object, occasionally an array, sometimes a primitive. JSON.parse only
// accepts strings, so we have to detect what we got:
//   - already-parsed object/array → return as-is
//   - JSON string → parse it
//   - anything else → wrap under _raw so the UI has *something* to render
//     (better than the old `String(obj)` which produced "[object Object]").
// hostToolNameFor returns the real, namespaced tool name that mounted this
// view. Usually that's just call.name — but a discoverable (search-only)
// tool is never called by its own name; the model calls the built-in
// execute_tool meta-tool instead, wrapping the real (already-resolved,
// already-namespaced) name as call.arguments.name (see mcp.Server's
// handleExecuteTool and StandardHost.resolvedToolName on the Go side).
// call.name is then literally "execute_tool", which carries no "__"
// namespace for the backend to derive the view's owning server from — so
// for that case, use the real name from call.arguments.name instead. This
// is the Via of every app-proxy call; the namespace re-attachment for the
// view's own bare tool names now happens server-side (handleAppProxy).
function hostToolNameFor(call) {
  // execute_tool can wrap execute_tool: unwrap every level.
  let name = call.name;
  let args = call.arguments;
  for (let depth = 0; name === "execute_tool" && depth < 8; depth++) {
    if (!args || typeof args.name !== "string" || !args.name) break;
    name = args.name;
    args = safeParseArgs(args.parameters ?? args.arguments);
  }
  return name;
}

function safeParseArgs(raw) {
  if (raw == null) return {};
  if (typeof raw === "object") return raw;
  if (typeof raw !== "string") return { _raw: String(raw) };
  const trimmed = raw.trim();
  if (!trimmed) return {};
  try { return JSON.parse(trimmed); } catch { return { _raw: trimmed }; }
}
