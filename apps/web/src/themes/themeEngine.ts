export type BuiltInThemeId = 'dark-glass' | 'light-glass';
export type ThemeId = BuiltInThemeId | (string & {});
export type ThemeColorScheme = 'dark' | 'light';

export type ThemeTokenMap = Readonly<Record<`--fmkal-${string}`, string>>;

export interface ThemeDefinition {
  readonly id: ThemeId;
  /** i18n key used by UI selectors (never a hardcoded display label) */
  readonly labelKey: string;
  readonly colorScheme: ThemeColorScheme;
  /** Optional runtime CSS custom property overrides for custom themes */
  readonly tokens?: ThemeTokenMap;
}

export interface ApplyThemeOptions {
  readonly persist?: boolean;
}

export type ThemeChangeListener = (themeId: ThemeId) => void;

export const DEFAULT_THEME_ID: BuiltInThemeId = 'dark-glass';
export const THEME_STORAGE_KEY = 'fmkal.theme';

const RUNTIME_STYLE_ATTR = 'data-fmkal-runtime-theme';

export const BUILT_IN_THEMES: readonly ThemeDefinition[] = [
  {
    id: 'dark-glass',
    labelKey: 'theme.darkGlass',
    colorScheme: 'dark',
  },
  {
    id: 'light-glass',
    labelKey: 'theme.lightGlass',
    colorScheme: 'light',
  },
] as const;

const themeRegistry = new Map<string, ThemeDefinition>(
  BUILT_IN_THEMES.map((theme) => [theme.id, theme]),
);

const listeners = new Set<ThemeChangeListener>();

function isBrowser(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined';
}

function escapeCssAttributeValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function injectRuntimeThemeStyle(definition: ThemeDefinition): void {
  if (!isBrowser() || !definition.tokens) {
    return;
  }

  const entries = Object.entries(definition.tokens);
  if (entries.length === 0) {
    return;
  }

  const selector = `[data-theme="${escapeCssAttributeValue(definition.id)}"]`;
  const declarations = [
    `color-scheme: ${definition.colorScheme};`,
    ...entries.map(([token, value]) => `${token}: ${value};`),
  ].join('\n  ');

  const cssText = `${selector} {\n  ${declarations}\n}`;
  const existing = document.head.querySelector<HTMLStyleElement>(
    `style[${RUNTIME_STYLE_ATTR}="${escapeCssAttributeValue(definition.id)}"]`,
  );

  if (existing) {
    existing.textContent = cssText;
    return;
  }

  const styleEl = document.createElement('style');
  styleEl.setAttribute(RUNTIME_STYLE_ATTR, definition.id);
  styleEl.textContent = cssText;
  document.head.appendChild(styleEl);
}

/**
 * Registers a new theme (or updates an existing custom theme) at runtime.
 * Custom CSS tokens are injected as a scoped `[data-theme="<id>"]` rule.
 */
export function registerTheme(definition: ThemeDefinition): void {
  if (!definition.id.trim()) {
    return;
  }
  themeRegistry.set(definition.id, definition);
  injectRuntimeThemeStyle(definition);
}

export function getRegisteredThemes(): readonly ThemeDefinition[] {
  return Array.from(themeRegistry.values());
}

export function getThemeDefinition(themeId: string): ThemeDefinition | undefined {
  return themeRegistry.get(themeId);
}

/**
 * Reads the persisted theme from localStorage, falling back to `dark-glass`.
 */
export function getStoredTheme(): ThemeId {
  if (!isBrowser()) {
    return DEFAULT_THEME_ID;
  }

  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (stored && themeRegistry.has(stored)) {
      return stored;
    }
  } catch {
    // Storage access may be restricted in sandboxed contexts
  }

  return DEFAULT_THEME_ID;
}

/**
 * Applies a registered theme to `document.documentElement[data-theme]`,
 * persists it by default, and notifies all subscribed listeners.
 */
export function applyTheme(
  themeId: ThemeId,
  options: ApplyThemeOptions = {},
): ThemeId {
  const resolvedId: ThemeId = themeRegistry.has(themeId)
    ? themeId
    : DEFAULT_THEME_ID;
  const definition = themeRegistry.get(resolvedId);

  if (isBrowser()) {
    const root = document.documentElement;
    root.setAttribute('data-theme', resolvedId);
    if (definition) {
      root.style.colorScheme = definition.colorScheme;
      const metaTheme = document.querySelector('meta[name="theme-color"]');
      if (metaTheme) {
        const bgCanvas = window
          .getComputedStyle(root)
          .getPropertyValue('--fmkal-bg-canvas')
          .trim();
        if (bgCanvas) {
          metaTheme.setAttribute('content', bgCanvas);
        }
      }
    }

    if (options.persist !== false) {
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, resolvedId);
      } catch {
        // Ignore storage quota / privacy mode failures
      }
    }
  }

  listeners.forEach((listener) => {
    listener(resolvedId);
  });

  return resolvedId;
}

/**
 * Initializes the theme engine at app boot using the stored theme preference.
 */
export function initThemeEngine(): ThemeId {
  return applyTheme(getStoredTheme(), { persist: false });
}

export function subscribeThemeChange(
  listener: ThemeChangeListener,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
