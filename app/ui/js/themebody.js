// The PUT body for a theme overlay, shared by the theme editor (theme-editor.js) and
// the settings page's theme form (settings.js kindBody). Pure; no DOM.
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Keys GET /api/config adds to a preset or an overlay; never stored.
const SERVED_KEYS = ['id', 'vars', 'label', 'css', 'builtin', 'base', 'preset'];

/**
 * The PUT body for an overlay (a user file with a preset's id, `base` set): only what
 * differs from the bare `preset` (vars, label; css minus the preset's own css, which
 * the server prepends; any other key, e.g. `preview`, where it differs from the
 * preset's), so preset values never get frozen into the user file.
 */
export function overlayBody(theme, preset) {
  if (!isObj(preset)) return theme;
  const pv = preset.vars || {};
  const body = { id: theme.id, vars: {} };
  for (const [k, v] of Object.entries(theme.vars || {})) if (pv[k] !== v) body.vars[k] = v;
  if (theme.label && theme.label !== (preset.label || preset.id)) body.label = theme.label;
  let css = typeof theme.css === 'string' ? theme.css : '';
  const pcss = typeof preset.css === 'string' ? preset.css : '';
  if (pcss && css.startsWith(pcss)) css = css.slice(pcss.length).replace(/^\n/, '');
  if (css) body.css = css;
  for (const [k, v] of Object.entries(theme)) {
    if (!SERVED_KEYS.includes(k) && JSON.stringify(v) !== JSON.stringify(preset[k])) body[k] = v;
  }
  return body;
}

