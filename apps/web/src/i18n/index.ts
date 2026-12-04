import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

import tr from '../locales/tr.json';
import en from '../locales/en.json';
import ko from '../locales/ko.json';

export const SUPPORTED_LOCALES = ['tr', 'en', 'ko'] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE: SupportedLocale = 'tr';
export const LOCALE_STORAGE_KEY = 'fmkal.locale';

export const resources = {
  tr: { translation: tr },
  en: { translation: en },
  ko: { translation: ko },
} as const;

export type TranslationResources = typeof tr;

declare module 'i18next' {
  interface CustomTypeOptions {
    defaultNS: 'translation';
    resources: {
      translation: TranslationResources;
    };
  }
}

export function isSupportedLocale(value: string | null | undefined): value is SupportedLocale {
  if (!value) {
    return false;
  }
  return (SUPPORTED_LOCALES as readonly string[]).includes(value);
}

function getStoredLocale(): SupportedLocale {
  if (typeof window === 'undefined') {
    return DEFAULT_LOCALE;
  }

  try {
    const stored = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (isSupportedLocale(stored)) {
      return stored;
    }
  } catch {
    return DEFAULT_LOCALE;
  }

  return DEFAULT_LOCALE;
}

function syncDocumentLanguage(locale: SupportedLocale): void {
  if (typeof document !== 'undefined') {
    document.documentElement.lang = locale;
  }
}

const initialLocale = getStoredLocale();

void i18n.use(initReactI18next).init({
  resources,
  lng: initialLocale,
  fallbackLng: DEFAULT_LOCALE,
  supportedLngs: [...SUPPORTED_LOCALES],
  defaultNS: 'translation',
  ns: ['translation'],
  interpolation: {
    escapeValue: false,
  },
  returnNull: false,
});

syncDocumentLanguage(initialLocale);

i18n.on('languageChanged', (lng: string) => {
  if (!isSupportedLocale(lng)) {
    return;
  }

  syncDocumentLanguage(lng);

  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, lng);
    } catch {
      // Ignore storage write failures (e.g., private browsing quota)
    }
  }
});

export async function setAppLocale(locale: SupportedLocale): Promise<void> {
  if (i18n.language !== locale) {
    await i18n.changeLanguage(locale);
  }
}

export function getAppLocale(): SupportedLocale {
  return isSupportedLocale(i18n.language) ? i18n.language : DEFAULT_LOCALE;
}

export default i18n;
