export type MobileThemeId = 'dark-glass' | 'light-glass';

export interface MobileThemeTokens {
  readonly id: MobileThemeId;
  readonly isDark: boolean;
  readonly bgCanvas: string;
  readonly bgElevated: string;
  readonly surfaceGlass: string;
  readonly surfaceGlassStrong: string;
  readonly surfaceInput: string;
  readonly borderGlass: string;
  readonly borderStrong: string;
  readonly textPrimary: string;
  readonly textSecondary: string;
  readonly textMuted: string;
  readonly textOnAccent: string;
  readonly accentPrimary: string;
  readonly accentSecondary: string;
  readonly accentCyan: string;
  readonly accentPurple: string;
  readonly accentAmber: string;
  readonly accentCrimson: string;
  readonly accentEmerald: string;
  readonly glowCyan: string;
  readonly glowPurple: string;
  readonly glowCrimson: string;
  readonly glowEmerald: string;
  readonly statusSuccess: string;
  readonly statusWarning: string;
  readonly statusDanger: string;
  readonly statusInfo: string;
  readonly overlayScrim: string;
  readonly tabBarBg: string;
  readonly tabBarBorder: string;
  readonly tabActiveBg: string;
  readonly shadowColor: string;
}

export const DARK_GLASS_TOKENS: MobileThemeTokens = {
  id: 'dark-glass',
  isDark: true,
  bgCanvas: '#060A14',
  bgElevated: '#0C1324',
  surfaceGlass: 'rgba(17, 25, 45, 0.72)',
  surfaceGlassStrong: 'rgba(22, 33, 58, 0.88)',
  surfaceInput: 'rgba(11, 18, 34, 0.85)',
  borderGlass: 'rgba(148, 163, 184, 0.18)',
  borderStrong: 'rgba(56, 189, 248, 0.38)',
  textPrimary: '#F1F5F9',
  textSecondary: '#CBD5E1',
  textMuted: '#8B9BB4',
  textOnAccent: '#04101D',
  accentPrimary: '#38BDF8',
  accentSecondary: '#A78BFA',
  accentCyan: '#22D3EE',
  accentPurple: '#A78BFA',
  accentAmber: '#FBBF24',
  accentCrimson: '#F43F5E',
  accentEmerald: '#34D399',
  glowCyan: 'rgba(34, 211, 238, 0.18)',
  glowPurple: 'rgba(167, 139, 250, 0.18)',
  glowCrimson: 'rgba(244, 63, 94, 0.2)',
  glowEmerald: 'rgba(52, 211, 153, 0.18)',
  statusSuccess: '#34D399',
  statusWarning: '#FBBF24',
  statusDanger: '#FB7185',
  statusInfo: '#38BDF8',
  overlayScrim: 'rgba(2, 6, 23, 0.78)',
  tabBarBg: 'rgba(10, 16, 30, 0.92)',
  tabBarBorder: 'rgba(148, 163, 184, 0.2)',
  tabActiveBg: 'rgba(56, 189, 248, 0.16)',
  shadowColor: '#000000',
};

export const LIGHT_GLASS_TOKENS: MobileThemeTokens = {
  id: 'light-glass',
  isDark: false,
  bgCanvas: '#EEF3FA',
  bgElevated: '#F7FAFF',
  surfaceGlass: 'rgba(255, 255, 255, 0.76)',
  surfaceGlassStrong: 'rgba(255, 255, 255, 0.92)',
  surfaceInput: 'rgba(241, 245, 249, 0.92)',
  borderGlass: 'rgba(15, 23, 42, 0.11)',
  borderStrong: 'rgba(2, 132, 199, 0.35)',
  textPrimary: '#0F172A',
  textSecondary: '#334155',
  textMuted: '#64748B',
  textOnAccent: '#FFFFFF',
  accentPrimary: '#0284C7',
  accentSecondary: '#7C3AED',
  accentCyan: '#0891B2',
  accentPurple: '#7C3AED',
  accentAmber: '#D97706',
  accentCrimson: '#E11D48',
  accentEmerald: '#059669',
  glowCyan: 'rgba(8, 145, 178, 0.14)',
  glowPurple: 'rgba(124, 58, 237, 0.14)',
  glowCrimson: 'rgba(225, 29, 72, 0.14)',
  glowEmerald: 'rgba(5, 150, 105, 0.14)',
  statusSuccess: '#059669',
  statusWarning: '#D97706',
  statusDanger: '#E11D48',
  statusInfo: '#0284C7',
  overlayScrim: 'rgba(15, 23, 42, 0.56)',
  tabBarBg: 'rgba(255, 255, 255, 0.92)',
  tabBarBorder: 'rgba(15, 23, 42, 0.1)',
  tabActiveBg: 'rgba(2, 132, 199, 0.12)',
  shadowColor: '#0F172A',
};

export const MOBILE_THEMES: Readonly<Record<MobileThemeId, MobileThemeTokens>> = {
  'dark-glass': DARK_GLASS_TOKENS,
  'light-glass': LIGHT_GLASS_TOKENS,
};

export function getMobileTheme(themeId: MobileThemeId): MobileThemeTokens {
  return MOBILE_THEMES[themeId];
}
