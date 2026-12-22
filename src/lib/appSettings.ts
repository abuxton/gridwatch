// GridWatch's display settings (Settings page), kept in localStorage under gridwatch-settings.
// Separate from SettingsPage.tsx so that file exports only its component (React fast refresh).

import type { SourceFilterValue } from './sessionStats'

export interface AppSettings {
  zoom: number        // 0.8 – 1.4
  fontSize: number    // 10 – 16 (px, overrides body font-size)
  spacing: 'compact' | 'default' | 'comfortable'
  theme: 'grid' | 'programs'
  /** Show dollar figures (Claude cost). Token counts are always shown. */
  showCost: boolean
  /** Starting value of the ALL / COPILOT / CLAUDE filter on every page (when both are scanned). */
  defaultSource: SourceFilterValue
  /** Activity page: clicking a heatmap day opens the light race (#21). Off by default. */
  lightRace: boolean
}

export const DEFAULT_SETTINGS: AppSettings = {
  zoom: 1.0,
  fontSize: 13,
  spacing: 'default',
  theme: 'grid',
  showCost: true,
  defaultSource: 'all',
  lightRace: false,
}

const STORAGE_KEY = 'gridwatch-settings'

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return { ...DEFAULT_SETTINGS }
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

export function saveSettings(s: AppSettings): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(s))
}

export function applySettings(s: AppSettings): void {
  // Use Electron's webFrame zoom — correctly scales viewport without clipping
  if (typeof window !== 'undefined' && window.gridwatchAPI?.setZoomFactor) {
    window.gridwatchAPI.setZoomFactor(s.zoom)
  }
  // Scale all font sizes via CSS variable (base is 13px, so scale = chosen/13)
  document.documentElement.style.setProperty('--font-scale', String(s.fontSize / 13))
  document.documentElement.setAttribute('data-density', s.spacing)
  document.documentElement.setAttribute('data-theme', s.theme ?? 'grid')
  // Hides every element marked data-cost (see index.css).
  document.documentElement.setAttribute('data-show-cost', String(s.showCost !== false))
}
