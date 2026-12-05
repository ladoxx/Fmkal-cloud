import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Code2,
  Copy,
  Crown,
  Database,
  Download,
  Eye,
  FlaskConical,
  HardDrive,
  KeyRound,
  Laptop,
  Layers,
  LayoutDashboard,
  Link2,
  Loader2,
  Lock,
  LogOut,
  Mail,
  Megaphone,
  Monitor,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Send,
  Settings,
  Share2,
  Shield,
  ShieldCheck,
  ShieldOff,
  Trash2,
  UserMinus,
  UserPlus,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import {
  DeviceStatus,
  StoragePoolType,
  SubscriptionPlan,
  UserRole,
} from '@fmkal/shared';
import type {
  AdminAuditLogItemDto,
  AdminBillingOverviewDto,
  AdminGroupDto,
  AdminResetPasswordResponse,
  AdminSessionItemDto,
  AdminSystemSettingsDto,
  AdminUserItemDto,
  AdminV2OverviewDto,
  BackupJobLogDto,
  DemoStatusDto,
  EmailTemplateDto,
  EmailTemplateKey,
  PublicLinkDto,
  SmtpConfigDto,
  StoragePoolInfo,
  SystemAnnouncementLevel,
  SystemHealthStatus,
} from '@fmkal/shared';
import {
  AmbientGlowCard,
  CyberGlassModal,
  GlassButton,
  GlassInput,
} from '../../design-system';
import type { CyberGlassModalState } from '../../design-system';
import { isApiError } from '../../lib/apiClient';
import { useAuth } from '../../stores/authStore';
import {
  addGroupMember,
  approveAdminUpgradeRequest,
  createAdminGroup,
  createAdminUser,
  createStoragePool,
  deleteAdminGroup,
  deleteAdminUser,
  deleteAdminV2Share,
  getAdminBillingOverview,
  getAdminSettings,
  getAdminV2Overview,
  getDemoStatus,
  getEmailTemplates,
  getSmtpConfig,
  getSystemHealth,
  listAdminAuditLogs,
  listAdminGroups,
  listAdminPublicLinks,
  listAdminSessions,
  listAdminUsers,
  listStoragePools,
  provisionDemo,
  rejectAdminUpgradeRequest,
  removeGroupMember,
  resetAdminUser2fa,
  resetAdminUserPassword,
  resetDemoNow,
  resetEmailTemplate,
  revokeAdminPublicLink,
  revokeAdminSession,
  revokeAdminUserSessions,
  revokeAdminV2Device,
  revokeAllOtherAdminSessions,
  testEmailTemplate,
  updateAdminSettings,
  updateAdminUser,
  updateEmailTemplate,
  updateMasterApprovalPin,
  updateSmtpConfig,
} from './adminApi';
import { listBackups, runBackupNow } from '../system/systemApi';

export type AdminTab =
  | 'overview'
  | 'users'
  | 'billing'
  | 'groups'
  | 'storage'
  | 'devices-v2'
  | 'audit'
  | 'demo'
  | 'system';

export interface AdminPanelPageProps {
  readonly initialTab?: AdminTab;
}

const BYTES_PER_GB = 1024 * 1024 * 1024;

const EMAIL_TEMPLATE_META: ReadonlyArray<{
  readonly key: EmailTemplateKey;
  readonly label: string;
  readonly description: string;
}> = [
  {
    key: 'PASSWORD_RESET',
    label: 'Şifremi Unuttum',
    description: 'Parola sıfırlama talebi yapıldığında gönderilen HTML e-posta.',
  },
  {
    key: 'LOGIN_ALERT',
    label: 'Giriş Bildirimi',
    description: 'Hesaba yeni bir cihazdan giriş yapıldığında gönderilen bildirim.',
  },
  {
    key: 'TWO_FACTOR_ALERT',
    label: '2FA Bildirimi',
    description: 'İki adımlı doğrulama (2FA) istendiğinde gönderilen güvenlik uyarısı.',
  },
  {
    key: 'REMINDER',
    label: 'Hatırlatma',
    description: 'Sistem hatırlatma ve duyuru bildirimleri için kullanılan şablon.',
  },
];

const EMAIL_TEMPLATE_PLACEHOLDERS = [
  '{{siteName}}',
  '{{username}}',
  '{{displayName}}',
  '{{code}}',
  '{{resetUrl}}',
  '{{ipAddress}}',
  '{{userAgent}}',
  '{{time}}',
  '{{message}}',
] as const;

function buildEmailPreviewHtml(html: string, siteName: string): string {
  const sampleValues: Record<string, string> = {
    siteName: siteName || 'FMKAL Cloud',
    username: 'mert',
    displayName: 'Mert',
    code: 'RESET-849201',
    resetUrl: 'https://cloud.fmkal.local/login?resetToken=RESET-849201',
    ipAddress: '192.168.1.42',
    userAgent: 'Chrome 134 / Windows 11',
    time: new Date().toLocaleString('tr-TR'),
    message: 'Bu, örnek bir hatırlatma mesajıdır.',
  };
  return html.replace(
    /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g,
    (_m, key: string) => sampleValues[key] ?? '',
  );
}

