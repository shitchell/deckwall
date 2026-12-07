// A small built-in set of generic line icons (24×24, stroked in currentColor, so they
// take the theme's colours). Built with createElementNS; no innerHTML. Deliberately
// generic: no brand logos (see DECISIONS, "Counters: generic icons, not brand logos").
//   iconElement(name) -> <svg class="icon" data-icon=name> for a known name; a
//   <span class="icon-text"> holding the name as text for anything else (an emoji or a
//   short word works); null for an empty name.
const SVG_NS = 'http://www.w3.org/2000/svg';

// name -> [[tag, attrs], ...]
const SHAPES = {
  mail: [
    ['rect', { x: 3, y: 5, width: 18, height: 14, rx: 2 }],
    ['path', { d: 'M3.5 6.5 12 13l8.5-6.5' }],
  ],
  chat: [['path', { d: 'M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9l-5 4v-4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z' }]],
  bell: [
    ['path', { d: 'M6 16v-5a6 6 0 0 1 12 0v5l2 2H4z' }],
    ['path', { d: 'M10 21h4' }],
  ],
  ticket: [
    ['path', { d: 'M3 7a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v3a2 2 0 0 0 0 4v3a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-3a2 2 0 0 0 0-4z' }],
    ['path', { d: 'M15 6v12', 'stroke-dasharray': '2 2' }],
  ],
  build: [
    ['path', { d: 'M12 3l8 4.5v9L12 21l-8-4.5v-9z' }],
    ['path', { d: 'M4 7.5l8 4.5 8-4.5M12 12v9' }],
  ],
  calendar: [
    ['rect', { x: 3, y: 5, width: 18, height: 16, rx: 2 }],
    ['path', { d: 'M3 10h18M8 3v4M16 3v4' }],
  ],
  alert: [
    ['path', { d: 'M12 3l10 18H2z' }],
    ['path', { d: 'M12 10v5M12 18v.01' }],
  ],
  check: [
    ['circle', { cx: 12, cy: 12, r: 9 }],
    ['path', { d: 'M8 12.5l3 3 5-6' }],
  ],
  // Status categories (e.g. Jira's to do / in progress / done): hollow, half-filled,
  // checked; one radius, so they line up in a column.
  circle: [['circle', { cx: 12, cy: 12, r: 8 }]],
  'circle-half': [
    ['circle', { cx: 12, cy: 12, r: 8 }],
    ['path', { d: 'M12 4a8 8 0 0 1 0 16z', fill: 'currentColor' }],
  ],
  'circle-check': [
    ['circle', { cx: 12, cy: 12, r: 8 }],
    ['path', { d: 'M8.5 12.3l2.4 2.4 4.6-5.2' }],
  ],
  star: [['path', { d: 'M12 3.3l2.4 6.3 6.6.3-5.2 4.1 1.8 6.5-5.6-3.7-5.6 3.7 1.8-6.5L3 9.9l6.6-.3z' }]],
  // Kinds of conversation (the `sources` convention's item `kind`): one person, a group,
  // a meeting, a channel.
  user: [
    ['circle', { cx: 12, cy: 8, r: 4 }],
    ['path', { d: 'M4 21v-1a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v1' }],
  ],
  users: [
    ['circle', { cx: 9, cy: 8, r: 3.5 }],
    ['path', { d: 'M2.5 20v-.5A5.5 5.5 0 0 1 8 14h2a5.5 5.5 0 0 1 5.5 5.5v.5' }],
    ['path', { d: 'M15.5 4.6a3.5 3.5 0 0 1 0 6.8M18 14.2a5.5 5.5 0 0 1 3.5 5.3v.5' }],
  ],
  video: [
    ['rect', { x: 2.5, y: 6, width: 13, height: 12, rx: 2 }],
    ['path', { d: 'M15.5 10.5l6-3.5v10l-6-3.5z' }],
  ],
  hash: [['path', { d: 'M5 9h15M4 15h15M10 3 8 21M16 3l-2 18' }]],
};

export const ICON_NAMES = Object.freeze(Object.keys(SHAPES));

function svgEl(tag, attrs) {
  const e = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  return e;
}

export function iconElement(name) {
  if (name === null || name === undefined || name === '') return null;
  const key = String(name);
  const shapes = Object.prototype.hasOwnProperty.call(SHAPES, key) ? SHAPES[key] : null;
  if (!shapes) {
    const span = document.createElement('span');
    span.className = 'icon-text';
    span.textContent = key;
    return span;
  }
  const svg = svgEl('svg', {
    class: 'icon',
    'data-icon': key,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    'stroke-width': 2,
    'stroke-linecap': 'round',
    'stroke-linejoin': 'round',
    'aria-hidden': 'true',
    focusable: 'false',
  });
  for (const [tag, attrs] of shapes) svg.appendChild(svgEl(tag, attrs));
  return svg;
}
