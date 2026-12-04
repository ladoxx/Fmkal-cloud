import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { AuthUserProfile } from '@fmkal/shared';
import {
  SUPPORTED_MOBILE_LOCALES,
  t,
  type MobileLocale,
  type MobileTranslationKey,
} from '../i18n/mobileLocales';
import {
  DEFAULT_SERVER_URL,
  getServerUrl,
  login,
  MobileApiError,
  verify2fa,
} from '../services/mobileApi';
import type { MobileThemeId, MobileThemeTokens } from '../theme/mobileTokens';

export interface LoginScreenProps {
  theme: MobileThemeTokens;
  themeId: MobileThemeId;
  locale: MobileLocale;
  onChangeLocale: (next: MobileLocale) => void;
  onToggleTheme: () => void;
  onAuthenticated: (user: AuthUserProfile) => void;
}

const LOCALE_KEY_MAP: Readonly<Record<MobileLocale, MobileTranslationKey>> = {
  tr: 'lang.tr',
  en: 'lang.en',
  ko: 'lang.ko',
};

export function LoginScreen({
  theme,
  themeId,
  locale,
  onChangeLocale,
  onToggleTheme,
  onAuthenticated,
}: LoginScreenProps): React.JSX.Element {
  const [serverUrl, setServerUrl] = useState<string>(DEFAULT_SERVER_URL);
  const [identifier, setIdentifier] = useState<string>('');
  const [password, setPassword] = useState<string>('');
  const [submitting, setSubmitting] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const [challengeToken, setChallengeToken] = useState<string | null>(null);
  const [otpCode, setOtpCode] = useState<string>('');
  const [verifying2fa, setVerifying2fa] = useState<boolean>(false);

  useEffect(() => {
    let active = true;
    void getServerUrl().then((storedUrl) => {
      if (active) {
        setServerUrl(storedUrl);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const handleLogin = async (): Promise<void> => {
    if (!serverUrl.trim() || !identifier.trim() || !password) {
      setErrorMessage(t(locale, 'login.validationRequired'));
      return;
    }

    setSubmitting(true);
    setErrorMessage(null);
    try {
      const result = await login(
        { identifier: identifier.trim(), password },
        serverUrl.trim(),
      );

      if (result.requires2fa && result.challengeToken) {
        setChallengeToken(result.challengeToken);
        setOtpCode('');
        return;
      }

      if (result.user) {
        onAuthenticated(result.user);
      } else {
        setErrorMessage(t(locale, 'common.errorGeneric'));
      }
    } catch (error) {
      if (error instanceof MobileApiError) {
        setErrorMessage(error.message);
      } else {
        setErrorMessage(t(locale, 'common.errorGeneric'));
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerify2fa = async (): Promise<void> => {
    if (!challengeToken || !otpCode.trim()) {
      return;
    }

    setVerifying2fa(true);
    setErrorMessage(null);
    try {
      const result = await verify2fa({
        challengeToken,
        code: otpCode.trim(),
      });
      if (result.user) {
        setChallengeToken(null);
        onAuthenticated(result.user);
      } else {
        setErrorMessage(t(locale, 'common.errorGeneric'));
      }
    } catch (error) {
      if (error instanceof MobileApiError) {
        setErrorMessage(error.message);
      } else {
        setErrorMessage(t(locale, 'common.errorGeneric'));
      }
    } finally {
      setVerifying2fa(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={[styles.container, { backgroundColor: theme.bgCanvas }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.topControls}>
          <View
            style={[
              styles.segmentGroup,
              {
                backgroundColor: theme.surfaceGlass,
                borderColor: theme.borderGlass,
              },
            ]}
          >
            {SUPPORTED_MOBILE_LOCALES.map((item) => {
              const active = item === locale;
              return (
                <Pressable
                  key={item}
                  onPress={() => onChangeLocale(item)}
                  style={[
                    styles.segmentButton,
                    active ? { backgroundColor: theme.accentPrimary } : undefined,
                  ]}
                >
                  <Text
                    style={[
                      styles.segmentText,
                      {
                        color: active ? theme.textOnAccent : theme.textSecondary,
                      },
                    ]}
                  >
                    {t(locale, LOCALE_KEY_MAP[item])}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <Pressable
            onPress={onToggleTheme}
            style={[
              styles.themeToggle,
              {
                backgroundColor: theme.surfaceGlass,
                borderColor: theme.borderGlass,
              },
            ]}
          >
            <Text style={[styles.themeToggleText, { color: theme.textPrimary }]}>
              {t(
                locale,
                themeId === 'dark-glass' ? 'theme.darkGlass' : 'theme.lightGlass',
              )}
            </Text>
          </Pressable>
        </View>

        <View
          style={[
            styles.card,
            {
              backgroundColor: theme.surfaceGlassStrong,
              borderColor: theme.borderGlass,
              shadowColor: theme.shadowColor,
            },
          ]}
        >
          <View
            style={[
              styles.brandBadge,
              {
                backgroundColor: theme.glowCyan,
                borderColor: theme.borderStrong,
              },
            ]}
          >
            <Text style={[styles.brandBadgeText, { color: theme.accentCyan }]}>
              {t(locale, 'app.title')}
            </Text>
          </View>

          <Text style={[styles.heading, { color: theme.textPrimary }]}>
            {t(locale, 'login.heading')}
          </Text>
          <Text style={[styles.description, { color: theme.textSecondary }]}>
            {t(locale, 'login.description')}
          </Text>

          <View style={styles.fieldGroup}>
            <Text style={[styles.label, { color: theme.textSecondary }]}>
              {t(locale, 'login.serverUrlLabel')}
            </Text>
            <TextInput
              value={serverUrl}
              onChangeText={setServerUrl}
              placeholder={t(locale, 'login.serverUrlPlaceholder')}
              placeholderTextColor={theme.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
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

          <View style={styles.fieldGroup}>
            <Text style={[styles.label, { color: theme.textSecondary }]}>
              {t(locale, 'login.identifierLabel')}
            </Text>
            <TextInput
              value={identifier}
              onChangeText={setIdentifier}
              placeholder={t(locale, 'login.identifierPlaceholder')}
              placeholderTextColor={theme.textMuted}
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

          <View style={styles.fieldGroup}>
            <Text style={[styles.label, { color: theme.textSecondary }]}>
              {t(locale, 'login.passwordLabel')}
            </Text>
            <TextInput
              value={password}
              onChangeText={setPassword}
              placeholder={t(locale, 'login.passwordPlaceholder')}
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
            <View
              style={[
                styles.errorBox,
                {
                  backgroundColor: theme.glowCrimson,
                  borderColor: theme.statusDanger,
                },
              ]}
            >
              <Text style={[styles.errorText, { color: theme.statusDanger }]}>
                {errorMessage}
              </Text>
            </View>
          ) : null}

          <Pressable
            onPress={() => void handleLogin()}
            disabled={submitting}
            style={[
              styles.primaryButton,
              {
                backgroundColor: theme.accentPrimary,
                opacity: submitting ? 0.7 : 1,
              },
            ]}
          >
            {submitting ? (
              <ActivityIndicator color={theme.textOnAccent} />
            ) : (
              <Text
                style={[
                  styles.primaryButtonText,
                  { color: theme.textOnAccent },
                ]}
              >
                {t(locale, 'login.submit')}
              </Text>
            )}
          </Pressable>
        </View>
      </ScrollView>

      <Modal
        visible={challengeToken !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setChallengeToken(null)}
      >
        <View
          style={[styles.modalBackdrop, { backgroundColor: theme.overlayScrim }]}
        >
          <View
            style={[
              styles.modalCard,
              {
                backgroundColor: theme.surfaceGlassStrong,
                borderColor: theme.borderStrong,
              },
            ]}
          >
            <Text style={[styles.modalTitle, { color: theme.textPrimary }]}>
              {t(locale, 'login.twoFaTitle')}
            </Text>
            <Text
              style={[styles.modalDescription, { color: theme.textSecondary }]}
            >
              {t(locale, 'login.twoFaDescription')}
            </Text>

            <TextInput
              value={otpCode}
              onChangeText={setOtpCode}
              placeholder={t(locale, 'login.twoFaPlaceholder')}
              placeholderTextColor={theme.textMuted}
              keyboardType="number-pad"
              maxLength={6}
              style={[
                styles.otpInput,
                {
                  backgroundColor: theme.surfaceInput,
                  borderColor: theme.borderStrong,
                  color: theme.textPrimary,
                },
              ]}
            />

            <View style={styles.modalActions}>
              <Pressable
                onPress={() => setChallengeToken(null)}
                style={[
                  styles.secondaryButton,
                  {
                    borderColor: theme.borderGlass,
                    backgroundColor: theme.surfaceGlass,
                  },
                ]}
              >
                <Text
                  style={[
                    styles.secondaryButtonText,
                    { color: theme.textSecondary },
                  ]}
                >
                  {t(locale, 'common.cancel')}
                </Text>
              </Pressable>

              <Pressable
                onPress={() => void handleVerify2fa()}
                disabled={verifying2fa}
                style={[
                  styles.verifyButton,
                  {
                    backgroundColor: theme.accentPrimary,
                    opacity: verifying2fa ? 0.7 : 1,
                  },
                ]}
              >
                {verifying2fa ? (
                  <ActivityIndicator color={theme.textOnAccent} />
                ) : (
                  <Text
                    style={[
                      styles.primaryButtonText,
                      { color: theme.textOnAccent },
                    ]}
                  >
                    {t(locale, 'login.twoFaVerify')}
                  </Text>
                )}
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'center',
    padding: 20,
    gap: 20,
  },
  topControls: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 12,
  },
  segmentGroup: {
    flexDirection: 'row',
    borderRadius: 14,
    borderWidth: 1,
    padding: 4,
    gap: 4,
  },
  segmentButton: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
  },
  segmentText: {
    fontSize: 12,
    fontWeight: '700',
  },
  themeToggle: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 14,
    borderWidth: 1,
  },
  themeToggleText: {
    fontSize: 12,
    fontWeight: '600',
  },
  card: {
    borderRadius: 24,
    borderWidth: 1,
    padding: 22,
    gap: 14,
    shadowOffset: { width: 0, height: 12 },
    shadowOpacity: 0.25,
    shadowRadius: 24,
    elevation: 8,
  },
  brandBadge: {
    alignSelf: 'flex-start',
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  brandBadgeText: {
    fontSize: 12,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  heading: {
    fontSize: 24,
    fontWeight: '800',
  },
  description: {
    fontSize: 14,
    lineHeight: 20,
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
  errorBox: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 12,
  },
  errorText: {
    fontSize: 13,
    fontWeight: '600',
  },
  primaryButton: {
    marginTop: 4,
    borderRadius: 16,
    paddingVertical: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryButtonText: {
    fontSize: 15,
    fontWeight: '700',
  },
  modalBackdrop: {
    flex: 1,
    justifyContent: 'center',
    padding: 24,
  },
  modalCard: {
    borderRadius: 22,
    borderWidth: 1,
    padding: 20,
    gap: 14,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '800',
  },
  modalDescription: {
    fontSize: 14,
    lineHeight: 20,
  },
  otpInput: {
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 16,
    paddingVertical: 14,
    fontSize: 22,
    fontWeight: '700',
    textAlign: 'center',
    letterSpacing: 8,
  },
  modalActions: {
    flexDirection: 'row',
    gap: 12,
    marginTop: 4,
  },
  secondaryButton: {
    flex: 1,
    borderRadius: 14,
    borderWidth: 1,
    paddingVertical: 12,
    alignItems: 'center',
  },
  secondaryButtonText: {
    fontSize: 14,
    fontWeight: '600',
  },
  verifyButton: {
    flex: 1,
    borderRadius: 14,
    paddingVertical: 12,
    alignItems: 'center',
  },
});
