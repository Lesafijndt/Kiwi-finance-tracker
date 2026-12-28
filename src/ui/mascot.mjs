export const KIWI_MOODS = Object.freeze(['PROUD', 'SNIFFING', 'RUFFLED', 'SLEEPY', 'PARTY']);

export function resolveKiwiMood({
  captureCount = 0,
  hasTransactions = false,
  budgetProgress = null,
  overLimitOrDaily = false
} = {}) {
  if (!hasTransactions && captureCount === 0) return 'SLEEPY';
  if (overLimitOrDaily || (budgetProgress !== null && budgetProgress >= 0.9)) return 'RUFFLED';
  if (captureCount > 0) return 'SNIFFING';
  return 'PROUD';
}

const CATEGORY_CLASS_MAP = {
  Groceries: 'cat-groceries',
  'Dining & Coffee': 'cat-dining',
  'Transport & Fuel': 'cat-transport',
  'Transfers & P2P': 'cat-transfers',
  'Cash & ATM': 'cat-cash',
  Subscriptions: 'cat-subscriptions',
  Shopping: 'cat-shopping',
  Utilities: 'cat-utilities',
  Health: 'cat-health',
  'Income & Top-up': 'cat-income'
};

export function kiwiCategoryClass(category) {
  return CATEGORY_CLASS_MAP[category] || 'cat-other';
}

export function kiwiCategoryVisual(category, blackTheme = false) {
  switch (category) {
    case 'Groceries':
      return blackTheme ? { container: '#1B3324', content: '#AEDF9E' } : { container: '#E2F1DB', content: '#1F5A32' };
    case 'Dining & Coffee':
      return blackTheme ? { container: '#342416', content: '#F2C28E' } : { container: '#F7E8D8', content: '#7A441A' };
    case 'Transport & Fuel':
      return blackTheme ? { container: '#162C3B', content: '#9ACCF0' } : { container: '#DCECF6', content: '#1B4F72' };
    case 'Transfers & P2P':
      return blackTheme ? { container: '#26213D', content: '#C5B9F5' } : { container: '#E7E4F8', content: '#453482' };
    case 'Cash & ATM':
      return blackTheme ? { container: '#332D16', content: '#EAD586' } : { container: '#F4EED4', content: '#6B5614' };
    case 'Subscriptions':
      return blackTheme ? { container: '#381C2C', content: '#F0A6CC' } : { container: '#F5E1EC', content: '#7B2855' };
    case 'Shopping':
      return blackTheme ? { container: '#3B1F1B', content: '#F5AFA3' } : { container: '#F8E3DE', content: '#833326' };
    case 'Utilities':
      return blackTheme ? { container: '#15312E', content: '#8EDBD3' } : { container: '#DAEFEB', content: '#155852' };
    case 'Health':
      return blackTheme ? { container: '#3B1A21', content: '#F5A3B3' } : { container: '#F9E0E4', content: '#872235' };
    case 'Income & Top-up':
      return blackTheme ? { container: '#153528', content: '#8BE2BA' } : { container: '#D7F0E4', content: '#135B3E' };
    default:
      return blackTheme ? { container: '#232924', content: '#C5CEC3' } : { container: '#EBECE4', content: '#4A5448' };
  }
}

function featherArcPath(cx, cy, r) {
  return `M ${(cx - r).toFixed(2)} ${cy.toFixed(2)} Q ${cx.toFixed(2)} ${(cy + r * 0.85).toFixed(2)} ${(cx + r).toFixed(2)} ${cy.toFixed(2)}`;
}

