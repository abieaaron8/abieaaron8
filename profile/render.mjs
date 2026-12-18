import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import * as simpleIcons from 'simple-icons';
import subsetFont from 'subset-font';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const CONFIG_PATH = resolve(__dirname, 'config.json');
const DATA_PATH = resolve(__dirname, 'data', 'github.json');
const OUT_DIR = resolve(__dirname, 'cards');
const FONTS_DIR = resolve(__dirname, 'fonts');

const config = JSON.parse(readFileSync(CONFIG_PATH, 'utf8'));
if (!existsSync(DATA_PATH)) {
  throw new Error(`Missing ${DATA_PATH}. Run "node profile/fetch.mjs" first.`);
}
const gh = JSON.parse(readFileSync(DATA_PATH, 'utf8'));

const LOOP_SEC = config.animation?.durationSeconds ?? 12;

// ---------------------------------------------------------------------------
// Fonts & Dynamic Subsetting (subset-font)
// ---------------------------------------------------------------------------

const FONT_FILES = {
  Inter400: resolve(FONTS_DIR, 'Inter-Regular.woff2'),
  Inter500: resolve(FONTS_DIR, 'Inter-Medium.woff2'),
  Inter600: resolve(FONTS_DIR, 'Inter-SemiBold.woff2'),
  Mono400: resolve(FONTS_DIR, 'JetBrainsMono-Regular.woff2'),
  Mono500: resolve(FONTS_DIR, 'JetBrainsMono-Medium.woff2')
};

const FONT_BUFFERS = Object.fromEntries(
  Object.entries(FONT_FILES).map(([key, path]) => [key, readFileSync(path)])
);

const SUBSET_CACHE = new Map();

async function getSubsetFaceCss(family, weight, fontKey, chars) {
  const unique = [...new Set([...chars].filter((ch) => ch && ch !== '\n' && ch !== '\r'))]
    .sort()
    .join('');
  if (!unique) return '';
  const cacheKey = `${fontKey}:${unique}`;
  let b64 = SUBSET_CACHE.get(cacheKey);
  if (!b64) {
    const out = await subsetFont(FONT_BUFFERS[fontKey], unique, { targetFormat: 'woff2' });
    b64 = Buffer.from(out).toString('base64');
    SUBSET_CACHE.set(cacheKey, b64);
  }
  return `@font-face{font-family:'${family}';font-weight:${weight};font-style:normal;font-display:block;src:url(data:font/woff2;base64,${b64}) format('woff2');}`;
}

async function buildFontStyles(specs) {
  const parts = [];
  for (const s of specs) {
    if (!s.text || s.text.length === 0) continue;
    parts.push(await getSubsetFaceCss(s.family, s.weight, s.key, s.text));
  }
  return parts.join('\n');
}

const SANS_STACK = `'InterSub', -apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif`;
const MONO_STACK = `'JBMonoSub', ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function esc(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function f1(n) {
  return Number(n.toFixed(1));
}

function f2(n) {
  return Number(n.toFixed(2));
}

function seededRandom(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function shortSha(text) {
  return createHash('sha1').update(text).digest('hex').slice(0, 7);
}

function formatNumber(n) {
  return new Intl.NumberFormat('en-US').format(n);
}

function formatShortDate(iso) {
  if (!iso) return '';
  const dt = new Date(`${iso}T00:00:00Z`);
  return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }).format(dt);
}

function formatMonth(iso) {
  const dt = new Date(`${iso}T00:00:00Z`);
  return new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' }).format(dt);
}

function wrapText(text, maxChars) {
  const words = text.split(/\s+/);
  const lines = [];
  let current = '';
  for (const w of words) {
    if (!current) {
      current = w;
    } else if ((current + ' ' + w).length <= maxChars) {
      current += ' ' + w;
    } else {
      lines.push(current);
      current = w;
    }
  }
  if (current) lines.push(current);
  return lines;
}

// Custom fallback icons for marks removed from Simple Icons v14 (LinkedIn)
const CUSTOM_ICONS = {
  customLinkedin: {
    title: 'LinkedIn',
    path: 'M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433a2.062 2.062 0 1 1 0-4.125 2.062 2.062 0 0 1 0 4.125zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z'
  }
};

function getIcon(key) {
  if (CUSTOM_ICONS[key]) return CUSTOM_ICONS[key];
  const icon = simpleIcons[key];
  if (!icon) {
    throw new Error(`Icon "${key}" not found in simple-icons or CUSTOM_ICONS`);
  }
  return icon;
}

function renderIcon(key, x, y, size, color) {
  const icon = getIcon(key);
  const scale = size / 24;
  return `<g transform="translate(${f1(x)},${f1(y)}) scale(${scale.toFixed(4)})"><path d="${icon.path}" fill="${color}"/></g>`;
}

function renderArrowUpRight(x, y, size, color, strokeWidth = 1.9) {
  const s = size / 24;
  return `<g transform="translate(${f1(x)},${f1(y)}) scale(${s.toFixed(4)})" fill="none" stroke="${color}" stroke-width="${strokeWidth}" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17L17 7"/><path d="M9 7h8v8"/></g>`;
}

function renderMiniCluster(x, y, theme) {
  // Quiet 2x2 contribution-square mark beside card headings
  const sq = theme.squares;
  return [
    `<rect x="${x}" y="${y}" width="6" height="6" rx="1.6" fill="${sq[2]}"/>`,
    `<rect x="${x + 8}" y="${y}" width="6" height="6" rx="1.6" fill="${sq[4]}"/>`,
    `<rect x="${x}" y="${y + 8}" width="6" height="6" rx="1.6" fill="${sq[1]}"/>`,
    `<rect x="${x + 8}" y="${y + 8}" width="6" height="6" rx="1.6" fill="${sq[3]}"/>`
  ].join('');
}

function renderCardShell(w, h, theme, radius = 18) {
  return `<rect x="0.5" y="0.5" width="${w - 1}" height="${h - 1}" rx="${radius}" fill="${theme.bg}" stroke="${theme.border}" stroke-width="1"/>`;
}

function renderSampleBadge(rightX, centerY, theme, isSample) {
  if (!isSample) return { svg: '', text: '' };
  const label = 'Sample Data';
  const badgeW = 112;
  const badgeH = 26;
  const bx = rightX - badgeW;
  const by = centerY - badgeH / 2;
  const svg = [
    `<g aria-label="Sample Data">`,
    `<rect x="${bx}" y="${by}" width="${badgeW}" height="${badgeH}" rx="13" fill="${theme.badgeBg}" stroke="${theme.badgeBorder}" stroke-width="1"/>`,
    `<rect x="${bx + 10}" y="${centerY - 3.5}" width="7" height="7" rx="2" fill="${theme.accent}"/>`,
    `<text x="${bx + 23}" y="${centerY + 4.5}" font-family="${MONO_STACK}" font-size="11.5" font-weight="500" fill="${theme.badgeText}">${esc(label)}</text>`,
    `</g>`
  ].join('');
  return { svg, text: label };
}