function formatBytes(sizeBytes: string | number | null): string {
  if (sizeBytes === null) {
    return '—';
  }
  const value = typeof sizeBytes === 'string' ? Number(sizeBytes) : sizeBytes;
  if (!Number.isFinite(value) || value <= 0) {
    return '0 B';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'] as const;
  const exponent = Math.min(
    Math.floor(Math.log(value) / Math.log(1024)),
    units.length - 1,
  );
  const scaled = value / 1024 ** exponent;
  return `${scaled >= 100 || exponent === 0 ? scaled.toFixed(0) : scaled.toFixed(1)} ${units[exponent]}`;
}

export function AdminPanelPage({ initialTab = 'users' }: AdminPanelPageProps = {}) {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();

  const isSuperAdmin = user?.role === UserRole.SUPER_ADMIN;
  const isAdmin = isSuperAdmin || user?.role === UserRole.ADMIN;

  const [activeTab, setActiveTab] = useState<AdminTab>(initialTab);
  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);
  const [loading, setLoading] = useState<boolean>(true);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Data state
  const [users, setUsers] = useState<readonly AdminUserItemDto[]>([]);
  const [groups, setGroups] = useState<readonly AdminGroupDto[]>([]);
  const [pools, setPools] = useState<readonly StoragePoolInfo[]>([]);
  const [sessions, setSessions] = useState<readonly AdminSessionItemDto[]>([]);
  const [publicLinks, setPublicLinks] = useState<readonly PublicLinkDto[]>([]);
  const [auditLogs, setAuditLogs] = useState<readonly AdminAuditLogItemDto[]>(
    [],
  );
  const [demoStatus, setDemoStatus] = useState<DemoStatusDto | null>(null);
  const [settings, setSettings] = useState<AdminSystemSettingsDto | null>(null);
  const [v2Overview, setV2Overview] = useState<AdminV2OverviewDto | null>(null);
  const [billingOverview, setBillingOverview] =
    useState<AdminBillingOverviewDto | null>(null);
  const [backups, setBackups] = useState<readonly BackupJobLogDto[]>([]);
  const [smtpConfig, setSmtpConfig] = useState<SmtpConfigDto | null>(null);
  const [systemHealth, setSystemHealth] = useState<SystemHealthStatus | null>(
    null,
  );
  const [checkingVersion, setCheckingVersion] = useState<boolean>(false);

  // Users search & filter state
  const [userSearch, setUserSearch] = useState<string>('');
  const [userRoleFilter, setUserRoleFilter] = useState<string>('ALL');
  const [userPlanFilter, setUserPlanFilter] = useState<string>('ALL');
  const [userStatusFilter, setUserStatusFilter] = useState<string>('ALL');

  // Temporary password reset modal state
  const [tempPasswordModal, setTempPasswordModal] =
    useState<AdminResetPasswordResponse | null>(null);
  const [tempPasswordCopied, setTempPasswordCopied] = useState<boolean>(false);
  const [actionToast, setActionToast] = useState<string | null>(null);

  // Audit filter state
  const [auditSearch, setAuditSearch] = useState<string>('');

  // System Announcement form state
  const [announcementActive, setAnnouncementActive] = useState<boolean>(false);
  const [announcementLevel, setAnnouncementLevel] =
    useState<SystemAnnouncementLevel>('info');
  const [announcementText, setAnnouncementText] = useState<string>('');

  const webVersion =
    typeof __FMKAL_APP_VERSION__ === 'string' && __FMKAL_APP_VERSION__.trim()
      ? __FMKAL_APP_VERSION__.trim()
      : '2.0.0.0';

  const refreshSystemHealth = useCallback(async () => {
    setCheckingVersion(true);
    try {
      const health = await getSystemHealth();
      setSystemHealth(health);
    } catch {
      // keep previous health state if request fails
    } finally {
      setCheckingVersion(false);
    }
  }, []);

  useEffect(() => {
    void refreshSystemHealth();
  }, [refreshSystemHealth]);

  // Create User form state
  const [newUsername, setNewUsername] = useState<string>('');
  const [newEmail, setNewEmail] = useState<string>('');
  const [newDisplayName, setNewDisplayName] = useState<string>('');
  const [newPassword, setNewPassword] = useState<string>('');
  const [newRole, setNewRole] = useState<UserRole>(UserRole.USER);
  const [newSubscriptionPlan, setNewSubscriptionPlan] =
    useState<SubscriptionPlan>(SubscriptionPlan.FREE);
  const [newQuotaGb, setNewQuotaGb] = useState<string>('10');
  const [newUnlimitedQuota, setNewUnlimitedQuota] = useState<boolean>(false);

  // Create Group & Member form state
  const [groupName, setGroupName] = useState<string>('');
  const [groupDescription, setGroupDescription] = useState<string>('');
  const [memberPickByGroup, setMemberPickByGroup] = useState<
    Readonly<Record<string, string>>
  >({});

  // Create Storage Pool form state
  const [poolName, setPoolName] = useState<string>('');
  const [poolSlug, setPoolSlug] = useState<string>('');
  const [poolType, setPoolType] = useState<StoragePoolType>(
    StoragePoolType.EXTERNAL_SSD,
  );
  const [poolMountPath, setPoolMountPath] = useState<string>('');

  // Demo Sandbox form state
  const [demoPassword, setDemoPassword] = useState<string>('');
  const [demoResetting, setDemoResetting] = useState<boolean>(false);

  // System Settings form state
  const [siteName, setSiteName] = useState<string>('');
  const [maintenanceMode, setMaintenanceMode] = useState<boolean>(false);
  const [demoIntervalMin, setDemoIntervalMin] = useState<string>('60');
  const [centralStorageEnabledForUsers, setCentralStorageEnabledForUsers] =
    useState<boolean>(true);
  const [agentPairingEnabled, setAgentPairingEnabled] = useState<boolean>(true);

  // Super Admin Master PIN update state
  const [pinCurrentPassword, setPinCurrentPassword] = useState<string>('');
  const [pinNewMaster, setPinNewMaster] = useState<string>('');
  const [pinUpdating, setPinUpdating] = useState<boolean>(false);
  const [pinUpdatedMsg, setPinUpdatedMsg] = useState<string | null>(null);

  // Super Admin SMTP form state
  const [smtpHost, setSmtpHost] = useState<string>('');
  const [smtpPort, setSmtpPort] = useState<string>('587');
  const [smtpSecure, setSmtpSecure] = useState<boolean>(false);
  const [smtpUsername, setSmtpUsername] = useState<string>('');
  const [smtpPassword, setSmtpPassword] = useState<string>('');
  const [smtpFromEmail, setSmtpFromEmail] = useState<string>('');
  const [smtpFromName, setSmtpFromName] = useState<string>('');
  const [smtpEnabled, setSmtpEnabled] = useState<boolean>(false);
  const [smtpSaving, setSmtpSaving] = useState<boolean>(false);
  const [smtpSavedMsg, setSmtpSavedMsg] = useState<string | null>(null);

  // Super Admin Email HTML Templates state
  const [emailTemplates, setEmailTemplates] = useState<
    readonly EmailTemplateDto[]
  >([]);
  const [selectedTemplateKey, setSelectedTemplateKey] =
    useState<EmailTemplateKey>('PASSWORD_RESET');
  const [templateSubject, setTemplateSubject] = useState<string>('');
  const [templateHtml, setTemplateHtml] = useState<string>('');
  const [templateSaving, setTemplateSaving] = useState<boolean>(false);
  const [templateResetting, setTemplateResetting] = useState<boolean>(false);
  const [templateTestEmail, setTemplateTestEmail] = useState<string>('');
  const [templateTesting, setTemplateTesting] = useState<boolean>(false);
  const [templateStatusMsg, setTemplateStatusMsg] = useState<string | null>(
    null,
  );
  const [showTemplatePreview, setShowTemplatePreview] = useState<boolean>(true);

  // Cyber-Glass Super Admin Approval Modal state (for regular ADMINs)
  const [approvalOpen, setApprovalOpen] = useState<boolean>(false);
  const [approvalPin, setApprovalPin] = useState<string>('');
  const [approvalState, setApprovalState] =
    useState<CyberGlassModalState>('default');
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const pendingActionRef = useRef<
    ((pin?: string) => Promise<void>) | null
  >(null);

  const resolveError = useCallback(
    (error: unknown): string => {
      const fallback = t('common.errorGeneric');
      if (isApiError(error) && i18n.exists(error.messageKey)) {
        return t(error.messageKey, { defaultValue: fallback });
      }
      return fallback;
    },
    [i18n, t],
  );

  const formatDateTime = useCallback(
    (isoString: string | null): string => {
      if (!isoString) {
        return '—';
      }
      const date = new Date(isoString);
      if (Number.isNaN(date.getTime())) {
        return isoString;
      }
      return new Intl.DateTimeFormat(i18n.language, {
        dateStyle: 'medium',
        timeStyle: 'short',
      }).format(date);
    },
    [i18n.language],
  );

  const loadAll = useCallback(async (): Promise<void> => {
    if (!isAdmin) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setBannerError(null);
    try {
      const [
        usersData,
        groupsData,
        poolsData,
        sessionsData,
        linksData,
        logsData,
        demoData,
        settingsData,
        v2OverviewData,
        billingOverviewData,
        backupsData,
        smtpData,
        templatesData,
      ] = await Promise.all([
        listAdminUsers(),
        listAdminGroups(),
        listStoragePools(),
        listAdminSessions(),
        listAdminPublicLinks(),
        listAdminAuditLogs(),
        getDemoStatus(),
        getAdminSettings(),
        getAdminV2Overview(),
        isSuperAdmin
          ? getAdminBillingOverview().catch(() => null)
          : Promise.resolve(null),
        listBackups().catch(() => []),
        isSuperAdmin ? getSmtpConfig() : Promise.resolve(null),
        isSuperAdmin ? getEmailTemplates() : Promise.resolve([]),
      ]);

      setUsers(usersData);
      setGroups(groupsData);
      setPools(poolsData);
      setSessions(sessionsData);
      setPublicLinks(linksData);
      setAuditLogs(logsData);
      setDemoStatus(demoData);
      setSettings(settingsData);
      setV2Overview(v2OverviewData);
      setBillingOverview(billingOverviewData);
      setBackups(backupsData);
      setSiteName(settingsData.siteName);
      setMaintenanceMode(settingsData.maintenanceMode);
      setDemoIntervalMin(String(settingsData.demoResetIntervalMin));
      setCentralStorageEnabledForUsers(
        settingsData.centralStorageEnabledForUsers,
      );
      setAgentPairingEnabled(settingsData.agentPairingEnabled);
      setAnnouncementActive(settingsData.announcementActive);
      setAnnouncementLevel(settingsData.announcementLevel);
      setAnnouncementText(settingsData.announcementText);

      if (smtpData) {
        setSmtpConfig(smtpData);
        setSmtpHost(smtpData.host);
        setSmtpPort(String(smtpData.port));
        setSmtpSecure(smtpData.secure);
        setSmtpUsername(smtpData.username);
        setSmtpFromEmail(smtpData.fromEmail);
        setSmtpFromName(smtpData.fromName);
        setSmtpEnabled(smtpData.isEnabled);
      }

      if (templatesData.length > 0) {
        setEmailTemplates(templatesData);
        const current =
          templatesData.find((tpl) => tpl.key === 'PASSWORD_RESET') ??
          templatesData[0];
        setSelectedTemplateKey(current.key);
        setTemplateSubject(current.subject);
        setTemplateHtml(current.htmlBody);
      }
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setLoading(false);
    }
  }, [isAdmin, isSuperAdmin, resolveError]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  // --- Super Admin Approval Wrapper ---
  const runAdminMutation = useCallback(
    (action: (pin?: string) => Promise<void>): void => {
      setBannerError(null);
      if (isSuperAdmin) {
        void action(undefined).catch((error: unknown) => {
          setBannerError(resolveError(error));
        });
        return;
      }

      pendingActionRef.current = action;
      setApprovalPin('');
      setApprovalError(null);
      setApprovalState('default');
      setApprovalOpen(true);
    },
    [isSuperAdmin, resolveError],
  );

  const closeApprovalModal = (): void => {
    if (approvalState === 'verifying') {
      return;
    }
    setApprovalOpen(false);
    setApprovalPin('');
    setApprovalError(null);
    setApprovalState('default');
    pendingActionRef.current = null;
  };

  const handleSubmitApprovalPin = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    const trimmedPin = approvalPin.trim();
    const action = pendingActionRef.current;
    if (!trimmedPin || !action) {
      return;
    }

    setApprovalState('verifying');
    setApprovalError(null);
    try {
      await action(trimmedPin);
      setApprovalState('verified');
      window.setTimeout(() => {
        setApprovalOpen(false);
        setApprovalPin('');
        setApprovalState('default');
        pendingActionRef.current = null;
      }, 450);
    } catch (error: unknown) {
      setApprovalState('error');
      setApprovalError(resolveError(error));
    }
  };

  // --- Tab 1: Users Mutations ---
  const handleCreateUser = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const quotaNum = Number(newQuotaGb);
    const quotaBytes =
      newUnlimitedQuota || !Number.isFinite(quotaNum) || quotaNum <= 0
        ? null
        : String(Math.round(quotaNum * BYTES_PER_GB));

    runAdminMutation(async (pin) => {
      setBusyId('create-user');
      try {
        await createAdminUser(
          {
            username: newUsername.trim(),
            email: newEmail.trim(),
            displayName: newDisplayName.trim(),
            password: newPassword,
            role: newRole,
            quotaBytes,
            subscriptionPlan: newSubscriptionPlan,
          },
          pin,
        );
        setNewUsername('');
        setNewEmail('');
        setNewDisplayName('');
        setNewPassword('');
        setNewSubscriptionPlan(SubscriptionPlan.FREE);
        await loadAll();
      } finally {
        setBusyId(null);
      }
    });
  };

  const handleToggleUserActive = (target: AdminUserItemDto): void => {
    runAdminMutation(async (pin) => {
      setBusyId(target.id);
      try {
        await updateAdminUser(target.id, { isActive: !target.isActive }, pin);
        await loadAll();
      } finally {
        setBusyId(null);
      }
    });
  };

  const handleChangeUserPlan = (
    target: AdminUserItemDto,
    nextPlan: SubscriptionPlan,
  ): void => {
    if (!isSuperAdmin || nextPlan === target.subscriptionPlan) return;
    runAdminMutation(async (pin) => {
      setBusyId(target.id);
      try {
        await updateAdminUser(target.id, { subscriptionPlan: nextPlan }, pin);
        await loadAll();
      } finally {
        setBusyId(null);
      }
    });
  };

  const handleApproveUpgrade = async (requestId: string): Promise<void> => {
    setBusyId(`upgrade-${requestId}`);
    setBannerError(null);
    try {
      await approveAdminUpgradeRequest(requestId);
      await loadAll();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  const handleRejectUpgrade = async (requestId: string): Promise<void> => {
    setBusyId(`upgrade-${requestId}`);
    setBannerError(null);
    try {
      await rejectAdminUpgradeRequest(requestId);
      await loadAll();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  const handleResetUser2fa = async (target: AdminUserItemDto): Promise<void> => {
    if (!isSuperAdmin) return;
    setBusyId(`2fa-${target.id}`);
    setBannerError(null);
    setActionToast(null);
    try {
      await resetAdminUser2fa(target.id);
      setActionToast(t('admin.support.twoFaResetDone', { username: target.username }));
      await loadAll();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  const handleResetUserPassword = async (
    target: AdminUserItemDto,
  ): Promise<void> => {
    if (!isSuperAdmin) return;
    setBusyId(`pw-${target.id}`);
    setBannerError(null);
    setActionToast(null);
    try {
      const res = await resetAdminUserPassword(target.id);
      setTempPasswordCopied(false);
      setTempPasswordModal(res);
      await loadAll();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  const handleRevokeUserSessions = async (
    target: AdminUserItemDto,
  ): Promise<void> => {
    if (!isSuperAdmin) return;
    setBusyId(`usess-${target.id}`);
    setBannerError(null);
    setActionToast(null);
    try {
      const res = await revokeAdminUserSessions(target.id);
      setActionToast(
        t('admin.support.userSessionsRevoked', {
          username: target.username,
          count: res.revokedCount,
        }),
      );
      await loadAll();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  const handleRevokeAllOtherSessions = async (): Promise<void> => {
    if (!isSuperAdmin) return;
    setBusyId('revoke-all-others');
    setBannerError(null);
    setActionToast(null);
    try {
      const res = await revokeAllOtherAdminSessions();
      setActionToast(
        t('admin.support.allOtherSessionsRevoked', { count: res.revokedCount }),
      );
      await loadAll();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  const handleRunBackupNow = (): void => {
    runAdminMutation(async (pin) => {
      setBusyId('run-backup');
      setActionToast(null);
      try {
        await runBackupNow(pin);
        setActionToast(t('admin.support.backupTriggered'));
        await loadAll();
      } finally {
        setBusyId(null);
      }
    });
  };

  const handleExportAuditCsv = (rows: readonly AdminAuditLogItemDto[]): void => {
    const escapeCell = (val: string): string =>
      `"${val.replace(/"/g, '""')}"`;
    const header = ['ID', 'Actor', 'Action', 'MasterPIN', 'IP', 'CreatedAt'];
    const lines = [
      header.join(','),
      ...rows.map((r) =>
        [
          r.id,
          r.actorUsername ?? 'system',
          r.action,
          r.approvedByMasterPin ? 'YES' : 'NO',
          r.ipAddress ?? '',
          r.createdAt,
        ]
          .map(escapeCell)
          .join(','),
      ),
    ];
    const blob = new Blob([lines.join('\n')], {
      type: 'text/csv;charset=utf-8;',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `fmkal-audit-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleDeleteUser = (target: AdminUserItemDto): void => {
    runAdminMutation(async (pin) => {
      setBusyId(target.id);
      try {
        await deleteAdminUser(target.id, pin);
        await loadAll();
      } finally {
        setBusyId(null);
      }
    });
  };

  // --- Tab 2: Groups Mutations ---
  const handleCreateGroup = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!groupName.trim()) {
      return;
    }
    runAdminMutation(async (pin) => {
      setBusyId('create-group');
      try {
        await createAdminGroup(
          {
            name: groupName.trim(),
            description: groupDescription.trim() || undefined,
          },
          pin,
        );
        setGroupName('');
        setGroupDescription('');
        await loadAll();
      } finally {
        setBusyId(null);
      }
    });
  };

  const handleAddMember = (groupId: string): void => {
    const selectedUserId = memberPickByGroup[groupId];
    if (!selectedUserId) {
      return;
    }
    runAdminMutation(async (pin) => {
      setBusyId(`add-member-${groupId}`);
      try {
        await addGroupMember(groupId, selectedUserId, pin);
        setMemberPickByGroup((prev) => ({ ...prev, [groupId]: '' }));
        await loadAll();
      } finally {
        setBusyId(null);
      }
    });
  };

  const handleRemoveMember = (groupId: string, userId: string): void => {
    runAdminMutation(async (pin) => {
      setBusyId(`rm-member-${groupId}-${userId}`);
      try {
        await removeGroupMember(groupId, userId, pin);
        await loadAll();
      } finally {
        setBusyId(null);
      }
    });
  };

  const handleDeleteGroup = (groupId: string): void => {
    runAdminMutation(async (pin) => {
      setBusyId(`del-group-${groupId}`);
      try {
        await deleteAdminGroup(groupId, pin);
        await loadAll();
      } finally {
        setBusyId(null);
      }
    });
  };

  // --- Tab 3: Storage Pools ---
  const handleCreatePool = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!poolName.trim() || !poolSlug.trim() || !poolMountPath.trim()) {
      return;
    }
    runAdminMutation(async (pin) => {
      setBusyId('create-pool');
      try {
        await createStoragePool(
          {
            name: poolName.trim(),
            slug: poolSlug.trim(),
            type: poolType,
            mountPath: poolMountPath.trim(),
          },
          pin,
        );
        setPoolName('');
        setPoolSlug('');
        setPoolMountPath('');
        await loadAll();
      } finally {
        setBusyId(null);
      }
    });
  };

  // --- Tab 4: Audit / Emergency Revocations ---
  const handleRevokeSession = (sessionId: string): void => {
    runAdminMutation(async (pin) => {
      setBusyId(`sess-${sessionId}`);
      try {
        await revokeAdminSession(sessionId, pin);
        await loadAll();
      } finally {
        setBusyId(null);
      }
    });
  };

  const handleRevokePublicLink = (linkId: string): void => {
    runAdminMutation(async (pin) => {
      setBusyId(`link-${linkId}`);
      try {
        await revokeAdminPublicLink(linkId, pin);
        await loadAll();
      } finally {
        setBusyId(null);
      }
    });
  };

  // --- Tab: v2 Devices & Shares Emergency Controls ---
  const handleRevokeV2Device = (deviceId: string): void => {
    runAdminMutation(async (pin) => {
      setBusyId(`v2-device-${deviceId}`);
      try {
        await revokeAdminV2Device(deviceId, pin);
        await loadAll();
      } finally {
        setBusyId(null);
      }
    });
  };

  const handleDeleteV2Share = (shareId: string): void => {
    runAdminMutation(async (pin) => {
      setBusyId(`v2-share-${shareId}`);
      try {
        await deleteAdminV2Share(shareId, pin);
        await loadAll();
      } finally {
        setBusyId(null);
      }
    });
  };

  // --- Tab 5: Demo Sandbox ---
  const handleProvisionDemo = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!demoPassword.trim()) {
      return;
    }
    runAdminMutation(async (pin) => {
      setBusyId('provision-demo');
      try {
        const updated = await provisionDemo(
          { password: demoPassword },
          pin,
        );
        setDemoStatus(updated);
        setDemoPassword('');
      } finally {
        setBusyId(null);
      }
    });
  };

  const handleResetDemoNow = (): void => {
    runAdminMutation(async (pin) => {
      setDemoResetting(true);
      try {
        const updated = await resetDemoNow(pin);
        setDemoStatus(updated);
      } finally {
        setDemoResetting(false);
      }
    });
  };

  // --- Tab 6: System Settings, Master PIN (Super Admin), SMTP (Super Admin) ---
  const handleSaveSystemSettings = (
    event: FormEvent<HTMLFormElement>,
  ): void => {
    event.preventDefault();
    const interval = Number(demoIntervalMin);
    runAdminMutation(async (pin) => {
      setBusyId('save-settings');
      try {
        const updated = await updateAdminSettings(
          {
            siteName: siteName.trim() || undefined,
            maintenanceMode,
            demoResetIntervalMin:
              Number.isFinite(interval) && interval > 0 ? interval : undefined,
            centralStorageEnabledForUsers,
            agentPairingEnabled,
            announcementActive,
            announcementLevel,
            announcementText: announcementText.trim(),
          },
          pin,
        );
        setSettings(updated);
        setCentralStorageEnabledForUsers(updated.centralStorageEnabledForUsers);
        setAgentPairingEnabled(updated.agentPairingEnabled);
        setAnnouncementActive(updated.announcementActive);
        setAnnouncementLevel(updated.announcementLevel);
        setAnnouncementText(updated.announcementText);
        setActionToast(t('admin.support.settingsSaved'));
      } finally {
        setBusyId(null);
      }
    });
  };

  const handleUpdateMasterPin = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (!isSuperAdmin) {
      return;
    }
    setPinUpdating(true);
    setPinUpdatedMsg(null);
    setBannerError(null);
    try {
      await updateMasterApprovalPin({
        currentPassword: pinCurrentPassword,
        newMasterPin: pinNewMaster,
      });
      setPinCurrentPassword('');
      setPinNewMaster('');
      setPinUpdatedMsg(t('admin.masterPinUpdated'));
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setPinUpdating(false);
    }
  };

  const handleSaveSmtp = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (!isSuperAdmin) {
      return;
    }
    setSmtpSaving(true);
    setSmtpSavedMsg(null);
    setBannerError(null);
    try {
      const updated = await updateSmtpConfig({
        host: smtpHost.trim(),
        port: Number(smtpPort) || 587,
        secure: smtpSecure,
        username: smtpUsername.trim(),
        password: smtpPassword || undefined,
        fromEmail: smtpFromEmail.trim(),
        fromName: smtpFromName.trim(),
        isEnabled: smtpEnabled,
      });
      setSmtpConfig(updated);
      setSmtpPassword('');
      setSmtpSavedMsg(t('admin.smtpSaved'));
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setSmtpSaving(false);
    }
  };

  const handleSelectEmailTemplate = (key: EmailTemplateKey): void => {
    setSelectedTemplateKey(key);
    setTemplateStatusMsg(null);
    const found = emailTemplates.find((tpl) => tpl.key === key);
    if (found) {
      setTemplateSubject(found.subject);
      setTemplateHtml(found.htmlBody);
    }
  };

  const handleSaveEmailTemplate = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (!isSuperAdmin) {
      return;
    }
    setTemplateSaving(true);
    setTemplateStatusMsg(null);
    setBannerError(null);
    try {
      const updated = await updateEmailTemplate(selectedTemplateKey, {
        subject: templateSubject.trim(),
        htmlBody: templateHtml,
      });
      setEmailTemplates((prev) =>
        prev.map((tpl) => (tpl.key === updated.key ? updated : tpl)),
      );
      setTemplateSubject(updated.subject);
      setTemplateHtml(updated.htmlBody);
      setTemplateStatusMsg('HTML e-posta şablonu kaydedildi.');
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setTemplateSaving(false);
    }
  };

  const handleResetEmailTemplate = async (): Promise<void> => {
    if (!isSuperAdmin) {
      return;
    }
    setTemplateResetting(true);
    setTemplateStatusMsg(null);
    setBannerError(null);
    try {
      const reset = await resetEmailTemplate(selectedTemplateKey);
      setEmailTemplates((prev) =>
        prev.map((tpl) => (tpl.key === reset.key ? reset : tpl)),
      );
      setTemplateSubject(reset.subject);
      setTemplateHtml(reset.htmlBody);
      setTemplateStatusMsg('Şablon varsayılan HTML tasarımına sıfırlandı.');
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setTemplateResetting(false);
    }
  };

  const handleSendTestEmail = async (): Promise<void> => {
    if (!isSuperAdmin || !templateTestEmail.trim()) {
      return;
    }
    setTemplateTesting(true);
    setTemplateStatusMsg(null);
    setBannerError(null);
    try {
      const result = await testEmailTemplate(selectedTemplateKey, {
        toEmail: templateTestEmail.trim(),
      });
      setTemplateStatusMsg(`Test e-postası gönderildi: ${result.toEmail}`);
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setTemplateTesting(false);
    }
  };

  if (!isAdmin) {
    return (
      <AmbientGlowCard glow="crimson" padding="lg">
        <div className="flex items-center gap-3 text-sm text-[var(--fmkal-accent-danger)]">
          <Lock size={18} aria-hidden="true" />
          <span>{t('errors.forbidden')}</span>
        </div>
      </AmbientGlowCard>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {/* Header */}
      <section className="flex flex-wrap items-center justify-between gap-4 px-1">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[var(--fmkal-surface-glass-strong)] border border-[var(--fmkal-border-glass)]">
            <Shield
              size={20}
              className="text-[var(--fmkal-glow-purple)]"
              aria-hidden="true"
            />
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--fmkal-text-primary)]">
              {t('admin.title')}
            </h1>
            <p className="text-xs text-[var(--fmkal-text-secondary)]">
              {t('admin.subtitle')}
            </p>
          </div>
        </div>

        {/* Live Version & Update Sync Badge */}
        {(() => {
          const apiVersion = systemHealth?.version ?? null;
          const isSynced = apiVersion !== null && apiVersion === webVersion;
          const isMismatch = apiVersion !== null && apiVersion !== webVersion;
          return (
            <div className="flex flex-wrap items-center gap-2 rounded-2xl px-3.5 py-2 border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-glass-strong)]">
              <div className="flex items-center gap-2 text-xs">
                <span className="font-semibold text-[var(--fmkal-text-primary)]">
                  {t('admin.versionWeb')}:{' '}
                  <code className="px-1.5 py-0.5 rounded bg-[var(--fmkal-surface-input)] text-[var(--fmkal-cyber-electric)]">
                    v{webVersion}
                  </code>
                </span>
                <span className="text-[var(--fmkal-text-muted)]">•</span>
                <span className="font-semibold text-[var(--fmkal-text-primary)]">
                  {t('admin.versionApi')}:{' '}
                  <code className="px-1.5 py-0.5 rounded bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-primary)]">
                    {apiVersion ? `v${apiVersion}` : '...'}
                  </code>
                </span>
              </div>

              {isSynced && (
                <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)] border border-[var(--fmkal-accent-emerald)]/40">
                  <CheckCircle2 size={12} aria-hidden="true" />
                  {t('admin.versionSynced')}
                </span>
              )}

              {isMismatch && (
                <button
                  type="button"
                  onClick={() => window.location.reload()}
                  className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium bg-[var(--fmkal-accent-danger-soft)] text-[var(--fmkal-accent-danger)] border border-[var(--fmkal-accent-danger)]/40 hover:opacity-90 cursor-pointer"
                >
                  <AlertTriangle size={12} aria-hidden="true" />
                  {t('admin.versionMismatch')}
                </button>
              )}

              <button
                type="button"
                onClick={() => void refreshSystemHealth()}
                disabled={checkingVersion}
                title={t('admin.versionRefresh')}
                aria-label={t('admin.versionRefresh')}
                className="p-1.5 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer disabled:opacity-50"
              >
                <RefreshCw
                  size={13}
                  className={checkingVersion ? 'animate-spin' : ''}
                  aria-hidden="true"
                />
              </button>
            </div>
          );
        })()}
      </section>

      {/* 6 Glassy Tabs */}
      <AmbientGlowCard glow="purple" glowIntensity="subtle" padding="sm">
        <div
          role="tablist"
          aria-label={t('admin.title')}
          className="flex flex-wrap items-center gap-1.5"
        >
          {(
            [
              ...(isSuperAdmin
                ? [
                    {
                      id: 'overview' as const,
                      label: t('admin.overviewTab'),
                      icon: <LayoutDashboard size={14} />,
                    },
                  ]
                : []),
              {
                id: 'users',
                label: t('admin.usersTab'),
                icon: <Users size={14} />,
              },
              ...(isSuperAdmin
                ? [
                    {
                      id: 'billing' as const,
                      label:
                        billingOverview &&
                        billingOverview.pendingUpgradeRequests.length > 0
                          ? `${t('admin.billingTab')} (${billingOverview.pendingUpgradeRequests.length})`
                          : t('admin.billingTab'),
                      icon: <Crown size={14} />,
                    },
                  ]
                : []),
              {
                id: 'groups',
                label: t('admin.groupsTab'),
                icon: <UserPlus size={14} />,
              },
              {
                id: 'storage',
                label: t('admin.storageTab'),
                icon: <HardDrive size={14} />,
              },
              {
                id: 'devices-v2',
                label: t('admin.tabDevicesV2'),
                icon: <Laptop size={14} />,
              },
              {
                id: 'audit',
                label: t('admin.auditTab'),
                icon: <Activity size={14} />,
              },
              {
                id: 'demo',
                label: t('admin.demoTab'),
                icon: <FlaskConical size={14} />,
              },
              {
                id: 'system',
                label: t('admin.systemTab'),
                icon: <Settings size={14} />,
              },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={activeTab === tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-medium transition-colors cursor-pointer ${
                activeTab === tab.id
                  ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                  : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)]'
              }`}
            >
              {tab.icon}
              <span>{tab.label}</span>
            </button>
          ))}
        </div>
      </AmbientGlowCard>

      {/* Banner Error */}
      {bannerError && (
        <div
          role="alert"
          className="flex items-center gap-3 px-4 py-3 rounded-2xl border border-[var(--fmkal-accent-danger)] bg-[var(--fmkal-accent-danger-soft)] text-sm text-[var(--fmkal-text-primary)]"
        >
          <AlertTriangle
            size={16}
            className="text-[var(--fmkal-accent-danger)] shrink-0"
            aria-hidden="true"
          />
          <span>{bannerError}</span>
        </div>
      )}

      {/* Action Success Toast */}
      {actionToast && (
        <div
          role="status"
          className="flex items-center justify-between gap-3 px-4 py-3 rounded-2xl border border-[var(--fmkal-accent-emerald)] bg-[var(--fmkal-accent-emerald-soft)] text-sm text-[var(--fmkal-text-primary)]"
        >
          <div className="flex items-center gap-2">
            <CheckCircle2
              size={16}
              className="text-[var(--fmkal-accent-emerald)] shrink-0"
              aria-hidden="true"
            />
            <span>{actionToast}</span>
          </div>
          <button
            type="button"
            onClick={() => setActionToast(null)}
            className="text-xs underline cursor-pointer"
          >
            {t('common.close')}
          </button>
        </div>
      )}

      {loading ? (
        <AmbientGlowCard glow="blue" padding="lg">
          <div className="flex items-center justify-center gap-3 py-12 text-sm text-[var(--fmkal-text-secondary)]">
            <Loader2 size={18} className="animate-spin" aria-hidden="true" />
            <span>{t('common.loading')}</span>
          </div>
        </AmbientGlowCard>
      ) : activeTab === 'overview' && isSuperAdmin ? (
        /* TAB 0: SUPER ADMIN EXECUTIVE OVERVIEW */
        <div className="flex flex-col gap-5">
          {/* Top 4 Executive KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <AmbientGlowCard glow="cyan" padding="md">
              <div className="text-xs text-[var(--fmkal-text-muted)]">
                {t('admin.billing.estimatedMrr')}
              </div>
              <div className="text-2xl font-bold text-[var(--fmkal-text-primary)] mt-1">
                ₩
                {(
                  billingOverview?.estimatedMonthlyRevenueKrw ?? 0
                ).toLocaleString('ko-KR')}
              </div>
              <div className="text-[11px] text-[var(--fmkal-cyber-electric)] mt-1">
                {t('admin.overview.pendingUpgradesShort', {
                  count: billingOverview?.pendingUpgradeRequests.length ?? 0,
                })}
              </div>
            </AmbientGlowCard>

            <AmbientGlowCard glow="purple" padding="md">
              <div className="text-xs text-[var(--fmkal-text-muted)]">
                {t('admin.overview.usersAndSessions')}
              </div>
              <div className="text-2xl font-bold text-[var(--fmkal-text-primary)] mt-1">
                {users.length}
              </div>
              <div className="text-[11px] text-[var(--fmkal-text-secondary)] mt-1">
                {t('admin.overview.activeSessionsCount', {
                  count: sessions.length,
                })}
              </div>
            </AmbientGlowCard>

            <AmbientGlowCard glow="emerald" padding="md">
              <div className="text-xs text-[var(--fmkal-text-muted)]">
                {t('admin.overview.onlineDevices')}
              </div>
              <div className="text-2xl font-bold text-[var(--fmkal-text-primary)] mt-1">
                {v2Overview?.devices.filter(
                  (d) => d.status === DeviceStatus.ONLINE,
                ).length ?? 0}{' '}
                / {v2Overview?.devices.length ?? 0}
              </div>
              <div className="text-[11px] text-[var(--fmkal-text-secondary)] mt-1">
                {t('admin.overview.syncGroupsCount', {
                  count: v2Overview?.syncGroups.length ?? 0,
                })}
              </div>
            </AmbientGlowCard>

            <AmbientGlowCard glow="blue" padding="md">
              <div className="text-xs text-[var(--fmkal-text-muted)]">
                {t('admin.overview.systemHealth')}
              </div>
              <div className="text-lg font-bold text-[var(--fmkal-accent-emerald)] mt-1 uppercase">
                {systemHealth?.status ?? 'OK'} • v{webVersion}
              </div>
              <div className="text-[11px] text-[var(--fmkal-text-secondary)] mt-1">
                DB: {systemHealth?.database ?? 'connected'} • Redis:{' '}
                {systemHealth?.redis ?? 'connected'}
              </div>
            </AmbientGlowCard>
          </div>

          {/* Quick Actions Bar */}
          <AmbientGlowCard glow="purple" glowIntensity="subtle" padding="md">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-sm font-semibold text-[var(--fmkal-text-primary)]">
                {t('admin.overview.quickActions')}
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <GlassButton
                  size="sm"
                  variant="primary"
                  loading={busyId === 'run-backup'}
                  leftIcon={<Database size={14} />}
                  onClick={handleRunBackupNow}
                >
                  {t('admin.support.runBackupNow')}
                </GlassButton>
                <GlassButton
                  size="sm"
                  variant="glass"
                  leftIcon={<Megaphone size={14} />}
                  onClick={() => setActiveTab('system')}
                >
                  {t('admin.announcement.manageButton')}
                </GlassButton>
                <GlassButton
                  size="sm"
                  variant="glass"
                  leftIcon={<Crown size={14} />}
                  onClick={() => setActiveTab('billing')}
                >
                  {t('admin.billingTab')}
                </GlassButton>
                <GlassButton
                  size="sm"
                  variant="danger"
                  loading={busyId === 'revoke-all-others'}
                  leftIcon={<LogOut size={14} />}
                  onClick={() => void handleRevokeAllOtherSessions()}
                >
                  {t('admin.support.revokeAllOthers')}
                </GlassButton>
              </div>
            </div>
          </AmbientGlowCard>

          {/* Two-column summary: Pending Upgrades + Recent Audit */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <AmbientGlowCard glow="amber" glowIntensity="subtle" padding="md">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)]">
                  {t('admin.billing.pendingRequestsTitle')} (
                  {billingOverview?.pendingUpgradeRequests.length ?? 0})
                </h2>
                <button
                  type="button"
                  onClick={() => setActiveTab('billing')}
                  className="text-xs text-[var(--fmkal-cyber-electric)] hover:underline cursor-pointer"
                >
                  {t('admin.overview.viewAll')}
                </button>
              </div>
              {!billingOverview ||
              billingOverview.pendingUpgradeRequests.length === 0 ? (
                <p className="py-4 text-xs text-[var(--fmkal-text-secondary)]">
                  {t('admin.billing.noPendingRequests')}
                </p>
              ) : (
                <ul className="divide-y divide-[var(--fmkal-surface-divider)] text-xs">
                  {billingOverview.pendingUpgradeRequests
                    .slice(0, 5)
                    .map((req) => (
                      <li
                        key={req.id}
                        className="py-2.5 flex items-center justify-between gap-2"
                      >
                        <div>
                          <div className="font-medium text-[var(--fmkal-text-primary)]">
                            @{req.username} ({req.currentPlan} →{' '}
                            {req.requestedPlan})
                          </div>
                          {req.note && (
                            <div className="text-[var(--fmkal-text-muted)] truncate max-w-[220px]">
                              {req.note}
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <GlassButton
                            size="sm"
                            variant="emerald"
                            loading={busyId === `upgrade-${req.id}`}
                            onClick={() => void handleApproveUpgrade(req.id)}
                          >
                            {t('admin.billing.approve')}
                          </GlassButton>
                          <GlassButton
                            size="sm"
                            variant="danger"
                            loading={busyId === `upgrade-${req.id}`}
                            onClick={() => void handleRejectUpgrade(req.id)}
                          >
                            {t('admin.billing.reject')}
                          </GlassButton>
                        </div>
                      </li>
                    ))}
                </ul>
              )}
            </AmbientGlowCard>

            <AmbientGlowCard glow="blue" glowIntensity="subtle" padding="md">
              <div className="flex items-center justify-between mb-3">
                <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)]">
                  {t('admin.overview.recentAudit')}
                </h2>
                <button
                  type="button"
                  onClick={() => setActiveTab('audit')}
                  className="text-xs text-[var(--fmkal-cyber-electric)] hover:underline cursor-pointer"
                >
                  {t('admin.overview.viewAll')}
                </button>
              </div>
              <ul className="divide-y divide-[var(--fmkal-surface-divider)] text-xs">
                {auditLogs.slice(0, 6).map((log) => (
                  <li
                    key={log.id}
                    className="py-2 flex items-center justify-between gap-2"
                  >
                    <div className="truncate">
                      <span className="font-medium text-[var(--fmkal-text-primary)]">
                        {log.actorUsername ? `@${log.actorUsername}` : 'system'}
                      </span>{' '}
                      <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-[var(--fmkal-surface-input)]">
                        {log.action}
                      </span>
                    </div>
                    <span className="text-[11px] text-[var(--fmkal-text-muted)] shrink-0">
                      {formatDateTime(log.createdAt)}
                    </span>
                  </li>
                ))}
              </ul>
            </AmbientGlowCard>
          </div>
        </div>
      ) : activeTab === 'users' ? (
        /* TAB 1: USERS */
        <div className="flex flex-col gap-5">
          <AmbientGlowCard glow="cyan" glowIntensity="subtle" padding="md">
            <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)] mb-4">
              {t('admin.createUser')}
            </h2>
            <form
              onSubmit={handleCreateUser}
              className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3"
            >
              <GlassInput
                size="sm"
                label={t('admin.username')}
                value={newUsername}
                onChange={(e) => setNewUsername(e.target.value)}
                required
              />
              <GlassInput
                size="sm"
                type="email"
                label={t('admin.email')}
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
                required
              />
              <GlassInput
                size="sm"
                label={t('admin.displayName')}
                value={newDisplayName}
                onChange={(e) => setNewDisplayName(e.target.value)}
                required
              />
              <GlassInput
                size="sm"
                type="password"
                label={t('admin.password')}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                required
              />
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-[var(--fmkal-text-secondary)]">
                  {t('admin.role')}
                </label>
                <select
                  value={newRole}
                  onChange={(e) => setNewRole(e.target.value as UserRole)}
                  className="rounded-xl px-3 py-2 text-sm bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)]"
                >
                  <option value={UserRole.USER}>{UserRole.USER}</option>
                  <option value={UserRole.ADMIN}>{UserRole.ADMIN}</option>
                </select>
              </div>
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-[var(--fmkal-text-secondary)]">
                  {t('billing.planColumn')}
                </label>
                <select
                  value={newSubscriptionPlan}
                  onChange={(e) =>
                    setNewSubscriptionPlan(e.target.value as SubscriptionPlan)
                  }
                  className="rounded-xl px-3 py-2 text-sm bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)]"
                >
                  <option value={SubscriptionPlan.FREE}>Free (₩0)</option>
                  <option value={SubscriptionPlan.PLUS}>Plus (₩4,900)</option>
                  <option value={SubscriptionPlan.PRO}>Pro (₩9,900)</option>
                  <option value={SubscriptionPlan.FAMILY}>
                    Family (₩19,900)
                  </option>
                </select>
              </div>
              <div className="flex flex-col gap-1.5">
                <GlassInput
                  size="sm"
                  type="number"
                  min={1}
                  label={t('admin.quotaGb')}
                  disabled={newUnlimitedQuota}
                  value={newQuotaGb}
                  onChange={(e) => setNewQuotaGb(e.target.value)}
                />
                <label className="inline-flex items-center gap-2 text-xs text-[var(--fmkal-text-secondary)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newUnlimitedQuota}
                    onChange={(e) => setNewUnlimitedQuota(e.target.checked)}
                    className="rounded accent-[var(--fmkal-accent-electric)]"
                  />
                  <span>{t('admin.unlimitedQuota')}</span>
                </label>
              </div>
              <div className="sm:col-span-2 lg:col-span-3 flex justify-end pt-1">
                <GlassButton
                  type="submit"
                  variant="primary"
                  size="sm"
                  loading={busyId === 'create-user'}
                  leftIcon={<Plus size={14} />}
                >
                  {t('admin.createUser')}
                </GlassButton>
              </div>
            </form>
          </AmbientGlowCard>

          {/* Search & Filter Bar for Users */}
          <AmbientGlowCard glow="blue" glowIntensity="subtle" padding="sm">
            <div className="flex flex-wrap items-center gap-2.5">
              <div className="flex-1 min-w-[200px]">
                <GlassInput
                  size="sm"
                  placeholder={t('admin.usersFilter.searchPlaceholder')}
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  leftIcon={<Search size={14} />}
                />
              </div>
              <select
                value={userRoleFilter}
                onChange={(e) => setUserRoleFilter(e.target.value)}
                className="rounded-xl px-3 py-2 text-xs bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)]"
              >
                <option value="ALL">{t('admin.usersFilter.allRoles')}</option>
                <option value={UserRole.USER}>{UserRole.USER}</option>
                <option value={UserRole.ADMIN}>{UserRole.ADMIN}</option>
                <option value={UserRole.SUPER_ADMIN}>
                  {UserRole.SUPER_ADMIN}
                </option>
                <option value={UserRole.DEMO}>{UserRole.DEMO}</option>
              </select>
              <select
                value={userPlanFilter}
                onChange={(e) => setUserPlanFilter(e.target.value)}
                className="rounded-xl px-3 py-2 text-xs bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)]"
              >
                <option value="ALL">{t('admin.usersFilter.allPlans')}</option>
                <option value={SubscriptionPlan.FREE}>Free</option>
                <option value={SubscriptionPlan.PLUS}>Plus</option>
                <option value={SubscriptionPlan.PRO}>Pro</option>
                <option value={SubscriptionPlan.FAMILY}>Family</option>
              </select>
              <select
                value={userStatusFilter}
                onChange={(e) => setUserStatusFilter(e.target.value)}
                className="rounded-xl px-3 py-2 text-xs bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)]"
              >
                <option value="ALL">{t('admin.usersFilter.allStatuses')}</option>
                <option value="ACTIVE">{t('admin.activeStatus')}</option>
                <option value="DISABLED">{t('admin.disabledStatus')}</option>
              </select>
            </div>
          </AmbientGlowCard>

          <AmbientGlowCard glow="purple" glowIntensity="subtle" padding="none">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-sm">
                <thead>
                  <tr className="border-b border-[var(--fmkal-surface-divider)] text-xs uppercase tracking-wider text-[var(--fmkal-text-muted)]">
                    <th className="py-3 px-4">{t('admin.displayName')}</th>
                    <th className="py-3 px-4">{t('admin.role')}</th>
                    <th className="py-3 px-4">{t('billing.planColumn')}</th>
                    <th className="py-3 px-4">{t('admin.quotaGb')}</th>
                    <th className="py-3 px-4">{t('admin.activeStatus')}</th>
                    <th className="py-3 px-4 text-right">
                      {t('files.actionsColumn')}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--fmkal-surface-divider)]">
                  {users
                    .filter((item) => {
                      const q = userSearch.trim().toLowerCase();
                      if (
                        q &&
                        !item.username.toLowerCase().includes(q) &&
                        !item.email.toLowerCase().includes(q) &&
                        !item.displayName.toLowerCase().includes(q)
                      ) {
                        return false;
                      }
                      if (
                        userRoleFilter !== 'ALL' &&
                        item.role !== userRoleFilter
                      ) {
                        return false;
                      }
                      if (
                        userPlanFilter !== 'ALL' &&
                        item.subscriptionPlan !== userPlanFilter
                      ) {
                        return false;
                      }
                      if (userStatusFilter === 'ACTIVE' && !item.isActive) {
                        return false;
                      }
                      if (userStatusFilter === 'DISABLED' && item.isActive) {
                        return false;
                      }
                      return true;
                    })
                    .map((item) => {
                    const isRowSuperAdmin = item.role === UserRole.SUPER_ADMIN;
                    const isBusy = busyId === item.id;
                    return (
                      <tr
                        key={item.id}
                        className="hover:bg-[var(--fmkal-surface-pill-hover)]"
                      >
                        <td className="py-3 px-4">
                          <p className="font-medium text-[var(--fmkal-text-primary)]">
                            {item.displayName}
                          </p>
                          <p className="text-xs text-[var(--fmkal-text-muted)]">
                            @{item.username} · {item.email}
                          </p>
                        </td>
                        <td className="py-3 px-4">
                          <span className="px-2.5 py-0.5 rounded-full text-xs font-medium bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-accent-electric)]">
                            {item.role}
                          </span>
                        </td>
                        <td className="py-3 px-4">
                          {isRowSuperAdmin || !isSuperAdmin ? (
                            <span className="px-2.5 py-0.5 rounded-full text-xs font-medium bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]">
                              {item.subscriptionPlan}
                            </span>
                          ) : (
                            <select
                              aria-label={t('billing.planColumn')}
                              value={item.subscriptionPlan}
                              disabled={isBusy}
                              onChange={(e) =>
                                handleChangeUserPlan(
                                  item,
                                  e.target.value as SubscriptionPlan,
                                )
                              }
                              className="rounded-lg px-2 py-1 text-xs bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)] cursor-pointer"
                            >
                              <option value={SubscriptionPlan.FREE}>
                                Free (₩0)
                              </option>
                              <option value={SubscriptionPlan.PLUS}>
                                Plus (₩4,900)
                              </option>
                              <option value={SubscriptionPlan.PRO}>
                                Pro (₩9,900)
                              </option>
                              <option value={SubscriptionPlan.FAMILY}>
                                Family (₩19,900)
                              </option>
                            </select>
                          )}
                        </td>
                        <td className="py-3 px-4 text-xs text-[var(--fmkal-text-secondary)] whitespace-nowrap">
                          {formatBytes(item.usedBytes)} /{' '}
                          {item.quotaBytes === null
                            ? t('status.quotaUnlimited')
                            : formatBytes(item.quotaBytes)}
                        </td>
                        <td className="py-3 px-4">
                          <span
                            className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                              item.isActive
                                ? 'bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]'
                                : 'bg-[var(--fmkal-accent-danger-soft)] text-[var(--fmkal-accent-danger)]'
                            }`}
                          >
                            {item.isActive
                              ? t('admin.activeStatus')
                              : t('admin.disabledStatus')}
                          </span>
                        </td>
                        <td className="py-3 px-4">
                          <div className="flex items-center justify-end gap-2">
                            {isRowSuperAdmin ? (
                              <span
                                title={t('admin.superAdminProtected')}
                                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-medium bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]"
                              >
                                <ShieldCheck size={13} aria-hidden="true" />
                                <span>{UserRole.SUPER_ADMIN}</span>
                              </span>
                            ) : (
                              <>
                                {isSuperAdmin && item.totpEnabled && (
                                  <GlassButton
                                    variant="glass"
                                    size="sm"
                                    loading={busyId === `2fa-${item.id}`}
                                    title={t('admin.support.reset2fa')}
                                    onClick={() => void handleResetUser2fa(item)}
                                    leftIcon={<ShieldOff size={13} />}
                                  >
                                    2FA
                                  </GlassButton>
                                )}
                                {isSuperAdmin && (
                                  <>
                                    <GlassButton
                                      variant="glass"
                                      size="sm"
                                      loading={busyId === `pw-${item.id}`}
                                      title={t('admin.support.resetPassword')}
                                      onClick={() =>
                                        void handleResetUserPassword(item)
                                      }
                                      leftIcon={<KeyRound size={13} />}
                                    >
                                      {t('admin.support.tempPwShort')}
                                    </GlassButton>
                                    <GlassButton
                                      variant="glass"
                                      size="sm"
                                      loading={busyId === `usess-${item.id}`}
                                      title={t('admin.support.revokeSessions')}
                                      onClick={() =>
                                        void handleRevokeUserSessions(item)
                                      }
                                      leftIcon={<LogOut size={13} />}
                                    >
                                      {t('admin.support.kickShort')}
                                    </GlassButton>
                                  </>
                                )}
                                <GlassButton
                                  variant="glass"
                                  size="sm"
                                  loading={isBusy}
                                  onClick={() => handleToggleUserActive(item)}
                                >
                                  {t('admin.toggleActive')}
                                </GlassButton>
                                <GlassButton
                                  variant="danger"
                                  size="sm"
                                  loading={isBusy}
                                  onClick={() => handleDeleteUser(item)}
                                  leftIcon={<Trash2 size={13} />}
                                >
                                  {t('admin.deleteUser')}
                                </GlassButton>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </AmbientGlowCard>
        </div>
      ) : activeTab === 'billing' && isSuperAdmin ? (
        <div className="flex flex-col gap-5">
          {/* KPI Summary Row */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <AmbientGlowCard glow="cyan" padding="md">
              <div className="text-xs text-[var(--fmkal-text-muted)]">
                {t('admin.billing.estimatedMrr')}
              </div>
              <div className="text-2xl font-bold text-[var(--fmkal-text-primary)] mt-1">
                ₩
                {(
                  billingOverview?.estimatedMonthlyRevenueKrw ?? 0
                ).toLocaleString('ko-KR')}
              </div>
            </AmbientGlowCard>

            <AmbientGlowCard glow="emerald" padding="md">
              <div className="text-xs text-[var(--fmkal-text-muted)]">
                {t('admin.billing.paidSubscribers')}
              </div>
              <div className="text-2xl font-bold text-[var(--fmkal-text-primary)] mt-1">
                {(billingOverview?.countsByPlan[SubscriptionPlan.PLUS] ?? 0) +
                  (billingOverview?.countsByPlan[SubscriptionPlan.PRO] ?? 0) +
                  (billingOverview?.activeFamilyGroupsCount ?? 0)}
              </div>
            </AmbientGlowCard>

            <AmbientGlowCard glow="purple" padding="md">
              <div className="text-xs text-[var(--fmkal-text-muted)]">
                {t('admin.billing.activeFamilyGroups')}
              </div>
              <div className="text-2xl font-bold text-[var(--fmkal-text-primary)] mt-1">
                {billingOverview?.activeFamilyGroupsCount ?? 0}
              </div>
            </AmbientGlowCard>

            <AmbientGlowCard glow="amber" padding="md">
              <div className="text-xs text-[var(--fmkal-text-muted)]">
                {t('admin.billing.pendingRequests')}
              </div>
              <div className="text-2xl font-bold text-[var(--fmkal-text-primary)] mt-1">
                {billingOverview?.pendingUpgradeRequests.length ?? 0}
              </div>
            </AmbientGlowCard>
          </div>

          {/* Plan Distribution */}
          <AmbientGlowCard glow="blue" glowIntensity="subtle" padding="md">
            <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)] mb-3">
              {t('admin.billing.planDistribution')}
            </h2>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              {(
                [
                  { id: SubscriptionPlan.FREE, label: 'Free (₩0)' },
                  { id: SubscriptionPlan.PLUS, label: 'Plus (₩4,900)' },
                  { id: SubscriptionPlan.PRO, label: 'Pro (₩9,900)' },
                  { id: SubscriptionPlan.FAMILY, label: 'Family (₩19,900)' },
                ] as const
              ).map((entry) => (
                <div
                  key={entry.id}
                  className="rounded-xl p-3 border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)]"
                >
                  <div className="text-xs text-[var(--fmkal-text-muted)]">
                    {entry.label}
                  </div>
                  <div className="text-xl font-bold text-[var(--fmkal-text-primary)] mt-1">
                    {billingOverview?.countsByPlan[entry.id] ?? 0}
                  </div>
                </div>
              ))}
            </div>
          </AmbientGlowCard>

          {/* Pending Upgrade Requests */}
          <AmbientGlowCard glow="purple" glowIntensity="subtle" padding="md">
            <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)] mb-3">
              {t('admin.billing.pendingRequestsTitle')} (
              {billingOverview?.pendingUpgradeRequests.length ?? 0})
            </h2>
            {!billingOverview ||
            billingOverview.pendingUpgradeRequests.length === 0 ? (
              <p className="py-6 text-center text-xs text-[var(--fmkal-text-secondary)]">
                {t('admin.billing.noPendingRequests')}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[var(--fmkal-surface-divider)] text-[var(--fmkal-text-muted)]">
                      <th className="py-2 pr-3">{t('admin.displayName')}</th>
                      <th className="py-2 px-3">
                        {t('admin.billing.currentToRequested')}
                      </th>
                      <th className="py-2 px-3">{t('billing.upgradeNoteLabel')}</th>
                      <th className="py-2 px-3">{t('admin.billing.requestedAt')}</th>
                      <th className="py-2 pl-3 text-right">
                        {t('files.actionsColumn')}
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--fmkal-surface-divider)]">
                    {billingOverview.pendingUpgradeRequests.map((req) => (
                      <tr key={req.id}>
                        <td className="py-2.5 pr-3">
                          <div className="font-medium text-[var(--fmkal-text-primary)]">
                            {req.displayName}
                          </div>
                          <div className="text-[var(--fmkal-text-muted)]">
                            @{req.username} · {req.email}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 font-semibold text-[var(--fmkal-cyber-electric)]">
                          {req.currentPlan} → {req.requestedPlan}
                        </td>
                        <td className="py-2.5 px-3 text-[var(--fmkal-text-secondary)] max-w-[240px] truncate">
                          {req.note || '—'}
                        </td>
                        <td className="py-2.5 px-3 text-[var(--fmkal-text-secondary)] whitespace-nowrap">
                          {formatDateTime(req.createdAt)}
                        </td>
                        <td className="py-2.5 pl-3 text-right">
                          <div className="flex items-center justify-end gap-2">
                            <GlassButton
                              variant="emerald"
                              size="sm"
                              loading={busyId === `upgrade-${req.id}`}
                              onClick={() => void handleApproveUpgrade(req.id)}
                            >
                              {t('admin.billing.approve')}
                            </GlassButton>
                            <GlassButton
                              variant="danger"
                              size="sm"
                              loading={busyId === `upgrade-${req.id}`}
                              onClick={() => void handleRejectUpgrade(req.id)}
                            >
                              {t('admin.billing.reject')}
                            </GlassButton>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </AmbientGlowCard>

          {/* Active Family Groups Monitoring */}
          <AmbientGlowCard glow="blue" glowIntensity="subtle" padding="md">
            <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)] mb-3">
              {t('admin.billing.familyGroupsTitle')} (
              {billingOverview?.familyGroups.length ?? 0})
            </h2>
            {!billingOverview || billingOverview.familyGroups.length === 0 ? (
              <p className="py-4 text-center text-xs text-[var(--fmkal-text-secondary)]">
                {t('admin.billing.noFamilyGroups')}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[var(--fmkal-surface-divider)] text-[var(--fmkal-text-muted)]">
                      <th className="py-2 pr-3">{t('billing.familyOwnerBadge')}</th>
                      <th className="py-2 px-3">{t('billing.compare.users')}</th>
                      <th className="py-2 px-3">{t('billing.compare.devices')}</th>
                      <th className="py-2 pl-3">{t('admin.groupsTab')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--fmkal-surface-divider)]">
                    {billingOverview.familyGroups.map((fg) => (
                      <tr key={fg.ownerId}>
                        <td className="py-2.5 pr-3">
                          <div className="font-medium text-[var(--fmkal-text-primary)]">
                            {fg.ownerDisplayName} (@{fg.ownerUsername})
                          </div>
                          <div className="text-[var(--fmkal-text-muted)]">
                            {fg.ownerEmail}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 font-semibold">
                          {fg.memberCount} / {fg.maxMembers}
                        </td>
                        <td className="py-2.5 px-3 font-semibold">
                          {fg.totalDevicesUsed} / {fg.maxTotalDevices}
                        </td>
                        <td className="py-2.5 pl-3 text-[var(--fmkal-text-secondary)]">
                          {fg.memberUsernames.length > 0
                            ? fg.memberUsernames.map((u) => `@${u}`).join(', ')
                            : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </AmbientGlowCard>
        </div>
      ) : activeTab === 'groups' ? (
        /* TAB 2: GROUPS */
        <div className="flex flex-col gap-5">
          <AmbientGlowCard glow="blue" glowIntensity="subtle" padding="md">
            <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)] mb-3">
              {t('admin.createGroup')}
            </h2>
            <form
              onSubmit={handleCreateGroup}
              className="flex flex-wrap items-end gap-3"
            >
              <div className="flex-1 min-w-[200px]">
                <GlassInput
                  size="sm"
                  label={t('admin.groupName')}
                  value={groupName}
                  onChange={(e) => setGroupName(e.target.value)}
                  required
                />
              </div>
              <div className="flex-1 min-w-[220px]">
                <GlassInput
                  size="sm"
                  label={t('admin.groupDescription')}
                  value={groupDescription}
                  onChange={(e) => setGroupDescription(e.target.value)}
                />
              </div>
              <GlassButton
                type="submit"
                variant="primary"
                size="sm"
                loading={busyId === 'create-group'}
                leftIcon={<Plus size={14} />}
              >
                {t('admin.createGroup')}
              </GlassButton>
            </form>
          </AmbientGlowCard>

          {groups.length === 0 ? (
            <AmbientGlowCard glow="cyan" glowIntensity="subtle" padding="lg">
              <p className="text-center text-sm text-[var(--fmkal-text-secondary)]">
                {t('admin.noGroups')}
              </p>
            </AmbientGlowCard>
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {groups.map((group) => {
                const memberIds = new Set(group.members.map((m) => m.userId));
                const availableUsers = users.filter(
                  (u) => !memberIds.has(u.id),
                );
                return (
                  <AmbientGlowCard
                    key={group.id}
                    glow="cyan"
                    glowIntensity="subtle"
                    padding="md"
                  >
                    <div className="flex flex-col gap-3">
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <h3 className="text-base font-semibold text-[var(--fmkal-text-primary)]">
                            {group.name}
                          </h3>
                          {group.description && (
                            <p className="text-xs text-[var(--fmkal-text-secondary)]">
                              {group.description}
                            </p>
                          )}
                        </div>
                        <GlassButton
                          variant="danger"
                          size="sm"
                          loading={busyId === `del-group-${group.id}`}
                          onClick={() => handleDeleteGroup(group.id)}
                          leftIcon={<Trash2 size={13} />}
                        >
                          {t('common.revoke')}
                        </GlassButton>
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {group.members.map((member) => (
                          <span
                            key={member.userId}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)] text-[var(--fmkal-text-primary)]"
                          >
                            <span>@{member.username}</span>
                            <button
                              type="button"
                              onClick={() =>
                                handleRemoveMember(group.id, member.userId)
                              }
                              aria-label={t('admin.removeMember')}
                              className="text-[var(--fmkal-text-muted)] hover:text-[var(--fmkal-accent-danger)] cursor-pointer"
                            >
                              <UserMinus size={12} aria-hidden="true" />
                            </button>
                          </span>
                        ))}
                      </div>

                      {availableUsers.length > 0 && (
                        <div className="flex items-center gap-2 pt-2 border-t border-[var(--fmkal-surface-divider)]">
                          <select
                            value={memberPickByGroup[group.id] ?? ''}
                            onChange={(e) =>
                              setMemberPickByGroup((prev) => ({
                                ...prev,
                                [group.id]: e.target.value,
                              }))
                            }
                            className="flex-1 rounded-xl px-3 py-1.5 text-xs bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)]"
                          >
                            <option value="">{t('admin.addMember')}...</option>
                            {availableUsers.map((u) => (
                              <option key={u.id} value={u.id}>
                                {u.displayName} (@{u.username})
                              </option>
                            ))}
                          </select>
                          <GlassButton
                            variant="glass"
                            size="sm"
                            loading={busyId === `add-member-${group.id}`}
                            disabled={!memberPickByGroup[group.id]}
                            onClick={() => handleAddMember(group.id)}
                            leftIcon={<UserPlus size={13} />}
                          >
                            {t('admin.addMember')}
                          </GlassButton>
                        </div>
                      )}
                    </div>
                  </AmbientGlowCard>
                );
              })}
            </div>
          )}
        </div>
      ) : activeTab === 'storage' ? (
        /* TAB 3: STORAGE POOLS */
        <div className="flex flex-col gap-5">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {pools.map((pool) => (
              <AmbientGlowCard
                key={pool.id}
                glow={pool.mounted ? 'emerald' : 'crimson'}
                glowIntensity="subtle"
                padding="md"
              >
                <div className="flex flex-col gap-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-[var(--fmkal-text-primary)]">
                      {pool.name}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                        pool.mounted
                          ? 'bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]'
                          : 'bg-[var(--fmkal-accent-danger-soft)] text-[var(--fmkal-accent-danger)]'
                      }`}
                    >
                      {pool.mounted
                        ? t('files.poolMounted')
                        : t('files.poolUnmounted')}
                    </span>
                  </div>
                  <p className="font-mono text-xs text-[var(--fmkal-text-muted)] truncate">
                    {pool.mountPath}
                  </p>
                  <p className="text-xs text-[var(--fmkal-text-secondary)]">
                    {pool.type} · {formatBytes(pool.freeBytes)} /{' '}
                    {formatBytes(pool.totalBytes)}
                  </p>
                </div>
              </AmbientGlowCard>
            ))}
          </div>

          <AmbientGlowCard glow="amber" glowIntensity="subtle" padding="md">
            <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)] mb-4">
              {t('admin.addStoragePool')}
            </h2>
            <form
              onSubmit={handleCreatePool}
              className="grid grid-cols-1 sm:grid-cols-2 gap-3"
            >
              <GlassInput
                size="sm"
                label={t('admin.poolName')}
                value={poolName}
                onChange={(e) => setPoolName(e.target.value)}
                required
              />
              <GlassInput
                size="sm"
                label={t('admin.poolSlug')}
                value={poolSlug}
                onChange={(e) => setPoolSlug(e.target.value)}
                required
              />
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-[var(--fmkal-text-secondary)]">
                  {t('admin.poolType')}
                </label>
                <select
                  value={poolType}
                  onChange={(e) =>
                    setPoolType(e.target.value as StoragePoolType)
                  }
                  className="rounded-xl px-3 py-2 text-sm bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)]"
                >
                  {Object.values(StoragePoolType).map((st) => {
                    const labels: Record<StoragePoolType, string> = {
                      [StoragePoolType.LOCAL_FOLDER]: 'Yerel Klasör (PC)',
                      [StoragePoolType.EXTERNAL_SSD]: 'Harici SSD',
                      [StoragePoolType.MEDIA_HDD]: 'Medya HDD',
                      [StoragePoolType.BACKUP]: 'Yedekleme Diski',
                      [StoragePoolType.DEFAULT]: 'Varsayılan Depolama',
                      [StoragePoolType.DEMO_SANDBOX]: 'Demo Sandbox',
                      [StoragePoolType.REMOTE_DEVICE]: 'Uzak Cihaz (Agent)',
                    };
                    return (
                      <option key={st} value={st}>
                        {labels[st] ?? st}
                      </option>
                    );
                  })}
                </select>
              </div>
              <GlassInput
                size="sm"
                label={t('admin.mountPath')}
                placeholder={
                  poolType === StoragePoolType.LOCAL_FOLDER
                    ? '/home/mert/fmkal-cloud'
                    : '/mnt/fmkal-storage'
                }
                value={poolMountPath}
                onChange={(e) => setPoolMountPath(e.target.value)}
                required
              />
              <div className="sm:col-span-2 flex justify-end pt-1">
                <GlassButton
                  type="submit"
                  variant="primary"
                  size="sm"
                  loading={busyId === 'create-pool'}
                  leftIcon={<Plus size={14} />}
                >
                  {t('admin.addStoragePool')}
                </GlassButton>
              </div>
            </form>
          </AmbientGlowCard>
        </div>
      ) : activeTab === 'devices-v2' ? (
        /* TAB: v2 DEVICES, SHARES & SYNC GROUPS */
        <div className="flex flex-col gap-5">
          {/* All Users' v2 Storage Devices */}
          <AmbientGlowCard glow="cyan" glowIntensity="subtle" padding="md">
            <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)] mb-3 flex items-center gap-2">
              <Laptop size={15} className="text-[var(--fmkal-glow-cyan)]" aria-hidden="true" />
              <span>
                {t('admin.v2.devicesTitle')} ({v2Overview?.devices.length ?? 0})
              </span>
            </h2>
            {!v2Overview || v2Overview.devices.length === 0 ? (
              <p className="py-6 text-center text-xs text-[var(--fmkal-text-secondary)]">
                {t('admin.v2.noDevices')}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse min-w-[720px]">
                  <thead>
                    <tr className="border-b border-[var(--fmkal-surface-divider)] text-[11px] uppercase tracking-wider text-[var(--fmkal-text-muted)]">
                      <th className="py-2.5 pr-3">{t('admin.v2.owner')}</th>
                      <th className="py-2.5 px-3">{t('admin.v2.device')}</th>
                      <th className="py-2.5 px-3">{t('admin.v2.platform')}</th>
                      <th className="py-2.5 px-3">{t('admin.v2.status')}</th>
                      <th className="py-2.5 px-3">{t('admin.v2.mode')}</th>
                      <th className="py-2.5 px-3">{t('admin.v2.capacity')}</th>
                      <th className="py-2.5 px-3">{t('admin.v2.roots')}</th>
                      <th className="py-2.5 pl-3 text-right">{t('files.actionsColumn')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--fmkal-surface-divider)]">
                    {v2Overview.devices.map((dev) => {
                      const isRevoked = dev.status === DeviceStatus.REVOKED;
                      const isOnline = !isRevoked && dev.isOnline;
                      return (
                        <tr key={dev.id} className="hover:bg-[var(--fmkal-surface-pill-hover)]">
                          <td className="py-2.5 pr-3 font-medium text-[var(--fmkal-text-primary)] whitespace-nowrap">
                            @{dev.ownerUsername}
                          </td>
                          <td className="py-2.5 px-3 font-medium text-[var(--fmkal-text-primary)]">
                            {dev.name}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[var(--fmkal-text-secondary)] whitespace-nowrap">
                            {dev.os}/{dev.arch}
                            {dev.agentVersion ? ` · v${dev.agentVersion}` : ''}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium ${
                                isRevoked
                                  ? 'bg-[var(--fmkal-accent-danger-soft)] text-[var(--fmkal-accent-danger)]'
                                  : isOnline
                                    ? 'bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]'
                                    : 'bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-muted)]'
                              }`}
                            >
                              {isOnline ? (
                                <Wifi size={10} aria-hidden="true" />
                              ) : (
                                <WifiOff size={10} aria-hidden="true" />
                              )}
                              {isRevoked
                                ? t('devices.statusRevoked')
                                : isOnline
                                  ? t('devices.statusOnline')
                                  : t('devices.statusOffline')}
                            </span>
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-[var(--fmkal-text-secondary)] whitespace-nowrap">
                            {dev.storageMode}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[var(--fmkal-text-secondary)] whitespace-nowrap">
                            {formatBytes(dev.freeBytes)} / {formatBytes(dev.totalBytes)}
                          </td>
                          <td className="py-2.5 px-3 font-mono text-[var(--fmkal-text-primary)]">
                            {dev.rootsCount}
                          </td>
                          <td className="py-2.5 pl-3 text-right">
                            {!isRevoked && (
                              <GlassButton
                                variant="danger"
                                size="sm"
                                loading={busyId === `v2-device-${dev.id}`}
                                onClick={() => handleRevokeV2Device(dev.id)}
                                leftIcon={<Trash2 size={12} />}
                              >
                                {t('admin.v2.revokeDevice')}
                              </GlassButton>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </AmbientGlowCard>

          {/* All Active Device Public Shares */}
          <AmbientGlowCard glow="amber" glowIntensity="subtle" padding="md">
            <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)] mb-3 flex items-center gap-2">
              <Share2 size={15} className="text-[var(--fmkal-glow-amber)]" aria-hidden="true" />
              <span>
                {t('admin.v2.sharesTitle')} ({v2Overview?.shares.length ?? 0})
              </span>
            </h2>
            {!v2Overview || v2Overview.shares.length === 0 ? (
              <p className="py-6 text-center text-xs text-[var(--fmkal-text-secondary)]">
                {t('admin.v2.noShares')}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse min-w-[680px]">
                  <thead>
                    <tr className="border-b border-[var(--fmkal-surface-divider)] text-[11px] uppercase tracking-wider text-[var(--fmkal-text-muted)]">
                      <th className="py-2.5 pr-3">{t('admin.v2.owner')}</th>
                      <th className="py-2.5 px-3">{t('admin.v2.device')}</th>
                      <th className="py-2.5 px-3">{t('devices.browser.colName')}</th>
                      <th className="py-2.5 px-3">{t('admin.v2.downloads')}</th>
                      <th className="py-2.5 px-3">{t('admin.v2.expiresAt')}</th>
                      <th className="py-2.5 pl-3 text-right">{t('files.actionsColumn')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--fmkal-surface-divider)]">
                    {v2Overview.shares.map((share) => (
                      <tr key={share.id} className="hover:bg-[var(--fmkal-surface-pill-hover)]">
                        <td className="py-2.5 pr-3 font-medium text-[var(--fmkal-text-primary)] whitespace-nowrap">
                          @{share.ownerUsername}
                        </td>
                        <td className="py-2.5 px-3 text-[var(--fmkal-text-secondary)] whitespace-nowrap">
                          {share.deviceName}
                        </td>
                        <td className="py-2.5 px-3 font-medium text-[var(--fmkal-text-primary)] max-w-[240px] truncate">
                          <span className="inline-flex items-center gap-1.5">
                            <span className="truncate">{share.fileName}</span>
                            {share.hasPassword && (
                              <Lock
                                size={11}
                                className="text-[var(--fmkal-accent-warning)] shrink-0"
                                aria-hidden="true"
                              />
                            )}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[var(--fmkal-text-secondary)] whitespace-nowrap">
                          {share.downloadCount}
                          {share.maxDownloads !== null ? ` / ${share.maxDownloads}` : ''}
                        </td>
                        <td className="py-2.5 px-3 text-[var(--fmkal-text-secondary)] whitespace-nowrap">
                          {share.expiresAt ? formatDateTime(share.expiresAt) : t('sharing.noExpiry')}
                        </td>
                        <td className="py-2.5 pl-3 text-right">
                          <GlassButton
                            variant="danger"
                            size="sm"
                            loading={busyId === `v2-share-${share.id}`}
                            onClick={() => handleDeleteV2Share(share.id)}
                            leftIcon={<Trash2 size={12} />}
                          >
                            {t('admin.v2.revokeShare')}
                          </GlassButton>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </AmbientGlowCard>

          {/* All Sync Groups */}
          <AmbientGlowCard glow="purple" glowIntensity="subtle" padding="md">
            <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)] mb-3 flex items-center gap-2">
              <Layers size={15} className="text-[var(--fmkal-glow-purple)]" aria-hidden="true" />
              <span>
                {t('admin.v2.syncGroupsTitle')} ({v2Overview?.syncGroups.length ?? 0})
              </span>
            </h2>
            {!v2Overview || v2Overview.syncGroups.length === 0 ? (
              <p className="py-6 text-center text-xs text-[var(--fmkal-text-secondary)]">
                {t('admin.v2.noSyncGroups')}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse min-w-[600px]">
                  <thead>
                    <tr className="border-b border-[var(--fmkal-surface-divider)] text-[11px] uppercase tracking-wider text-[var(--fmkal-text-muted)]">
                      <th className="py-2.5 pr-3">{t('admin.v2.owner')}</th>
                      <th className="py-2.5 px-3">{t('admin.groupName')}</th>
                      <th className="py-2.5 px-3">{t('admin.v2.conflictPolicy')}</th>
                      <th className="py-2.5 px-3">{t('admin.v2.members')}</th>
                      <th className="py-2.5 pl-3 text-right">{t('admin.v2.lastSynced')}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--fmkal-surface-divider)]">
                    {v2Overview.syncGroups.map((sg) => (
                      <tr key={sg.id} className="hover:bg-[var(--fmkal-surface-pill-hover)]">
                        <td className="py-2.5 pr-3 font-medium text-[var(--fmkal-text-primary)] whitespace-nowrap">
                          @{sg.ownerUsername}
                        </td>
                        <td className="py-2.5 px-3 font-medium text-[var(--fmkal-text-primary)]">
                          {sg.name}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[11px] text-[var(--fmkal-text-secondary)]">
                          {sg.conflictPolicy}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[var(--fmkal-text-primary)]">
                          {sg.membersCount}
                        </td>
                        <td className="py-2.5 pl-3 text-right text-[var(--fmkal-text-secondary)] whitespace-nowrap">
                          {formatDateTime(sg.lastSyncedAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </AmbientGlowCard>
        </div>
      ) : activeTab === 'audit' ? (
        /* TAB 4: SECURITY & AUDIT */
        <div className="flex flex-col gap-5">
          {/* Active Sessions */}
          <AmbientGlowCard glow="cyan" glowIntensity="subtle" padding="md">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)] flex items-center gap-2">
                <Monitor size={15} aria-hidden="true" />
                <span>
                  {t('admin.activeSessions')} ({sessions.length})
                </span>
              </h2>
              {isSuperAdmin && (
                <GlassButton
                  size="sm"
                  variant="danger"
                  loading={busyId === 'revoke-all-others'}
                  leftIcon={<LogOut size={13} />}
                  onClick={() => void handleRevokeAllOtherSessions()}
                >
                  {t('admin.support.revokeAllOthers')}
                </GlassButton>
              )}
            </div>
            <ul className="divide-y divide-[var(--fmkal-surface-divider)] text-xs">
              {sessions.map((sess) => (
                <li
                  key={sess.id}
                  className="py-2.5 flex flex-wrap items-center justify-between gap-2"
                >
                  <div>
                    <span className="font-medium text-[var(--fmkal-text-primary)]">
                      @{sess.username}
                    </span>{' '}
                    · {sess.deviceName} ·{' '}
                    <span className="font-mono text-[var(--fmkal-text-muted)]">
                      {sess.ipAddress}
                    </span>
                  </div>
                  <GlassButton
                    variant="danger"
                    size="sm"
                    loading={busyId === `sess-${sess.id}`}
                    onClick={() => handleRevokeSession(sess.id)}
                  >
                    {t('common.revoke')}
                  </GlassButton>
                </li>
              ))}
            </ul>
          </AmbientGlowCard>

          {/* Active Public Links */}
          <AmbientGlowCard glow="amber" glowIntensity="subtle" padding="md">
            <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)] mb-3 flex items-center gap-2">
              <Link2 size={15} aria-hidden="true" />
              <span>
                {t('admin.activePublicLinks')} ({publicLinks.length})
              </span>
            </h2>
            <ul className="divide-y divide-[var(--fmkal-surface-divider)] text-xs">
              {publicLinks.map((link) => (
                <li
                  key={link.id}
                  className="py-2.5 flex flex-wrap items-center justify-between gap-2"
                >
                  <div>
                    <span className="font-medium text-[var(--fmkal-text-primary)]">
                      {link.resourceName}
                    </span>{' '}
                    · {formatDateTime(link.createdAt)}
                  </div>
                  <GlassButton
                    variant="danger"
                    size="sm"
                    loading={busyId === `link-${link.id}`}
                    onClick={() => handleRevokePublicLink(link.id)}
                  >
                    {t('common.revoke')}
                  </GlassButton>
                </li>
              ))}
            </ul>
          </AmbientGlowCard>

          {/* Audit Logs */}
          {(() => {
            const q = auditSearch.trim().toLowerCase();
            const filteredLogs = q
              ? auditLogs.filter(
                  (log) =>
                    log.action.toLowerCase().includes(q) ||
                    (log.actorUsername ?? 'system').toLowerCase().includes(q) ||
                    (log.ipAddress ?? '').toLowerCase().includes(q),
                )
              : auditLogs;
            return (
              <AmbientGlowCard glow="purple" glowIntensity="subtle" padding="md">
                <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
                  <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)] flex items-center gap-2">
                    <Activity size={15} aria-hidden="true" />
                    <span>
                      {t('admin.auditLogs')} ({filteredLogs.length})
                    </span>
                  </h2>
                  <div className="flex flex-wrap items-center gap-2">
                    <GlassInput
                      size="sm"
                      placeholder={t('admin.auditSearchPlaceholder')}
                      value={auditSearch}
                      onChange={(e) => setAuditSearch(e.target.value)}
                      leftIcon={<Search size={13} />}
                    />
                    <GlassButton
                      size="sm"
                      variant="glass"
                      leftIcon={<Download size={13} />}
                      onClick={() => handleExportAuditCsv(filteredLogs)}
                    >
                      CSV
                    </GlassButton>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs border-collapse">
                    <tbody className="divide-y divide-[var(--fmkal-surface-divider)]">
                      {filteredLogs.map((log) => (
                        <tr key={log.id}>
                          <td className="py-2.5 pr-3 font-medium text-[var(--fmkal-text-primary)]">
                            {log.actorUsername ? `@${log.actorUsername}` : 'system'}
                          </td>
                          <td className="py-2.5 pr-3">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono px-2 py-0.5 rounded bg-[var(--fmkal-surface-input)]">
                                {log.action}
                              </span>
                              {log.approvedByMasterPin && (
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]">
                                  <ShieldCheck size={11} aria-hidden="true" />
                                  {t('admin.masterPinApproved')}
                                </span>
                              )}
                            </div>
                          </td>
                          <td className="py-2.5 pr-3 font-mono text-[var(--fmkal-text-muted)]">
                            {log.ipAddress ?? '—'}
                          </td>
                          <td className="py-2.5 text-right text-[var(--fmkal-text-secondary)] whitespace-nowrap">
                            {formatDateTime(log.createdAt)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </AmbientGlowCard>
            );
          })()}
        </div>
      ) : activeTab === 'demo' ? (
        /* TAB 5: DEMO SANDBOX */
        <AmbientGlowCard glow="teal" glowIntensity="subtle" padding="md">
          <div className="flex flex-col gap-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-[var(--fmkal-text-primary)]">
                  {t('admin.demoTitle')}
                </h2>
                <p className="mt-1 text-xs text-[var(--fmkal-text-secondary)]">
                  {t('admin.demoSubtitle')}
                </p>
              </div>
              <span
                className={`px-3 py-1 rounded-full text-xs font-medium ${
                  demoStatus?.enabled
                    ? 'bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]'
                    : 'bg-[var(--fmkal-accent-warning-soft)] text-[var(--fmkal-accent-warning)]'
                }`}
              >
                {demoStatus?.enabled
                  ? t('admin.demoEnabled')
                  : t('admin.demoNotProvisioned')}
              </span>
            </div>

            {demoStatus?.enabled && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                <div className="rounded-xl p-3 bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)]">
                  <p className="text-[var(--fmkal-text-muted)]">
                    {t('admin.username')}
                  </p>
                  <p className="mt-1 font-semibold text-[var(--fmkal-text-primary)]">
                    @{demoStatus.username ?? 'demo'}
                  </p>
                </div>
                <div className="rounded-xl p-3 bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)]">
                  <p className="text-[var(--fmkal-text-muted)]">
                    {t('status.storageUsed')}
                  </p>
                  <p className="mt-1 font-semibold text-[var(--fmkal-text-primary)]">
                    {formatBytes(demoStatus.usedBytes)} /{' '}
                    {formatBytes(demoStatus.quotaBytes)}
                  </p>
                </div>
                <div className="rounded-xl p-3 bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)]">
                  <p className="text-[var(--fmkal-text-muted)]">
                    {t('admin.nextReset')}
                  </p>
                  <p className="mt-1 font-semibold text-[var(--fmkal-text-primary)]">
                    {formatDateTime(demoStatus.nextResetAt)}
                  </p>
                </div>
              </div>
            )}

            <form
              onSubmit={handleProvisionDemo}
              className="flex flex-wrap items-end gap-3 pt-2 border-t border-[var(--fmkal-surface-divider)]"
            >
              <div className="flex-1 min-w-[220px]">
                <GlassInput
                  size="sm"
                  type="password"
                  label={t('admin.demoPasswordLabel')}
                  placeholder="En az 8 karakter"
                  minLength={8}
                  value={demoPassword}
                  onChange={(e) => setDemoPassword(e.target.value)}
                  required
                />
              </div>
              <GlassButton
                type="submit"
                variant="primary"
                size="sm"
                loading={busyId === 'provision-demo'}
                leftIcon={<FlaskConical size={14} />}
              >
                {t('admin.provisionDemo')}
              </GlassButton>
              {demoStatus?.enabled && (
                <GlassButton
                  variant="danger"
                  size="sm"
                  loading={demoResetting}
                  onClick={handleResetDemoNow}
                  leftIcon={<RefreshCw size={14} />}
                >
                  {demoResetting
                    ? t('admin.demoResetting')
                    : t('admin.resetDemoNow')}
                </GlassButton>
              )}
            </form>
          </div>
        </AmbientGlowCard>
      ) : (
        /* TAB 6: SYSTEM & SMTP */
        <div className="flex flex-col gap-5">
          {/* General System Settings */}
          <AmbientGlowCard glow="cyan" glowIntensity="subtle" padding="md">
            <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)] mb-4">
              {t('admin.systemSettings')}
            </h2>
            <form
              onSubmit={handleSaveSystemSettings}
              className="grid grid-cols-1 sm:grid-cols-2 gap-4"
            >
              <GlassInput
                size="sm"
                label={t('admin.siteName')}
                value={siteName}
                onChange={(e) => setSiteName(e.target.value)}
              />
              <GlassInput
                size="sm"
                type="number"
                min={5}
                label={t('admin.demoIntervalMin')}
                value={demoIntervalMin}
                onChange={(e) => setDemoIntervalMin(e.target.value)}
              />
              <label className="sm:col-span-2 inline-flex items-center gap-2.5 text-xs font-medium text-[var(--fmkal-text-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={maintenanceMode}
                  onChange={(e) => setMaintenanceMode(e.target.checked)}
                  className="h-4 w-4 rounded accent-[var(--fmkal-accent-warning)]"
                />
                <span>{t('admin.maintenanceMode')}</span>
              </label>
              <label className="sm:col-span-2 inline-flex items-center gap-2.5 text-xs font-medium text-[var(--fmkal-text-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={centralStorageEnabledForUsers}
                  onChange={(e) =>
                    setCentralStorageEnabledForUsers(e.target.checked)
                  }
                  className="h-4 w-4 rounded accent-[var(--fmkal-accent-electric)]"
                />
                <span>{t('admin.centralStorageEnabledForUsers')}</span>
              </label>
              <label className="sm:col-span-2 inline-flex items-center gap-2.5 text-xs font-medium text-[var(--fmkal-text-primary)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={agentPairingEnabled}
                  onChange={(e) => setAgentPairingEnabled(e.target.checked)}
                  className="h-4 w-4 rounded accent-[var(--fmkal-accent-emerald)]"
                />
                <span>{t('admin.agentPairingEnabled')}</span>
              </label>

              {/* Global Announcement Banner Settings */}
              <div className="sm:col-span-2 pt-3 mt-1 border-t border-[var(--fmkal-surface-divider)] flex flex-col gap-3">
                <div className="flex items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-2.5 text-xs font-semibold text-[var(--fmkal-text-primary)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={announcementActive}
                      onChange={(e) => setAnnouncementActive(e.target.checked)}
                      className="h-4 w-4 rounded accent-[var(--fmkal-cyber-electric)]"
                    />
                    <Megaphone size={14} className="text-[var(--fmkal-cyber-electric)]" />
                    <span>{t('admin.announcement.enableLabel')}</span>
                  </label>
                  <select
                    value={announcementLevel}
                    onChange={(e) =>
                      setAnnouncementLevel(
                        e.target.value as SystemAnnouncementLevel,
                      )
                    }
                    className="rounded-lg px-2.5 py-1 text-xs bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)]"
                  >
                    <option value="info">{t('admin.announcement.levelInfo')}</option>
                    <option value="warning">
                      {t('admin.announcement.levelWarning')}
                    </option>
                    <option value="danger">
                      {t('admin.announcement.levelDanger')}
                    </option>
                  </select>
                </div>
                <GlassInput
                  size="sm"
                  label={t('admin.announcement.textLabel')}
                  placeholder={t('admin.announcement.textPlaceholder')}
                  value={announcementText}
                  onChange={(e) => setAnnouncementText(e.target.value)}
                  maxLength={300}
                />
              </div>

              <div className="sm:col-span-2 flex justify-end">
                <GlassButton
                  type="submit"
                  variant="primary"
                  size="sm"
                  loading={busyId === 'save-settings'}
                  leftIcon={<Save size={14} />}
                >
                  {t('common.save')}
                </GlassButton>
              </div>
            </form>
            {settings && (
              <p className="mt-2 text-[11px] text-[var(--fmkal-text-muted)]">
                {t('admin.siteName')}: {settings.siteName}
              </p>
            )}
          </AmbientGlowCard>

          {/* Database Backup Center */}
          <AmbientGlowCard glow="emerald" glowIntensity="subtle" padding="md">
            <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
              <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)] flex items-center gap-2">
                <Database size={15} className="text-[var(--fmkal-accent-emerald)]" />
                <span>
                  {t('admin.support.backupCenterTitle')} ({backups.length})
                </span>
              </h2>
              <GlassButton
                size="sm"
                variant="emerald"
                loading={busyId === 'run-backup'}
                leftIcon={<Database size={13} />}
                onClick={handleRunBackupNow}
              >
                {t('admin.support.runBackupNow')}
              </GlassButton>
            </div>
            {backups.length === 0 ? (
              <p className="py-3 text-xs text-[var(--fmkal-text-secondary)]">
                {t('admin.support.noBackupsYet')}
              </p>
            ) : (
              <ul className="divide-y divide-[var(--fmkal-surface-divider)] text-xs">
                {backups.slice(0, 6).map((b) => (
                  <li
                    key={b.id}
                    className="py-2 flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[var(--fmkal-text-primary)]">
                        {b.targetPath || b.id.slice(0, 8)}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                          b.status === 'SUCCESS'
                            ? 'bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]'
                            : 'bg-[var(--fmkal-accent-warning-soft)] text-[var(--fmkal-accent-warning)]'
                        }`}
                      >
                        {b.status}
                      </span>
                    </div>
                    <span className="text-[var(--fmkal-text-muted)]">
                      {formatBytes(b.dbDumpSizeBytes ?? '0')} •{' '}
                      {formatDateTime(b.startedAt)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </AmbientGlowCard>

          {/* SUPER_ADMIN ONLY: Master Approval PIN & SMTP */}
          {isSuperAdmin ? (
            <>
              <AmbientGlowCard glow="amber" glowIntensity="subtle" padding="md">
                <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)] mb-4 flex items-center gap-2">
                  <KeyRound size={15} aria-hidden="true" />
                  <span>{t('admin.masterPinSection')}</span>
                </h2>
                {pinUpdatedMsg && (
                  <div className="mb-3 flex items-center gap-2 px-3 py-2 rounded-xl text-xs bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]">
                    <CheckCircle2 size={14} aria-hidden="true" />
                    <span>{pinUpdatedMsg}</span>
                  </div>
                )}
                <form
                  onSubmit={(e) => void handleUpdateMasterPin(e)}
                  className="grid grid-cols-1 sm:grid-cols-2 gap-3"
                >
                  <GlassInput
                    size="sm"
                    type="password"
                    label={t('admin.currentPassword')}
                    value={pinCurrentPassword}
                    onChange={(e) => setPinCurrentPassword(e.target.value)}
                    required
                  />
                  <GlassInput
                    size="sm"
                    type="password"
                    label={t('admin.newMasterPin')}
                    value={pinNewMaster}
                    onChange={(e) => setPinNewMaster(e.target.value)}
                    required
                  />
                  <div className="sm:col-span-2 flex justify-end">
                    <GlassButton
                      type="submit"
                      variant="emerald"
                      size="sm"
                      loading={pinUpdating}
                      leftIcon={<KeyRound size={14} />}
                    >
                      {t('admin.updateMasterPin')}
                    </GlassButton>
                  </div>
                </form>
              </AmbientGlowCard>

              <AmbientGlowCard
                glow="purple"
                glowIntensity="subtle"
                padding="md"
              >
                <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)] mb-4 flex items-center gap-2">
                  <Mail size={15} aria-hidden="true" />
                  <span>{t('admin.smtpSection')}</span>
                </h2>
                {smtpSavedMsg && (
                  <div className="mb-3 flex items-center gap-2 px-3 py-2 rounded-xl text-xs bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]">
                    <CheckCircle2 size={14} aria-hidden="true" />
                    <span>{smtpSavedMsg}</span>
                  </div>
                )}
                <form
                  onSubmit={(e) => void handleSaveSmtp(e)}
                  className="grid grid-cols-1 sm:grid-cols-2 gap-3"
                >
                  <GlassInput
                    size="sm"
                    label={t('admin.smtpHost')}
                    value={smtpHost}
                    onChange={(e) => setSmtpHost(e.target.value)}
                    required
                  />
                  <GlassInput
                    size="sm"
                    type="number"
                    label={t('admin.smtpPort')}
                    value={smtpPort}
                    onChange={(e) => setSmtpPort(e.target.value)}
                    required
                  />
                  <GlassInput
                    size="sm"
                    label={t('admin.smtpUsername')}
                    value={smtpUsername}
                    onChange={(e) => setSmtpUsername(e.target.value)}
                  />
                  <GlassInput
                    size="sm"
                    type="password"
                    label={t('admin.smtpPassword')}
                    placeholder={smtpConfig?.hasPassword ? '••••••••' : ''}
                    value={smtpPassword}
                    onChange={(e) => setSmtpPassword(e.target.value)}
                  />
                  <GlassInput
                    size="sm"
                    type="email"
                    label={t('admin.smtpFromEmail')}
                    value={smtpFromEmail}
                    onChange={(e) => setSmtpFromEmail(e.target.value)}
                    required
                  />
                  <GlassInput
                    size="sm"
                    label={t('admin.smtpFromName')}
                    value={smtpFromName}
                    onChange={(e) => setSmtpFromName(e.target.value)}
                  />
                  <label className="inline-flex items-center gap-2 text-xs text-[var(--fmkal-text-primary)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={smtpSecure}
                      onChange={(e) => setSmtpSecure(e.target.checked)}
                      className="rounded accent-[var(--fmkal-accent-electric)]"
                    />
                    <span>{t('admin.smtpSecure')}</span>
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs text-[var(--fmkal-text-primary)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={smtpEnabled}
                      onChange={(e) => setSmtpEnabled(e.target.checked)}
                      className="rounded accent-[var(--fmkal-accent-emerald)]"
                    />
                    <span>{t('admin.smtpEnabled')}</span>
                  </label>
                  <div className="sm:col-span-2 flex justify-end pt-1">
                    <GlassButton
                      type="submit"
                      variant="primary"
                      size="sm"
                      loading={smtpSaving}
                      leftIcon={<Save size={14} />}
                    >
                      {t('common.save')}
                    </GlassButton>
                  </div>
                </form>
              </AmbientGlowCard>

              {/* SUPER_ADMIN ONLY: Customizable SMTP HTML Email Templates */}
              <AmbientGlowCard
                glow="emerald"
                glowIntensity="subtle"
                padding="md"
              >
                <div className="flex flex-wrap items-start justify-between gap-3 mb-4">
                  <div>
                    <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)] flex items-center gap-2">
                      <Code2 size={15} aria-hidden="true" />
                      <span>E-posta HTML Şablonları (SMTP)</span>
                    </h2>
                    <p className="mt-1 text-xs text-[var(--fmkal-text-secondary)]">
                      Şifremi unuttum, giriş bildirimi, 2FA ve hatırlatma
                      e-postalarının HTML tasarımını doğrudan buradan
                      düzenleyebilirsiniz.
                    </p>
                  </div>

                  <GlassButton
                    type="button"
                    variant="glass"
                    size="sm"
                    onClick={() => setShowTemplatePreview((prev) => !prev)}
                    leftIcon={<Eye size={14} />}
                  >
                    {showTemplatePreview ? 'Önizlemeyi Gizle' : 'Canlı Önizleme'}
                  </GlassButton>
                </div>

                {/* Template Selector */}
                <div className="flex flex-wrap gap-2 mb-4">
                  {EMAIL_TEMPLATE_META.map((meta) => {
                    const active = selectedTemplateKey === meta.key;
                    const tplInfo = emailTemplates.find(
                      (item) => item.key === meta.key,
                    );
                    return (
                      <button
                        key={meta.key}
                        type="button"
                        onClick={() => handleSelectEmailTemplate(meta.key)}
                        className={`px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                          active
                            ? 'bg-[var(--fmkal-accent-emerald-soft)] border-[var(--fmkal-accent-emerald)] text-[var(--fmkal-text-primary)]'
                            : 'bg-[var(--fmkal-surface-input)] border-[var(--fmkal-border-subtle)] text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
                        }`}
                      >
                        {meta.label}
                        {tplInfo?.isCustomized ? ' •' : ''}
                      </button>
                    );
                  })}
                </div>

                <p className="mb-3 text-[11px] text-[var(--fmkal-text-muted)]">
                  {
                    EMAIL_TEMPLATE_META.find(
                      (m) => m.key === selectedTemplateKey,
                    )?.description
                  }
                </p>

                {templateStatusMsg && (
                  <div className="mb-3 flex items-center gap-2 px-3 py-2 rounded-xl text-xs bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]">
                    <CheckCircle2 size={14} aria-hidden="true" />
                    <span>{templateStatusMsg}</span>
                  </div>
                )}

                <form
                  onSubmit={(e) => void handleSaveEmailTemplate(e)}
                  className="flex flex-col gap-3"
                >
                  <GlassInput
                    size="sm"
                    label="E-posta Konusu (Subject)"
                    value={templateSubject}
                    onChange={(e) => setTemplateSubject(e.target.value)}
                    required
                  />

                  {/* Clickable Placeholders */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] text-[var(--fmkal-text-muted)] mr-1">
                      Değişkenler:
                    </span>
                    {EMAIL_TEMPLATE_PLACEHOLDERS.map((token) => (
                      <button
                        key={token}
                        type="button"
                        onClick={() =>
                          setTemplateHtml((prev) => `${prev}${token}`)
                        }
                        className="px-2 py-0.5 rounded-lg text-[11px] font-mono bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)] text-[var(--fmkal-accent-electric)] hover:border-[var(--fmkal-accent-electric)] cursor-pointer"
                        title="HTML içine ekle"
                      >
                        {token}
                      </button>
                    ))}
                  </div>

                  <div
                    className={`grid gap-3 ${showTemplatePreview ? 'grid-cols-1 lg:grid-cols-2' : 'grid-cols-1'}`}
                  >
                    <div className="flex flex-col gap-1.5">
                      <label className="text-xs font-medium text-[var(--fmkal-text-secondary)]">
                        HTML İçeriği
                      </label>
                      <textarea
                        value={templateHtml}
                        onChange={(e) => setTemplateHtml(e.target.value)}
                        rows={14}
                        required
                        spellCheck={false}
                        className="w-full rounded-xl p-3 text-xs font-mono bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)] text-[var(--fmkal-text-primary)] focus:outline-none focus:border-[var(--fmkal-accent-emerald)] resize-y"
                      />
                    </div>

                    {showTemplatePreview && (
                      <div className="flex flex-col gap-1.5">
                        <span className="text-xs font-medium text-[var(--fmkal-text-secondary)]">
                          Canlı Önizleme (Güvenli Sandbox)
                        </span>
                        <iframe
                          sandbox=""
                          title="Email HTML Preview"
                          srcDoc={buildEmailPreviewHtml(
                            templateHtml,
                            siteName || settings?.siteName || 'FMKAL Cloud',
                          )}
                          className="w-full h-[310px] rounded-xl border border-[var(--fmkal-border-subtle)] bg-[#0b1220]"
                        />
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--fmkal-surface-divider)]">
                    <div className="flex flex-wrap items-center gap-2">
                      <GlassInput
                        size="sm"
                        type="email"
                        placeholder="test@ornek.com"
                        value={templateTestEmail}
                        onChange={(e) => setTemplateTestEmail(e.target.value)}
                      />
                      <GlassButton
                        type="button"
                        variant="glass"
                        size="sm"
                        loading={templateTesting}
                        disabled={!templateTestEmail.trim()}
                        onClick={() => void handleSendTestEmail()}
                        leftIcon={<Send size={14} />}
                      >
                        Test Gönder
                      </GlassButton>
                    </div>

                    <div className="flex items-center gap-2">
                      <GlassButton
                        type="button"
                        variant="ghost"
                        size="sm"
                        loading={templateResetting}
                        onClick={() => void handleResetEmailTemplate()}
                        leftIcon={<RotateCcw size={14} />}
                      >
                        Varsayılana Sıfırla
                      </GlassButton>

                      <GlassButton
                        type="submit"
                        variant="emerald"
                        size="sm"
                        loading={templateSaving}
                        leftIcon={<Save size={14} />}
                      >
                        Şablonu Kaydet
                      </GlassButton>
                    </div>
                  </div>
                </form>
              </AmbientGlowCard>
            </>
          ) : (
            <div className="flex items-center gap-3 px-4 py-3 rounded-2xl border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-glass)] text-xs text-[var(--fmkal-text-secondary)]">
              <Lock size={15} aria-hidden="true" />
              <span>{t('admin.smtpSuperAdminOnly')}</span>
            </div>
          )}
        </div>
      )}

      {/* Cyber-Glass Super Admin Approval PIN Modal (for regular ADMINs) */}
      <CyberGlassModal
        open={approvalOpen}
        onClose={closeApprovalModal}
        closeAriaLabel={t('common.close')}
        state={approvalState}
        maxWidth="sm"
        headerIcon={<ShieldCheck size={20} />}
        title={t('admin.approvalModalTitle')}
        subtitle={t('admin.approvalModalSubtitle')}
      >
        <form
          onSubmit={(event) => void handleSubmitApprovalPin(event)}
          className="flex flex-col gap-4"
        >
          <GlassInput
            type="password"
            placeholder={t('admin.approvalPinPlaceholder')}
            value={approvalPin}
            onChange={(event) => setApprovalPin(event.target.value)}
            errorText={approvalError ?? undefined}
            required
            autoFocus
          />
          <div className="flex items-center justify-end gap-2">
            <GlassButton
              variant="ghost"
              size="sm"
              disabled={approvalState === 'verifying'}
              onClick={closeApprovalModal}
            >
              {t('common.cancel')}
            </GlassButton>
            <GlassButton
              type="submit"
              variant="emerald"
              size="sm"
              loading={approvalState === 'verifying'}
              leftIcon={<ShieldCheck size={14} />}
            >
              {t('admin.approvalConfirm')}
            </GlassButton>
          </div>
        </form>
      </CyberGlassModal>

      {/* Temporary Password One-Time Display Modal */}
      <CyberGlassModal
        open={tempPasswordModal !== null}
        onClose={() => setTempPasswordModal(null)}
        title={t('admin.support.tempPwModalTitle')}
        subtitle={
          tempPasswordModal ? `@${tempPasswordModal.username}` : undefined
        }
        headerIcon={<KeyRound size={18} />}
      >
        {tempPasswordModal && (
          <div className="flex flex-col gap-4">
            <p className="text-xs text-[var(--fmkal-text-secondary)]">
              {t('admin.support.tempPwModalDesc')}
            </p>
            <div className="flex items-center justify-between gap-2 rounded-xl px-4 py-3 border border-[var(--fmkal-cyber-electric)]/50 bg-[var(--fmkal-surface-input)]">
              <code className="text-base font-mono font-bold text-[var(--fmkal-cyber-electric)] select-all">
                {tempPasswordModal.temporaryPassword}
              </code>
              <GlassButton
                size="sm"
                variant={tempPasswordCopied ? 'emerald' : 'primary'}
                leftIcon={
                  tempPasswordCopied ? (
                    <CheckCircle2 size={14} />
                  ) : (
                    <Copy size={14} />
                  )
                }
                onClick={() => {
                  void navigator.clipboard.writeText(
                    tempPasswordModal.temporaryPassword,
                  );
                  setTempPasswordCopied(true);
                }}
              >
                {tempPasswordCopied ? t('common.copied') : t('common.copy')}
              </GlassButton>
            </div>
            <div className="flex justify-end">
              <GlassButton
                size="sm"
                variant="glass"
                onClick={() => setTempPasswordModal(null)}
              >
                {t('common.close')}
              </GlassButton>
            </div>
          </div>
        )}
      </CyberGlassModal>
    </div>
  );
}