function sproutGroup(bx, by, scale, tiltDeg) {
  const s = scale;
  const stemEndY = by - 8.5 * s;
  const leftLeaf = `M ${bx} ${by - 5.5 * s} Q ${bx - 9.5 * s} ${by - 14.5 * s} ${bx - 11.5 * s} ${by - 6 * s} Q ${bx - 6 * s} ${by - 3.5 * s} ${bx} ${by - 5.5 * s} Z`;
  const rightLeaf = `M ${bx} ${by - 7 * s} Q ${bx + 9 * s} ${by - 16 * s} ${bx + 11.5 * s} ${by - 7.5 * s} Q ${bx + 6 * s} ${by - 5 * s} ${bx} ${by - 7 * s} Z`;
  return `<g transform="rotate(${tiltDeg} ${bx} ${by})">
    <line x1="${bx}" y1="${by}" x2="${bx}" y2="${stemEndY}" stroke="#6BBF59" stroke-width="${(2.2 * s).toFixed(2)}" stroke-linecap="round"/>
    <path d="${leftLeaf}" fill="#6BBF59"/>
    <path d="${rightLeaf}" fill="#A9E07B"/>
  </g>`;
}

function sparklePath(cx, cy, r) {
  return `M ${cx} ${cy - r} Q ${cx} ${cy} ${cx + r} ${cy} Q ${cx} ${cy} ${cx} ${cy + r} Q ${cx} ${cy} ${cx - r} ${cy} Q ${cx} ${cy} ${cx} ${cy - r} Z`;
}

function zGlyphPath(cx, cy, size) {
  const h = size * 0.5;
  return `M ${cx - h} ${cy - h} L ${cx + h} ${cy - h} L ${cx - h} ${cy + h} L ${cx + h} ${cy + h}`;
}

/**
 * Renders the Kiwi mascot SVG markup faithfully matching KiwiMascot.kt across all 5 moods.
 * @param {'PROUD'|'SNIFFING'|'RUFFLED'|'SLEEPY'|'PARTY'} mood
 * @param {{ size?: number }} [options]
 */
