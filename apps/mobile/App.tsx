import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  SafeAreaView,
  StatusBar,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { AuthUserProfile } from '@fmkal/shared';
import {
  SUPPORTED_MOBILE_LOCALES,
  t,
  type MobileLocale,
  type MobileTranslationKey,
} from './src/i18n/mobileLocales';
import {
  DashboardScreen,
  type MobileTabKey,
} from './src/screens/DashboardScreen';
import { FilesScreen } from './src/screens/FilesScreen';
import { LoginScreen } from './src/screens/LoginScreen';
import { PhotosBackupScreen } from './src/screens/PhotosBackupScreen';
import { VaultScreen } from './src/screens/VaultScreen';
import { getAccessToken, getMe, logout } from './src/services/mobileApi';
import {
  getMobileTheme,
  type MobileThemeId,
} from './src/theme/mobileTokens';

const TAB_ITEMS: ReadonlyArray<{
  key: MobileTabKey;
  labelKey: MobileTranslationKey;
}> = [
  { key: 'dashboard', labelKey: 'tabs.dashboard' },
  { key: 'files', labelKey: 'tabs.files' },
  { key: 'photos', labelKey: 'tabs.photos' },
  { key: 'vault', labelKey: 'tabs.vault' },
];

const LOCALE_KEY_MAP: Readonly<Record<MobileLocale, MobileTranslationKey>> = {
  tr: 'lang.tr',
  en: 'lang.en',
  ko: 'lang.ko',
};

