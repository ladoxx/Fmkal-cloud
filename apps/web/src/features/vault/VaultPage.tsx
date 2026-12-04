import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileLock2,
  KeyRound,
  Lock,
  Pencil,
  Plus,
  Search,
  Shield,
  ShieldCheck,
  Sparkles,
  Trash2,
  Unlock,
  Upload,
} from 'lucide-react';
import { UserRole } from '@fmkal/shared';
import type { PasswordEntryDto, VaultFileItemDto } from '@fmkal/shared';
import {
  AmbientGlowCard,
  CyberGlassModal,
  GlassButton,
  GlassCardSkeletonGrid,
  GlassInput,
} from '../../design-system';
import type { CyberGlassModalState } from '../../design-system';
import { isApiError } from '../../lib/apiClient';
import { useAuth } from '../../stores/authStore';
import {
  createPasswordEntry,
  deletePasswordEntry,
  deleteVaultFile,
  downloadVaultFile,
  getVaultStatus,
  listPasswordEntries,
  listVaultFiles,
  lockVault,
  setupVault,
  unlockVault,
  updatePasswordEntry,
  uploadVaultFile,
} from './vaultApi';

type VaultTab = 'files' | 'passwords';

const UPPER_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER_CHARS = 'abcdefghijkmnopqrstuvwxyz';
const DIGIT_CHARS = '23456789';
const SYMBOL_CHARS = '!@#$%^&*-_=+';
const PASSWORD_CHARSET = UPPER_CHARS + LOWER_CHARS + DIGIT_CHARS + SYMBOL_CHARS;
const IDLE_LOCK_MS = 3 * 60 * 1000; // 3 minutes auto-lock
const CLIPBOARD_CLEAR_MS = 30 * 1000; // 30 seconds clipboard clear

function randomUnbiasedIndex(maxExclusive: number): number {
  const limit = Math.floor(0x100000000 / maxExclusive) * maxExclusive;
  const buf = new Uint32Array(1);
  let val = 0;
  do {
    window.crypto.getRandomValues(buf);
    val = buf[0];
  } while (val >= limit);
  return val % maxExclusive;
}

