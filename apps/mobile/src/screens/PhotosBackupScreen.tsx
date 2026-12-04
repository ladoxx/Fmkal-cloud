import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { t, type MobileLocale } from '../i18n/mobileLocales';
import {
  disableAutoPhotoBackup,
  enableAutoPhotoBackup,
  getPhotoBackupState,
  runPhotoBackupNow,
  type PhotoBackupState,
} from '../services/autoPhotoBackup';
import type { MobileThemeTokens } from '../theme/mobileTokens';

export interface PhotosBackupScreenProps {
  theme: MobileThemeTokens;
  locale: MobileLocale;
}

export function PhotosBackupScreen({
  theme,
  locale,
}: PhotosBackupScreenProps): React.JSX.Element {
  const [state, setState] = useState<PhotoBackupState>({
    enabled: false,
    lastAssetId: null,
    lastSyncAt: null,
    lastUploadedCount: 0,
  });
  const [loading, setLoading] = useState<boolean>(true);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{
    kind: 'success' | 'error';
    message: string;
  } | null>(null);

  const refreshState = useCallback(async (): Promise<void> => {
    const current = await getPhotoBackupState();
    setState(current);
    setLoading(false);
  }, []);

  useEffect(() => {
    void refreshState();
  }, [refreshState]);

  const handleToggle = async (nextValue: boolean): Promise<void> => {
    setFeedback(null);
    if (nextValue) {
      const granted = await enableAutoPhotoBackup();
      if (!granted) {
        setFeedback({
          kind: 'error',
          message: t(locale, 'photos.permissionDenied'),
        });
        await refreshState();
        return;
      }
    } else {
      await disableAutoPhotoBackup();
    }
    await refreshState();
  };

  const handleBackupNow = async (): Promise<void> => {
    setSyncing(true);
    setFeedback(null);
    try {
      const result = await runPhotoBackupNow();
      if (!result.permissionGranted) {
        setFeedback({
          kind: 'error',
          message: t(locale, 'photos.permissionDenied'),
        });
      } else {
        setFeedback({
          kind: 'success',
          message: t(locale, 'photos.syncSuccess'),
        });
      }
      await refreshState();
    } catch {
      setFeedback({
        kind: 'error',
        message: t(locale, 'common.errorGeneric'),
      });
    } finally {
      setSyncing(false);
    }
  };

  const statusText = syncing
    ? t(locale, 'photos.statusSyncing')
    : state.enabled
      ? t(locale, 'photos.statusActive')
      : t(locale, 'photos.statusDisabled');

  const statusColor = syncing
    ? theme.statusInfo
    : state.enabled
      ? theme.statusSuccess
      : theme.textMuted;

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: theme.bgCanvas }]}
      contentContainerStyle={styles.content}
    >
      <Text style={[styles.title, { color: theme.textPrimary }]}>
        {t(locale, 'photos.title')}
      </Text>
      <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
        {t(locale, 'photos.subtitle')}
      </Text>

      {loading ? (
        <View style={styles.centerBox}>
          <ActivityIndicator size="large" color={theme.accentPrimary} />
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
            <View style={styles.toggleRow}>
              <View style={styles.toggleInfo}>
                <Text style={[styles.cardTitle, { color: theme.textPrimary }]}>
                  {t(locale, 'photos.toggleLabel')}
                </Text>
                <Text style={[styles.hintText, { color: theme.textMuted }]}>
                  {t(locale, 'photos.toggleHint')}
                </Text>
              </View>
              <Switch
                value={state.enabled}
                onValueChange={(value) => void handleToggle(value)}
                trackColor={{
                  false: theme.surfaceInput,
                  true: theme.accentEmerald,
                }}
                thumbColor={theme.textPrimary}
              />
            </View>
          </View>

          <View
            style={[
              styles.glassCard,
              {
                backgroundColor: theme.surfaceGlass,
                borderColor: theme.borderGlass,
              },
            ]}
          >
            <View style={styles.metricRow}>
              <Text style={[styles.metricLabel, { color: theme.textMuted }]}>
                {t(locale, 'photos.statusLabel')}
              </Text>
              <View
                style={[
                  styles.statusBadge,
                  {
                    backgroundColor: state.enabled
                      ? theme.glowEmerald
                      : theme.surfaceInput,
                    borderColor: statusColor,
                  },
                ]}
              >
                <Text style={[styles.statusBadgeText, { color: statusColor }]}>
                  {statusText}
                </Text>
              </View>
            </View>

            <View style={styles.metricRow}>
              <Text style={[styles.metricLabel, { color: theme.textMuted }]}>
                {t(locale, 'photos.lastSyncLabel')}
              </Text>
              <Text style={[styles.metricValue, { color: theme.textPrimary }]}>
                {state.lastSyncAt
                  ? new Date(state.lastSyncAt).toLocaleString()
                  : t(locale, 'photos.neverSynced')}
              </Text>
            </View>

            <View style={styles.metricRow}>
              <Text style={[styles.metricLabel, { color: theme.textMuted }]}>
                {t(locale, 'photos.uploadedCountLabel')}
              </Text>
              <Text style={[styles.metricValue, { color: theme.accentCyan }]}>
                {state.lastUploadedCount}
              </Text>
            </View>
          </View>

          {feedback ? (
            <View
              style={[
                styles.feedbackBox,
                {
                  backgroundColor:
                    feedback.kind === 'success'
                      ? theme.glowEmerald
                      : theme.glowCrimson,
                  borderColor:
                    feedback.kind === 'success'
                      ? theme.statusSuccess
                      : theme.statusDanger,
                },
              ]}
            >
              <Text
                style={[
                  styles.feedbackText,
                  {
                    color:
                      feedback.kind === 'success'
                        ? theme.statusSuccess
                        : theme.statusDanger,
                  },
                ]}
              >
                {feedback.message}
              </Text>
            </View>
          ) : null}

          <Pressable
            onPress={() => void handleBackupNow()}
            disabled={syncing}
            style={[
              styles.primaryButton,
              {
                backgroundColor: theme.accentPrimary,
                opacity: syncing ? 0.7 : 1,
              },
            ]}
          >
            {syncing ? (
              <View style={styles.inlineLoading}>
                <ActivityIndicator color={theme.textOnAccent} />
                <Text
                  style={[
                    styles.primaryButtonText,
                    { color: theme.textOnAccent },
                  ]}
                >
                  {t(locale, 'photos.backingUp')}
                </Text>
              </View>
            ) : (
              <Text
                style={[
                  styles.primaryButtonText,
                  { color: theme.textOnAccent },
                ]}
              >
                {t(locale, 'photos.backupNow')}
              </Text>
            )}
          </Pressable>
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
    gap: 16,
  },
  title: {
    fontSize: 22,
    fontWeight: '800',
  },
  subtitle: {
    fontSize: 14,
    lineHeight: 20,
  },
  centerBox: {
    paddingVertical: 40,
    alignItems: 'center',
  },
  glassCard: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 18,
    gap: 14,
  },
  toggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  toggleInfo: {
    flex: 1,
    gap: 4,
  },
  cardTitle: {
    fontSize: 16,
    fontWeight: '800',
  },
  hintText: {
    fontSize: 13,
  },
  metricRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
  },
  metricLabel: {
    fontSize: 13,
    fontWeight: '600',
  },
  metricValue: {
    fontSize: 13,
    fontWeight: '700',
    flexShrink: 1,
    textAlign: 'right',
  },
  statusBadge: {
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  statusBadgeText: {
    fontSize: 12,
    fontWeight: '700',
  },
  feedbackBox: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
  },
  feedbackText: {
    fontSize: 13,
    fontWeight: '700',
  },
  primaryButton: {
    borderRadius: 16,
    paddingVertical: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  inlineLoading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  primaryButtonText: {
    fontSize: 15,
    fontWeight: '800',
  },
});