export function renderKiwiMascotSvg(mood = 'PROUD', { size = 72 } = {}) {
  const safeMood = KIWI_MOODS.includes(mood) ? mood : 'PROUD';
  const dim = Math.max(24, Math.min(256, Number(size) || 72));
  const parts = [];

  // Ground shadow
  parts.push('<ellipse cx="49" cy="88.5" rx="27" ry="4.5" fill="#142117" fill-opacity="0.14"/>');

  if (safeMood === 'SLEEPY') {
    parts.push('<ellipse cx="50" cy="59" rx="32" ry="25" fill="#8B5E34"/>');
    parts.push('<ellipse cx="49" cy="60" rx="23" ry="16" fill="#A6784D" fill-opacity="0.45"/>');
    parts.push(`<path d="${featherArcPath(32, 52, 8)}" fill="none" stroke="#623F1F" stroke-opacity="0.35" stroke-width="2.1" stroke-linecap="round"/>`);
    parts.push(`<path d="${featherArcPath(45, 58, 8)}" fill="none" stroke="#623F1F" stroke-opacity="0.35" stroke-width="2.1" stroke-linecap="round"/>`);
    parts.push(`<path d="${featherArcPath(37, 66, 7)}" fill="none" stroke="#623F1F" stroke-opacity="0.35" stroke-width="1.8" stroke-linecap="round"/>`);
    // Tucked curved beak
    parts.push('<path d="M 72 62 Q 84 66 87 74 Q 78 73 69 69 Z" fill="#F2D6A2"/>');
    parts.push('<circle cx="83.5" cy="72" r="1.2" fill="#1B1916" fill-opacity="0.65"/>');
    // Closed sleepy eye + blush
    parts.push('<path d="M 59 56 Q 64 61 69 56" fill="none" stroke="#1B1916" stroke-width="2.6" stroke-linecap="round"/>');
    parts.push('<circle cx="58" cy="63" r="3.2" fill="#E58C7E" fill-opacity="0.45"/>');
    parts.push(sproutGroup(52, 35, 0.85, 18));
    parts.push(`<path d="${zGlyphPath(75, 34, 6.5)}" fill="none" stroke="#A9E07B" stroke-opacity="0.9" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>`);
    parts.push(`<path d="${zGlyphPath(84, 23, 8.5)}" fill="none" stroke="#A9E07B" stroke-opacity="0.7" stroke-width="2.0" stroke-linecap="round" stroke-linejoin="round"/>`);
  } else {
    // Feet
    parts.push('<line x1="39" y1="74" x2="38" y2="86" stroke="#D09C5A" stroke-width="3.8" stroke-linecap="round"/>');
    parts.push('<line x1="38" y1="86" x2="45" y2="87" stroke="#D09C5A" stroke-width="3.2" stroke-linecap="round"/>');
    parts.push('<line x1="38" y1="86" x2="33" y2="87" stroke="#D09C5A" stroke-width="3.2" stroke-linecap="round"/>');
    parts.push('<line x1="54" y1="75" x2="55" y2="86" stroke="#D09C5A" stroke-width="3.8" stroke-linecap="round"/>');
    parts.push('<line x1="55" y1="86" x2="62" y2="87" stroke="#D09C5A" stroke-width="3.2" stroke-linecap="round"/>');
    parts.push('<line x1="55" y1="86" x2="50" y2="87" stroke="#D09C5A" stroke-width="3.2" stroke-linecap="round"/>');

    // Ruffled zig-zag outer feathers
    if (safeMood === 'RUFFLED') {
      const pts = [];
      const spikes = 14;
      for (let i = 0; i < spikes * 2; i++) {
        const angle = (i * Math.PI) / spikes;
        const rx = i % 2 === 0 ? 32 : 26;
        const ry = i % 2 === 0 ? 28 : 23;
        pts.push(`${(44 + Math.cos(angle) * rx).toFixed(2)},${(54 + Math.sin(angle) * ry).toFixed(2)}`);
      }
      parts.push(`<polygon points="${pts.join(' ')}" fill="#744C27"/>`);
    }

    const bodyY = safeMood === 'SNIFFING' ? 3 : 0;
    // Chubby body + belly + feather arcs
    parts.push(`<ellipse cx="44" cy="${55.5 + bodyY}" rx="28" ry="23.5" fill="#8B5E34"/>`);
    parts.push(`<ellipse cx="43" cy="${57.5 + bodyY}" rx="19" ry="15.5" fill="#A6784D" fill-opacity="0.42"/>`);
    parts.push(`<path d="${featherArcPath(29, 50 + bodyY, 7.5)}" fill="none" stroke="#623F1F" stroke-opacity="0.35" stroke-width="2" stroke-linecap="round"/>`);
    parts.push(`<path d="${featherArcPath(40, 57 + bodyY, 8)}" fill="none" stroke="#623F1F" stroke-opacity="0.35" stroke-width="2.1" stroke-linecap="round"/>`);
    parts.push(`<path d="${featherArcPath(32, 65 + bodyY, 7)}" fill="none" stroke="#623F1F" stroke-opacity="0.35" stroke-width="1.8" stroke-linecap="round"/>`);

    // Head
    const hx = safeMood === 'SNIFFING' ? 63 : 60;
    const hy = safeMood === 'SNIFFING' ? 48 : safeMood === 'PARTY' ? 36 : 39;
    const hr = 17.5;
    parts.push(`<circle cx="${hx}" cy="${hy}" r="${hr}" fill="#8B5E34"/>`);

    // Long slender curved beak + nostril
    if (safeMood === 'SNIFFING') {
      const beak = `M ${hx + 11} ${hy + 1} Q ${hx + 23} ${hy + 9} ${hx + 24} ${hy + 27} Q ${hx + 17} ${hy + 14} ${hx + 7} ${hy + 8} Z`;
      parts.push(`<path d="${beak}" fill="#F2D6A2" stroke="#D9AE6C" stroke-opacity="0.5" stroke-width="1.2" stroke-linejoin="round"/>`);
      parts.push(`<circle cx="${hx + 22.2}" cy="${hy + 21}" r="1.1" fill="#1B1916" fill-opacity="0.72"/>`);
    } else {
      const lift = safeMood === 'PARTY' ? -4 : 0;
      const beak = `M ${hx + 12} ${hy - 2} Q ${hx + 27} ${hy + 1 + lift} ${hx + 34} ${hy + 12 + lift} Q ${hx + 23} ${hy + 7 + lift} ${hx + 10} ${hy + 6} Z`;
      parts.push(`<path d="${beak}" fill="#F2D6A2" stroke="#D9AE6C" stroke-opacity="0.5" stroke-width="1.2" stroke-linejoin="round"/>`);
      parts.push(`<circle cx="${hx + 29.5}" cy="${hy + 9.2 + lift}" r="1.1" fill="#1B1916" fill-opacity="0.72"/>`);
    }

    // Crown sprout
    const tilt = safeMood === 'RUFFLED' ? -20 : safeMood === 'SNIFFING' ? 22 : safeMood === 'PARTY' ? -8 : 0;
    parts.push(sproutGroup(hx - 2, hy - hr + 1, 1, tilt));

    // Eye + expression
    const ex = hx + 4.5;
    const ey = hy - 2.5;
    if (safeMood === 'RUFFLED') {
      parts.push(`<circle cx="${ex}" cy="${ey}" r="5.2" fill="#FFFFFF"/>`);
      parts.push(`<circle cx="${ex}" cy="${ey}" r="2.4" fill="#1B1916"/>`);
      parts.push(`<circle cx="${ex + 1}" cy="${ey - 1}" r="0.9" fill="#FFFFFF"/>`);
      parts.push(`<line x1="${hx + 14}" y1="${hy - 18}" x2="${hx + 19}" y2="${hy - 24}" stroke="#FFD594" stroke-width="2.4" stroke-linecap="round"/>`);
    } else if (safeMood === 'PARTY') {
      parts.push(`<path d="M ${ex - 4.5} ${ey + 1} Q ${ex} ${ey - 4.5} ${ex + 4.5} ${ey + 1}" fill="none" stroke="#1B1916" stroke-width="2.8" stroke-linecap="round"/>`);
      parts.push(`<circle cx="${ex - 1}" cy="${ey + 6}" r="3.2" fill="#E58C7E" fill-opacity="0.65"/>`);
      parts.push(`<path d="${sparklePath(84, 20, 6.5)}" fill="#F5C85B"/>`);
      parts.push(`<path d="${sparklePath(22, 22, 5)}" fill="#A9E07B"/>`);
    } else if (safeMood === 'SNIFFING') {
      parts.push(`<circle cx="${ex}" cy="${ey}" r="3.4" fill="#1B1916"/>`);
      parts.push(`<circle cx="${ex + 1}" cy="${ey + 0.8}" r="1.2" fill="#FFFFFF"/>`);
      const coinX = hx + 25;
      const coinY = 82;
      parts.push(`<circle cx="${coinX}" cy="${coinY}" r="5.5" fill="#F5C85B"/>`);
      parts.push(`<circle cx="${coinX}" cy="${coinY}" r="3.6" fill="none" stroke="#D99A26" stroke-width="1.4"/>`);
      parts.push(`<line x1="${coinX - 7}" y1="${coinY - 6}" x2="${coinX - 10}" y2="${coinY - 9}" stroke="#A9E07B" stroke-opacity="0.85" stroke-width="1.6" stroke-linecap="round"/>`);
    } else {
      parts.push(`<circle cx="${ex}" cy="${ey}" r="3.6" fill="#1B1916"/>`);
      parts.push(`<circle cx="${ex + 1.2}" cy="${ey - 1.2}" r="1.3" fill="#FFFFFF"/>`);
      parts.push(`<circle cx="${ex - 1}" cy="${ey + 5.5}" r="3.0" fill="#E58C7E" fill-opacity="0.5"/>`);
    }
  }

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="${dim}" height="${dim}" role="img" aria-label="Kiwi mascot (${safeMood})">${parts.join('')}</svg>`;
}

/**
 * Returns a DOM element containing the rendered Kiwi mascot SVG.
 */
export function renderKiwiMascot(mood = 'PROUD', options = {}) {
  const doc = new DOMParser().parseFromString(renderKiwiMascotSvg(mood, options), 'image/svg+xml');
  return doc.documentElement;
}