function generateCryptographicPassword(length = 20): string {
  const chars: string[] = [
    UPPER_CHARS[randomUnbiasedIndex(UPPER_CHARS.length)],
    LOWER_CHARS[randomUnbiasedIndex(LOWER_CHARS.length)],
    DIGIT_CHARS[randomUnbiasedIndex(DIGIT_CHARS.length)],
    SYMBOL_CHARS[randomUnbiasedIndex(SYMBOL_CHARS.length)],
  ];
  while (chars.length < length) {
    chars.push(PASSWORD_CHARSET[randomUnbiasedIndex(PASSWORD_CHARSET.length)]);
  }
  // CSPRNG Fisher-Yates shuffle
  for (let i = chars.length - 1; i > 0; i -= 1) {
    const j = randomUnbiasedIndex(i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  return chars.join('');
}

function computePasswordStrength(value: string): 'weak' | 'medium' | 'strong' {
  if (!value || value.length < 8) {
    return 'weak';
  }
  let score = 0;
  if (value.length >= 12) score += 2;
  else if (value.length >= 8) score += 1;
  if (/[A-Z]/.test(value)) score += 1;
  if (/[a-z]/.test(value)) score += 1;
  if (/[0-9]/.test(value)) score += 1;
  if (/[^A-Za-z0-9]/.test(value)) score += 1;
  if (score >= 5) return 'strong';
  if (score >= 3) return 'medium';
  return 'weak';
}

function isSafeHttpUrl(raw: string | null | undefined): raw is string {
  if (!raw) {
    return false;
  }
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function formatBytes(sizeBytes: string): string {
  const value = Number(sizeBytes);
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

export function VaultPage() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const isDemo = user?.role === UserRole.DEMO;

  // Vault auth state (strictly in-memory token, never in localStorage)
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [vaultToken, setVaultToken] = useState<string | null>(null);
  const [pinInput, setPinInput] = useState<string>('');
  const [confirmPinInput, setConfirmPinInput] = useState<string>('');
  const [unlockModalOpen, setUnlockModalOpen] = useState<boolean>(true);
  const [modalState, setModalState] =
    useState<CyberGlassModalState>('default');
  const [modalError, setModalError] = useState<string | null>(null);

  // Active vault content
  const [activeTab, setActiveTab] = useState<VaultTab>('files');
  const [files, setFiles] = useState<readonly VaultFileItemDto[]>([]);
  const [passwords, setPasswords] = useState<readonly PasswordEntryDto[]>([]);
  const [loadingContent, setLoadingContent] = useState<boolean>(false);
  const [uploading, setUploading] = useState<boolean>(false);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Password form, search, edit & delete-confirm state
  const [editingEntryId, setEditingEntryId] = useState<string | null>(null);
  const [entryTitle, setEntryTitle] = useState<string>('');
  const [entryUrl, setEntryUrl] = useState<string>('');
  const [entryUsername, setEntryUsername] = useState<string>('');
  const [entryPassword, setEntryPassword] = useState<string>('');
  const [showFormPassword, setShowFormPassword] = useState<boolean>(false);
  const [entryCategory, setEntryCategory] = useState<string>('general');
  const [entryNotes, setEntryNotes] = useState<string>('');
  const [passwordSearch, setPasswordSearch] = useState<string>('');
  const [revealedIds, setRevealedIds] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<
    | { readonly kind: 'file'; readonly id: string; readonly name: string }
    | { readonly kind: 'password'; readonly id: string; readonly name: string }
    | null
  >(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const vaultTokenRef = useRef<string | null>(null);
  const clipboardTimerRef = useRef<number | null>(null);
  const idleTimerRef = useRef<number | null>(null);
  const hiddenTimerRef = useRef<number | null>(null);

  useEffect(() => {
    vaultTokenRef.current = vaultToken;
  }, [vaultToken]);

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

  // Check if user's vault is already configured
  useEffect(() => {
    if (isDemo) {
      return;
    }
    let cancelled = false;
    void getVaultStatus()
      .then((res) => {
        if (!cancelled) {
          setConfigured(res.configured);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setBannerError(resolveError(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isDemo, resolveError]);

  const loadVaultContent = useCallback(
    async (token: string): Promise<void> => {
      setLoadingContent(true);
      setBannerError(null);
      try {
        const [vaultFiles, vaultPasswords] = await Promise.all([
          listVaultFiles(token),
          listPasswordEntries(token),
        ]);
        setFiles(vaultFiles);
        setPasswords(vaultPasswords);
      } catch (error: unknown) {
        if (isApiError(error) && (error.status === 401 || error.status === 403)) {
          setVaultToken(null);
          setUnlockModalOpen(true);
        }
        setBannerError(resolveError(error));
      } finally {
        setLoadingContent(false);
      }
    },
    [resolveError],
  );

  useEffect(() => {
    if (vaultToken) {
      void loadVaultContent(vaultToken);
    }
  }, [loadVaultContent, vaultToken]);

  const clearClipboardNow = useCallback((): void => {
    if (clipboardTimerRef.current !== null) {
      window.clearTimeout(clipboardTimerRef.current);
      clipboardTimerRef.current = null;
    }
    if (navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText('').catch(() => undefined);
    }
  }, []);

  const handleLockVault = useCallback((): void => {
    const tokenToRevoke = vaultTokenRef.current;
    if (tokenToRevoke) {
      void lockVault(tokenToRevoke);
    }
    clearClipboardNow();
    setVaultToken(null);
    setFiles([]);
    setPasswords([]);
    setRevealedIds(new Set());
    setPinInput('');
    setConfirmPinInput('');
    setEditingEntryId(null);
    setEntryPassword('');
    setModalError(null);
    setModalState('default');
    setUnlockModalOpen(true);
  }, [clearClipboardNow]);

  // Auto-lock after 3 minutes of inactivity + auto-lock 30s after tab hidden + revoke on unmount
  useEffect(() => {
    if (!vaultToken) {
      return;
    }

    const resetIdleTimer = (): void => {
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current);
      }
      idleTimerRef.current = window.setTimeout(() => {
        handleLockVault();
      }, IDLE_LOCK_MS);
    };

    const onVisibilityChange = (): void => {
      if (document.hidden) {
        setRevealedIds(new Set());
        hiddenTimerRef.current = window.setTimeout(() => {
          handleLockVault();
        }, 30_000);
      } else if (hiddenTimerRef.current !== null) {
        window.clearTimeout(hiddenTimerRef.current);
        hiddenTimerRef.current = null;
        resetIdleTimer();
      }
    };

    resetIdleTimer();
    const events = ['pointerdown', 'keydown', 'scroll'] as const;
    events.forEach((ev) => window.addEventListener(ev, resetIdleTimer));
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      events.forEach((ev) => window.removeEventListener(ev, resetIdleTimer));
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (idleTimerRef.current !== null) {
        window.clearTimeout(idleTimerRef.current);
        idleTimerRef.current = null;
      }
      if (hiddenTimerRef.current !== null) {
        window.clearTimeout(hiddenTimerRef.current);
        hiddenTimerRef.current = null;
      }
    };
  }, [handleLockVault, vaultToken]);

  // Revoke vault token & clear clipboard on unmount
  useEffect(() => {
    return () => {
      if (vaultTokenRef.current) {
        void lockVault(vaultTokenRef.current);
      }
      if (clipboardTimerRef.current !== null) {
        window.clearTimeout(clipboardTimerRef.current);
      }
    };
  }, []);

  const handleSubmitPin = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    const trimmed = pinInput.trim();
    if (!trimmed) {
      return;
    }

    if (configured === false) {
      if (trimmed.length < 8) {
        setModalState('error');
        setModalError(t('vault.pinMinLength'));
        return;
      }
      if (trimmed !== confirmPinInput.trim()) {
        setModalState('error');
        setModalError(t('vault.pinMismatch'));
        return;
      }
    }

    setModalState('verifying');
    setModalError(null);
    try {
      if (configured === false) {
        await setupVault(trimmed);
      }
      const unlocked = await unlockVault(trimmed);
      setConfigured(true);
      setModalState('verified');
      window.setTimeout(() => {
        setVaultToken(unlocked.vaultToken);
        setPinInput('');
        setConfirmPinInput('');
        setUnlockModalOpen(false);
        setModalState('default');
      }, 450);
    } catch (error: unknown) {
      setModalState('error');
      setModalError(resolveError(error));
    }
  };

  // --- Vault File Handlers ---
  const handleFileUpload = async (
    event: ChangeEvent<HTMLInputElement>,
  ): Promise<void> => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !vaultToken) {
      return;
    }
    setUploading(true);
    setBannerError(null);
    try {
      const created = await uploadVaultFile(vaultToken, file);
      setFiles((prev) => [...created, ...prev]);
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setUploading(false);
    }
  };

  const handleDecryptDownload = async (
    file: VaultFileItemDto,
  ): Promise<void> => {
    if (!vaultToken) {
      return;
    }
    setBusyId(file.id);
    setBannerError(null);
    try {
      const { objectUrl } = await downloadVaultFile(vaultToken, file.id);
      const anchor = document.createElement('a');
      anchor.href = objectUrl;
      anchor.download = file.name;
      anchor.rel = 'noopener noreferrer';
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      window.setTimeout(() => {
        URL.revokeObjectURL(objectUrl);
      }, 1500);
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteVaultFile = async (id: string): Promise<void> => {
    if (!vaultToken) {
      return;
    }
    setBusyId(id);
    setBannerError(null);
    try {
      await deleteVaultFile(vaultToken, id);
      setFiles((prev) => prev.filter((f) => f.id !== id));
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  // --- Password Vault Handlers ---
  const resetPasswordForm = (): void => {
    setEditingEntryId(null);
    setEntryTitle('');
    setEntryUrl('');
    setEntryUsername('');
    setEntryPassword('');
    setEntryCategory('general');
    setEntryNotes('');
    setShowFormPassword(false);
  };

  const startEditPassword = (entry: PasswordEntryDto): void => {
    setEditingEntryId(entry.id);
    setEntryTitle(entry.title);
    setEntryUrl(entry.url ?? '');
    setEntryUsername(entry.username);
    setEntryPassword(entry.password);
    setEntryCategory(entry.category);
    setEntryNotes(entry.notes ?? '');
    setShowFormPassword(false);
  };

  const handleCreatePassword = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (
      !vaultToken ||
      !entryTitle.trim() ||
      !entryUsername.trim() ||
      !entryPassword
    ) {
      return;
    }
    setBusyId('create-pw');
    setBannerError(null);
    try {
      const payload = {
        title: entryTitle.trim(),
        url: entryUrl.trim() || null,
        username: entryUsername.trim(),
        password: entryPassword,
        category: entryCategory.trim() || 'general',
        notes: entryNotes.trim() || null,
      };
      if (editingEntryId) {
        const updated = await updatePasswordEntry(
          vaultToken,
          editingEntryId,
          payload,
        );
        setPasswords((prev) =>
          prev.map((p) => (p.id === updated.id ? updated : p)),
        );
      } else {
        const created = await createPasswordEntry(vaultToken, payload);
        setPasswords((prev) => [created, ...prev]);
      }
      resetPasswordForm();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDelete = async (): Promise<void> => {
    if (!deleteTarget) {
      return;
    }
    const target = deleteTarget;
    setDeleteTarget(null);
    if (target.kind === 'file') {
      await handleDeleteVaultFile(target.id);
    } else {
      await handleDeletePassword(target.id);
    }
  };

  const filteredPasswords = useMemo(() => {
    const q = passwordSearch.trim().toLowerCase();
    if (!q) {
      return passwords;
    }
    return passwords.filter(
      (p) =>
        p.title.toLowerCase().includes(q) ||
        p.username.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        (p.notes ?? '').toLowerCase().includes(q),
    );
  }, [passwordSearch, passwords]);

  const handleDeletePassword = async (id: string): Promise<void> => {
    if (!vaultToken) {
      return;
    }
    setBusyId(id);
    setBannerError(null);
    try {
      await deletePasswordEntry(vaultToken, id);
      setPasswords((prev) => prev.filter((p) => p.id !== id));
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  const toggleRevealPassword = (id: string): void => {
    setRevealedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handleCopyPassword = async (entry: PasswordEntryDto): Promise<void> => {
    try {
      await navigator.clipboard.writeText(entry.password);
      setCopiedId(entry.id);
      if (clipboardTimerRef.current !== null) {
        window.clearTimeout(clipboardTimerRef.current);
      }
      clipboardTimerRef.current = window.setTimeout(() => {
        clearClipboardNow();
      }, CLIPBOARD_CLEAR_MS);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === entry.id ? null : prev));
      }, 2500);
    } catch {
      // Clipboard may require HTTPS
    }
  };

  // Demo Lock
  if (isDemo) {
    return (
      <div className="flex flex-col gap-5">
        <section className="flex items-center gap-3 px-1">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[var(--fmkal-surface-glass-strong)] border border-[var(--fmkal-border-glass)]">
            <Lock
              size={20}
              className="text-[var(--fmkal-glow-amber)]"
              aria-hidden="true"
            />
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--fmkal-text-primary)]">
              {t('vault.title')}
            </h1>
            <p className="text-xs text-[var(--fmkal-text-secondary)]">
              {t('vault.subtitle')}
            </p>
          </div>
        </section>

        <AmbientGlowCard glow="amber" padding="lg">
          <div className="flex flex-col items-center text-center gap-4 py-8">
            <div className="w-14 h-14 rounded-2xl flex items-center justify-center bg-[var(--fmkal-accent-warning-soft)] border border-[var(--fmkal-accent-warning)]">
              <Lock
                size={24}
                className="text-[var(--fmkal-accent-warning)]"
                aria-hidden="true"
              />
            </div>
            <p className="max-w-lg text-sm font-medium text-[var(--fmkal-text-primary)]">
              {t('vault.demoVaultLocked')}
            </p>
            <p className="max-w-lg text-xs text-[var(--fmkal-text-secondary)]">
              {t('vault.encryptedNotice')}
            </p>
          </div>
        </AmbientGlowCard>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <input
        ref={fileInputRef}
        type="file"
        className="hidden"
        onChange={(e) => void handleFileUpload(e)}
        aria-hidden="true"
      />

      {/* Header */}
      <section className="flex flex-wrap items-center justify-between gap-4 px-1">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[var(--fmkal-surface-glass-strong)] border border-[var(--fmkal-border-glass)]">
            <ShieldCheck
              size={20}
              className="text-[var(--fmkal-glow-emerald)]"
              aria-hidden="true"
            />
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--fmkal-text-primary)]">
              {t('vault.title')}
            </h1>
            <p className="text-xs text-[var(--fmkal-text-secondary)]">
              {t('vault.subtitle')}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {vaultToken ? (
            <>
              {activeTab === 'files' && (
                <GlassButton
                  variant="primary"
                  size="sm"
                  loading={uploading}
                  onClick={() => fileInputRef.current?.click()}
                  leftIcon={<Upload size={14} />}
                >
                  {uploading
                    ? t('vault.uploading')
                    : t('vault.uploadEncrypted')}
                </GlassButton>
              )}
              <GlassButton
                variant="danger"
                size="sm"
                onClick={handleLockVault}
                leftIcon={<Lock size={14} />}
              >
                {t('vault.lockVault')}
              </GlassButton>
            </>
          ) : (
            <GlassButton
              variant="emerald"
              size="sm"
              onClick={() => setUnlockModalOpen(true)}
              leftIcon={<Unlock size={14} />}
            >
              {configured === false
                ? t('vault.setupButton')
                : t('vault.unlockButton')}
            </GlassButton>
          )}
        </div>
      </section>

      {/* AES-256-GCM Notice */}
      <div className="flex items-center gap-2.5 px-4 py-2.5 rounded-2xl border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-glass)] text-xs text-[var(--fmkal-text-secondary)]">
        <Shield
          size={15}
          className="text-[var(--fmkal-glow-emerald)] shrink-0"
          aria-hidden="true"
        />
        <span>{t('vault.encryptedNotice')}</span>
      </div>

      {/* Error Banner */}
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

      {/* Locked Placeholder Screen */}
      {!vaultToken ? (
        <AmbientGlowCard glow="cyan" padding="lg">
          <div className="flex flex-col items-center text-center gap-4 py-12">
            <div className="w-16 h-16 rounded-2xl flex items-center justify-center bg-[var(--fmkal-accent-electric-soft)] border border-[var(--fmkal-accent-electric)]">
              <Lock
                size={28}
                className="text-[var(--fmkal-accent-electric)]"
                aria-hidden="true"
              />
            </div>
            <h2 className="text-base font-semibold text-[var(--fmkal-text-primary)]">
              {configured === false
                ? t('vault.setupTitle')
                : t('vault.unlockTitle')}
            </h2>
            <p className="max-w-md text-xs text-[var(--fmkal-text-secondary)]">
              {configured === false
                ? t('vault.setupSubtitle')
                : t('vault.unlockSubtitle')}
            </p>
            <GlassButton
              variant="primary"
              size="md"
              onClick={() => setUnlockModalOpen(true)}
              leftIcon={<KeyRound size={15} />}
            >
              {configured === false
                ? t('vault.setupButton')
                : t('vault.unlockButton')}
            </GlassButton>
          </div>
        </AmbientGlowCard>
      ) : (
        /* Unlocked 2-Tab Vault Workspace */
        <>
          <AmbientGlowCard glow="emerald" glowIntensity="subtle" padding="sm">
            <div
              role="tablist"
              aria-label={t('vault.title')}
              className="inline-flex items-center gap-1 p-1 rounded-xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)]"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'files'}
                onClick={() => setActiveTab('files')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  activeTab === 'files'
                    ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                    : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
                }`}
              >
                <FileLock2 size={14} aria-hidden="true" />
                {t('vault.filesTab')} ({files.length})
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={activeTab === 'passwords'}
                onClick={() => setActiveTab('passwords')}
                className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  activeTab === 'passwords'
                    ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                    : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)]'
                }`}
              >
                <KeyRound size={14} aria-hidden="true" />
                {t('vault.passwordsTab')} ({passwords.length})
              </button>
            </div>
          </AmbientGlowCard>

          {loadingContent ? (
            <GlassCardSkeletonGrid
              count={4}
              columnsClass="grid-cols-1 sm:grid-cols-2"
              cardHeightClass="h-28"
            />
          ) : activeTab === 'files' ? (
            /* TAB 1: ENCRYPTED FILES */
            <AmbientGlowCard glow="emerald" glowIntensity="subtle" padding="md">
              {files.length === 0 ? (
                <div className="flex flex-col items-center gap-3 py-10 text-center">
                  <FileLock2
                    size={28}
                    className="text-[var(--fmkal-text-muted)]"
                    aria-hidden="true"
                  />
                  <p className="text-sm text-[var(--fmkal-text-secondary)]">
                    {t('vault.emptyFiles')}
                  </p>
                  <GlassButton
                    variant="primary"
                    size="sm"
                    onClick={() => fileInputRef.current?.click()}
                    leftIcon={<Upload size={14} />}
                  >
                    {t('vault.uploadEncrypted')}
                  </GlassButton>
                </div>
              ) : (
                <ul className="divide-y divide-[var(--fmkal-surface-divider)]">
                  {files.map((file) => (
                    <li
                      key={file.id}
                      className="py-3 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <FileLock2
                          size={18}
                          className="text-[var(--fmkal-glow-emerald)] shrink-0"
                          aria-hidden="true"
                        />
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-[var(--fmkal-text-primary)] truncate">
                            {file.name}
                          </p>
                          <p className="text-xs text-[var(--fmkal-text-muted)]">
                            {formatBytes(file.sizeBytes)} · {file.mimeType}
                          </p>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <GlassButton
                          variant="glass"
                          size="sm"
                          loading={busyId === file.id}
                          onClick={() => void handleDecryptDownload(file)}
                          leftIcon={<Download size={13} />}
                        >
                          {t('vault.decryptDownload')}
                        </GlassButton>

                        <GlassButton
                          variant="danger"
                          size="sm"
                          loading={busyId === file.id}
                          onClick={() =>
                            setDeleteTarget({
                              kind: 'file',
                              id: file.id,
                              name: file.name,
                            })
                          }
                          leftIcon={<Trash2 size={13} />}
                        >
                          {t('vault.deleteEncrypted')}
                        </GlassButton>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </AmbientGlowCard>
          ) : (
            /* TAB 2: PASSWORD VAULT */
            <div className="flex flex-col gap-5">
              <AmbientGlowCard glow="silver" glowIntensity="subtle" padding="md">
                <div className="flex items-center justify-between gap-2 mb-4">
                  <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)]">
                    {editingEntryId
                      ? t('vault.editEntry')
                      : t('vault.newPasswordEntry')}
                  </h2>
                  {editingEntryId && (
                    <GlassButton
                      variant="ghost"
                      size="sm"
                      onClick={resetPasswordForm}
                    >
                      {t('common.cancel')}
                    </GlassButton>
                  )}
                </div>
                <form
                  onSubmit={(e) => void handleCreatePassword(e)}
                  className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3"
                >
                  <GlassInput
                    size="sm"
                    label={t('vault.entryTitle')}
                    value={entryTitle}
                    onChange={(e) => setEntryTitle(e.target.value)}
                    autoComplete="off"
                    required
                  />
                  <GlassInput
                    size="sm"
                    label={t('vault.entryUsername')}
                    value={entryUsername}
                    onChange={(e) => setEntryUsername(e.target.value)}
                    autoComplete="off"
                    spellCheck={false}
                    required
                  />
                  <div className="flex flex-col gap-1">
                    <div className="flex items-end gap-1.5">
                      <div className="flex-1 min-w-0">
                        <GlassInput
                          size="sm"
                          type={showFormPassword ? 'text' : 'password'}
                          label={t('vault.entryPassword')}
                          value={entryPassword}
                          onChange={(e) => setEntryPassword(e.target.value)}
                          autoComplete="new-password"
                          autoCorrect="off"
                          autoCapitalize="off"
                          spellCheck={false}
                          required
                        />
                      </div>
                      <GlassButton
                        variant="ghost"
                        size="sm"
                        title={
                          showFormPassword
                            ? t('vault.hidePassword')
                            : t('vault.showPassword')
                        }
                        onClick={() => setShowFormPassword((v) => !v)}
                        leftIcon={
                          showFormPassword ? (
                            <EyeOff size={13} />
                          ) : (
                            <Eye size={13} />
                          )
                        }
                      />
                      <GlassButton
                        variant="glass"
                        size="sm"
                        title={t('vault.generatePassword')}
                        onClick={() => {
                          setEntryPassword(generateCryptographicPassword(20));
                          setShowFormPassword(true);
                        }}
                        leftIcon={<Sparkles size={13} />}
                      >
                        {t('vault.generatePassword')}
                      </GlassButton>
                    </div>
                    {entryPassword.length > 0 && (() => {
                      const s = computePasswordStrength(entryPassword);
                      return (
                        <span
                          className={`text-[10px] font-medium ${
                            s === 'strong'
                              ? 'text-[var(--fmkal-accent-emerald)]'
                              : s === 'medium'
                                ? 'text-[var(--fmkal-glow-amber)]'
                                : 'text-[var(--fmkal-accent-danger)]'
                          }`}
                        >
                          {s === 'strong'
                            ? t('vault.strengthStrong')
                            : s === 'medium'
                              ? t('vault.strengthMedium')
                              : t('vault.strengthWeak')}
                        </span>
                      );
                    })()}
                  </div>
                  <GlassInput
                    size="sm"
                    type="url"
                    label={t('vault.entryUrl')}
                    placeholder="https://..."
                    value={entryUrl}
                    onChange={(e) => setEntryUrl(e.target.value)}
                    autoComplete="off"
                  />
                  <GlassInput
                    size="sm"
                    label={t('vault.entryCategory')}
                    value={entryCategory}
                    onChange={(e) => setEntryCategory(e.target.value)}
                    autoComplete="off"
                  />
                  <GlassInput
                    size="sm"
                    label={t('vault.entryNotes')}
                    value={entryNotes}
                    onChange={(e) => setEntryNotes(e.target.value)}
                    autoComplete="off"
                  />
                  <div className="sm:col-span-2 lg:col-span-3 flex justify-end pt-1">
                    <GlassButton
                      type="submit"
                      variant="primary"
                      size="sm"
                      loading={busyId === 'create-pw'}
                      leftIcon={
                        editingEntryId ? (
                          <Check size={14} />
                        ) : (
                          <Plus size={14} />
                        )
                      }
                    >
                      {editingEntryId
                        ? t('vault.saveChanges')
                        : t('vault.newPasswordEntry')}
                    </GlassButton>
                  </div>
                </form>
              </AmbientGlowCard>

              <AmbientGlowCard
                glow="silver"
                glowIntensity="subtle"
                padding="md"
              >
                {passwords.length > 0 && (
                  <div className="mb-3 max-w-sm">
                    <GlassInput
                      size="sm"
                      value={passwordSearch}
                      onChange={(e) => setPasswordSearch(e.target.value)}
                      placeholder={t('vault.searchPlaceholder')}
                      leftIcon={<Search size={14} />}
                    />
                  </div>
                )}

                {filteredPasswords.length === 0 ? (
                  <p className="py-10 text-center text-sm text-[var(--fmkal-text-secondary)]">
                    {t('vault.emptyPasswords')}
                  </p>
                ) : (
                  <ul className="divide-y divide-[var(--fmkal-surface-divider)]">
                    {filteredPasswords.map((entry) => {
                      const isRevealed = revealedIds.has(entry.id);
                      const isCopied = copiedId === entry.id;
                      return (
                        <li
                          key={entry.id}
                          className="py-3.5 flex flex-wrap items-center justify-between gap-3"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-semibold text-[var(--fmkal-text-primary)]">
                                {entry.title}
                              </span>
                              <span className="px-2 py-0.5 rounded-full text-[10px] font-medium bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-accent-electric)]">
                                {entry.category}
                              </span>
                            </div>
                            <p className="mt-0.5 text-xs text-[var(--fmkal-text-secondary)]">
                              {entry.username}
                            </p>
                            <p className="mt-1 font-mono text-xs text-[var(--fmkal-text-primary)] break-all">
                              {isRevealed ? entry.password : '••••••••••••••••'}
                            </p>
                            {entry.notes && (
                              <p className="mt-1 text-[11px] text-[var(--fmkal-text-muted)] whitespace-pre-wrap break-words">
                                {entry.notes}
                              </p>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <GlassButton
                              variant={isCopied ? 'emerald' : 'glass'}
                              size="sm"
                              title={t('vault.clipboardAutoClear')}
                              onClick={() => void handleCopyPassword(entry)}
                              leftIcon={
                                isCopied ? (
                                  <Check size={13} />
                                ) : (
                                  <Copy size={13} />
                                )
                              }
                            >
                              {isCopied
                                ? t('vault.copied')
                                : t('vault.copyPassword')}
                            </GlassButton>

                            <div className="inline-flex items-center gap-0.5 p-0.5 rounded-xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)]">
                              <button
                                type="button"
                                onClick={() => toggleRevealPassword(entry.id)}
                                title={
                                  isRevealed
                                    ? t('vault.hidePassword')
                                    : t('vault.showPassword')
                                }
                                aria-label={
                                  isRevealed
                                    ? t('vault.hidePassword')
                                    : t('vault.showPassword')
                                }
                                aria-pressed={isRevealed}
                                className="p-2 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer"
                              >
                                {isRevealed ? (
                                  <EyeOff size={14} aria-hidden="true" />
                                ) : (
                                  <Eye size={14} aria-hidden="true" />
                                )}
                              </button>

                              {isSafeHttpUrl(entry.url) && (
                                <a
                                  href={entry.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  title={entry.url}
                                  aria-label={entry.title}
                                  className="p-2 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-accent-electric)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors inline-flex items-center"
                                >
                                  <ExternalLink size={14} aria-hidden="true" />
                                </a>
                              )}

                              <button
                                type="button"
                                onClick={() => startEditPassword(entry)}
                                title={t('vault.editEntry')}
                                aria-label={t('vault.editEntry')}
                                className="p-2 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)] transition-colors cursor-pointer"
                              >
                                <Pencil size={14} aria-hidden="true" />
                              </button>

                              <button
                                type="button"
                                disabled={busyId === entry.id}
                                onClick={() =>
                                  setDeleteTarget({
                                    kind: 'password',
                                    id: entry.id,
                                    name: entry.title,
                                  })
                                }
                                title={t('common.delete')}
                                aria-label={t('common.delete')}
                                className="p-2 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-accent-danger)] hover:bg-[var(--fmkal-accent-danger-soft)] transition-colors cursor-pointer disabled:opacity-40"
                              >
                                <Trash2 size={14} aria-hidden="true" />
                              </button>
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </AmbientGlowCard>
            </div>
          )}
        </>
      )}

      {/* Cyber-Glass Vault PIN Setup / Unlock Modal */}
      <CyberGlassModal
        open={!vaultToken && unlockModalOpen}
        onClose={() => {
          if (modalState !== 'verifying') {
            setUnlockModalOpen(false);
          }
        }}
        closeAriaLabel={t('common.close')}
        state={modalState}
        maxWidth="sm"
        headerIcon={<ShieldCheck size={20} />}
        title={
          configured === false
            ? t('vault.setupTitle')
            : t('vault.unlockTitle')
        }
        subtitle={
          configured === false
            ? t('vault.setupSubtitle')
            : t('vault.unlockSubtitle')
        }
      >
        <form
          onSubmit={(e) => void handleSubmitPin(e)}
          className="flex flex-col gap-4"
        >
          <GlassInput
            type="password"
            label={t('vault.pinLabel')}
            placeholder={t('vault.pinPlaceholder')}
            value={pinInput}
            onChange={(e) => setPinInput(e.target.value)}
            errorText={modalError ?? undefined}
            autoComplete={
              configured === false ? 'new-password' : 'current-password'
            }
            autoCorrect="off"
            autoCapitalize="off"
            spellCheck={false}
            required
            autoFocus
          />

          {configured === false && (
            <>
              <GlassInput
                type="password"
                label={t('vault.confirmPinLabel')}
                placeholder={t('vault.pinPlaceholder')}
                value={confirmPinInput}
                onChange={(e) => setConfirmPinInput(e.target.value)}
                autoComplete="new-password"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                required
              />
              {pinInput.length > 0 && (() => {
                const s = computePasswordStrength(pinInput);
                return (
                  <p
                    className={`text-xs font-medium ${
                      s === 'strong'
                        ? 'text-[var(--fmkal-accent-emerald)]'
                        : s === 'medium'
                          ? 'text-[var(--fmkal-glow-amber)]'
                          : 'text-[var(--fmkal-accent-danger)]'
                    }`}
                  >
                    {s === 'strong'
                      ? t('vault.strengthStrong')
                      : s === 'medium'
                        ? t('vault.strengthMedium')
                        : t('vault.strengthWeak')}
                  </p>
                );
              })()}
            </>
          )}

          <div className="flex items-center justify-end gap-2">
            <GlassButton
              variant="ghost"
              size="sm"
              disabled={modalState === 'verifying'}
              onClick={() => setUnlockModalOpen(false)}
            >
              {t('common.cancel')}
            </GlassButton>
            <GlassButton
              type="submit"
              variant="emerald"
              size="sm"
              loading={modalState === 'verifying'}
              leftIcon={<Unlock size={14} />}
            >
              {configured === false
                ? t('vault.setupButton')
                : t('vault.unlockButton')}
            </GlassButton>
          </div>
        </form>
      </CyberGlassModal>

      {/* Permanent Delete Confirmation Modal */}
      <CyberGlassModal
        open={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        closeAriaLabel={t('common.close')}
        state="error"
        maxWidth="sm"
        headerIcon={<Trash2 size={18} />}
        title={t('vault.deleteConfirmTitle')}
      >
        {deleteTarget && (
          <div className="flex flex-col gap-4">
            <p className="text-sm text-[var(--fmkal-text-secondary)]">
              {t('vault.deleteConfirmBody', { name: deleteTarget.name })}
            </p>
            <div className="flex items-center justify-end gap-2">
              <GlassButton
                variant="ghost"
                size="sm"
                onClick={() => setDeleteTarget(null)}
              >
                {t('common.cancel')}
              </GlassButton>
              <GlassButton
                variant="danger"
                size="sm"
                onClick={() => void handleConfirmDelete()}
                leftIcon={<Trash2 size={14} />}
              >
                {t('common.delete')}
              </GlassButton>
            </div>
          </div>
        )}
      </CyberGlassModal>
    </div>
  );
}
