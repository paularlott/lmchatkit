// Tests for the chat's markdown in web/src/chat.js: normal markdown keeps its
// look, and nothing in the text becomes live HTML or a script link.
//
//   npm test   (node --test web/test/*.test.mjs)
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const context = {
  console,
  document: {
    addEventListener() {},
    // What a browser does for an element's textContent and innerHTML.
    createElement: () => ({
      innerHTML: "",
      set textContent(v) { this.innerHTML = String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); },
    }),
  },
  sessionStorage: { getItem: () => null, setItem() {} },
  localStorage: { getItem: () => null, setItem() {} },
};
context.window = context;
vm.createContext(context);
vm.runInContext(readFileSync(new URL("../src/chat.js", import.meta.url), "utf8"), context);
const { processMarkdown, escapeHtml } = context;

// The only tags the processor writes, whole. Whatever is left after taking
// them out must have no < or > in it.
const TAGS = new RegExp([
  "</?(?:strong|em|del|li|tr|th|td|tbody|thead|table|div|code|pre|a|ul|ol|blockquote|h[1-6])>",
  "<br>",
  '<hr class="md-hr">',
  '<h([1-6]) class="md-h\\1">',
  '<(?:div|table|thead|tr|th|td|pre|code|blockquote) class="md-(?:table-wrap|table|thead|tr|th|td|pre|code|blockquote)">',
  '<code class="language-\\w+">',
  '<[ou]l class="md-list" style="list-style-type: [a-z-]+;">',
  '<a href="(?:https?://|mailto:)[^"<>\\s]+" class="md-a" target="_blank" rel="noopener noreferrer">',
].join("|"), "gi");

function assertSafe(text) {
  const left = processMarkdown(text).replace(TAGS, "");
  assert.doesNotMatch(left, /[<>\0]/, `unexpected markup for ${JSON.stringify(text)}: ${left}`);
}

const HOSTILE = [
  "<img src=x onerror=alert(1)>",
  "<script>alert(1)</script>",
  "# <img src=x onerror=alert(1)>",
  "- <svg onload=alert(1)>\n  - <b onclick=alert(1)>x</b>",
  "> <img src=x onerror=alert(1)>",
  "| a | <img src=x onerror=alert(1)> |\n|---|---|\n| <i onclick=x> | b |",
  "**<img src=x onerror=alert(1)>**",
  "[x](javascript:alert(1))",
  "[x](JaVaScRiPt:alert(1))",
  "[x](java\nscript:alert(1))",
  "[x](\u0001javascript:alert(1))",
  "[x](javascript&colon;alert(1))",
  "[x](&#106;avascript:alert(1))",
  "[x](data:text/html,<script>alert(1)</script>)",
  "[x](vbscript:x)",
  "[x](//evil.example)",
  "![x](javascript:alert(1))",
  '![x" onerror="alert(1)](https://a.example/i.png)',
  '[x](https://a.example/" onmouseover="alert(1))',
  '[x](https://a.example "t" onmouseover="alert(1)")',
  "[x](https://a.example 't\" onmouseover=\"alert(1)')",
  '[<img src=x onerror=alert(1)>](https://a.example)',
  '```js" onmouseover="alert(1)\nx\n```',
  "```html\n<img src=x onerror=alert(1)>\n```",
  "```html\n<img src=x onerror=alert(1)>",
  "`<img src=x onerror=alert(1)>`",
  "`<img src=x onerror=alert(1)>",
  "`` ` <img src=x onerror=alert(1)> ` ``",
  // A link's address isn't formatted, or matched by a later link.
  "- [t](https://a.example/[q) more ](https://b.example/onmouseover=alert(1)//)",
  "| [a](https://a.example/x | y onmouseover=alert(1)) |\n|---|\n| b |",
  "- [a](https://a.example/*b) [c](https://a.example/d*)",
  // Nor can the text pass for what stands in for code and links.
  "[x](https://a.example/CODEBLOCK0PLACEHOLDER)\n```\n onmouseover=alert(1)\n```",
  "[x](https://a.example/`onmouseover=alert(1)`)",
  "`$'$`$&`<b>x</b>",
  "\u00000\u0000 \u00001\u0000 `<b>`",
];

test("text never becomes HTML or a script link, however much has streamed in", () => {
  for (const text of HOSTILE) {
    for (let i = 1; i <= text.length; i++) assertSafe(text.slice(0, i));
  }
});