function wrapSvg({ width, height, title, desc, fontCss, styleCss, defs = '', body }) {
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-labelledby="t d">`,
    `<title id="t">${esc(title)}</title>`,
    `<desc id="d">${esc(desc)}</desc>`,
    defs ? `<defs>${defs}</defs>` : '',
    `<style><![CDATA[`,
    fontCss,
    styleCss,
    `@media (prefers-reduced-motion: reduce){*,*::before,*::after{animation:none !important;transition:none !important;}}`,
    `]]></style>`,
    body,
    `</svg>`,
    ''
  ].filter(Boolean).join('\n');
}

// ---------------------------------------------------------------------------
// Avatar -> 40x40 7-shade rounded-square matrix using Sharp
// ---------------------------------------------------------------------------

function resolveAvatarPath() {
  const candidates = [
    resolve(ROOT, config.profile.avatar),
    resolve(__dirname, 'avatar.jpg'),
    resolve(__dirname, 'avatar.jpg.jpeg'),
    resolve(__dirname, 'avatar.jpeg'),
    resolve(__dirname, 'avatar.png')
  ];
  for (const p of candidates) {
    if (existsSync(p)) return p;
  }
  throw new Error('Could not find avatar image in profile/avatar.{jpg,jpeg,png}');
}

async function loadAvatarLevels(size = 40) {
  const avatarPath = resolveAvatarPath();
  const meta = await sharp(avatarPath).metadata();
  const srcW = meta.width ?? 784;
  const srcH = meta.height ?? 1159;
  const cropH = Math.min(srcH, Math.round(srcW * 1.03));

  // Stage 1: crop portrait and add subtle black framing margin before resizing
  // (Sharp runs resize before extend in a single pipeline, so materialize first!)
  const framedPng = await sharp(avatarPath)
    .extract({ left: 0, top: 0, width: srcW, height: cropH })
    .extend({
      top: Math.round(srcW * 0.04),
      bottom: 0,
      left: Math.round(srcW * 0.03),
      right: Math.round(srcW * 0.03),
      background: { r: 0, g: 0, b: 0, alpha: 1 }
    })
    .png()
    .toBuffer();

  // Stage 2: downsample framed portrait to exact 40x40 RGB grid
  const cropped = await sharp(framedPng)
    .resize(size, size, { fit: 'cover', position: 'top', kernel: 'lanczos3' })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  const { data, info } = cropped;
  const total = size * size;
  const lum = new Float32Array(total);
  const sumRgb = new Uint16Array(total);

  for (let i = 0; i < total; i += 1) {
    const o = i * info.channels;
    const r = data[o];
    const g = data[o + 1];
    const b = data[o + 2];
    sumRgb[i] = r + g + b;
    lum[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  // Flood-fill outer pure-black backdrop from the borders so dark hair inside remains foreground
  const isBg = new Uint8Array(total);
  const stack = [];
  const tryPush = (idx) => {
    if (!isBg[idx] && sumRgb[idx] <= 6) {
      isBg[idx] = 1;
      stack.push(idx);
    }
  };
  for (let x = 0; x < size; x += 1) {
    tryPush(x);
    tryPush((size - 1) * size + x);
  }
  for (let y = 0; y < size; y += 1) {
    tryPush(y * size);
    tryPush(y * size + size - 1);
  }
  while (stack.length > 0) {
    const cur = stack.pop();
    const x = cur % size;
    const y = (cur - x) / size;
    if (x > 0) tryPush(cur - 1);
    if (x < size - 1) tryPush(cur + 1);
    if (y > 0) tryPush(cur - size);
    if (y < size - 1) tryPush(cur + size);
  }

  // Quantile-aware thresholds across foreground pixels so hair, blazer, skin, and shirt all pop
  const fg = [];
  for (let i = 0; i < total; i += 1) {
    if (!isBg[i]) fg.push(lum[i]);
  }
  fg.sort((a, b) => a - b);
  const q = (p) => fg[Math.min(fg.length - 1, Math.floor(p * (fg.length - 1)))] ?? 0;

  // Carefully chosen cutpoints for high-clarity portrait contrast on 6 foreground blue shades
  const t1 = Math.max(12, q(0.28)); // dark hair / deepest shadow
  const t2 = Math.max(26, q(0.46)); // blazer base
  const t3 = Math.max(48, q(0.60)); // jawline / warm shadow
  const t4 = Math.max(102, q(0.75)); // skin midtone
  const t5 = Math.max(158, q(0.90)); // bright skin / collar highlights

  const grid = new Uint8Array(total);
  for (let i = 0; i < total; i += 1) {
    if (isBg[i]) {
      grid[i] = 0;
    } else {
      const v = lum[i];
      if (v <= t1) grid[i] = 1;
      else if (v <= t2) grid[i] = 2;
      else if (v <= t3) grid[i] = 3;
      else if (v <= t4) grid[i] = 4;
      else if (v <= t5) grid[i] = 5;
      else grid[i] = 6;
    }
  }
  return grid;
}

// ---------------------------------------------------------------------------
// 5x7 Pixel Font for Header Wordmark ("ABIE")
// ---------------------------------------------------------------------------

const PIXEL_FONT_5X7 = {
  A: [
    '01110',
    '10001',
    '10001',
    '11111',
    '10001',
    '10001',
    '10001'
  ],
  B: [
    '11110',
    '10001',
    '10001',
    '11110',
    '10001',
    '10001',
    '11110'
  ],
  I: [
    '11111',
    '00100',
    '00100',
    '00100',
    '00100',
    '00100',
    '11111'
  ],
  E: [
    '11111',
    '10000',
    '10000',
    '11110',
    '10000',
    '10000',
    '11111'
  ]
};

// ---------------------------------------------------------------------------
// Project 5x5 Contribution-Square Glyphs
// ---------------------------------------------------------------------------

const PROJECT_GLYPHS = {
  // Audio / speech wave bars
  wave: [
    [0, 0, 2, 0, 0],
    [0, 2, 4, 2, 0],
    [1, 3, 4, 3, 1],
    [0, 2, 4, 2, 0],
    [0, 0, 2, 0, 0]
  ],
  // Blooming flower matrix (Lilium)
  flower: [
    [0, 2, 0, 2, 0],
    [2, 3, 4, 3, 2],
    [0, 4, 4, 4, 0],
    [2, 3, 4, 3, 2],
    [0, 0, 2, 0, 0]
  ],
  // Structured university platform dashboard (FocusFlow)
  grid: [
    [4, 4, 4, 4, 4],
    [3, 0, 0, 0, 0],
    [3, 0, 3, 3, 2],
    [2, 0, 3, 0, 2],
    [2, 0, 2, 2, 4]
  ]
};

// ---------------------------------------------------------------------------
// CARD 1: Header (1280 x 420)
// ---------------------------------------------------------------------------

async function renderHeaderCard(themeName, avatarGrid) {
  const theme = config.themes[themeName];
  const W = 1280;
  const H = 420;
  const name = config.profile.headerName.toUpperCase();
  const handle = `@${config.profile.username}`;
  const location = config.profile.location;
  const roleLines = wrapText(config.profile.role, 56);
  const subtitle = config.profile.subtitle;

  // Avatar 40x40 grid positioned cleanly on left
  const avSize = 40;
  const avCell = 6.5;
  const avGap = 1.5;
  const avPitch = avCell + avGap;
  const avSpan = avSize * avPitch - avGap; // 318.5
  const avFramePad = 12;
  const avFrameW = avSpan + avFramePad * 2; // 342.5
  const avFrameX = 48;
  const avFrameY = (H - avFrameW) / 2;
  const avX0 = avFrameX + avFramePad;
  const avY0 = avFrameY + avFramePad;

  const shades = theme.avatarShades;
  const avRects = [];
  for (let y = 0; y < avSize; y += 1) {
    for (let x = 0; x < avSize; x += 1) {
      const lvl = avatarGrid[y * avSize + x];
      const rx = f1(avX0 + x * avPitch);
      const ry = f1(avY0 + y * avPitch);
      // Skip invisible background fill in dark mode by keeping quiet base square
      const bucket = Math.min(7, Math.floor((x + y) / 10));
      const cls = lvl === 0 ? `a0` : `a${lvl} avb${bucket}`;
      avRects.push(`<rect class="${cls}" x="${rx}" y="${ry}" width="${avCell}" height="${avCell}" rx="1.6"/>`);
    }
  }

  // Right column: 36x9 matrix containing 5x7 "ABIE" wordmark
  const matCols = 36;
  const matRows = 9;
  const mCell = 15.5;
  const mGap = 4.5;
  const mPitch = mCell + mGap; // 20
  const matW = matCols * mPitch - mGap; // 715.5
  const matX0 = 446;
  const matY0 = 88;

  // Build target mask from PIXEL_FONT_5X7 (left-aligned with metadata column)
  const letters = [...name];
  const letterStartCol = 0;
  const letterStep = 7; // 5 cols + 2 col gap
  const targetMap = new Map(); // "x,y" -> letterIndex
  letters.forEach((ch, li) => {
    const glyph = PIXEL_FONT_5X7[ch];
    if (!glyph) return;
    const ox = letterStartCol + li * letterStep;
    for (let r = 0; r < glyph.length; r += 1) {
      for (let c = 0; c < glyph[r].length; c += 1) {
        if (glyph[r][c] === '1') {
          targetMap.set(`${ox + c},${r + 1}`, li);
        }
      }
    }
  });

  // Seeded random initial contribution graph colors
  const rand = seededRandom(4208);
  const wordmarkRects = [];
  for (let r = 0; r < matRows; r += 1) {
    for (let c = 0; c < matCols; c += 1) {
      const x = f1(matX0 + c * mPitch);
      const y = f1(matY0 + r * mPitch);
      const key = `${c},${r}`;
      const isLit = targetMap.has(key);
      // Initial random graph level weighted realistically (more level 0..2, fewer 3..4)
      const rv = rand();
      let initLvl = 0;
      if (rv > 0.36 && rv <= 0.60) initLvl = 1;
      else if (rv > 0.60 && rv <= 0.78) initLvl = 2;
      else if (rv > 0.78 && rv <= 0.91) initLvl = 3;
      else if (rv > 0.91) initLvl = 4;

      if (isLit) {
        // Assign crisp brightness tone on the letter for subtle depth (row 0..6 gradient feel)
        const colBucket = Math.min(11, Math.floor((c / 26) * 12));
        wordmarkRects.push(`<rect class="wm lit-${colBucket}" x="${x}" y="${y}" width="${mCell}" height="${mCell}" rx="3.5" fill="${theme.squares[initLvl]}"/>`);
      } else {
        // Dimming ambient square that settles into calm grid base
        const ambientBucket = Math.min(5, Math.floor(c / 6));
        const finalBg = themeName === 'dark' ? theme.surfaceSubtle : theme.squares[0];
        wordmarkRects.push(`<rect class="wm bg-${initLvl}-${ambientBucket}" x="${x}" y="${y}" width="${mCell}" height="${mCell}" rx="3.5" fill="${finalBg}"/>`);
      }
    }
  }

  // Subtle decorative divider dot between avatar and content
  const rightMetaX = matX0 + matW;

  // CSS keyframes:
  // 0%..8%: random contribution graph visible
  // 8%..28%: ABIE letters assemble left-to-right; non-letter cells fade to quiet base
  // 28%..40%: diagonal blue glow sweep across ABIE
  // 40%..90%: steady finished hold (~6.0s of crisp ABIE!)
  // 90%..98%: smoothly dissolve back into random contribution graph for seamless reset
  const letterKfs = [];
  const litColor = themeName === 'dark' ? theme.squares[4] : '#2563EB';
  const peakColor = themeName === 'dark' ? '#DBEAFE' : '#60A5FA';
  const baseCellBg = themeName === 'dark' ? theme.surfaceSubtle : theme.squares[0];
  const baseCellOpacity = themeName === 'dark' ? '0.68' : '0.45';

  for (let i = 0; i < 12; i += 1) {
    const start = f1(7 + i * 1.4); // 7% -> 22.4%
    const lock = f1(start + 5.5); // 12.5% -> 27.9%
    const gStart = f1(28.5 + i * 0.8); // 28.5% -> 37.3%
    const gPeak = f1(gStart + 2.4);
    const gEnd = f1(gStart + 5.2);
    const initColor = theme.squares[i % 5];
    letterKfs.push(`
      .lit-${i}{fill:${litColor};animation:litK${i} ${LOOP_SEC}s cubic-bezier(0.22,1,0.36,1) infinite;}
      @keyframes litK${i}{
        0%,${start}%{fill:${initColor};opacity:${i % 3 === 0 ? '0.35' : '0.85'};transform:scale(0.94);}
        ${lock}%{fill:${litColor};opacity:1;transform:scale(1);}
        ${gStart}%{fill:${litColor};filter:brightness(1);transform:scale(1);}
        ${gPeak}%{fill:${peakColor};transform:scale(1.09);}
        ${gEnd}%,90%{fill:${litColor};opacity:1;transform:scale(1);}
        96%,100%{fill:${initColor};opacity:${i % 3 === 0 ? '0.35' : '0.85'};transform:scale(0.94);}
      }
    `);
  }

  const bgKfs = [];
  for (let lvl = 0; lvl <= 4; lvl += 1) {
    const initCol = theme.squares[lvl];
    const initOp = lvl === 0 ? (themeName === 'dark' ? '0.55' : '0.45') : '0.88';
    for (let b = 0; b < 6; b += 1) {
      const s = f1(8 + b * 2.2);
      const e = f1(s + 9);
      bgKfs.push(`
        .bg-${lvl}-${b}{fill:${baseCellBg};opacity:${baseCellOpacity};animation:bgK${lvl}_${b} ${LOOP_SEC}s ease-in-out infinite;}
        @keyframes bgK${lvl}_${b}{
          0%,${s}%{fill:${initCol};opacity:${initOp};}
          ${e}%,90%{fill:${baseCellBg};opacity:${baseCellOpacity};}
          96%,100%{fill:${initCol};opacity:${initOp};}
        }
      `);
    }
  }

  const avKfs = [];
  for (let b = 0; b < 8; b += 1) {
    const s = f1(b * 1.4);
    const p = f1(s + 8);
    const e = f1(s + 16);
    avKfs.push(`
      .avb${b}{animation:avShimmer${b} ${LOOP_SEC}s ease-in-out infinite;}
      @keyframes avShimmer${b}{
        0%,${s}%{opacity:0.86;}
        ${p}%{opacity:1;filter:brightness(1.14);}
        ${e}%,91%{opacity:1;filter:brightness(1);}
        97%,100%{opacity:0.86;}
      }
    `);
  }

  const shadeCss = shades
    .map((c, idx) => `.a${idx}{fill:${c};}`)
    .join('\n');

  const styleCss = `
    .wm{transform-box:fill-box;transform-origin:center;}
    .a0{fill:${shades[0]};opacity:${themeName === 'dark' ? '0.42' : '0.55'};}
    ${shadeCss}
    ${avKfs.join('\n')}
    ${letterKfs.join('\n')}
    ${bgKfs.join('\n')}
    .hdr-pulse{animation:hdrPulse ${LOOP_SEC}s ease-in-out infinite;}
    @keyframes hdrPulse{
      0%,35%,92%,100%{opacity:0.75;}
      50%,75%{opacity:1;}
    }
    @media (prefers-reduced-motion: reduce){
      .wm[class*="lit-"]{fill:${litColor} !important;opacity:1 !important;transform:none !important;}
      .wm[class*="bg-"]{fill:${baseCellBg} !important;opacity:${baseCellOpacity} !important;}
    }
  `;

  const sansText = `${location} ${roleLines.join(' ')} ${subtitle}`;
  const monoText = `${handle}`;
  const fontCss = await buildFontStyles([
    { family: 'InterSub', weight: 400, key: 'Inter400', text: subtitle + ' ' + location },
    { family: 'InterSub', weight: 600, key: 'Inter600', text: roleLines.join(' ') },
    { family: 'JBMonoSub', weight: 500, key: 'Mono500', text: monoText }
  ]);

  const roleSvg = roleLines
    .map(
      (line, i) =>
        `<text x="${matX0}" y="${302 + i * 26}" font-family="${SANS_STACK}" font-size="19" font-weight="600" fill="${theme.primary}" letter-spacing="-0.015em">${esc(line)}</text>`
    )
    .join('');

  // Minimal 3x3 location marker square icon
  const locX = rightMetaX - 58;
  const locIcon = `<g transform="translate(${locX - 18}, 52)" fill="none" stroke="${theme.muted}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M7 13s-4.5-3.6-4.5-6.8a4.5 4.5 0 0 1 9 0C11.5 9.4 7 13 7 13z"/><circle cx="7" cy="6.2" r="1.5" fill="${theme.accent}" stroke="none"/></g>`;

  const body = [
    renderCardShell(W, H, theme, 20),
    // Subtle corner contribution accent in top-right of card
    `<rect x="${avFrameX}" y="${f1(avFrameY)}" width="${f1(avFrameW)}" height="${f1(avFrameW)}" rx="14" fill="${theme.surface}" stroke="${theme.border}" stroke-width="1"/>`,
    `<g aria-label="40 by 40 contribution grid portrait of ${esc(config.profile.fullName)}">${avRects.join('')}</g>`,
    // Top meta bar aligned with wordmark
    `<rect class="hdr-pulse" x="${matX0}" y="55" width="8" height="8" rx="2" fill="${theme.accent}"/>`,
    `<text x="${matX0 + 16}" y="63.5" font-family="${MONO_STACK}" font-size="13.5" font-weight="500" fill="${theme.secondary}">${esc(handle)}</text>`,
    locIcon,
    `<text x="${rightMetaX}" y="63.5" text-anchor="end" font-family="${SANS_STACK}" font-size="13.5" font-weight="400" fill="${theme.muted}">${esc(location)}</text>`,
    // Wordmark container & squares
    `<g aria-label="${esc(name)}">${wordmarkRects.join('')}</g>`,
    // Role + Subtitle
    roleSvg,
    `<text x="${matX0}" y="366" font-family="${SANS_STACK}" font-size="16" font-weight="400" fill="${theme.secondary}">${esc(subtitle)}</text>`,
    // Subtle horizontal rule separating wordmark from bio
    `<line x1="${matX0}" y1="272" x2="${rightMetaX}" y2="272" stroke="${theme.border}" stroke-width="1"/>`
  ].join('\n');

  return wrapSvg({
    width: W,
    height: H,
    title: `${name} — ${config.profile.fullName}`,
    desc: `${config.profile.role}. ${subtitle}`,
    fontCss,
    styleCss,
    body
  });
}

// ---------------------------------------------------------------------------
// CARD 2: About (git log --graph) — 1280 x 320
// ---------------------------------------------------------------------------

async function renderAboutCard(themeName) {
  const theme = config.themes[themeName];
  const W = 1280;
  const H = 324;
  const commits = config.about.commits.map((c) => ({
    ...c,
    sha: shortSha(c.message)
  }));

  const rowStartY = 114;
  const rowStep = 50;
  const laneX = 68;
  const branchX = 92;

  const commitRows = commits.map((c, idx) => {
    const cy = rowStartY + idx * rowStep;
    const colonIdx = c.message.indexOf(':');
    const prefix = colonIdx !== -1 ? c.message.slice(0, colonIdx + 1) : '';
    const rest = colonIdx !== -1 ? c.message.slice(colonIdx + 1) : c.message;
    const nodeColor =
      idx === 0
        ? theme.squares[4]
        : idx === 1
          ? theme.squares[3]
          : idx === 2
            ? theme.squares[2]
            : theme.squares[1];

    const headBadge = c.isHead
      ? `<g><rect x="206" y="${cy - 13}" width="114" height="24" rx="6" fill="${theme.badgeBg}" stroke="${theme.badgeBorder}" stroke-width="1"/><text x="263" y="${cy + 3.5}" text-anchor="middle" font-family="${MONO_STACK}" font-size="11.5" font-weight="500" fill="${theme.badgeText}">${esc(config.about.ref)}</text></g>`
      : '';

    const msgX = c.isHead ? 336 : 206;
    return [
      `<g class="cm-${idx}">`,
      // Node square
      `<rect x="${laneX - 7}" y="${cy - 7}" width="14" height="14" rx="3.5" fill="${nodeColor}" stroke="${theme.bg}" stroke-width="2"/>`,
      // Commit SHA
      `<text x="122" y="${cy + 5}" font-family="${MONO_STACK}" font-size="14.5" font-weight="500" fill="${theme.accent}">${esc(c.sha)}</text>`,
      headBadge,
      // Commit message with typed prefix highlight
      `<text x="${msgX}" y="${cy + 5}" font-family="${MONO_STACK}" font-size="15.5" font-weight="400" fill="${theme.primary}"><tspan fill="${theme.accent}" font-weight="500">${esc(prefix)}</tspan>${esc(rest)}</text>`,
      idx < commits.length - 1
        ? `<line x1="122" y1="${cy + 25}" x2="1224" y2="${cy + 25}" stroke="${theme.border}" stroke-width="1" opacity="0.55"/>`
        : '',
      `</g>`
    ].join('');
  });

  // Subtle decorative branch line merging into HEAD commit for authentic git log --graph look
  const lineTop = rowStartY - 22;
  const lineBot = rowStartY + (commits.length - 1) * rowStep + 18;
  const mainLineLen = lineBot - lineTop;
  const branchPath = `M ${laneX} ${rowStartY + rowStep * 2} C ${branchX} ${rowStartY + rowStep * 2 - 12}, ${branchX} ${rowStartY + rowStep + 10}, ${branchX} ${rowStartY + 18} C ${branchX} ${rowStartY + 4}, ${laneX} ${rowStartY + 10}, ${laneX} ${rowStartY}`;

  const kfs = commits
    .map((_, idx) => {
      const s = f1(7 + idx * 5);
      const e = f1(s + 8);
      return `
        .cm-${idx}{opacity:1;transform:translateX(0);animation:cmIn${idx} ${LOOP_SEC}s cubic-bezier(0.22,1,0.36,1) infinite;}
        @keyframes cmIn${idx}{
          0%,${s}%{opacity:0;transform:translateX(-10px);}
          ${e}%,91%{opacity:1;transform:translateX(0);}
          97%,100%{opacity:0;transform:translateX(-10px);}
        }
      `;
    })
    .join('\n');

  const styleCss = `
    .gl-main{stroke-dasharray:${mainLineLen};stroke-dashoffset:0;animation:drawMain ${LOOP_SEC}s cubic-bezier(0.22,1,0.36,1) infinite;}
    @keyframes drawMain{
      0%,3%{stroke-dashoffset:${mainLineLen};opacity:0.4;}
      26%,91%{stroke-dashoffset:0;opacity:1;}
      97%,100%{stroke-dashoffset:${mainLineLen};opacity:0.4;}
    }
    .gl-branch{stroke-dasharray:170;stroke-dashoffset:0;animation:drawBranch ${LOOP_SEC}s cubic-bezier(0.22,1,0.36,1) infinite;}
    @keyframes drawBranch{
      0%,10%{stroke-dashoffset:170;opacity:0;}
      30%,91%{stroke-dashoffset:0;opacity:0.75;}
      97%,100%{stroke-dashoffset:170;opacity:0;}
    }
    ${kfs}
    @media (prefers-reduced-motion: reduce){
      .gl-main,.gl-branch{stroke-dashoffset:0 !important;opacity:1 !important;}
    }
  `;

  const monoChars = [
    'git log --graph --oneline --decorate',
    config.about.ref,
    ...commits.flatMap((c) => [c.sha, c.message])
  ].join(' ');

  const fontCss = await buildFontStyles([
    { family: 'InterSub', weight: 600, key: 'Inter600', text: 'About' },
    { family: 'JBMonoSub', weight: 400, key: 'Mono400', text: monoChars },
    { family: 'JBMonoSub', weight: 500, key: 'Mono500', text: monoChars }
  ]);

  const body = [
    renderCardShell(W, H, theme),
    // Header
    renderMiniCluster(48, 36, theme),
    `<text x="74" y="49" font-family="${SANS_STACK}" font-size="19" font-weight="600" fill="${theme.primary}" letter-spacing="-0.015em">About</text>`,
    `<text x="1228" y="48.5" text-anchor="end" font-family="${MONO_STACK}" font-size="13" font-weight="400" fill="${theme.muted}">git log --graph --oneline --decorate</text>`,
    `<line x1="48" y1="70" x2="1232" y2="70" stroke="${theme.border}" stroke-width="1"/>`,
    // Graph rail
    `<line x1="${laneX}" y1="${lineTop}" x2="${laneX}" y2="${lineBot}" stroke="${theme.border}" stroke-width="2" stroke-linecap="round"/>`,
    `<line class="gl-main" x1="${laneX}" y1="${lineTop}" x2="${laneX}" y2="${lineBot}" stroke="${theme.accent}" stroke-width="2" stroke-linecap="round"/>`,
    `<path class="gl-branch" d="${branchPath}" fill="none" stroke="${theme.squares[2]}" stroke-width="2" stroke-linecap="round"/>`,
    `<rect x="${branchX - 4}" y="${rowStartY + rowStep - 4}" width="8" height="8" rx="2" fill="${theme.bg}" stroke="${theme.squares[3]}" stroke-width="1.8" class="cm-1"/>`,
    // Commits
    commitRows.join('\n')
  ].join('\n');

  return wrapSvg({
    width: W,
    height: H,
    title: 'About — git log',
    desc: commits.map((c) => `${c.sha} ${c.message}`).join('; '),
    fontCss,
    styleCss,
    body
  });
}

// ---------------------------------------------------------------------------
// CARD 3: Tech Stack (Sequential flip-in tiles) — 1280 x 304
// ---------------------------------------------------------------------------

async function renderStackCard(themeName) {
  const theme = config.themes[themeName];
  const W = 1280;
  const H = 304;
  const tools = config.stack;

  const row1 = tools.slice(0, 6);
  const row2 = tools.slice(6);
  const tileW = 186;
  const tileH = 78;
  const gapX = 15;
  const gapY = 16;
  const r1W = row1.length * tileW + (row1.length - 1) * gapX;
  const r2W = row2.length * tileW + (row2.length - 1) * gapX;
  const r1X0 = (W - r1W) / 2;
  const r2X0 = (W - r2W) / 2;
  const r1Y = 98;
  const r2Y = r1Y + tileH + gapY;

  const renderTile = (tool, x, y, idx) => {
    const pipColor = theme.squares[1 + (idx % 4)];
    const wellFill = themeName === 'dark' ? theme.squares[0] : theme.surfaceSubtle;
    const iconColor = themeName === 'dark' ? theme.primary : theme.primary;
    return [
      `<g class="tk-${idx}">`,
      `<rect x="${f1(x)}" y="${f1(y)}" width="${tileW}" height="${tileH}" rx="12" fill="${theme.surface}" stroke="${theme.border}" stroke-width="1"/>`,
      `<rect x="${f1(x + 14)}" y="${f1(y + 15)}" width="48" height="48" rx="10" fill="${wellFill}" stroke="${theme.border}" stroke-width="1"/>`,
      renderIcon(tool.icon, x + 25, y + 26, 26, iconColor),
      `<text x="${f1(x + 74)}" y="${f1(y + 44.5)}" font-family="${SANS_STACK}" font-size="15.5" font-weight="500" fill="${theme.primary}" letter-spacing="-0.01em">${esc(tool.name)}</text>`,
      // Tiny contribution pip in top-right corner
      `<rect x="${f1(x + tileW - 18)}" y="${f1(y + 12)}" width="6" height="6" rx="1.8" fill="${pipColor}"/>`,
      `</g>`
    ].join('');
  };

  const tilesSvg = [
    ...row1.map((t, i) => renderTile(t, r1X0 + i * (tileW + gapX), r1Y, i)),
    ...row2.map((t, i) => renderTile(t, r2X0 + i * (tileW + gapX), r2Y, i + row1.length))
  ];

  const kfs = tools
    .map((_, i) => {
      const s = f1(4 + i * 2.1); // 4% -> 25%
      const mid = f1(s + 3.2);
      const e = f1(s + 5.8); // finishes around 31% (~3.7s)
      return `
        .tk-${i}{transform-box:fill-box;transform-origin:center;transform:scaleX(1);opacity:1;animation:flip${i} ${LOOP_SEC}s cubic-bezier(0.22,1,0.36,1) infinite;}
        @keyframes flip${i}{
          0%,${s}%{transform:scaleX(0.02);opacity:0;}
          ${mid}%{transform:scaleX(1.04);opacity:1;}
          ${e}%,91%{transform:scaleX(1);opacity:1;}
          97%,100%{transform:scaleX(0.02);opacity:0;}
        }
      `;
    })
    .join('\n');

  const fontCss = await buildFontStyles([
    { family: 'InterSub', weight: 500, key: 'Inter500', text: tools.map((t) => t.name).join(' ') },
    { family: 'InterSub', weight: 600, key: 'Inter600', text: 'Tech stack' },
    { family: 'JBMonoSub', weight: 400, key: 'Mono400', text: `${tools.length} tools` }
  ]);

  const body = [
    renderCardShell(W, H, theme),
    renderMiniCluster(48, 36, theme),
    `<text x="74" y="49" font-family="${SANS_STACK}" font-size="19" font-weight="600" fill="${theme.primary}" letter-spacing="-0.015em">Tech stack</text>`,
    `<text x="1228" y="48.5" text-anchor="end" font-family="${MONO_STACK}" font-size="13" font-weight="400" fill="${theme.muted}">${tools.length} tools</text>`,
    `<line x1="48" y1="70" x2="1232" y2="70" stroke="${theme.border}" stroke-width="1"/>`,
    tilesSvg.join('\n')
  ].join('\n');

  return wrapSvg({
    width: W,
    height: H,
    title: 'Tech stack',
    desc: tools.map((t) => t.name).join(', '),
    fontCss,
    styleCss: kfs,
    body
  });
}

// ---------------------------------------------------------------------------
// CARD 4: Stats (Logarithmic contribution-square towers) — 1280 x 352
// ---------------------------------------------------------------------------

async function renderStatsCard(themeName) {
  const theme = config.themes[themeName];
  const W = 1280;
  const H = 352;
  const s = gh.stats;
  const metrics = [
    { label: 'Repositories', value: s.repositories ?? 0 },
    { label: 'Stars', value: s.stars ?? 0 },
    { label: 'Commits', value: s.commits ?? 0 },
    { label: 'Issues', value: s.issues ?? 0 },
    { label: 'PRs', value: s.pullRequests ?? 0 }
  ];

  const maxVal = Math.max(10, ...metrics.map((m) => m.value));
  const logCap = Math.max(100, Math.ceil(maxVal * 1.35));
  const rows = 10;
  const cols = 4;
  const cell = 13;
  const gap = 4;
  const pitch = cell + gap;
  const towerW = cols * pitch - gap; // 64
  const towerH = rows * pitch - gap; // 166
  const baseY = 290;
  const topY = baseY - towerH; // 124
  const colSpan = (W - 160) / metrics.length; // 224

  const badge = renderSampleBadge(1232, 43, theme, gh.isSample);

  const towersSvg = [];
  const kfs = [];

  metrics.forEach((m, mi) => {
    const cx = 80 + colSpan * mi + colSpan / 2;
    const tx0 = cx - towerW / 2;
    const ratio = m.value <= 0 ? 0 : Math.min(1, Math.log10(m.value + 1) / Math.log10(logCap + 1));
    const litRows = m.value <= 0 ? 0 : Math.max(1, Math.round(ratio * rows));
    const valY = topY + (rows - litRows) * pitch - 14;

    // Subtle column pedestal rule
    towersSvg.push(`<rect x="${f1(tx0 - 8)}" y="${baseY + 8}" width="${towerW + 16}" height="2" rx="1" fill="${theme.border}"/>`);

    // 10 rows x 4 cols bottom-up
    for (let r = 0; r < rows; r += 1) {
      const y = baseY - (r + 1) * cell - r * gap;
      const isLit = r < litRows;
      // Brighter gradient as tower rises
      const shadeIdx = isLit ? Math.min(4, 1 + Math.floor((r / Math.max(1, rows - 1)) * 3.99)) : 0;
      const fill = isLit ? theme.squares[shadeIdx] : theme.surfaceSubtle;
      const stroke = isLit ? 'none' : theme.border;
      const strokeW = isLit ? 0 : 0.8;

      if (isLit) {
        const cls = `tw-${mi}-${r}`;
        const start = f1(4 + mi * 2.5 + r * 1.4);
        const end = f1(start + 4.5);
        kfs.push(`
          .${cls}{opacity:1;transform-box:fill-box;transform-origin:center;transform:scale(1);animation:stk${mi}_${r} ${LOOP_SEC}s cubic-bezier(0.22,1,0.36,1) infinite;}
          @keyframes stk${mi}_${r}{
            0%,${start}%{opacity:0.12;transform:scale(0.6);}
            ${end}%,91%{opacity:1;transform:scale(1);}
            97%,100%{opacity:0.12;transform:scale(0.6);}
          }
        `);
        for (let c = 0; c < cols; c += 1) {
          const x = tx0 + c * pitch;
          towersSvg.push(`<rect class="${cls}" x="${f1(x)}" y="${f1(y)}" width="${cell}" height="${cell}" rx="3" fill="${fill}"/>`);
        }
      } else {
        for (let c = 0; c < cols; c += 1) {
          const x = tx0 + c * pitch;
          towersSvg.push(`<rect x="${f1(x)}" y="${f1(y)}" width="${cell}" height="${cell}" rx="3" fill="${fill}" stroke="${stroke}" stroke-width="${strokeW}" opacity="${themeName === 'dark' ? '0.65' : '0.8'}"/>`);
        }
      }
    }

    // Numeric value resting cleanly above the lit tower cap
    const vStart = f1(4 + mi * 2.5 + litRows * 1.4 + 1);
    const vEnd = f1(vStart + 5);
    kfs.push(`
      .tv-${mi}{opacity:1;transform:translateY(0);animation:tval${mi} ${LOOP_SEC}s ease-out infinite;}
      @keyframes tval${mi}{
        0%,${vStart}%{opacity:0;transform:translateY(5px);}
        ${vEnd}%,91%{opacity:1;transform:translateY(0);}
        97%,100%{opacity:0;transform:translateY(5px);}
      }
    `);

    towersSvg.push(
      `<text class="tv-${mi}" x="${f1(cx)}" y="${f1(Math.max(106, valY))}" text-anchor="middle" font-family="${MONO_STACK}" font-size="22" font-weight="500" fill="${theme.primary}">${esc(formatNumber(m.value))}</text>`
    );
    towersSvg.push(
      `<text x="${f1(cx)}" y="${baseY + 34}" text-anchor="middle" font-family="${SANS_STACK}" font-size="14.5" font-weight="500" fill="${theme.secondary}">${esc(m.label)}</text>`
    );
  });

  const followerText = `${formatNumber(s.followers ?? 0)} followers · log10 scale`;
  const monoChars = [
    ...metrics.map((m) => formatNumber(m.value)),
    followerText,
    badge.text
  ].join(' ');

  const fontCss = await buildFontStyles([
    { family: 'InterSub', weight: 500, key: 'Inter500', text: metrics.map((m) => m.label).join(' ') },
    { family: 'InterSub', weight: 600, key: 'Inter600', text: 'Stats' },
    { family: 'JBMonoSub', weight: 400, key: 'Mono400', text: followerText },
    { family: 'JBMonoSub', weight: 500, key: 'Mono500', text: monoChars }
  ]);

  const metaRightX = gh.isSample ? 1106 : 1228;

  const body = [
    renderCardShell(W, H, theme),
    renderMiniCluster(48, 36, theme),
    `<text x="74" y="49" font-family="${SANS_STACK}" font-size="19" font-weight="600" fill="${theme.primary}" letter-spacing="-0.015em">Stats</text>`,
    `<text x="${metaRightX}" y="48.5" text-anchor="end" font-family="${MONO_STACK}" font-size="13" font-weight="400" fill="${theme.muted}">${esc(followerText)}</text>`,
    badge.svg,
    `<line x1="48" y1="70" x2="1232" y2="70" stroke="${theme.border}" stroke-width="1"/>`,
    towersSvg.join('\n')
  ].join('\n');

  return wrapSvg({
    width: W,
    height: H,
    title: 'Stats',
    desc: metrics.map((m) => `${m.label}: ${m.value}`).join(', ') + (gh.isSample ? ' (Sample Data)' : ''),
    fontCss,
    styleCss: kfs.join('\n'),
    body
  });
}

// ---------------------------------------------------------------------------
// CARD 5: Languages (10x10 = 100% grid) — 1280 x 304
// ---------------------------------------------------------------------------

async function renderLanguagesCard(themeName) {
  const theme = config.themes[themeName];
  const W = 1280;
  const H = 304;
  const langs = gh.languages ?? [];

  // Map top languages strictly to the blue 5-shade progression (highest = brightest/strongest)
  const palette =
    themeName === 'dark'
      ? [theme.squares[4], theme.squares[3], theme.squares[2], theme.squares[1], theme.squares[0]]
      : [theme.squares[4], theme.squares[3], theme.squares[2], theme.squares[1], theme.squares[0]];

  // Build 100 cells (1 cell = 1%)
  const cells = [];
  langs.forEach((l, li) => {
    for (let i = 0; i < l.percent; i += 1) {
      if (cells.length < 100) cells.push({ langIndex: li, color: palette[li % palette.length] });
    }
  });
  while (cells.length < 100) {
    cells.push({ langIndex: Math.max(0, langs.length - 1), color: palette[palette.length - 1] });
  }

  const gCell = 15;
  const gGap = 4;
  const gPitch = gCell + gGap; // 19
  const gx0 = 56;
  const gy0 = 92;

  const gridRects = [];
  for (let i = 0; i < 100; i += 1) {
    const row = Math.floor(i / 10);
    const col = i % 10;
    const x = gx0 + col * gPitch;
    const y = gy0 + row * gPitch;
    const c = cells[i];
    const bucket = Math.min(19, Math.floor(i / 5)); // 20 smooth sequential buckets
    const borderNeeded = c.color === theme.squares[0];
    gridRects.push(
      `<rect class="lg-${bucket}" x="${x}" y="${y}" width="${gCell}" height="${gCell}" rx="3.2" fill="${c.color}"${borderNeeded ? ` stroke="${theme.borderStrong}" stroke-width="0.8"` : ''}/>`
    );
  }

  const gridKfs = Array.from({ length: 20 }, (_, b) => {
    const s = f1(3 + b * 1.15); // 3% -> 24.85%
    const e = f1(s + 3.8);
    return `
      .lg-${b}{opacity:1;transform-box:fill-box;transform-origin:center;transform:scale(1);animation:lgIn${b} ${LOOP_SEC}s cubic-bezier(0.22,1,0.36,1) infinite;}
      @keyframes lgIn${b}{
        0%,${s}%{opacity:0.1;transform:scale(0.55);}
        ${e}%,91%{opacity:1;transform:scale(1);}
        97%,100%{opacity:0.1;transform:scale(0.55);}
      }
    `;
  });

  // Right-side ranked legend with square-bar breakdown
  const legX = 310;
  const legRight = 1228;
  const rowStartY = 110;
  const rowStep = 36;
  const barSquares = 24;
  const barCell = 10;
  const barGap = 3;
  const barX = 520;

  const legendRows = langs.map((l, idx) => {
    const cy = rowStartY + idx * rowStep;
    const color = palette[idx % palette.length];
    const borderNeeded = color === theme.squares[0];
    const filled = Math.round((l.percent / 100) * barSquares);
    const bar = [];
    for (let k = 0; k < barSquares; k += 1) {
      const bx = barX + k * (barCell + barGap);
      if (k < filled) {
        bar.push(`<rect x="${bx}" y="${cy - 5}" width="${barCell}" height="${barCell}" rx="2.5" fill="${color}"${borderNeeded ? ` stroke="${theme.borderStrong}" stroke-width="0.7"` : ''}/>`);
      } else {
        bar.push(`<rect x="${bx}" y="${cy - 5}" width="${barCell}" height="${barCell}" rx="2.5" fill="${theme.surfaceSubtle}" opacity="${themeName === 'dark' ? '0.6' : '0.85'}"/>`);
      }
    }
    const cls = `lr-${idx}`;
    const s = f1(6 + idx * 4.2);
    const e = f1(s + 7);
    gridKfs.push(`
      .${cls}{opacity:1;transform:translateX(0);animation:lrIn${idx} ${LOOP_SEC}s ease-out infinite;}
      @keyframes lrIn${idx}{
        0%,${s}%{opacity:0;transform:translateX(-8px);}
        ${e}%,91%{opacity:1;transform:translateX(0);}
        97%,100%{opacity:0;transform:translateX(-8px);}
      }
    `);

    const labelEnd = barX + barSquares * (barCell + barGap) + 32;
    const sqCountLabel = `${l.percent} ${l.percent === 1 ? 'square' : 'squares'}`;
    return [
      `<g class="${cls}">`,
      `<rect x="${legX}" y="${cy - 7}" width="14" height="14" rx="3.5" fill="${color}"${borderNeeded ? ` stroke="${theme.border}" stroke-width="0.8"` : ''}/>`,
      `<text x="${legX + 26}" y="${cy + 5.5}" font-family="${SANS_STACK}" font-size="16" font-weight="600" fill="${theme.primary}">${esc(l.name)}</text>`,
      bar.join(''),
      `<text x="${labelEnd + 24}" y="${cy + 5}" font-family="${MONO_STACK}" font-size="12.5" font-weight="400" fill="${theme.muted}">${esc(sqCountLabel)}</text>`,
      `<text x="${legRight}" y="${cy + 5.5}" text-anchor="end" font-family="${MONO_STACK}" font-size="16" font-weight="500" fill="${theme.primary}">${l.percent}%</text>`,
      `</g>`
    ].join('');
  });

  const badge = renderSampleBadge(1232, 43, theme, gh.isSample);
  const metaRightX = gh.isSample ? 1106 : 1228;
  const subInfo = '10×10 grid · 1 square = 1%';

  const fontCss = await buildFontStyles([
    { family: 'InterSub', weight: 600, key: 'Inter600', text: 'Languages ' + langs.map((l) => l.name).join(' ') },
    { family: 'JBMonoSub', weight: 400, key: 'Mono400', text: `${subInfo} squares square 0123456789` },
    { family: 'JBMonoSub', weight: 500, key: 'Mono500', text: `0123456789% ${badge.text}` }
  ]);

  const body = [
    renderCardShell(W, H, theme),
    renderMiniCluster(48, 36, theme),
    `<text x="74" y="49" font-family="${SANS_STACK}" font-size="19" font-weight="600" fill="${theme.primary}" letter-spacing="-0.015em">Languages</text>`,
    `<text x="${metaRightX}" y="48.5" text-anchor="end" font-family="${MONO_STACK}" font-size="13" font-weight="400" fill="${theme.muted}">${esc(subInfo)}</text>`,
    badge.svg,
    `<line x1="48" y1="70" x2="1232" y2="70" stroke="${theme.border}" stroke-width="1"/>`,
    // Grid frame
    `<g aria-label="10 by 10 language percentage grid">${gridRects.join('')}</g>`,
    `<line x1="274" y1="94" x2="274" y2="276" stroke="${theme.border}" stroke-width="1"/>`,
    legendRows.join('\n')
  ].join('\n');

  return wrapSvg({
    width: W,
    height: H,
    title: 'Languages',
    desc: langs.map((l) => `${l.name} ${l.percent}%`).join(', ') + (gh.isSample ? ' (Sample Data)' : ''),
    fontCss,
    styleCss: gridKfs.join('\n'),
    body
  });
}

// ---------------------------------------------------------------------------
// CARD 6: Streak (Contribution Calendar + Animated Longest Streak) — 1280 x 356
// ---------------------------------------------------------------------------

async function renderStreakCard(themeName) {
  const theme = config.themes[themeName];
  const W = 1280;
  const H = 356;
  const weeks = gh.calendar?.weeks ?? [];
  const streak = gh.streak ?? { current: 0, longest: 0, longestStart: null, longestEnd: null, totalContributions: 0 };

  const numWeeks = weeks.length || 53;
  const cell = 16.5;
  const gap = 5.5;
  const pitch = cell + gap; // 22
  const calW = numWeeks * pitch - gap;
  const calX0 = (W - calW) / 2;
  const calY0 = 108;

  // Build list of longest-streak dates in chronological order for sequential lighting
  const longestDates = [];
  if (streak.longestStart && streak.longestEnd) {
    for (const w of weeks) {
      for (const d of w.days) {
        if (d.date >= streak.longestStart && d.date <= streak.longestEnd) {
          longestDates.push(d.date);
        }
      }
    }
  }
  const streakIndexByDate = new Map(longestDates.map((d, i) => [d, i]));
  const streakTotal = Math.max(1, longestDates.length);

  // Month labels above first week that starts a new month
  let lastMonth = '';
  const monthLabels = [];
  for (let wi = 0; wi < weeks.length; wi += 1) {
    const first = weeks[wi].days[0];
    if (!first) continue;
    const m = formatMonth(first.date);
    if (m !== lastMonth) {
      lastMonth = m;
      // Avoid crowding the last column
      if (wi < numWeeks - 2) {
        monthLabels.push(
          `<text x="${f1(calX0 + wi * pitch)}" y="96" font-family="${MONO_STACK}" font-size="11.5" font-weight="400" fill="${theme.muted}">${esc(m)}</text>`
        );
      }
    }
  }

  const calRects = [];
  const kfs = [];
  const streakLitColor = themeName === 'dark' ? '#93C5FD' : '#1D4ED8';
  const streakStroke = themeName === 'dark' ? '#EFF6FF' : '#0F172A';

  for (let wi = 0; wi < weeks.length; wi += 1) {
    const days = weeks[wi].days;
    for (const d of days) {
      const x = f1(calX0 + wi * pitch);
      const y = f1(calY0 + (d.weekday ?? 0) * pitch);
      const baseColor = theme.squares[d.level ?? 0] ?? theme.squares[0];
      const sIdx = streakIndexByDate.get(d.date);

      if (sIdx !== undefined) {
        // Assign clean sequential keyframe per day of the longest streak!
        const s = f1(6 + (sIdx / streakTotal) * 28); // lights sequentially 6% -> 34%
        const peak = f1(s + 1.8);
        const hold = f1(s + 3.4);
        kfs.push(`
          .st-${sIdx}{fill:${streakLitColor};stroke:${streakStroke};stroke-width:0.9;transform-box:fill-box;transform-origin:center;animation:stLit${sIdx} ${LOOP_SEC}s cubic-bezier(0.22,1,0.36,1) infinite;}
          @keyframes stLit${sIdx}{
            0%,${s}%{fill:${baseColor};stroke:transparent;stroke-width:0;transform:scale(1);}
            ${peak}%{fill:${themeName === 'dark' ? '#EFF6FF' : '#3B82F6'};stroke:${streakStroke};stroke-width:1.2;transform:scale(1.18);}
            ${hold}%,90%{fill:${streakLitColor};stroke:${streakStroke};stroke-width:0.9;transform:scale(1);}
            96%,100%{fill:${baseColor};stroke:transparent;stroke-width:0;transform:scale(1);}
          }
        `);
        calRects.push(`<rect class="st-${sIdx}" x="${x}" y="${y}" width="${cell}" height="${cell}" rx="3.5"/>`);
      } else {
        calRects.push(`<rect x="${x}" y="${y}" width="${cell}" height="${cell}" rx="3.5" fill="${baseColor}" opacity="${d.level === 0 ? (themeName === 'dark' ? '0.68' : '0.85') : '0.78'}"/>`);
      }
    }
  }

  const badge = renderSampleBadge(1232, 43, theme, gh.isSample);
  const longestRange =
    streak.longestStart && streak.longestEnd
      ? `${formatShortDate(streak.longestStart)} – ${formatShortDate(streak.longestEnd)}`
      : '';
  const metaRightX = gh.isSample ? 1106 : 1228;

  // Less -> More legend
  const legY = 304;
  const legendStartX = 1094;
  const legendSquares = theme.squares
    .map((c, idx) => `<rect x="${legendStartX + 36 + idx * 16}" y="${legY - 9}" width="12" height="12" rx="2.8" fill="${c}"/>`)
    .join('');

  const statY = 309;
  const statsStrip = [
    { label: 'Current streak', value: `${streak.current} ${streak.current === 1 ? 'day' : 'days'}`, x: 56 },
    { label: 'Longest streak', value: `${streak.longest} ${streak.longest === 1 ? 'day' : 'days'}`, sub: longestRange, x: 332 },
    { label: 'Total contributions', value: formatNumber(streak.totalContributions), x: 676 }
  ];

  const statsSvg = statsStrip
    .map((st, idx) => {
      const accentDot = idx === 1 ? streakLitColor : theme.squares[3];
      const subX = st.x + st.value.length * 13.5 + 16;
      return [
        `<rect x="${st.x}" y="${statY - 24}" width="8" height="8" rx="2" fill="${accentDot}"/>`,
        `<text x="${st.x + 15}" y="${statY - 16}" font-family="${SANS_STACK}" font-size="12.5" font-weight="500" fill="${theme.muted}">${esc(st.label)}</text>`,
        `<text x="${st.x}" y="${statY + 10}" font-family="${MONO_STACK}" font-size="22" font-weight="500" fill="${theme.primary}">${esc(st.value)}</text>`,
        st.sub
          ? `<text x="${f1(subX)}" y="${statY + 7.5}" font-family="${MONO_STACK}" font-size="12.5" font-weight="400" fill="${theme.muted}">${esc(st.sub)}</text>`
          : ''
      ].join('');
    })
    .join('\n');

  const styleCss = `
    ${kfs.join('\n')}
    @media (prefers-reduced-motion: reduce){
      [class^="st-"]{fill:${streakLitColor} !important;stroke:${streakStroke} !important;stroke-width:0.9 !important;transform:none !important;}
    }
  `;

  const monoChars = [
    longestRange,
    'Less',
    'More',
    ...monthLabels.map((s) => s.replace(/<[^>]+>/g, '')),
    ...statsStrip.map((s) => s.value + ' ' + (s.sub ?? '')),
    badge.text
  ].join(' ');

  const fontCss = await buildFontStyles([
    { family: 'InterSub', weight: 500, key: 'Inter500', text: statsStrip.map((s) => s.label).join(' ') },
    { family: 'InterSub', weight: 600, key: 'Inter600', text: 'Streak' },
    { family: 'JBMonoSub', weight: 400, key: 'Mono400', text: monoChars },
    { family: 'JBMonoSub', weight: 500, key: 'Mono500', text: monoChars }
  ]);

  const body = [
    renderCardShell(W, H, theme),
    renderMiniCluster(48, 36, theme),
    `<text x="74" y="49" font-family="${SANS_STACK}" font-size="19" font-weight="600" fill="${theme.primary}" letter-spacing="-0.015em">Streak</text>`,
    longestRange
      ? `<text x="${metaRightX}" y="48.5" text-anchor="end" font-family="${MONO_STACK}" font-size="13" font-weight="400" fill="${theme.muted}">Longest run: ${esc(longestRange)}</text>`
      : '',
    badge.svg,
    `<line x1="48" y1="70" x2="1232" y2="70" stroke="${theme.border}" stroke-width="1"/>`,
    monthLabels.join(''),
    `<g aria-label="GitHub contribution calendar with longest streak highlighted">${calRects.join('')}</g>`,
    `<line x1="48" y1="274" x2="1232" y2="274" stroke="${theme.border}" stroke-width="1"/>`,
    statsSvg,
    `<text x="${legendStartX}" y="${legY + 1}" font-family="${MONO_STACK}" font-size="11.5" fill="${theme.muted}">Less</text>`,
    legendSquares,
    `<text x="${legendStartX + 36 + 5 * 16 + 4}" y="${legY + 1}" font-family="${MONO_STACK}" font-size="11.5" fill="${theme.muted}">More</text>`
  ].join('\n');

  return wrapSvg({
    width: W,
    height: H,
    title: 'Streak',
    desc: `Current streak ${streak.current} days, Longest streak ${streak.longest} days, Total contributions ${streak.totalContributions}` + (gh.isSample ? ' (Sample Data)' : ''),
    fontCss,
    styleCss,
    body
  });
}

// ---------------------------------------------------------------------------
// Section Header Strips (Projects & Links) — 1280 x 52
// ---------------------------------------------------------------------------

async function renderSectionHeaderCard(themeName, title, meta) {
  const theme = config.themes[themeName];
  const W = 1280;
  const H = 52;

  const fontCss = await buildFontStyles([
    { family: 'InterSub', weight: 600, key: 'Inter600', text: title },
    { family: 'JBMonoSub', weight: 400, key: 'Mono400', text: meta }
  ]);

  const body = [
    renderMiniCluster(8, 21, theme),
    `<text x="34" y="34" font-family="${SANS_STACK}" font-size="19" font-weight="600" fill="${theme.primary}" letter-spacing="-0.015em">${esc(title)}</text>`,
    `<line x1="${title.length * 11 + 54}" y1="28" x2="${1272 - meta.length * 8.4 - 16}" y2="28" stroke="${theme.border}" stroke-width="1"/>`,
    `<text x="1272" y="33" text-anchor="end" font-family="${MONO_STACK}" font-size="13" font-weight="400" fill="${theme.muted}">${esc(meta)}</text>`
  ].join('\n');

  return wrapSvg({
    width: W,
    height: H,
    title,
    desc: `${title} — ${meta}`,
    fontCss,
    styleCss: '',
    body
  });
}

// ---------------------------------------------------------------------------
// CARD 7: Individual Clickable Project Card — 1280 x 154
// ---------------------------------------------------------------------------

async function renderProjectCard(themeName, project, index) {
  const theme = config.themes[themeName];
  const W = 1280;
  const H = 154;

  // 5x5 pixel glyph inside rounded square well on the left
  const mat = PROJECT_GLYPHS[project.glyph] ?? PROJECT_GLYPHS.grid;
  const gCell = 11.5;
  const gGap = 3.5;
  const gPitch = gCell + gGap; // 15
  const gSpan = 5 * gPitch - gGap; // 71.5
  const wellSize = 102;
  const wellX = 28;
  const wellY = (H - wellSize) / 2; // 26
  const gx0 = wellX + (wellSize - gSpan) / 2;
  const gy0 = wellY + (wellSize - gSpan) / 2;

  const glyphRects = [];
  const kfs = [];
  for (let r = 0; r < 5; r += 1) {
    for (let c = 0; c < 5; c += 1) {
      const lvl = mat[r][c];
      const x = f1(gx0 + c * gPitch);
      const y = f1(gy0 + r * gPitch);
      if (lvl === 0) {
        glyphRects.push(`<rect x="${x}" y="${y}" width="${gCell}" height="${gCell}" rx="2.8" fill="${theme.surfaceSubtle}" opacity="${themeName === 'dark' ? '0.6' : '0.8'}"/>`);
      } else {
        const cls = `pg-${r}-${c}`;
        const s = f1(4 + index * 3 + (r + c) * 2.1);
        const p = f1(s + 3.2);
        const e = f1(s + 6.4);
        kfs.push(`
          .${cls}{transform-box:fill-box;transform-origin:center;animation:pgK${r}_${c} ${LOOP_SEC}s ease-in-out infinite;}
          @keyframes pgK${r}_${c}{
            0%,${s}%{opacity:0.45;transform:scale(0.88);}
            ${p}%{opacity:1;transform:scale(1.08);}
            ${e}%,90%{opacity:1;transform:scale(1);}
            97%,100%{opacity:0.45;transform:scale(0.88);}
          }
        `);
        glyphRects.push(`<rect class="${cls}" x="${x}" y="${y}" width="${gCell}" height="${gCell}" rx="2.8" fill="${theme.squares[lvl]}"/>`);
      }
    }
  }

  // Right arrow button
  const btnX = W - 76;
  const btnY = (H - 44) / 2;
  const arrowStart = f1(12 + index * 4);
  kfs.push(`
    .arr-${index}{transform-box:fill-box;transform-origin:center;animation:arrPulse ${LOOP_SEC}s ease-in-out infinite;}
    @keyframes arrPulse{
      0%,${arrowStart}%,${arrowStart + 10}%,92%,100%{transform:translate(0,0);}
      ${arrowStart + 5}%{transform:translate(2.5px,-2.5px);}
    }
  `);

  // Proportional width estimate for balanced title -> language pill spacing
  const estimateTitleWidth = (str, fs) => {
    let units = 0;
    for (const ch of str) {
      if ('ilIjtf'.includes(ch)) units += 0.33;
      else if ('mwMW'.includes(ch)) units += 0.85;
      else if (ch >= 'A' && ch <= 'Z') units += 0.66;
      else units += 0.56;
    }
    return units * fs;
  };
  const tx0 = 158;
  const nameW = estimateTitleWidth(project.name, 22) + 16;
  const langPillX = tx0 + nameW;
  const langPillW = project.language.length * 7.6 + 34;

  let curTagX = tx0;
  const tagChips = project.tags
    .map((tag) => {
      const w = tag.length * 7.8 + 26;
      const chip = [
        `<rect x="${f1(curTagX)}" y="102" width="${f1(w)}" height="25" rx="6" fill="${theme.chipBg}" stroke="${theme.chipBorder}" stroke-width="1"/>`,
        `<text x="${f1(curTagX + w / 2)}" y="118.5" text-anchor="middle" font-family="${MONO_STACK}" font-size="12" font-weight="400" fill="${theme.secondary}">${esc(tag)}</text>`
      ].join('');
      curTagX += w + 8;
      return chip;
    })
    .join('');

  const langDot = project.language === 'Python' ? theme.squares[4] : theme.squares[3];

  const fontCss = await buildFontStyles([
    { family: 'InterSub', weight: 400, key: 'Inter400', text: project.description },
    { family: 'InterSub', weight: 600, key: 'Inter600', text: project.name },
    { family: 'JBMonoSub', weight: 400, key: 'Mono400', text: project.tags.join(' ') },
    { family: 'JBMonoSub', weight: 500, key: 'Mono500', text: project.language }
  ]);

  const body = [
    renderCardShell(W, H, theme, 16),
    // Glyph well
    `<rect x="${wellX}" y="${wellY}" width="${wellSize}" height="${wellSize}" rx="12" fill="${theme.surface}" stroke="${theme.border}" stroke-width="1"/>`,
    `<g aria-hidden="true">${glyphRects.join('')}</g>`,
    // Title + Language pill
    `<text x="${tx0}" y="53" font-family="${SANS_STACK}" font-size="22" font-weight="600" fill="${theme.primary}" letter-spacing="-0.02em">${esc(project.name)}</text>`,
    `<rect x="${f1(langPillX)}" y="34" width="${f1(langPillW)}" height="25" rx="12.5" fill="${theme.badgeBg}" stroke="${theme.badgeBorder}" stroke-width="1"/>`,
    `<rect x="${f1(langPillX + 10)}" y="43" width="7" height="7" rx="2" fill="${langDot}"/>`,
    `<text x="${f1(langPillX + 23)}" y="50.5" font-family="${MONO_STACK}" font-size="12" font-weight="500" fill="${theme.badgeText}">${esc(project.language)}</text>`,
    // Description
    `<text x="${tx0}" y="84" font-family="${SANS_STACK}" font-size="15.5" font-weight="400" fill="${theme.secondary}">${esc(project.description)}</text>`,
    // Tags
    tagChips,
    // Arrow button
    `<rect x="${btnX}" y="${btnY}" width="44" height="44" rx="11" fill="${theme.surface}" stroke="${theme.border}" stroke-width="1"/>`,
    `<g class="arr-${index}">${renderArrowUpRight(btnX + 12, btnY + 12, 20, theme.accent, 2)}</g>`
  ].join('\n');

  return wrapSvg({
    width: W,
    height: H,
    title: `${project.name} — ${project.language}`,
    desc: `${project.description} Tags: ${project.tags.join(', ')}`,
    fontCss,
    styleCss: kfs.join('\n'),
    body
  });
}

// ---------------------------------------------------------------------------
// CARD 8: Individual Clickable Link Tile — 628 x 104 (paired 2x2)
// ---------------------------------------------------------------------------

async function renderLinkCard(themeName, link, index) {
  const theme = config.themes[themeName];
  const W = 628;
  const H = 104;
  const wellFill = themeName === 'dark' ? theme.squares[0] : theme.surfaceSubtle;

  const s = f1(8 + index * 5);
  const styleCss = `
    .lk-pip-${index}{animation:lkPip ${LOOP_SEC}s ease-in-out infinite;}
    @keyframes lkPip{
      0%,${s}%,${s + 10}%,92%,100%{opacity:0.45;fill:${theme.squares[2]};}
      ${s + 5}%{opacity:1;fill:${theme.squares[4]};}
    }
    .lk-arr-${index}{transform-box:fill-box;transform-origin:center;animation:lkArr ${LOOP_SEC}s ease-in-out infinite;}
    @keyframes lkArr{
      0%,${s}%,${s + 10}%,92%,100%{transform:translate(0,0);}
      ${s + 5}%{transform:translate(2px,-2px);}
    }
  `;

  const fontCss = await buildFontStyles([
    { family: 'InterSub', weight: 600, key: 'Inter600', text: link.label },
    { family: 'JBMonoSub', weight: 400, key: 'Mono400', text: link.handle }
  ]);

  const body = [
    renderCardShell(W, H, theme, 16),
    `<rect x="22" y="22" width="60" height="60" rx="13" fill="${wellFill}" stroke="${theme.border}" stroke-width="1"/>`,
    renderIcon(link.icon, 38, 38, 28, theme.primary),
    `<text x="102" y="47" font-family="${SANS_STACK}" font-size="19" font-weight="600" fill="${theme.primary}" letter-spacing="-0.015em">${esc(link.label)}</text>`,
    `<text x="102" y="71" font-family="${MONO_STACK}" font-size="14" font-weight="400" fill="${theme.secondary}">${esc(link.handle)}</text>`,
    `<rect class="lk-pip-${index}" x="${W - 82}" y="48.5" width="7" height="7" rx="2" fill="${theme.squares[3]}"/>`,
    `<rect x="${W - 64}" y="31" width="42" height="42" rx="10" fill="${theme.surface}" stroke="${theme.border}" stroke-width="1"/>`,
    `<g class="lk-arr-${index}">${renderArrowUpRight(W - 53, 42, 20, theme.accent, 2)}</g>`
  ].join('\n');

  return wrapSvg({
    width: W,
    height: H,
    title: `${link.label} — ${link.handle}`,
    desc: link.url,
    fontCss,
    styleCss,
    body
  });
}

// ---------------------------------------------------------------------------
// CARD 9: Terminal Footer — 1280 x 236
// ---------------------------------------------------------------------------

async function renderFooterCard(themeName) {
  const theme = config.themes[themeName];
  const W = 1280;
  const H = 236;
  const cmds = config.footer.commands;
  const status = config.footer.status;
  const lineStartY = 82;
  const lineStep = 31;

  // Each line revealed left-to-right by sliding an opaque background wipe off to the right
  // (Base style leaves wipe shifted away so prefers-reduced-motion shows the complete terminal!)
  const linesSvg = [];
  const kfs = [];

  cmds.forEach((cmd, idx) => {
    const y = lineStartY + idx * lineStep;
    const isPrompt = cmd.startsWith('$ ');
    const prompt = isPrompt ? '$ ' : '';
    const bodyText = isPrompt ? cmd.slice(2) : cmd;
    const s = f1(3 + idx * 8.5); // 3%, 11.5%, 20%
    const e = f1(s + 7.5); // 10.5%, 19%, 27.5%

    kfs.push(`
      .fw-${idx}{transform:translateX(1210px);animation:wipe${idx} ${LOOP_SEC}s steps(32,end) infinite;}
      @keyframes wipe${idx}{
        0%,${s}%{transform:translateX(0);}
        ${e}%,91%{transform:translateX(1210px);}
        96%,100%{transform:translateX(0);}
      }
    `);

    linesSvg.push(
      `<text x="52" y="${y}" font-family="${MONO_STACK}" font-size="16" font-weight="400" fill="${theme.primary}"><tspan fill="${theme.accent}" font-weight="500">${esc(prompt)}</tspan>${esc(bodyText)}</text>`,
      `<rect class="fw-${idx}" x="48" y="${y - 18}" width="1180" height="24" fill="${theme.bg}"/>`
    );
  });

  // Status confirmation line (✓ Everything up-to-date)
  const sy = lineStartY + cmds.length * lineStep + 18;
  kfs.push(`
    .f-ok{opacity:1;transform:translateY(0);animation:okIn ${LOOP_SEC}s cubic-bezier(0.22,1,0.36,1) infinite;}
    @keyframes okIn{
      0%,29%{opacity:0;transform:translateY(4px);}
      34%,91%{opacity:1;transform:translateY(0);}
      96%,100%{opacity:0;transform:translateY(4px);}
    }
    .f-cur{animation:curBlink 1.1s steps(1,end) infinite;}
    @keyframes curBlink{
      0%,49%{opacity:1;}
      50%,100%{opacity:0;}
    }
    @media (prefers-reduced-motion: reduce){
      [class^="fw-"]{transform:translateX(1210px) !important;opacity:0 !important;}
    }
  `);

  const checkBox = [
    `<rect x="52" y="${sy - 14}" width="18" height="18" rx="4.5" fill="${theme.badgeBg}" stroke="${theme.badgeBorder}" stroke-width="1"/>`,
    `<path d="M56.5 ${sy - 5}l3 3 6-6" fill="none" stroke="${theme.accent}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`
  ].join('');

  const monoChars = [
    `${config.profile.username} — zsh`,
    ...cmds,
    status,
    'ready'
  ].join(' ');

  const fontCss = await buildFontStyles([
    { family: 'JBMonoSub', weight: 400, key: 'Mono400', text: monoChars },
    { family: 'JBMonoSub', weight: 500, key: 'Mono500', text: '$ ' + status + ' ready' }
  ]);

  const body = [
    renderCardShell(W, H, theme, 18),
    // Terminal chrome top bar with contribution-square controls
    `<rect x="1" y="1" width="${W - 2}" height="42" rx="17" fill="${theme.surface}"/>`,
    `<rect x="1" y="24" width="${W - 2}" height="19" fill="${theme.surface}"/>`,
    `<line x1="1" y1="43" x2="${W - 1}" y2="43" stroke="${theme.border}" stroke-width="1"/>`,
    `<rect x="24" y="17" width="10" height="10" rx="3" fill="${theme.squares[1]}"/>`,
    `<rect x="42" y="17" width="10" height="10" rx="3" fill="${theme.squares[2]}"/>`,
    `<rect x="60" y="17" width="10" height="10" rx="3" fill="${theme.squares[4]}"/>`,
    `<text x="${W / 2}" y="27" text-anchor="middle" font-family="${MONO_STACK}" font-size="13" font-weight="400" fill="${theme.muted}">${esc(`${config.profile.username} — zsh`)}</text>`,
    `<rect x="${W - 76}" y="18.5" width="7" height="7" rx="2" fill="${theme.accent}"/>`,
    `<text x="${W - 62}" y="26.5" font-family="${MONO_STACK}" font-size="12" font-weight="500" fill="${theme.muted}">ready</text>`,
    // Terminal commands
    linesSvg.join('\n'),
    // Status confirmation + blinking block cursor
    `<g class="f-ok">${checkBox}<text x="80" y="${sy + 1}" font-family="${MONO_STACK}" font-size="16" font-weight="500" fill="${theme.accent}">${esc(status)}</text><rect class="f-cur" x="${80 + status.length * 9.8 + 10}" y="${sy - 13}" width="9" height="17" rx="2" fill="${theme.accent}"/></g>`
  ].join('\n');

  return wrapSvg({
    width: W,
    height: H,
    title: 'Footer — Terminal',
    desc: `${cmds.join(' ; ')} — ${status}`,
    fontCss,
    styleCss: kfs.join('\n'),
    body
  });
}

