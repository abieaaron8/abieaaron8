import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const CARDS_DIR = resolve(__dirname, 'cards');
const CONFIG_PATH = resolve(__dirname, 'config.json');
const DATA_PATH = resolve(__dirname, 'data', 'github.json');
const README_PATH = resolve(ROOT, 'README.md');

const config = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
const gh = JSON.parse(readFileSync(DATA_PATH, 'utf8'));

const errors = [];
const warnings = [];

const expectedBase = [
  { name: 'header', w: 1280, h: 420, animated: true },
  { name: 'about', w: 1280, h: 324, animated: true },
  { name: 'stack', w: 1280, h: 304, animated: true },
  { name: 'stats', w: 1280, h: 352, animated: true, sampleBadge: true },
  { name: 'languages', w: 1280, h: 304, animated: true, sampleBadge: true },
  { name: 'streak', w: 1280, h: 356, animated: true, sampleBadge: true },
  { name: 'projects-header', w: 1280, h: 52, animated: false },
  ...config.projects.map((p) => ({ name: `project-${p.id}`, w: 1280, h: 154, animated: true })),
  { name: 'links-header', w: 1280, h: 52, animated: false },
  ...config.links.map((l) => ({ name: `link-${l.id}`, w: 628, h: 104, animated: true })),
  { name: 'footer', w: 1280, h: 236, animated: true }
];

const expectedFiles = new Set();
for (const theme of ['dark', 'light']) {
  for (const spec of expectedBase) {
    expectedFiles.add(`${spec.name}-${theme}.svg`);
  }
}

const actualFiles = readdirSync(CARDS_DIR).filter((f) => f.endsWith('.svg'));
for (const f of expectedFiles) {
  if (!actualFiles.includes(f)) errors.push(`Missing expected SVG: ${f}`);
}
for (const f of actualFiles) {
  if (!expectedFiles.has(f)) warnings.push(`Unexpected extra SVG in profile/cards/: ${f}`);
}

const VOID_OR_SELF = new Set();

function checkXmlBalance(content, file) {
  // Strip CDATA sections, comments, and XML declarations before checking tag balance
  const stripped = content
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<\?[\s\S]*?\?>/g, '');

  const stack = [];
  const tagRe = /<\/?([a-zA-Z_][\w:.-]*)(\s[^<>]*?)?(\/?)>/g;
  let m;
  while ((m = tagRe.exec(stripped)) !== null) {
    const full = m[0];
    const tag = m[1];
    const attrs = m[2] || '';
    const selfClose = m[3] === '/' || VOID_OR_SELF.has(tag);

    if (full.startsWith('</')) {
      const top = stack.pop();
      if (top !== tag) {
        errors.push(`${file}: mismatched closing tag </${tag}> (expected </${top ?? 'NONE'}>)`);
        return;
      }
    } else {
      // Check duplicate attributes and unescaped & inside attributes
      const seenAttrs = new Set();
      const attrRe = /([a-zA-Z_:][\w:.-]*)\s*=\s*"([^"]*)"/g;
      let am;
      while ((am = attrRe.exec(attrs)) !== null) {
        if (seenAttrs.has(am[1])) {
          errors.push(`${file}: duplicate attribute "${am[1]}" on <${tag}>`);
        }
        seenAttrs.add(am[1]);
        if (/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/.test(am[2])) {
          errors.push(`${file}: unescaped "&" in attribute "${am[1]}" on <${tag}>`);
        }
      }
      if (!selfClose) stack.push(tag);
    }
  }
  if (stack.length > 0) {
    errors.push(`${file}: unclosed tags remaining: ${stack.join(', ')}`);
  }

  // Check raw unescaped "&" outside CDATA/comments in text nodes
  const withoutTags = stripped.replace(/<[^>]*>/g, '');
  if (/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-fA-F]+;)/.test(withoutTags)) {
    errors.push(`${file}: unescaped "&" found in text content`);
  }
}