test("mixed-up pieces of markdown and HTML stay safe", () => {
  const pieces = ["<img src=x onerror=alert(1)>", '"', "'", "<", ">", "[", "](", ")", "https://a.example/", "javascript:",
    "`", "```", "*", "**", "_", "~~", "|", "\n", "\n- ", "\n> ", "\n# ", "\n|---|\n", " ", "onmouseover=x", "&", "&quot;", "\0", "0", "a"];
  let seed = 1;
  const next = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let i = 0; i < 20000; i++) {
    let text = "";
    for (let n = 2 + next(16); n > 0; n--) text += pieces[next(pieces.length)];
    assertSafe(text);
  }
});

test("only http, https and mailto links open", () => {
  const link = (url, text) => `<a href="${url}" class="md-a" target="_blank" rel="noopener noreferrer">${text}</a>`;
  assert.equal(processMarkdown("[a](https://x.example/?a=1&b=_c_*d*)"), link("https://x.example/?a=1&amp;b=_c_*d*", "a"));
  assert.equal(processMarkdown("[**a**](http://x.example)"), link("http://x.example", "<strong>a</strong>"));
  assert.equal(processMarkdown("[a](mailto:me@x.example)"), link("mailto:me@x.example", "a"));
  assert.equal(processMarkdown('[a](https://x.example "The title")'), link("https://x.example", "a"));
  assert.equal(processMarkdown("[a](javascript:x)"), "[a](javascript:x)");
  assert.equal(processMarkdown("[a](/local)"), "[a](/local)");
});

test("formatContent, the template's x-html, escapes too", () => {
  const chat = context.lmchatkit({ prefix: "/chat" });
  assert.equal(chat.formatContent("<img src=x onerror=alert(1)>"), "&lt;img src=x onerror=alert(1)&gt;");
});

test("escapeHtml is safe in text and in attributes", () => {
  assert.equal(escapeHtml(`<a b="c" d='e'>&`), "&lt;a b=&quot;c&quot; d=&#39;e&#39;&gt;&amp;");
  assert.equal(escapeHtml(null), "");
});

test("normal markdown keeps its look", () => {
  const sample = [
    "# Title with `code`", "## Two", "### Three", "",
    "Plain **bold**, __bold__, *italic*, _italic_, ~~gone~~, snake_case_name and 2 * 3 * 4.",
    "Tom & Jerry said \"5 < 6\" &copy; [docs](https://x.example/a?b=1).", "",
    "- one", "  - nested **two**", "- three `x < y`", "",
    "1. first", "2. second", "",
    "> quoted *text*", "> more", "",
    "| Name | Value |", "|:-----|------:|", "| a<br>b | `c|d` |", "| **e** | [f](https://x.example) |", "",
    "---", "",
    "```go", "if a < b && c > \"d\" {", "\t**x**", "}", "```",
  ].join("\n");
  const a = (url, text) => `<a href="${url}" class="md-a" target="_blank" rel="noopener noreferrer">${text}</a>`;
  assert.equal(processMarkdown(sample), [
    '<h1 class="md-h1">Title with <code class="md-code">code</code></h1><br>',
    '<h2 class="md-h2">Two</h2><br><h3 class="md-h3">Three</h3><br><br>',
    "Plain <strong>bold</strong>, <strong>bold</strong>, <em>italic</em>, <em>italic</em>, <del>gone</del>, snake_case_name and 2 * 3 * 4.<br>",
    `Tom &amp; Jerry said &quot;5 &lt; 6&quot; &copy; ${a("https://x.example/a?b=1", "docs")}.<br><br>`,
    '<ul class="md-list" style="list-style-type: disc;"><li>one<ul class="md-list" style="list-style-type: circle;"><li>nested <strong>two</strong></li></ul></li>',
    '<li>three <code class="md-code">x &lt; y</code></li></ul><br><br>',
    '<ol class="md-list" style="list-style-type: decimal;"><li>first</li><li>second</li></ol><br><br>',
    '<blockquote class="md-blockquote">quoted <em>text</em><br>more</blockquote><br><br>',
    '<div class="md-table-wrap"><table class="md-table"><thead class="md-thead"><tr><th class="md-th">Name</th><th class="md-th">Value</th></tr></thead>',
    '<tbody><tr class="md-tr"><td class="md-td">a<br>b</td><td class="md-td"><code class="md-code">c|d</code></td></tr>',
    `<tr class="md-tr"><td class="md-td"><strong>e</strong></td><td class="md-td">${a("https://x.example", "f")}</td></tr></tbody></table></div><br>`,
    '<hr class="md-hr"><br>',
    '<pre class="md-pre"><code class="language-go">if a &lt; b &amp;&amp; c &gt; &quot;d&quot; {\n\t**x**\n}</code></pre>',
  ].join(""));
});
