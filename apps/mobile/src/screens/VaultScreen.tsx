import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  UserRole,
  type AuthUserProfile,
  type PasswordEntryDto,
  type VaultFileItemDto,
} from '@fmkal/shared';
import { t, type MobileLocale } from '../i18n/mobileLocales';
import { authenticateBiometric } from '../services/biometricVault';
import {
  formatBytes,
  getVaultStatus,
  listPasswordEntries,
  listVaultFiles,
  MobileApiError,
  unlockVault,
} from '../services/mobileApi';
import type { MobileThemeTokens } from '../theme/mobileTokens';

export interface VaultScreenProps {
  theme: MobileThemeTokens;
  locale: MobileLocale;
  user: AuthUserProfile;
}

type VaultSubTab = 'files' | 'passwords';

export function VaultScreen({
  theme,
  locale,
  user,
}: VaultScreenProps): React.JSX.Element {
  const isDemo = user.role === UserRole.DEMO;

  const [configured, setConfigured] = useState<boolean | null>(null);
  const [biometricPassed, setBiometricPassed] = useState<boolean>(false);
  const [biometricNotice, setBiometricNotice] = useState<string | null>(null);
  const [pin, setPin] = useState<string>('');
  const [unlocking, setUnlocking] = useState<boolean>(false);
  const [vaultToken, setVaultToken] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [subTab, setSubTab] = useState<VaultSubTab>('files');
  const [vaultFiles, setVaultFiles] = useState<VaultFileItemDto[]>([]);
  const [passwords, setPasswords] = useState<PasswordEntryDto[]>([]);
  const [loadingContents, setLoadingContents] = useState<boolean>(false);
  const [revealedIds, setRevealedIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    if (isDemo) {
      return;
    }
    let active = true;
    void getVaultStatus()
      .then((res) => {
        if (active) {
          setConfigured(res.configured);
        }
      })
      .catch(() => {
        if (active) {
          setConfigured(null);
        }
      });
    return () => {
      active = false;
    };
  }, [isDemo]);

  const handleBiometricVerify = async (): Promise<void> => {
    setErrorMessage(null);
    const result = await authenticateBiometric(
      t(locale, 'vault.biometricPrompt'),
      t(locale, 'common.cancel'),
    );
    if (result.success) {
      setBiometricPassed(true);
      setBiometricNotice(t(locale, 'vault.biometricVerified'));
    } else if (result.unavailable) {
      setBiometricPassed(false);
      setBiometricNotice(t(locale, 'vault.biometricUnavailable'));
    } else {
      setBiometricPassed(false);
      setBiometricNotice(t(locale, 'vault.biometricFailed'));
    }
  };

  const handleUnlock = async (): Promise<void> => {
    if (!pin.trim()) {
      return;
    }
    setUnlocking(true);
    setErrorMessage(null);
    try {
      const unlocked = await unlockVault(pin.trim());
      setVaultToken(unlocked.vaultToken);
      setPin('');

      setLoadingContents(true);
      const [files, entries] = await Promise.all([
        listVaultFiles(unlocked.vaultToken),
        listPasswordEntries(unlocked.vaultToken),
      ]);
      setVaultFiles(files);
      setPasswords(entries);
    } catch (error) {
      if (error instanceof MobileApiError) {
        setErrorMessage(error.message);
      } else {
        setErrorMessage(t(locale, 'common.errorGeneric'));
      }
    } finally {
      setUnlocking(false);
      setLoadingContents(false);
    }
  };

  const handleLock = (): void => {
    setVaultToken(null);
    setVaultFiles([]);
    setPasswords([]);
    setRevealedIds({});
    setBiometricPassed(false);
    setBiometricNotice(null);
  };

  const toggleReveal = (id: string): void => {
    setRevealedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  if (isDemo) {
    return (
      <ScrollView
        style={[styles.container, { backgroundColor: theme.bgCanvas }]}
        contentContainerStyle={styles.content}
      >
        <Text style={[styles.title, { color: theme.textPrimary }]}>
          {t(locale, 'vault.title')}
        </Text>
        <View
          style={[
            styles.glassCard,
            {
              backgroundColor: theme.glowPurple,
              borderColor: theme.accentPurple,
            },
          ]}
        >
          <Text style={[styles.cardTitle, { color: theme.accentPurple }]}>
            {t(locale, 'vault.demoLockedTitle')}
          </Text>
          <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
            {t(locale, 'vault.demoLockedDescription')}
          </Text>
        </View>
      </ScrollView>
    );
  }

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: theme.bgCanvas }]}
      contentContainerStyle={styles.content}
    >
      <View style={styles.headerRow}>
        <View style={styles.headerText}>
          <Text style={[styles.title, { color: theme.textPrimary }]}>
            {t(locale, 'vault.title')}
          </Text>
          <Text style={[styles.subtitle, { color: theme.textSecondary }]}>
            {t(locale, 'vault.subtitle')}
          </Text>
        </View>
        {vaultToken ? (
          <Pressable
            onPress={handleLock}
            style={[
              styles.lockButton,
              {
                backgroundColor: theme.glowCrimson,
                borderColor: theme.statusDanger,
              },
            ]}
          >
            <Text style={[styles.lockButtonText, { color: theme.statusDanger }]}>
              {t(locale, 'vault.lockButton')}
            </Text>
          </Pressable>
        ) : null}
      </View>

      {!vaultToken ? (
        <View
          style={[
            styles.glassCard,
            {
              backgroundColor: theme.surfaceGlassStrong,
              borderColor: theme.borderGlass,
            },
          ]}
        >
          {configured === false ? (
            <Text style={[styles.subtitle, { color: theme.statusWarning }]}>
              {t(locale, 'vault.notConfigured')}
            </Text>
          ) : null}

          <Pressable
            onPress={() => void handleBiometricVerify()}
            style={[
              styles.biometricButton,
              {
                backgroundColor: biometricPassed
                  ? theme.glowEmerald
                  : theme.glowPurple,
                borderColor: biometricPassed
                  ? theme.statusSuccess
                  : theme.accentPurple,
              },
            ]}
          >
            <Text
              style={[
                styles.biometricButtonText,
                {
                  color: biometricPassed
                    ? theme.statusSuccess
                    : theme.accentPurple,
                },
              ]}
            >
              {t(locale, 'vault.biometricButton')}
            </Text>
          </Pressable>

          {biometricNotice ? (
            <Text
              style={[
                styles.noticeText,
                {
                  color: biometricPassed
                    ? theme.statusSuccess
                    : theme.textSecondary,
                },
              ]}
            >
              {biometricNotice}
            </Text>
          ) : null}

          <View style={styles.fieldGroup}>
            <Text style={[styles.label, { color: theme.textSecondary }]}>
              {t(locale, 'vault.pinLabel')}
            </Text>
            <TextInput
              value={pin}
              onChangeText={setPin}
              placeholder={t(locale, 'vault.pinPlaceholder')}
              placeholderTextColor={theme.textMuted}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              style={[
                styles.input,
                {
                  backgroundColor: theme.surfaceInput,
                  borderColor: theme.borderGlass,
                  color: theme.textPrimary,
                },
              ]}
            />
          </View>

          {errorMessage ? (
            <Text style={[styles.errorText, { color: theme.statusDanger }]}>
              {errorMessage}
            </Text>
          ) : null}

          <Pressable
            onPress={() => void handleUnlock()}
            disabled={unlocking}
            style={[
              styles.primaryButton,
              {
                backgroundColor: theme.accentPurple,
                opacity: unlocking ? 0.7 : 1,
              },
            ]}
          >
            {unlocking ? (
              <ActivityIndicator color={theme.textOnAccent} />
            ) : (
              <Text
                style={[
                  styles.primaryButtonText,
                  { color: theme.textOnAccent },
                ]}
              >
                {t(locale, 'vault.unlockButton')}
              </Text>
            )}
          </Pressable>
        </View>
      ) : (
        <>
          <View
            style={[
              styles.subTabBar,
              {
                backgroundColor: theme.surfaceGlass,
                borderColor: theme.borderGlass,
              },
            ]}
          >
            <Pressable
              onPress={() => setSubTab('files')}
              style={[
                styles.subTabButton,
                subTab === 'files'
                  ? { backgroundColor: theme.accentPurple }
                  : undefined,
              ]}
            >
              <Text
                style={[
                  styles.subTabText,
                  {
                    color:
                      subTab === 'files'
                        ? theme.textOnAccent
                        : theme.textSecondary,
                  },
                ]}
              >
                {t(locale, 'vault.filesTab')}
              </Text>
            </Pressable>

            <Pressable
              onPress={() => setSubTab('passwords')}
              style={[
                styles.subTabButton,
                subTab === 'passwords'
                  ? { backgroundColor: theme.accentPurple }
                  : undefined,
              ]}
            >
              <Text
                style={[
                  styles.subTabText,
                  {
                    color:
                      subTab === 'passwords'
                        ? theme.textOnAccent
                        : theme.textSecondary,
                  },
                ]}
              >
                {t(locale, 'vault.passwordsTab')}
              </Text>
            </Pressable>
          </View>

          {loadingContents ? (
            <View style={styles.centerBox}>
              <ActivityIndicator size="large" color={theme.accentPurple} />
            </View>
          ) : subTab === 'files' ? (
            vaultFiles.length === 0 ? (
              <View
                style={[
                  styles.glassCard,
                  {
                    backgroundColor: theme.surfaceGlass,
                    borderColor: theme.borderGlass,
                  },
                ]}
              >
                <Text style={[styles.subtitle, { color: theme.textMuted }]}>
                  {t(locale, 'vault.noFiles')}
                </Text>
              </View>
            ) : (
              <View style={styles.listGroup}>
                {vaultFiles.map((file) => (
                  <View
                    key={file.id}
                    style={[
                      styles.itemRow,
                      {
                        backgroundColor: theme.surfaceGlass,
                        borderColor: theme.borderGlass,
                      },
                    ]}
                  >
                    <View style={styles.itemInfo}>
                      <Text
                        numberOfLines={1}
                        style={[styles.itemName, { color: theme.textPrimary }]}
                      >
                        {file.name}
                      </Text>
                      <Text
                        numberOfLines={1}
                        style={[styles.itemMeta, { color: theme.textMuted }]}
                      >
                        {file.mimeType}
                      </Text>
                    </View>
                    <Text
                      style={[styles.itemSize, { color: theme.textSecondary }]}
                    >
                      {formatBytes(file.sizeBytes)}
                    </Text>
                  </View>
                ))}
              </View>
            )
          ) : passwords.length === 0 ? (
            <View
              style={[
                styles.glassCard,
                {
                  backgroundColor: theme.surfaceGlass,
                  borderColor: theme.borderGlass,
                },
              ]}
            >
              <Text style={[styles.subtitle, { color: theme.textMuted }]}>
                {t(locale, 'vault.noPasswords')}
              </Text>
            </View>
          ) : (
            <View style={styles.listGroup}>
              {passwords.map((entry) => {
                const visible = Boolean(revealedIds[entry.id]);
                return (
                  <View
                    key={entry.id}
                    style={[
                      styles.passwordCard,
                      {
                        backgroundColor: theme.surfaceGlass,
                        borderColor: theme.borderGlass,
                      },
                    ]}
                  >
                    <View style={styles.passwordHeader}>
                      <View style={styles.itemInfo}>
                        <Text
                          style={[styles.itemName, { color: theme.textPrimary }]}
                        >
                          {entry.title}
                        </Text>
                        <Text
                          style={[
                            styles.itemMeta,
                            { color: theme.textSecondary },
                          ]}
                        >
                          {entry.username}
                        </Text>
                      </View>
                      <Pressable
                        onPress={() => toggleReveal(entry.id)}
                        style={[
                          styles.revealButton,
                          {
                            backgroundColor: theme.glowPurple,
                            borderColor: theme.borderGlass,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.revealText,
                            { color: theme.accentPurple },
                          ]}
                        >
                          {t(
                            locale,
                            visible ? 'vault.hideSecret' : 'vault.showSecret',
                          )}
                        </Text>
                      </Pressable>
                    </View>
                    <Text
                      style={[styles.secretValue, { color: theme.accentCyan }]}
                    >
                      {visible ? entry.password : '••••••••••••'}
                    </Text>
                  </View>
                );
              })}
            </View>
          )}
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
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: 12,
  },
  headerText: {
    flex: 1,
    gap: 4,
  },
  title: {
    fontSize: 22,
    fontWeight: '800',
  },
  subtitle: {
    fontSize: 14,
    lineHeight: 20,
  },
  lockButton: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 12,
    borderWidth: 1,
  },
  lockButtonText: {
    fontSize: 12,
    fontWeight: '700',
  },
  glassCard: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 18,
    gap: 14,
  },
  cardTitle: {
    fontSize: 17,
    fontWeight: '800',
  },
  biometricButton: {
    borderRadius: 14,
    borderWidth: 1,
    paddingVertical: 13,
    paddingHorizontal: 14,
    alignItems: 'center',
  },
  biometricButtonText: {
    fontSize: 14,
    fontWeight: '800',
  },
  noticeText: {
    fontSize: 12,
    fontWeight: '600',
  },
  fieldGroup: {
    gap: 6,
  },
  label: {
    fontSize: 12,
    fontWeight: '600',
  },
  input: {
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
  },
  errorText: {
    fontSize: 13,
    fontWeight: '600',
  },
  primaryButton: {
    borderRadius: 16,
    paddingVertical: 14,
    alignItems: 'center',
  },
  primaryButtonText: {
    fontSize: 15,
    fontWeight: '800',
  },
  subTabBar: {
    flexDirection: 'row',
    borderRadius: 16,
    borderWidth: 1,
    padding: 4,
    gap: 4,
  },
  subTabButton: {
    flex: 1,
    borderRadius: 12,
    paddingVertical: 10,
    alignItems: 'center',
  },
  subTabText: {
    fontSize: 13,
    fontWeight: '700',
  },
  centerBox: {
    paddingVertical: 40,
    alignItems: 'center',
  },
  listGroup: {
    gap: 10,
  },
  itemRow: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 14,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  itemInfo: {
    flex: 1,
    gap: 2,
  },
  itemName: {
    fontSize: 14,
    fontWeight: '700',
  },
  itemMeta: {
    fontSize: 12,
  },
  itemSize: {
    fontSize: 12,
    fontWeight: '700',
  },
  passwordCard: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 14,
    gap: 10,
  },
  passwordHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  revealButton: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 10,
    borderWidth: 1,
  },
  revealText: {
    fontSize: 12,
    fontWeight: '700',
  },
  secretValue: {
    fontSize: 14,
    fontWeight: '700',
  },
});
