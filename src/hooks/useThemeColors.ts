import { useMemo } from 'react'

type ThemeColors = Record<'cyan' | 'blue' | 'orange' | 'text' | 'textDim' | 'border' | 'panel', string>

// Each theme's colours are fixed CSS variables, so they are read once per theme.
const byTheme = new Map<string, ThemeColors>()

function readThemeColors(theme: string): ThemeColors {
  const cached = byTheme.get(theme)
  if (cached) return cached
  const s = getComputedStyle(document.documentElement)
  const colors: ThemeColors = {
    cyan: s.getPropertyValue('--tron-cyan').trim(),
    blue: s.getPropertyValue('--tron-blue').trim(),
    orange: s.getPropertyValue('--tron-orange').trim(),
    text: s.getPropertyValue('--tron-text').trim(),
    textDim: s.getPropertyValue('--tron-text-dim').trim(),
    border: s.getPropertyValue('--tron-border').trim(),
    panel: s.getPropertyValue('--tron-panel').trim(),
  }
  // Only cache a complete read; before the stylesheet applies the values are empty.
  if (colors.cyan) byTheme.set(theme, colors)
  return colors
}

/** Chart colours for the current theme (data-theme on the root element). */
export function useThemeColors(): ThemeColors {
  const theme = document.documentElement.getAttribute('data-theme') || 'grid'
  return useMemo(() => readThemeColors(theme), [theme])
}
