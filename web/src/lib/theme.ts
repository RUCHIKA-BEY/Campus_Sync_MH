// Light / dark theme. public/theme.js picks the first theme before paint;
// this keeps it in sync afterwards. A choice made with the toggle is saved
// on this device; until then the device setting is followed live.
import { useCallback, useEffect, useState } from 'react';

export type Theme = 'light' | 'dark';
const KEY = 'campussync.theme';
const media = () => window.matchMedia('(prefers-color-scheme: dark)');

function saved(): Theme | null {
  try { const v = localStorage.getItem(KEY); return v === 'dark' || v === 'light' ? v : null; } catch { return null; }
}

function apply(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#1B1018' : '#FAF6F0');
}

export function useTheme() {
  const [theme, setTheme] = useState<Theme>(() =>
    document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');

  useEffect(() => { apply(theme); }, [theme]);

  // Follow the device setting while the user hasn't chosen.
  useEffect(() => {
    const m = media();
    const onChange = () => { if (!saved()) setTheme(m.matches ? 'dark' : 'light'); };
    m.addEventListener('change', onChange);
    return () => m.removeEventListener('change', onChange);
  }, []);

  const toggle = useCallback(() => {
    setTheme(t => {
      const next: Theme = t === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem(KEY, next); } catch { /* private mode: still switches for this visit */ }
      return next;
    });
  }, []);

  return { theme, toggle };
}
