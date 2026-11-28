// Light / dark theme. The site always opens in light mode; the header icon
// switches to dark for the current visit only (nothing is saved).
import { useCallback, useEffect, useState } from 'react';

export type Theme = 'light' | 'dark';

function apply(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', theme === 'dark' ? '#1B1018' : '#FAF6F0');
}

export function useTheme() {
  const [theme, setTheme] = useState<Theme>(() =>
    document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');

  useEffect(() => { apply(theme); }, [theme]);

  const toggle = useCallback(() => setTheme(t => (t === 'dark' ? 'light' : 'dark')), []);

  return { theme, toggle };
}
