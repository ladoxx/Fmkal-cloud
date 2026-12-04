import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  UserRole,
  type AuthUserProfile,
  type DashboardSummaryResponse,
} from '@fmkal/shared';
import { t, type MobileLocale } from '../i18n/mobileLocales';
import {
  formatBytes,
  getDashboardSummary,
  MobileApiError,
} from '../services/mobileApi';
import type { MobileThemeTokens } from '../theme/mobileTokens';

export type MobileTabKey = 'dashboard' | 'files' | 'photos' | 'vault';

export interface DashboardScreenProps {
  theme: MobileThemeTokens;
  locale: MobileLocale;
  user: AuthUserProfile;
  onNavigateTab: (tab: MobileTabKey) => void;
  onLogout: () => void;
}

export function DashboardScreen({
  theme,
  locale,
  user,
  onNavigateTab,
  onLogout,
}: DashboardScreenProps): React.JSX.Element {
  const [summary, setSummary] = useState<DashboardSummaryResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const loadSummary = useCallback(
    async (isRefresh = false): Promise<void> => {
      if (isRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setErrorMessage(null);
      try {
        const data = await getDashboardSummary();
        setSummary(data);
      } catch (error) {
        if (error instanceof MobileApiError) {
          setErrorMessage(error.message);
        } else {
          setErrorMessage(t(locale, 'common.errorGeneric'));
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [locale],
  );

  useEffect(() => {
    void loadSummary(false);
  }, [loadSummary]);

  const usedNum = Number(summary?.analytics.usedBytes ?? user.usedBytes ?? '0');
  const quotaRaw = summary?.analytics.quotaBytes ?? user.quotaBytes;
  const quotaNum = quotaRaw !== null ? Number(quotaRaw) : null;
  const usagePercent =
    quotaNum && quotaNum > 0
      ? Math.min(100, Math.round((usedNum / quotaNum) * 100))
      : 0;

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: theme.bgCanvas }]}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => void loadSummary(true)}
          tintColor={theme.accentPrimary}
        />
      }
    >
      <View style={styles.headerRow}>
        <View style={styles.headerTextGroup}>
          <Text style={[styles.greeting, { color: theme.textMuted }]}>
            {t(locale, 'dashboard.greeting')}
          </Text>
          <Text style={[styles.userName, { color: theme.textPrimary }]}>
            {user.displayName}
          </Text>
        </View>

        <Pressable
          onPress={onLogout}
          style={[
            styles.logoutButton,
            {
              backgroundColor: theme.surfaceGlass,
              borderColor: theme.borderGlass,
            },
          ]}
        >
          <Text style={[styles.logoutText, { color: theme.statusDanger }]}>
            {t(locale, 'common.logout')}
          </Text>
        </Pressable>
      </View>

      {user.role === UserRole.DEMO ? (
        <View
          style={[
            styles.demoBanner,
            {
              backgroundColor: theme.glowPurple,
              borderColor: theme.accentPurple,
            },
          ]}
        >
          <Text style={[styles.demoBannerText, { color: theme.accentPurple }]}>
            {t(locale, 'dashboard.demoBadge')}
          </Text>
        </View>
      ) : null}

      {loading ? (
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color={theme.accentPrimary} />
          <Text style={[styles.mutedText, { color: theme.textMuted }]}>
            {t(locale, 'common.loading')}
          </Text>
        </View>
      ) : errorMessage ? (
        <View
          style={[
            styles.glassCard,
            {
              backgroundColor: theme.surfaceGlass,
              borderColor: theme.statusDanger,
            },
          ]}
        >
          <Text style={[styles.errorText, { color: theme.statusDanger }]}>
            {errorMessage}
          </Text>
          <Pressable
            onPress={() => void loadSummary(false)}
            style={[
              styles.retryButton,
              { backgroundColor: theme.accentPrimary },
            ]}
          >
            <Text style={[styles.retryText, { color: theme.textOnAccent }]}>
              {t(locale, 'common.retry')}
            </Text>
          </Pressable>
        </View>
      ) : (
        <>
          <View
            style={[
              styles.glassCard,
              {
                backgroundColor: theme.surfaceGlassStrong,
                borderColor: theme.borderGlass,
              },
            ]}
          >
            <Text style={[styles.cardTitle, { color: theme.textPrimary }]}>
              {t(locale, 'dashboard.storageTitle')}
            </Text>

            <View style={styles.storageStatsRow}>
              <View>
                <Text style={[styles.statLabel, { color: theme.textMuted }]}>
                  {t(locale, 'dashboard.used')}
                </Text>
                <Text style={[styles.statValue, { color: theme.accentCyan }]}>
                  {formatBytes(usedNum)}
                </Text>
              </View>
              <View style={styles.alignEnd}>
                <Text style={[styles.statLabel, { color: theme.textMuted }]}>
                  {t(locale, 'dashboard.quota')}
                </Text>
                <Text style={[styles.statValue, { color: theme.textPrimary }]}>
                  {quotaNum !== null
                    ? formatBytes(quotaNum)
                    : t(locale, 'common.unlimited')}
                </Text>
              </View>
            </View>

            <View
              style={[
                styles.progressTrack,
                { backgroundColor: theme.surfaceInput },
              ]}
            >
              <View
                style={[
                  styles.progressFill,
                  {
                    backgroundColor: theme.accentPrimary,
                    width: `${quotaNum !== null ? usagePercent : 18}%`,
                  },
                ]}
              />
            </View>

            <View style={styles.countsRow}>
              <View
                style={[
                  styles.countPill,
                  {
                    backgroundColor: theme.glowCyan,
                    borderColor: theme.borderGlass,
                  },
                ]}
              >
                <Text style={[styles.countValue, { color: theme.textPrimary }]}>
                  {summary?.analytics.totalFiles ?? 0}
                </Text>
                <Text style={[styles.countLabel, { color: theme.textSecondary }]}>
                  {t(locale, 'dashboard.filesCount')}
                </Text>
              </View>

              <View
                style={[
                  styles.countPill,
                  {
                    backgroundColor: theme.glowPurple,
                    borderColor: theme.borderGlass,
                  },
                ]}
              >
                <Text style={[styles.countValue, { color: theme.textPrimary }]}>
                  {summary?.analytics.totalFolders ?? 0}
                </Text>
                <Text style={[styles.countLabel, { color: theme.textSecondary }]}>
                  {t(locale, 'dashboard.foldersCount')}
                </Text>
              </View>
            </View>
          </View>

          <View style={styles.section}>
            <Text style={[styles.sectionTitle, { color: theme.textPrimary }]}>
              {t(locale, 'dashboard.quickAccess')}
            </Text>
            <View style={styles.quickGrid}>
              {(
                [
                  { key: 'files', label: t(locale, 'tabs.files'), glow: theme.glowCyan, accent: theme.accentCyan },
                  { key: 'photos', label: t(locale, 'tabs.photos'), glow: theme.glowEmerald, accent: theme.accentEmerald },
                  { key: 'vault', label: t(locale, 'tabs.vault'), glow: theme.glowPurple, accent: theme.accentPurple },
                ] as const
              ).map((item) => (
                <Pressable
                  key={item.key}
                  onPress={() => onNavigateTab(item.key)}
                  style={[
                    styles.quickCard,
                    {
                      backgroundColor: item.glow,
                      borderColor: theme.borderGlass,
                    },
                  ]}
                >
                  <Text style={[styles.quickCardText, { color: item.accent }]}>
                    {item.label}
                  </Text>
                </Pressable>
              ))}
            </View>
          </View>

          <View style={styles.section}>
            <Text style={[styles.sectionTitle, { color: theme.textPrimary }]}>
              {t(locale, 'dashboard.recentFiles')}
            </Text>

            {summary && summary.recentFiles.length > 0 ? (
              <View style={styles.listGroup}>
                {summary.recentFiles.slice(0, 8).map((file) => (
                  <View
                    key={file.id}
                    style={[
                      styles.fileRow,
                      {
                        backgroundColor: theme.surfaceGlass,
                        borderColor: theme.borderGlass,
                      },
                    ]}
                  >
                    <View style={styles.fileRowInfo}>
                      <Text
                        numberOfLines={1}
                        style={[styles.fileName, { color: theme.textPrimary }]}
                      >
                        {file.name}
                      </Text>
                      <Text
                        numberOfLines={1}
                        style={[styles.fileMeta, { color: theme.textMuted }]}
                      >
                        {file.mimeType}
                      </Text>
                    </View>
                    <Text
                      style={[styles.fileSize, { color: theme.textSecondary }]}
                    >
                      {formatBytes(file.sizeBytes)}
                    </Text>
                  </View>
                ))}
              </View>
            ) : (
              <View
                style={[
                  styles.glassCard,
                  {
                    backgroundColor: theme.surfaceGlass,
                    borderColor: theme.borderGlass,
                  },
                ]}
              >
                <Text style={[styles.mutedText, { color: theme.textMuted }]}>
                  {t(locale, 'dashboard.noRecentFiles')}
                </Text>
              </View>
            )}
          </View>
        </>
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  content: {
    padding: 18,
    paddingBottom: 32,
    gap: 18,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
  },
  headerTextGroup: {
    flex: 1,
    gap: 2,
  },
  greeting: {
    fontSize: 13,
    fontWeight: '600',
  },
  userName: {
    fontSize: 22,
    fontWeight: '800',
  },
  logoutButton: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: 1,
  },
  logoutText: {
    fontSize: 12,
    fontWeight: '700',
  },
  demoBanner: {
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  demoBannerText: {
    fontSize: 13,
    fontWeight: '700',
  },
  centerBox: {
    paddingVertical: 40,
    alignItems: 'center',
    gap: 10,
  },
  glassCard: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 18,
    gap: 14,
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: '800',
  },
  storageStatsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  alignEnd: {
    alignItems: 'flex-end',
  },
  statLabel: {
    fontSize: 12,
    fontWeight: '600',
  },
  statValue: {
    fontSize: 20,
    fontWeight: '800',
    marginTop: 2,
  },
  progressTrack: {
    height: 10,
    borderRadius: 999,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: 999,
  },
  countsRow: {
    flexDirection: 'row',
    gap: 12,
  },
  countPill: {
    flex: 1,
    borderRadius: 14,
    borderWidth: 1,
    paddingVertical: 10,
    paddingHorizontal: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  countValue: {
    fontSize: 16,
    fontWeight: '800',
  },
  countLabel: {
    fontSize: 12,
    fontWeight: '600',
  },
  section: {
    gap: 10,
  },
  sectionTitle: {
    fontSize: 16,
    fontWeight: '800',
  },
  quickGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
  },
  quickCard: {
    width: '48%',
    borderRadius: 16,
    borderWidth: 1,
    paddingVertical: 16,
    paddingHorizontal: 14,
    alignItems: 'center',
  },
  quickCardText: {
    fontSize: 14,
    fontWeight: '800',
  },
  listGroup: {
    gap: 8,
  },
  fileRow: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  fileRowInfo: {
    flex: 1,
    gap: 2,
  },
  fileName: {
    fontSize: 14,
    fontWeight: '700',
  },
  fileMeta: {
    fontSize: 12,
  },
  fileSize: {
    fontSize: 12,
    fontWeight: '700',
  },
  mutedText: {
    fontSize: 14,
  },
  errorText: {
    fontSize: 14,
    fontWeight: '600',
  },
  retryButton: {
    alignSelf: 'flex-start',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 12,
  },
  retryText: {
    fontSize: 13,
    fontWeight: '700',
  },
});