// ---------------------------------------------------------------------------
// Main Build Pipeline
// ---------------------------------------------------------------------------

async function main() {
  rmSync(OUT_DIR, { recursive: true, force: true });
  mkdirSync(OUT_DIR, { recursive: true });

  const avatarGrid = await loadAvatarLevels(40);
  const generated = [];

  const emit = (fileName, content) => {
    const outPath = resolve(OUT_DIR, fileName);
    writeFileSync(outPath, content, 'utf8');
    generated.push({ fileName, bytes: Buffer.byteLength(content, 'utf8') });
  };

  for (const themeName of ['dark', 'light']) {
    emit(`header-${themeName}.svg`, await renderHeaderCard(themeName, avatarGrid));
    emit(`about-${themeName}.svg`, await renderAboutCard(themeName));
    emit(`stack-${themeName}.svg`, await renderStackCard(themeName));
    emit(`stats-${themeName}.svg`, await renderStatsCard(themeName));
    emit(`languages-${themeName}.svg`, await renderLanguagesCard(themeName));
    emit(`streak-${themeName}.svg`, await renderStreakCard(themeName));
    emit(
      `projects-header-${themeName}.svg`,
      await renderSectionHeaderCard(themeName, 'Featured projects', `${config.projects.length} repositories`)
    );
    for (let i = 0; i < config.projects.length; i += 1) {
      const p = config.projects[i];
      emit(`project-${p.id}-${themeName}.svg`, await renderProjectCard(themeName, p, i));
    }
    emit(
      `links-header-${themeName}.svg`,
      await renderSectionHeaderCard(themeName, 'Links', `${config.links.length} channels`)
    );
    for (let i = 0; i < config.links.length; i += 1) {
      const l = config.links[i];
      emit(`link-${l.id}-${themeName}.svg`, await renderLinkCard(themeName, l, i));
    }
    emit(`footer-${themeName}.svg`, await renderFooterCard(themeName));
  }

  const totalKb = (generated.reduce((s, g) => s + g.bytes, 0) / 1024).toFixed(1);
  console.log(`Rendered ${generated.length} SVG cards (${totalKb} KB total) to profile/cards/`);
  for (const g of generated) {
    console.log(`  ${g.fileName.padEnd(36)} ${(g.bytes / 1024).toFixed(1).padStart(6)} KB`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
