#!/usr/bin/env node
// Vendored copy of the ui-audit skill's scripts/values.mjs (John Callahan's own script, shipped here under this repo's
// MIT license) so CI can run it; checks/run.sh "uifix" calls it with the tokens from src/layout.ts. Keep it unchanged.
// values.mjs: static check for G1.1 (are only token values used?). No dependencies. Works in any repo.
// Counts every font size, spacing value, radius and colour written in the code (the way Project Wallace / CSS Stats do)
// and lists each literal that is not a token value.
//
//   node ~/.claude/skills/ui-audit/scripts/values.mjs [--tokens src/styles/tokens.css] [--dir .] [--strict] [--max 40]
//
// --tokens  CSS file with custom properties (--name: value). Without it, only the counts are reported.
// --strict  exit 1 if anything off-token is found (for CI or a pre-commit hook).
// Scans .css .scss .less .html .jsx .tsx .js .ts .vue .svelte .astro; skips node_modules, dist, build, .git, .next, coverage.
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, extname, relative } from 'node:path';

const arg = (k, d) => { const i = process.argv.indexOf(`--${k}`); return i > -1 ? process.argv[i + 1] : d; };
const flag = (k) => process.argv.includes(`--${k}`);
const root = arg('dir', '.'), tokensPath = arg('tokens'), max = +arg('max', 40);
const EXT = new Set(['.css', '.scss', '.less', '.html', '.jsx', '.tsx', '.js', '.ts', '.vue', '.svelte', '.astro']);
const SKIP = new Set(['node_modules', 'dist', 'build', '.git', '.next', 'coverage', '.venv', 'venv', '__pycache__', '.playwright-mcp']);

const files = [];
(function walk(d) {
  for (const n of readdirSync(d)) {
    if (SKIP.has(n)) continue;
    const p = join(d, n), s = statSync(p);
    if (s.isDirectory()) walk(p);
    else if (EXT.has(extname(n)) && s.size < 2e6 && !n.endsWith('.min.js')) files.push(p);
  }
})(root);

const norm = (v) => v.trim().toLowerCase().replace(/\s+/g, ' ');
const tokenVals = new Set();
if (tokensPath) {
  for (const m of readFileSync(tokensPath, 'utf8').matchAll(/--[\w-]+\s*:\s*([^;]+);/g)) {
    tokenVals.add(norm(m[1]));
    for (const lit of m[1].match(LIT()) || []) tokenVals.add(norm(lit));
  }
}
function LIT() { return /#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)|-?\d*\.?\d+(?:px|rem)\b/gi; }
const ALLOWED = new Set(['0', '0px', '1px', '-1px', '2px', '100%', '999px', '#fff', '#000']);

const CAT = {
  'font-size': 'type', fontsize: 'type',
  'border-radius': 'radius', borderradius: 'radius',
  color: 'colour', background: 'colour', 'background-color': 'colour', backgroundcolor: 'colour',
  'border-color': 'colour', bordercolor: 'colour', fill: 'colour', stroke: 'colour',
};
const catOf = (prop) => {
  const p = prop.toLowerCase();
  if (CAT[p]) return CAT[p];
  if (/^(margin|padding)/.test(p) || /^(gap|row-?gap|column-?gap)$/.test(p) || /^inset|^top$|^left$|^right$|^bottom$/.test(p)) return 'space';
  return null;
};
// CSS declarations, JSX style objects (camelCase), and Tailwind arbitrary values
const DECL = /([a-zA-Z-]+)\s*:\s*([^;{}\n]+?)(?=[;}\n]|,\s*[a-zA-Z]+\s*:)/g;
const TW = /\b(text|p[xytrbl]?|m[xytrbl]?|gap(?:-[xy])?|rounded(?:-[a-z]+)?|bg|border|w|h)-\[([^\]]+)\]/g;
const TWCAT = (k) => k === 'text' ? 'type' : k.startsWith('rounded') ? 'radius' : k === 'bg' || k === 'border' ? 'colour' : 'space';

const used = { type: new Map(), space: new Map(), radius: new Map(), colour: new Map() };
const off = [];
for (const f of files) {
  const lines = readFileSync(f, 'utf8').split('\n');
  lines.forEach((line, i) => {
    const hits = [];
    for (const m of line.matchAll(DECL)) { const c = catOf(m[1]); if (c) hits.push([c, m[2]]); }
    for (const m of line.matchAll(TW)) hits.push([TWCAT(m[1]), m[2].replace(/_/g, ' ')]);
    for (const [c, raw] of hits) {
      const v = raw.replace(/var\(--[\w-]+(?:,[^)]*)?\)/g, '').replace(/!important/, '');
      for (const lit of v.match(LIT()) || []) {
        const L = norm(lit);
        used[c].set(L, (used[c].get(L) || 0) + 1);
        if (tokensPath && !tokenVals.has(L) && !ALLOWED.has(L)) off.push(`${relative(root, f)}:${i + 1}  ${c}  ${lit}`);
      }
    }
  });
}

const LIMIT = { type: 6, space: 8, radius: 3, colour: 12 };
console.log(`values.mjs: ${files.length} files scanned${tokensPath ? `, tokens from ${tokensPath} (${tokenVals.size} values)` : ' (no --tokens: counts only)'}\n`);
for (const [c, m] of Object.entries(used)) {
  const list = [...m.entries()].sort((a, b) => b[1] - a[1]);
  const warn = list.length > LIMIT[c] ? `  <- more than ${LIMIT[c]}: likely no system (G1.1)` : '';
  console.log(`${c.padEnd(7)} ${String(list.length).padStart(3)} distinct literal values${warn}`);
  if (list.length) console.log('        ' + list.slice(0, 16).map(([v, n]) => `${v}×${n}`).join('  '));
}
if (tokensPath) {
  console.log(`\noff-token literals: ${off.length}`);
  off.slice(0, max).forEach((x) => console.log('  ' + x));
  if (off.length > max) console.log(`  … ${off.length - max} more`);
}
if (flag('strict') && off.length) process.exit(1);
