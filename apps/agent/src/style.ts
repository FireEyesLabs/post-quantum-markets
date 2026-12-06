/** The one stylesheet shared by every HTML page the agent serves. */
export const PAGE_CSS = `
:root {
  --bg: #fafaf8; --fg: #18181b; --muted: #62626b; --border: #dcdcd6; --subtle: #f1f1ee;
  --accent: #1d4e89; --accent-hover: #163c6a; --accent-fg: #ffffff;
  --ok-bg: #e3f1e6; --ok-fg: #1c5a2c; --bad-bg: #f8e3e1; --bad-fg: #8a1f17;
  --warn: #9a6700;
  --mono: ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #141416; --fg: #e6e6e3; --muted: #9a9aa2; --border: #34343a; --subtle: #1c1c20;
    --accent: #7fb0e6; --accent-hover: #a5c8f0; --accent-fg: #0d1b2a;
    --ok-bg: #1d3324; --ok-fg: #9fd5ab; --bad-bg: #3a1e1c; --bad-fg: #f0a8a0;
    --warn: #d9a441;
  }
}
* { box-sizing: border-box; }
html { background: var(--bg); }
body {
  font: 16px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  color: var(--fg); background: var(--bg);
  max-width: 860px; margin: 0 auto; padding: 2.5rem 1.25rem 4rem;
  -webkit-font-smoothing: antialiased;
}
h1 { font-size: 1.5rem; font-weight: 600; letter-spacing: -0.01em; margin: 0 0 0.5rem; color: var(--fg); }
h2 {
  font-size: 1.05rem; font-weight: 600; color: var(--accent);
  margin: 2.5rem 0 0.75rem; padding-bottom: 0.35rem; border-bottom: 1px solid var(--border);
}
p { margin: 0.6rem 0; }
ul { padding-left: 1.25rem; margin: 0.6rem 0; } li { margin: 0.3rem 0; }
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; text-underline-offset: 2px; }
.muted { color: var(--muted); }
strong { font-weight: 600; }

code, pre, textarea {
  font-family: var(--mono); font-size: 0.85em;
  overflow-wrap: anywhere; word-break: break-all;
}
code { background: var(--subtle); border: 1px solid var(--border); border-radius: 4px; padding: 0.05em 0.35em; }
pre {
  background: var(--subtle); border: 1px solid var(--border); border-radius: 5px;
  padding: 0.75rem 1rem; white-space: pre-wrap; max-height: 28rem; overflow: auto;
}
pre code { background: none; border: 0; padding: 0; font-size: 1em; }

table { border-collapse: collapse; width: 100%; margin: 0.75rem 0; font-size: 0.95em; }
th, td {
  text-align: left; vertical-align: top; padding: 0.45rem 0.75rem;
  border-bottom: 1px solid var(--border);
}
th { font-weight: 600; color: var(--muted); white-space: nowrap; width: 1%; }
tr:last-child th, tr:last-child td { border-bottom: 0; }
td { overflow-wrap: anywhere; }

.card {
  border: 1px solid var(--border); border-radius: 6px; background: var(--bg);
  padding: 1rem 1.25rem; margin: 1rem 0;
}
.card > :first-child { margin-top: 0; } .card > :last-child { margin-bottom: 0; }

.ok { color: var(--ok-fg); } .bad { color: var(--bad-fg); }
/* Pass and fail pills: the check column of the name report, and inline verdicts. */
span.ok, span.bad, td.ok, td.bad {
  display: inline-block; font-size: 0.8em; font-weight: 600; line-height: 1.6;
  padding: 0 0.6rem; border-radius: 999px; white-space: nowrap; border: 0;
}
td.ok, td.bad { margin: 0.5rem 0.75rem 0 0; }
span.ok, td.ok { background: var(--ok-bg); color: var(--ok-fg); }
span.bad, td.bad { background: var(--bad-bg); color: var(--bad-fg); }

.alert {
  border: 1px solid var(--border); border-left: 3px solid var(--muted); border-radius: 5px;
  padding: 0.6rem 0.9rem; margin: 0.6rem 0; background: var(--subtle);
}
.alert.warning { border-left-color: var(--warn); }
.alert.critical { border-left-color: var(--bad-fg); }
.alert.resolved { opacity: 0.6; }

label { display: block; font-weight: 600; font-size: 0.9em; margin: 0.75rem 0 0.3rem; }
input, textarea {
  font: inherit; width: 100%; color: var(--fg); background: var(--bg);
  border: 1px solid var(--border); border-radius: 5px; padding: 0.45rem 0.6rem;
}
textarea { font-family: var(--mono); font-size: 0.85em; }
input:focus, textarea:focus { outline: 2px solid var(--accent); outline-offset: -1px; border-color: var(--accent); }
input[type="file"] { padding: 0.35rem; }
button {
  font: inherit; font-size: 0.9em; font-weight: 500; cursor: pointer;
  color: var(--accent-fg); background: var(--accent); border: 1px solid var(--accent);
  border-radius: 5px; padding: 0.4rem 0.95rem; margin: 0.4rem 0.4rem 0.4rem 0;
}
button:hover { background: var(--accent-hover); border-color: var(--accent-hover); }
button:disabled { opacity: 0.5; cursor: not-allowed; }
form { margin: 0.5rem 0; }
`;
