export interface BrandAccentPreset {
  id: string;
  name: string;
  hex: string;
  description: string;
}

export const DEFAULT_BRAND_ACCENT = '#9A4D1A';

export const BRAND_ACCENT_PRESETS: BrandAccentPreset[] = [
  {
    id: 'espresso-amber',
    name: 'Espresso Amber',
    hex: '#9A4D1A',
    description: 'Warm artisan roastery default',
  },
  {
    id: 'forest-matcha',
    name: 'Forest Matcha',
    hex: '#1F6E43',
    description: 'Botanical cafe & bakery',
  },
  {
    id: 'terracotta-clay',
    name: 'Terracotta Clay',
    hex: '#B84A27',
    description: 'Mediterranean & wood-fired kitchen',
  },
  {
    id: 'roastery-plum',
    name: 'Roastery Plum',
    hex: '#6D2E46',
    description: 'Patisserie & wine-bar lounge',
  },
  {
    id: 'coastal-slate',
    name: 'Coastal Slate',
    hex: '#1E4E68',
    description: 'Modern minimal coffee bar',
  },
  {
    id: 'obsidian-gold',
    name: 'Obsidian Gold',
    hex: '#8A6A1C',
    description: 'Fine bistro & specialty tea house',
  },
];

const HEX_PATTERN = /^#[0-9A-Fa-f]{6}$/;

export function sanitizeHexColor(raw?: string | null): string {
  const trimmed = (raw || '').trim();
  if (HEX_PATTERN.test(trimmed)) return trimmed.toUpperCase();
  return DEFAULT_BRAND_ACCENT;
}

export const sanitizeBrandAccentHex = sanitizeHexColor;

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const clean = sanitizeHexColor(hex).slice(1);
  return {
    r: parseInt(clean.slice(0, 2), 16),
    g: parseInt(clean.slice(2, 4), 16),
    b: parseInt(clean.slice(4, 6), 16),
  };
}

function darkenHex(hex: string, factor = 0.82): string {
  const { r, g, b } = hexToRgb(hex);
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n * factor)));
  return (
    '#' +
    [clamp(r), clamp(g), clamp(b)]
      .map((n) => n.toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

/**
 * Applies validated `--brewos-accent` CSS custom properties onto documentElement
 * so primary CTAs, active tabs, badges, and Customer Portal accents reflect the cafe's brand.
 */
export function applyBrandAccentCssVars(rawHex?: string | null): void {
  if (typeof document === 'undefined') return;
  const accent = sanitizeHexColor(rawHex);
  const hover = darkenHex(accent, 0.82);
  const { r, g, b } = hexToRgb(accent);
  const root = document.documentElement;
  root.style.setProperty('--brewos-accent', accent);
  root.style.setProperty('--brewos-accent-hover', hover);
  root.style.setProperty('--brewos-accent-soft', `rgba(${r}, ${g}, ${b}, 0.1)`);
  root.style.setProperty('--brewos-accent-border', `rgba(${r}, ${g}, ${b}, 0.28)`);
}