export default function App(): React.JSX.Element {
  const [themeId, setThemeId] = useState<MobileThemeId>('dark-glass');
  const [locale, setLocale] = useState<MobileLocale>('tr');
  const [activeTab, setActiveTab] = useState<MobileTabKey>('dashboard');
  const [user, setUser] = useState<AuthUserProfile | null>(null);
  const [bootstrapping, setBootstrapping] = useState<boolean>(true);

  const theme = getMobileTheme(themeId);

  useEffect(() => {
    let active = true;
    const bootstrap = async (): Promise<void> => {
      try {
        const token = await getAccessToken();
        if (!token) {
          return;
        }
        const profile = await getMe();
        if (active) {
          setUser(profile);
          if (
            profile.locale === 'tr' ||
            profile.locale === 'en' ||
            profile.locale === 'ko'
          ) {
            setLocale(profile.locale);
          }
          if (
            profile.themeId === 'dark-glass' ||
            profile.themeId === 'light-glass'
          ) {
            setThemeId(profile.themeId);
          }
        }
      } catch {
        // Token expired or unreachable server — fall back to login
      } finally {
        if (active) {
          setBootstrapping(false);
        }
      }
    };

    void bootstrap();
    return () => {
      active = false;
    };
  }, []);

  const handleToggleTheme = (): void => {
    setThemeId((prev) =>
      prev === 'dark-glass' ? 'light-glass' : 'dark-glass',
    );
  };

  const handleCycleLocale = (): void => {
    const currentIndex = SUPPORTED_MOBILE_LOCALES.indexOf(locale);
    const nextIndex = (currentIndex + 1) % SUPPORTED_MOBILE_LOCALES.length;
    setLocale(SUPPORTED_MOBILE_LOCALES[nextIndex]);
  };

  const handleLogout = async (): Promise<void> => {
    await logout();
    setUser(null);
    setActiveTab('dashboard');
  };

  if (bootstrapping) {
    return (
      <SafeAreaView
        style={[styles.bootScreen, { backgroundColor: theme.bgCanvas }]}
      >
        <StatusBar
          barStyle={theme.isDark ? 'light-content' : 'dark-content'}
          backgroundColor={theme.bgCanvas}
        />
        <ActivityIndicator size="large" color={theme.accentPrimary} />
        <Text style={[styles.bootText, { color: theme.textSecondary }]}>
          {t(locale, 'common.loading')}
        </Text>
      </SafeAreaView>
    );
  }

  if (!user) {
    return (
      <SafeAreaView style={[styles.root, { backgroundColor: theme.bgCanvas }]}>
        <StatusBar
          barStyle={theme.isDark ? 'light-content' : 'dark-content'}
          backgroundColor={theme.bgCanvas}
        />
        <LoginScreen
          theme={theme}
          themeId={themeId}
          locale={locale}
          onChangeLocale={setLocale}
          onToggleTheme={handleToggleTheme}
          onAuthenticated={(profile) => {
            setUser(profile);
            setActiveTab('dashboard');
          }}
        />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={[styles.root, { backgroundColor: theme.bgCanvas }]}>
      <StatusBar
        barStyle={theme.isDark ? 'light-content' : 'dark-content'}
        backgroundColor={theme.bgCanvas}
      />

      <View
        style={[
          styles.topBar,
          {
            backgroundColor: theme.tabBarBg,
            borderBottomColor: theme.tabBarBorder,
          },
        ]}
      >
        <Text style={[styles.brandTitle, { color: theme.textPrimary }]}>
          {t(locale, 'app.title')}
        </Text>

        <View style={styles.topBarActions}>
          <Pressable
            onPress={handleCycleLocale}
            style={[
              styles.chipButton,
              {
                backgroundColor: theme.surfaceGlass,
                borderColor: theme.borderGlass,
              },
            ]}
          >
            <Text style={[styles.chipText, { color: theme.accentCyan }]}>
              {t(locale, LOCALE_KEY_MAP[locale])}
            </Text>
          </Pressable>

          <Pressable
            onPress={handleToggleTheme}
            style={[
              styles.chipButton,
              {
                backgroundColor: theme.surfaceGlass,
                borderColor: theme.borderGlass,
              },
            ]}
          >
            <Text style={[styles.chipText, { color: theme.textPrimary }]}>
              {t(
                locale,
                themeId === 'dark-glass'
                  ? 'theme.darkGlass'
                  : 'theme.lightGlass',
              )}
            </Text>
          </Pressable>
        </View>
      </View>

      <View style={styles.contentArea}>
        {activeTab === 'dashboard' ? (
          <DashboardScreen
            theme={theme}
            locale={locale}
            user={user}
            onNavigateTab={setActiveTab}
            onLogout={() => void handleLogout()}
          />
        ) : null}

        {activeTab === 'files' ? (
          <FilesScreen theme={theme} locale={locale} />
        ) : null}

        {activeTab === 'photos' ? (
          <PhotosBackupScreen theme={theme} locale={locale} />
        ) : null}

        {activeTab === 'vault' ? (
          <VaultScreen theme={theme} locale={locale} user={user} />
        ) : null}
      </View>

      <View
        style={[
          styles.tabBar,
          {
            backgroundColor: theme.tabBarBg,
            borderTopColor: theme.tabBarBorder,
          },
        ]}
      >
        {TAB_ITEMS.map((tab) => {
          const isActive = tab.key === activeTab;
          return (
            <Pressable
              key={tab.key}
              onPress={() => setActiveTab(tab.key)}
              style={[
                styles.tabItem,
                isActive
                  ? {
                      backgroundColor: theme.tabActiveBg,
                      borderColor: theme.borderStrong,
                    }
                  : { borderColor: theme.tabBarBg },
              ]}
            >
              <Text
                numberOfLines={1}
                style={[
                  styles.tabLabel,
                  {
                    color: isActive ? theme.accentPrimary : theme.textMuted,
                  },
                ]}
              >
                {t(locale, tab.labelKey)}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  bootScreen: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    gap: 12,
  },
  bootText: {
    fontSize: 14,
    fontWeight: '600',
  },
  topBar: {
    paddingHorizontal: 18,
    paddingVertical: 12,
    borderBottomWidth: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  brandTitle: {
    fontSize: 17,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  topBarActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  chipButton: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    borderWidth: 1,
  },
  chipText: {
    fontSize: 12,
    fontWeight: '700',
  },
  contentArea: {
    flex: 1,
  },
  tabBar: {
    flexDirection: 'row',
    borderTopWidth: 1,
    paddingHorizontal: 8,
    paddingVertical: 8,
    gap: 6,
  },
  tabItem: {
    flex: 1,
    borderRadius: 12,
    borderWidth: 1,
    paddingVertical: 10,
    paddingHorizontal: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabLabel: {
    fontSize: 11,
    fontWeight: '800',
  },
});
