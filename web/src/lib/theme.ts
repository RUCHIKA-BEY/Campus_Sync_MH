// Light / dark theme. The site opens in light mode; the header icon switches
// to dark, and that choice is saved on this device. public/theme.js applies
// the saved choice before first paint; this keeps it in sync afterwards.
import { useCallback, useEffect, useState } from 'react';

export type Theme = 'light' | 'dark';
const KEY = 'campussync.theme';
function apply(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#1B1018' : '#FAF6F0');
}

export function useTheme() {
  const [theme, setTheme] = useState<Theme>(() =>
    document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');

  useEffect(() => { apply(theme); }, [theme]);

  const toggle = useCallback(() => {
    setTheme(t => {
      const next: Theme = t === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem(KEY, next); } catch { /* private mode: still switches for this visit */ }
      return next;
    });
  }, []);

  return { theme, toggle };
}