for (const theme of ['dark', 'light']) {
  for (const spec of expectedBase) {
    const file = `${spec.name}-${theme}.svg`;
    const fullPath = resolve(CARDS_DIR, file);
    if (!existsSync(fullPath)) continue;

    const svg = readFileSync(fullPath, 'utf8');
    if (svg.length < 200) errors.push(`${file}: suspiciously small (${svg.length} bytes)`);

    // Root SVG + dimensions
    const rootMatch = svg.match(/<svg\b[^>]*>/);
    if (!rootMatch) {
      errors.push(`${file}: missing <svg> root element`);
      continue;
    }
    const root = rootMatch[0];
    if (!root.includes('xmlns="http://www.w3.org/2000/svg"')) {
      errors.push(`${file}: missing xmlns="http://www.w3.org/2000/svg"`);
    }
    if (!root.includes(`viewBox="0 0 ${spec.w} ${spec.h}"`)) {
      errors.push(`${file}: expected viewBox="0 0 ${spec.w} ${spec.h}"`);
    }
    if (!root.includes(`width="${spec.w}"`) || !root.includes(`height="${spec.h}"`)) {
      errors.push(`${file}: expected width="${spec.w}" height="${spec.h}"`);
    }

    // Security / self-contained rules
    if (/<script\b/i.test(svg)) errors.push(`${file}: contains forbidden <script> tag`);
    if (/\bon[a-z]+\s*=/i.test(svg)) errors.push(`${file}: contains inline event handler attribute`);
    if (/@import\s+/i.test(svg)) errors.push(`${file}: contains external @import`);
    if (/url\(\s*['"]?https?:/i.test(svg)) errors.push(`${file}: contains external url(http...)`);
    if (/href\s*=\s*['"]https?:/i.test(svg)) errors.push(`${file}: contains external href`);

    // Reduced motion + animation check
    if (!svg.includes('prefers-reduced-motion: reduce')) {
      errors.push(`${file}: missing @media (prefers-reduced-motion: reduce)`);
    }
    if (spec.animated) {
      if (!svg.includes('@keyframes')) errors.push(`${file}: expected CSS @keyframes animation`);
      if (!svg.includes('12s')) errors.push(`${file}: expected 12s animation loop`);
    }

    // Font subset embedded
    if (!svg.includes('data:font/woff2;base64,')) {
      errors.push(`${file}: missing embedded subset WOFF2 font`);
    }

    // Header 40x40 portrait must use all 7 blue shades (catch blank-avatar regressions)
    if (spec.name === 'header') {
      const seenShades = new Set();
      for (const m of svg.matchAll(/class="(a[0-6])\b/g)) seenShades.add(m[1]);
      if (seenShades.size < 7) {
        errors.push(`${file}: expected 7 avatar shades (a0..a6), found ${seenShades.size}: ${[...seenShades].sort().join(',')}`);
      }
    }

    // Sample Data badge check
    if (spec.sampleBadge) {
      if (gh.isSample && !svg.includes('Sample Data')) {
        errors.push(`${file}: github.json isSample=true but "Sample Data" badge missing`);
      }
      if (!gh.isSample && svg.includes('Sample Data')) {
        errors.push(`${file}: github.json isSample=false but "Sample Data" badge still shown`);
      }
    }

    // XML well-formedness & attribute checks
    checkXmlBalance(svg, file);
  }
}

// Validate README references and clickable project/link URLs
const readme = readFileSync(README_PATH, 'utf8');
const refRe = /(?:src|srcset)="\.\/(profile\/cards\/[^"]+\.svg)"/g;
let rm;
const readmeCards = new Set();
while ((rm = refRe.exec(readme)) !== null) {
  readmeCards.add(rm[1]);
  const full = resolve(ROOT, rm[1]);
  if (!existsSync(full)) errors.push(`README.md references missing SVG: ${rm[1]}`);
}
for (const file of expectedFiles) {
  if (!readmeCards.has(`profile/cards/${file}`)) {
    errors.push(`README.md does not reference profile/cards/${file}`);
  }
}
for (const p of config.projects) {
  if (!readme.includes(`href="${p.url}"`)) {
    errors.push(`README.md missing clickable link for project ${p.name}: ${p.url}`);
  }
}
for (const l of config.links) {
  if (!readme.includes(`href="${l.url}"`)) {
    errors.push(`README.md missing clickable link for ${l.label}: ${l.url}`);
  }
}

// Report
if (warnings.length) {
  console.warn('Warnings:');
  for (const w of warnings) console.warn(`  - ${w}`);
}
if (errors.length) {
  console.error(`Validation FAILED with ${errors.length} error(s):`);
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}

console.log(`Validation PASSED: ${expectedFiles.size} SVGs verified (self-contained, XML-valid, 12s CSS animations, prefers-reduced-motion, README links & theme pairs).`);
