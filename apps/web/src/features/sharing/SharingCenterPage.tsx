import { useCallback, useEffect, useMemo, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Ban,
  Check,
  CheckCircle2,
  Copy,
  File as FileIcon,
  Folder,
  Globe,
  Laptop,
  Link2,
  Loader2,
  Lock,
  MessageSquare,
  Pencil,
  Plus,
  Send,
  Share2,
  Shield,
  Trash2,
  UploadCloud,
  UserCheck,
  UserPlus,
  Users,
} from 'lucide-react';
import { AclPermission, UserRole } from '@fmkal/shared';
import type {
  ContactItemDto,
  DevicePublicShareDto,
  FileCommentDto,
  FileItemDto,
  FolderItemDto,
  PublicLinkDto,
  ShareAclItemDto,
} from '@fmkal/shared';
import {
  AmbientGlowCard,
  CyberGlassModal,
  GlassButton,
  GlassInput,
} from '../../design-system';
import { isApiError } from '../../lib/apiClient';
import { useAuth } from '../../stores/authStore';
import { listDirectory } from '../files/filesApi';
import { deleteDeviceShare, listDeviceShares } from '../devices/devicesApi';
import {
  addContact,
  createComment,
  createPublicLink,
  createShareAcl,
  deleteComment,
  listComments,
  listContacts,
  listMyShares,
  listPublicLinks,
  listSharedWithMe,
  removeContact,
  revokePublicLink,
  revokeShareAcl,
  updateContact,
  updateShareAcl,
} from './sharingApi';

type SharingTab =
  | 'my-shares'
  | 'shared-with-me'
  | 'public-links'
  | 'device-shares'
  | 'contacts';

const ALL_PERMISSIONS: readonly AclPermission[] = [
  AclPermission.READ,
  AclPermission.WRITE,
  AclPermission.EDIT,
  AclPermission.DELETE,
];

const PERMISSION_LABEL_KEYS: Readonly<
  Record<
    AclPermission,
    | 'sharing.permRead'
    | 'sharing.permWrite'
    | 'sharing.permEdit'
    | 'sharing.permDelete'
  >
> = {
  [AclPermission.READ]: 'sharing.permRead',
  [AclPermission.WRITE]: 'sharing.permWrite',
  [AclPermission.EDIT]: 'sharing.permEdit',
  [AclPermission.DELETE]: 'sharing.permDelete',
};

interface ResourceOption {
  readonly key: string;
  readonly id: string;
  readonly type: 'folder' | 'file';
  readonly name: string;
}

interface CommentsTarget {
  readonly fileId: string | null;
  readonly folderId: string | null;
  readonly resourceName: string;
}

export function SharingCenterPage() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const isDemo = user?.role === UserRole.DEMO;

  const [activeTab, setActiveTab] = useState<SharingTab>('my-shares');
  const [loading, setLoading] = useState<boolean>(true);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Core sharing state
  const [myShares, setMyShares] = useState<readonly ShareAclItemDto[]>([]);
  const [sharedWithMe, setSharedWithMe] = useState<readonly ShareAclItemDto[]>(
    [],
  );
  const [publicLinks, setPublicLinks] = useState<readonly PublicLinkDto[]>([]);
  const [deviceShares, setDeviceShares] = useState<
    readonly DevicePublicShareDto[]
  >([]);
  const [contacts, setContacts] = useState<readonly ContactItemDto[]>([]);
  const [ownFolders, setOwnFolders] = useState<readonly FolderItemDto[]>([]);
  const [ownFiles, setOwnFiles] = useState<readonly FileItemDto[]>([]);

  // Create Share Modal state
  const [createShareOpen, setCreateShareOpen] = useState<boolean>(false);
  const [shareResourceKey, setShareResourceKey] = useState<string>('');
  const [shareTargetIdentifier, setShareTargetIdentifier] =
    useState<string>('');
  const [sharePermissions, setSharePermissions] = useState<
    readonly AclPermission[]
  >([AclPermission.READ]);
  const [createShareBusy, setCreateShareBusy] = useState<boolean>(false);
  const [createShareError, setCreateShareError] = useState<string | null>(null);

  // Edit Share Permissions Modal state
  const [editShareTarget, setEditShareTarget] =
    useState<ShareAclItemDto | null>(null);
  const [editSharePerms, setEditSharePerms] = useState<
    readonly AclPermission[]
  >([AclPermission.READ]);
  const [editShareBusy, setEditShareBusy] = useState<boolean>(false);
  const [editShareError, setEditShareError] = useState<string | null>(null);

  // Create Public Link Modal state
  const [createLinkOpen, setCreateLinkOpen] = useState<boolean>(false);
  const [linkResourceKey, setLinkResourceKey] = useState<string>('');
  const [linkPassword, setLinkPassword] = useState<string>('');
  const [linkExpiresAt, setLinkExpiresAt] = useState<string>('');
  const [linkAllowDownload, setLinkAllowDownload] = useState<boolean>(true);
  const [linkIsFileDrop, setLinkIsFileDrop] = useState<boolean>(false);
  const [createLinkBusy, setCreateLinkBusy] = useState<boolean>(false);
  const [createLinkError, setCreateLinkError] = useState<string | null>(null);
  const [copiedLinkId, setCopiedLinkId] = useState<string | null>(null);

  // Add Contact state
  const [contactIdentifier, setContactIdentifier] = useState<string>('');
  const [addingContact, setAddingContact] = useState<boolean>(false);

  // Comments Modal state
  const [commentsTarget, setCommentsTarget] = useState<CommentsTarget | null>(
    null,
  );
  const [comments, setComments] = useState<readonly FileCommentDto[]>([]);
  const [commentsLoading, setCommentsLoading] = useState<boolean>(false);
  const [commentsError, setCommentsError] = useState<string | null>(null);
  const [newCommentText, setNewCommentText] = useState<string>('');
  const [postingComment, setPostingComment] = useState<boolean>(false);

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
    if (isDemo) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setBannerError(null);
    try {
      const [
        mySharesData,
        sharedWithMeData,
        publicLinksData,
        deviceSharesData,
        contactsData,
        rootListing,
      ] = await Promise.all([
        listMyShares(),
        listSharedWithMe(),
        listPublicLinks(),
        listDeviceShares(),
        listContacts(),
        listDirectory({}),
      ]);

      setMyShares(mySharesData);
      setSharedWithMe(sharedWithMeData);
      setPublicLinks(publicLinksData);
      setDeviceShares(deviceSharesData);
      setContacts(contactsData);
      setOwnFolders(rootListing.folders);
      setOwnFiles(rootListing.files);
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setLoading(false);
    }
  }, [isDemo, resolveError]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const resourceOptions = useMemo<readonly ResourceOption[]>(() => {
    const folderOpts: ResourceOption[] = ownFolders.map((folder) => ({
      key: `folder:${folder.id}`,
      id: folder.id,
      type: 'folder',
      name: folder.name,
    }));
    const fileOpts: ResourceOption[] = ownFiles.map((file) => ({
      key: `file:${file.id}`,
      id: file.id,
      type: 'file',
      name: file.name,
    }));
    return [...folderOpts, ...fileOpts];
  }, [ownFiles, ownFolders]);

  const publicLinkResourceOptions = useMemo<readonly ResourceOption[]>(() => {
    if (linkIsFileDrop) {
      return resourceOptions.filter((opt) => opt.type === 'folder');
    }
    return resourceOptions;
  }, [linkIsFileDrop, resourceOptions]);

  const acceptedContacts = useMemo(
    () => contacts.filter((c) => c.status === 'ACCEPTED'),
    [contacts],
  );

  const togglePermission = (
    current: readonly AclPermission[],
    perm: AclPermission,
  ): readonly AclPermission[] => {
    if (current.includes(perm)) {
      const next = current.filter((p) => p !== perm);
      return next.length > 0 ? next : [AclPermission.READ];
    }
    return [...current, perm];
  };

  // --- Create Share ACL ---
  const openCreateShareModal = (): void => {
    setCreateShareError(null);
    setShareResourceKey(resourceOptions[0]?.key ?? '');
    setShareTargetIdentifier('');
    setSharePermissions([AclPermission.READ]);
    setCreateShareOpen(true);
  };

  const handleSubmitCreateShare = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    const selected = resourceOptions.find((r) => r.key === shareResourceKey);
    const trimmedTarget = shareTargetIdentifier.trim();
    if (!selected || !trimmedTarget) {
      return;
    }

    setCreateShareBusy(true);
    setCreateShareError(null);
    try {
      await createShareAcl({
        folderId: selected.type === 'folder' ? selected.id : undefined,
        fileId: selected.type === 'file' ? selected.id : undefined,
        targetIdentifier: trimmedTarget,
        permissions: [...sharePermissions],
      });
      setCreateShareOpen(false);
      await loadAll();
    } catch (error: unknown) {
      setCreateShareError(resolveError(error));
    } finally {
      setCreateShareBusy(false);
    }
  };

  // --- Edit Share ACL ---
  const openEditShareModal = (share: ShareAclItemDto): void => {
    setEditShareError(null);
    setEditShareTarget(share);
    setEditSharePerms(
      share.permissions.length > 0 ? share.permissions : [AclPermission.READ],
    );
  };

  const handleSubmitEditShare = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (!editShareTarget) {
      return;
    }
    setEditShareBusy(true);
    setEditShareError(null);
    try {
      await updateShareAcl(editShareTarget.id, {
        permissions: [...editSharePerms],
      });
      setEditShareTarget(null);
      await loadAll();
    } catch (error: unknown) {
      setEditShareError(resolveError(error));
    } finally {
      setEditShareBusy(false);
    }
  };

  const handleRevokeShare = async (shareId: string): Promise<void> => {
    setBusyId(shareId);
    setBannerError(null);
    try {
      await revokeShareAcl(shareId);
      await loadAll();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  // --- Create / Copy / Revoke Public Link ---
  const openCreatePublicLinkModal = (): void => {
    setCreateLinkError(null);
    setLinkIsFileDrop(false);
    setLinkAllowDownload(true);
    setLinkPassword('');
    setLinkExpiresAt('');
    setLinkResourceKey(resourceOptions[0]?.key ?? '');
    setCreateLinkOpen(true);
  };

  const handleToggleFileDrop = (checked: boolean): void => {
    setLinkIsFileDrop(checked);
    if (checked) {
      setLinkAllowDownload(false);
      const firstFolder = resourceOptions.find((r) => r.type === 'folder');
      setLinkResourceKey(firstFolder?.key ?? '');
    }
  };

  const handleSubmitCreateLink = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    const selected = publicLinkResourceOptions.find(
      (r) => r.key === linkResourceKey,
    );
    if (!selected) {
      return;
    }

    setCreateLinkBusy(true);
    setCreateLinkError(null);
    try {
      await createPublicLink({
        folderId: selected.type === 'folder' ? selected.id : undefined,
        fileId: selected.type === 'file' ? selected.id : undefined,
        password: linkPassword.trim() || undefined,
        expiresAt: linkExpiresAt
          ? new Date(linkExpiresAt).toISOString()
          : undefined,
        allowDownload: linkIsFileDrop ? false : linkAllowDownload,
        isFileDrop: linkIsFileDrop,
      });
      setCreateLinkOpen(false);
      await loadAll();
    } catch (error: unknown) {
      setCreateLinkError(resolveError(error));
    } finally {
      setCreateLinkBusy(false);
    }
  };

  const handleCopyPublicLink = async (link: PublicLinkDto): Promise<void> => {
    const url = `${window.location.origin}/#/public/${link.token}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedLinkId(link.id);
      window.setTimeout(() => {
        setCopiedLinkId((prev) => (prev === link.id ? null : prev));
      }, 2200);
    } catch {
      // Clipboard API may be blocked in non-HTTPS contexts
    }
  };

  const handleRevokePublicLink = async (linkId: string): Promise<void> => {
    setBusyId(linkId);
    setBannerError(null);
    try {
      await revokePublicLink(linkId);
      await loadAll();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  const handleCopyDeviceShareLink = async (
    share: DevicePublicShareDto,
  ): Promise<void> => {
    const url = `${window.location.origin}/?deviceShare=${share.token}`;
    try {
      await navigator.clipboard.writeText(url);
      const copyKey = `device:${share.id}`;
      setCopiedLinkId(copyKey);
      window.setTimeout(() => {
        setCopiedLinkId((prev) => (prev === copyKey ? null : prev));
      }, 2200);
    } catch {
      // Clipboard API may be blocked in non-HTTPS contexts
    }
  };

  const handleRevokeDeviceShare = async (shareId: string): Promise<void> => {
    setBusyId(`device:${shareId}`);
    setBannerError(null);
    try {
      await deleteDeviceShare(shareId);
      await loadAll();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  // --- Contacts ---
  const handleAddContact = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    const trimmed = contactIdentifier.trim();
    if (!trimmed) {
      return;
    }
    setAddingContact(true);
    setBannerError(null);
    try {
      await addContact(trimmed);
      setContactIdentifier('');
      await loadAll();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setAddingContact(false);
    }
  };

  const handleUpdateContact = async (
    id: string,
    action: 'accept' | 'block',
  ): Promise<void> => {
    setBusyId(id);
    setBannerError(null);
    try {
      await updateContact(id, action);
      await loadAll();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  const handleRemoveContact = async (id: string): Promise<void> => {
    setBusyId(id);
    setBannerError(null);
    try {
      await removeContact(id);
      await loadAll();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  // --- Comments Modal ---
  const openCommentsModal = async (target: CommentsTarget): Promise<void> => {
    setCommentsTarget(target);
    setComments([]);
    setCommentsError(null);
    setNewCommentText('');
    setCommentsLoading(true);
    try {
      const data = await listComments({
        fileId: target.fileId,
        folderId: target.folderId,
      });
      setComments(data);
    } catch (error: unknown) {
      setCommentsError(resolveError(error));
    } finally {
      setCommentsLoading(false);
    }
  };

  const handlePostComment = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (!commentsTarget) {
      return;
    }
    const content = newCommentText.trim();
    if (!content) {
      return;
    }
    setPostingComment(true);
    setCommentsError(null);
    try {
      const created = await createComment({
        fileId: commentsTarget.fileId ?? undefined,
        folderId: commentsTarget.folderId ?? undefined,
        content,
      });
      setComments((prev) => [...prev, created]);
      setNewCommentText('');
    } catch (error: unknown) {
      setCommentsError(resolveError(error));
    } finally {
      setPostingComment(false);
    }
  };

  const handleDeleteComment = async (commentId: string): Promise<void> => {
    setBusyId(commentId);
    setCommentsError(null);
    try {
      await deleteComment(commentId);
      setComments((prev) => prev.filter((c) => c.id !== commentId));
    } catch (error: unknown) {
      setCommentsError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  // --- Demo Account Lock Screen ---
  if (isDemo) {
    return (
      <div className="flex flex-col gap-5">
        <section className="flex items-center gap-3 px-1">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[var(--fmkal-surface-glass-strong)] border border-[var(--fmkal-border-glass)]">
            <Share2
              size={20}
              className="text-[var(--fmkal-glow-amber)]"
              aria-hidden="true"
            />
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--fmkal-text-primary)]">
              {t('sharing.title')}
            </h1>
            <p className="text-xs text-[var(--fmkal-text-secondary)]">
              {t('sharing.subtitle')}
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
              {t('sharing.demoSharingLocked')}
            </p>
            <p className="max-w-lg text-xs text-[var(--fmkal-text-secondary)]">
              {t('sharing.privacyNote')}
            </p>
          </div>
        </AmbientGlowCard>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      {/* Header */}
      <section className="flex flex-wrap items-center justify-between gap-4 px-1">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[var(--fmkal-surface-glass-strong)] border border-[var(--fmkal-border-glass)]">
            <Share2
              size={20}
              className="text-[var(--fmkal-glow-cyan)]"
              aria-hidden="true"
            />
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--fmkal-text-primary)]">
              {t('sharing.title')}
            </h1>
            <p className="text-xs text-[var(--fmkal-text-secondary)]">
              {t('sharing.subtitle')}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {activeTab === 'my-shares' && (
            <GlassButton
              variant="primary"
              size="sm"
              disabled={resourceOptions.length === 0}
              onClick={openCreateShareModal}
              leftIcon={<Plus size={15} />}
            >
              {t('sharing.createShare')}
            </GlassButton>
          )}

          {activeTab === 'public-links' && (
            <GlassButton
              variant="primary"
              size="sm"
              disabled={resourceOptions.length === 0}
              onClick={openCreatePublicLinkModal}
              leftIcon={<Link2 size={15} />}
            >
              {t('sharing.createPublicLink')}
            </GlassButton>
          )}
        </div>
      </section>

      {/* 4 Glassy Tabs */}
      <AmbientGlowCard glow="cyan" glowIntensity="subtle" padding="sm">
        <div
          role="tablist"
          aria-label={t('sharing.title')}
          className="flex flex-wrap items-center gap-1.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'my-shares'}
            onClick={() => setActiveTab('my-shares')}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'my-shares'
                ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)]'
            }`}
          >
            <Share2 size={14} aria-hidden="true" />
            <span>{t('sharing.mySharesTab')}</span>
            <span className="opacity-70">({myShares.length})</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'shared-with-me'}
            onClick={() => setActiveTab('shared-with-me')}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'shared-with-me'
                ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)]'
            }`}
          >
            <Users size={14} aria-hidden="true" />
            <span>{t('sharing.sharedWithMeTab')}</span>
            <span className="opacity-70">({sharedWithMe.length})</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'public-links'}
            onClick={() => setActiveTab('public-links')}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'public-links'
                ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)]'
            }`}
          >
            <Globe size={14} aria-hidden="true" />
            <span>{t('sharing.publicLinksTab')}</span>
            <span className="opacity-70">({publicLinks.length})</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'device-shares'}
            onClick={() => setActiveTab('device-shares')}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'device-shares'
                ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)]'
            }`}
          >
            <Laptop size={14} aria-hidden="true" />
            <span>{t('sharing.deviceSharesTab')}</span>
            <span className="opacity-70">({deviceShares.length})</span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'contacts'}
            onClick={() => setActiveTab('contacts')}
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-medium transition-colors cursor-pointer ${
              activeTab === 'contacts'
                ? 'bg-[var(--fmkal-surface-pill-active)] text-[var(--fmkal-text-on-pill)]'
                : 'text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:bg-[var(--fmkal-surface-pill-hover)]'
            }`}
          >
            <UserCheck size={14} aria-hidden="true" />
            <span>{t('sharing.contactsTab')}</span>
            <span className="opacity-70">({contacts.length})</span>
          </button>
        </div>
      </AmbientGlowCard>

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

      {/* Loading */}
      {loading ? (
        <AmbientGlowCard glow="blue" padding="lg">
          <div className="flex items-center justify-center gap-3 py-12 text-sm text-[var(--fmkal-text-secondary)]">
            <Loader2 size={18} className="animate-spin" aria-hidden="true" />
            <span>{t('common.loading')}</span>
          </div>
        </AmbientGlowCard>
      ) : activeTab === 'my-shares' ? (
        /* TAB 1: MY SHARES */
        <AmbientGlowCard glow="cyan" glowIntensity="subtle" padding="md">
          {myShares.length === 0 ? (
            <div className="flex flex-col items-center gap-3 py-10 text-center">
              <Share2
                size={28}
                className="text-[var(--fmkal-text-muted)]"
                aria-hidden="true"
              />
              <p className="text-sm text-[var(--fmkal-text-secondary)]">
                {t('sharing.noMyShares')}
              </p>
              {resourceOptions.length > 0 && (
                <GlassButton
                  variant="primary"
                  size="sm"
                  onClick={openCreateShareModal}
                  leftIcon={<Plus size={14} />}
                >
                  {t('sharing.createShare')}
                </GlassButton>
              )}
            </div>
          ) : (
            <ul className="divide-y divide-[var(--fmkal-surface-divider)]">
              {myShares.map((share) => {
                const isBusy = busyId === share.id;
                return (
                  <li
                    key={share.id}
                    className="py-3.5 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="w-9 h-9 rounded-xl flex items-center justify-center bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)] shrink-0">
                        {share.resourceType === 'folder' ? (
                          <Folder
                            size={17}
                            className="text-[var(--fmkal-glow-amber)]"
                            aria-hidden="true"
                          />
                        ) : (
                          <FileIcon
                            size={17}
                            className="text-[var(--fmkal-glow-cyan)]"
                            aria-hidden="true"
                          />
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-[var(--fmkal-text-primary)] truncate">
                          {share.resourceName}
                        </p>
                        <p className="text-xs text-[var(--fmkal-text-secondary)] truncate">
                          {share.targetDisplayName
                            ? `${share.targetDisplayName} (@${share.targetUsername ?? ''})`
                            : share.targetGroupName ?? '—'}{' '}
                          · {formatDateTime(share.createdAt)}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <div className="flex flex-wrap items-center gap-1">
                        {share.permissions.map((perm) => (
                          <span
                            key={perm}
                            className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-accent-electric)]"
                          >
                            {t(PERMISSION_LABEL_KEYS[perm])}
                          </span>
                        ))}
                      </div>

                      <GlassButton
                        variant="ghost"
                        size="sm"
                        onClick={() => openEditShareModal(share)}
                        leftIcon={<Pencil size={13} />}
                      >
                        {t('sharing.permissionsLabel')}
                      </GlassButton>

                      <GlassButton
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          void openCommentsModal({
                            fileId: share.fileId,
                            folderId: share.folderId,
                            resourceName: share.resourceName,
                          })
                        }
                        leftIcon={<MessageSquare size={13} />}
                      >
                        {t('sharing.commentsTitle')}
                      </GlassButton>

                      <GlassButton
                        variant="danger"
                        size="sm"
                        loading={isBusy}
                        onClick={() => void handleRevokeShare(share.id)}
                        leftIcon={<Trash2 size={13} />}
                      >
                        {t('common.revoke')}
                      </GlassButton>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </AmbientGlowCard>
      ) : activeTab === 'shared-with-me' ? (
        /* TAB 2: SHARED WITH ME */
        <AmbientGlowCard glow="purple" glowIntensity="subtle" padding="md">
          {sharedWithMe.length === 0 ? (
            <div className="flex flex-col items-center gap-3 py-10 text-center">
              <Users
                size={28}
                className="text-[var(--fmkal-text-muted)]"
                aria-hidden="true"
              />
              <p className="text-sm text-[var(--fmkal-text-secondary)]">
                {t('sharing.noSharedWithMe')}
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-[var(--fmkal-surface-divider)]">
              {sharedWithMe.map((share) => (
                <li
                  key={share.id}
                  className="py-3.5 flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-9 h-9 rounded-xl flex items-center justify-center bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)] shrink-0">
                      {share.resourceType === 'folder' ? (
                        <Folder
                          size={17}
                          className="text-[var(--fmkal-glow-amber)]"
                          aria-hidden="true"
                        />
                      ) : (
                        <FileIcon
                          size={17}
                          className="text-[var(--fmkal-glow-purple)]"
                          aria-hidden="true"
                        />
                      )}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-[var(--fmkal-text-primary)] truncate">
                        {share.resourceName}
                      </p>
                      <p className="text-xs text-[var(--fmkal-text-secondary)] truncate">
                        {t('sharing.ownerLabel')}: {share.ownerDisplayName} (@
                        {share.ownerUsername}) ·{' '}
                        {formatDateTime(share.createdAt)}
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <div className="flex flex-wrap items-center gap-1">
                      {share.permissions.map((perm) => (
                        <span
                          key={perm}
                          className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]"
                        >
                          {t(PERMISSION_LABEL_KEYS[perm])}
                        </span>
                      ))}
                    </div>

                    <GlassButton
                      variant="glass"
                      size="sm"
                      onClick={() =>
                        void openCommentsModal({
                          fileId: share.fileId,
                          folderId: share.folderId,
                          resourceName: share.resourceName,
                        })
                      }
                      leftIcon={<MessageSquare size={13} />}
                    >
                      {t('sharing.commentsTitle')}
                    </GlassButton>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </AmbientGlowCard>
      ) : activeTab === 'public-links' ? (
        /* TAB 3: PUBLIC LINKS & FILE DROP */
        <AmbientGlowCard glow="emerald" glowIntensity="subtle" padding="md">
          {publicLinks.length === 0 ? (
            <div className="flex flex-col items-center gap-3 py-10 text-center">
              <Globe
                size={28}
                className="text-[var(--fmkal-text-muted)]"
                aria-hidden="true"
              />
              <p className="text-sm text-[var(--fmkal-text-secondary)]">
                {t('sharing.noPublicLinks')}
              </p>
              {resourceOptions.length > 0 && (
                <GlassButton
                  variant="primary"
                  size="sm"
                  onClick={openCreatePublicLinkModal}
                  leftIcon={<Link2 size={14} />}
                >
                  {t('sharing.createPublicLink')}
                </GlassButton>
              )}
            </div>
          ) : (
            <ul className="divide-y divide-[var(--fmkal-surface-divider)]">
              {publicLinks.map((link) => {
                const isBusy = busyId === link.id;
                const isCopied = copiedLinkId === link.id;
                const publicUrl = `${window.location.origin}/api/v1/public/${link.token}`;

                return (
                  <li
                    key={link.id}
                    className="py-3.5 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <div className="w-9 h-9 rounded-xl flex items-center justify-center bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)] shrink-0">
                        {link.isFileDrop ? (
                          <UploadCloud
                            size={17}
                            className="text-[var(--fmkal-glow-emerald)]"
                            aria-hidden="true"
                          />
                        ) : (
                          <Link2
                            size={17}
                            className="text-[var(--fmkal-glow-cyan)]"
                            aria-hidden="true"
                          />
                        )}
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-sm font-medium text-[var(--fmkal-text-primary)] truncate">
                            {link.resourceName}
                          </p>
                          {link.isFileDrop && (
                            <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]">
                              {t('sharing.fileDropMode')}
                            </span>
                          )}
                          {link.hasPassword && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--fmkal-accent-warning-soft)] text-[var(--fmkal-accent-warning)]">
                              <Lock size={10} aria-hidden="true" />
                              {t('sharing.passwordProtected')}
                            </span>
                          )}
                        </div>

                        <p className="mt-1 font-mono text-[11px] text-[var(--fmkal-text-muted)] truncate">
                          {publicUrl}
                        </p>

                        <p className="mt-1 text-xs text-[var(--fmkal-text-secondary)]">
                          {t('sharing.accessCount')}: {link.accessCount}
                          {link.expiresAt
                            ? ` · ${formatDateTime(link.expiresAt)}`
                            : ''}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <GlassButton
                        variant={isCopied ? 'emerald' : 'glass'}
                        size="sm"
                        onClick={() => void handleCopyPublicLink(link)}
                        leftIcon={
                          isCopied ? <Check size={13} /> : <Copy size={13} />
                        }
                      >
                        {isCopied
                          ? t('sharing.linkCopied')
                          : t('sharing.copyLink')}
                      </GlassButton>

                      <GlassButton
                        variant="danger"
                        size="sm"
                        loading={isBusy}
                        onClick={() => void handleRevokePublicLink(link.id)}
                        leftIcon={<Trash2 size={13} />}
                      >
                        {t('common.revoke')}
                      </GlassButton>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </AmbientGlowCard>
      ) : activeTab === 'device-shares' ? (
        /* TAB 4: DEVICE SHARES (v2) */
        <AmbientGlowCard glow="cyan" glowIntensity="subtle" padding="md">
          {deviceShares.length === 0 ? (
            <div className="flex flex-col items-center gap-3 py-10 text-center">
              <Laptop
                size={28}
                className="text-[var(--fmkal-text-muted)]"
                aria-hidden="true"
              />
              <p className="text-sm text-[var(--fmkal-text-secondary)]">
                {t('sharing.noDeviceShares')}
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-[var(--fmkal-surface-divider)]">
              {deviceShares.map((share) => {
                const copyKey = `device:${share.id}`;
                const isBusy = busyId === copyKey;
                const isCopied = copiedLinkId === copyKey;
                const shareUrl = `${window.location.origin}/?deviceShare=${share.token}`;

                return (
                  <li
                    key={share.id}
                    className="py-3.5 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <div className="w-9 h-9 rounded-xl flex items-center justify-center bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)] shrink-0">
                        <Laptop
                          size={17}
                          className="text-[var(--fmkal-glow-cyan)]"
                          aria-hidden="true"
                        />
                      </div>

                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="text-sm font-medium text-[var(--fmkal-text-primary)] truncate">
                            {share.fileName}
                          </p>
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-accent-electric)]">
                            {share.deviceName} / {share.rootLabel}
                          </span>
                          {share.hasPassword && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-[var(--fmkal-accent-warning-soft)] text-[var(--fmkal-accent-warning)]">
                              <Lock size={10} aria-hidden="true" />
                              {t('sharing.passwordProtected')}
                            </span>
                          )}
                        </div>

                        <p className="mt-1 font-mono text-[11px] text-[var(--fmkal-text-muted)] truncate">
                          {shareUrl}
                        </p>

                        <p className="mt-1 text-xs text-[var(--fmkal-text-secondary)]">
                          {t('sharing.downloadsLabel')}: {share.downloadCount}
                          {share.maxDownloads !== null
                            ? ` / ${share.maxDownloads}`
                            : ''}
                          {' · '}
                          {t('sharing.expiresLabel')}:{' '}
                          {share.expiresAt
                            ? formatDateTime(share.expiresAt)
                            : t('sharing.noExpiry')}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <GlassButton
                        variant={isCopied ? 'emerald' : 'glass'}
                        size="sm"
                        onClick={() => void handleCopyDeviceShareLink(share)}
                        leftIcon={
                          isCopied ? <Check size={13} /> : <Copy size={13} />
                        }
                      >
                        {isCopied
                          ? t('sharing.linkCopied')
                          : t('sharing.copyLink')}
                      </GlassButton>

                      <GlassButton
                        variant="danger"
                        size="sm"
                        loading={isBusy}
                        onClick={() => void handleRevokeDeviceShare(share.id)}
                        leftIcon={<Trash2 size={13} />}
                      >
                        {t('common.revoke')}
                      </GlassButton>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </AmbientGlowCard>
      ) : (
        /* TAB 5: CONTACTS */
        <div className="flex flex-col gap-4">
          {/* Privacy Note */}
          <div className="flex items-start gap-3 px-4 py-3 rounded-2xl border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-glass)] text-xs text-[var(--fmkal-text-secondary)]">
            <Shield
              size={16}
              className="text-[var(--fmkal-glow-cyan)] shrink-0 mt-0.5"
              aria-hidden="true"
            />
            <span>{t('sharing.privacyNote')}</span>
          </div>

          {/* Add Contact Form */}
          <AmbientGlowCard glow="blue" glowIntensity="subtle" padding="md">
            <form
              onSubmit={(event) => void handleAddContact(event)}
              className="flex flex-wrap items-end gap-3"
            >
              <div className="flex-1 min-w-[240px]">
                <GlassInput
                  label={t('sharing.addContact')}
                  placeholder={t('sharing.contactIdentifierPlaceholder')}
                  value={contactIdentifier}
                  onChange={(event) => setContactIdentifier(event.target.value)}
                  leftIcon={<UserPlus size={15} />}
                  required
                />
              </div>
              <GlassButton
                type="submit"
                variant="primary"
                size="md"
                loading={addingContact}
                leftIcon={<UserPlus size={15} />}
              >
                {t('sharing.addContact')}
              </GlassButton>
            </form>
          </AmbientGlowCard>

          {/* Contacts List */}
          <AmbientGlowCard glow="cyan" glowIntensity="subtle" padding="md">
            {contacts.length === 0 ? (
              <div className="flex flex-col items-center gap-3 py-10 text-center">
                <Users
                  size={28}
                  className="text-[var(--fmkal-text-muted)]"
                  aria-hidden="true"
                />
                <p className="text-sm text-[var(--fmkal-text-secondary)]">
                  {t('sharing.noContacts')}
                </p>
              </div>
            ) : (
              <ul className="divide-y divide-[var(--fmkal-surface-divider)]">
                {contacts.map((contact) => {
                  const isBusy = busyId === contact.id;
                  const statusLabel =
                    contact.status === 'ACCEPTED'
                      ? t('sharing.acceptedStatus')
                      : contact.status === 'BLOCKED'
                        ? t('sharing.blockedStatus')
                        : contact.direction === 'incoming'
                          ? t('sharing.pendingIncoming')
                          : t('sharing.pendingOutgoing');

                  const statusClass =
                    contact.status === 'ACCEPTED'
                      ? 'bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]'
                      : contact.status === 'BLOCKED'
                        ? 'bg-[var(--fmkal-accent-danger-soft)] text-[var(--fmkal-accent-danger)]'
                        : 'bg-[var(--fmkal-accent-warning-soft)] text-[var(--fmkal-accent-warning)]';

                  return (
                    <li
                      key={contact.id}
                      className="py-3 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-medium text-[var(--fmkal-text-primary)]">
                            {contact.displayName}
                          </span>
                          <span className="text-xs text-[var(--fmkal-text-muted)]">
                            @{contact.username}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${statusClass}`}
                          >
                            {statusLabel}
                          </span>
                        </div>
                        <p className="mt-0.5 text-[11px] text-[var(--fmkal-text-muted)]">
                          {formatDateTime(contact.createdAt)}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {contact.status === 'PENDING' &&
                          contact.direction === 'incoming' && (
                            <GlassButton
                              variant="emerald"
                              size="sm"
                              loading={isBusy}
                              onClick={() =>
                                void handleUpdateContact(contact.id, 'accept')
                              }
                              leftIcon={<CheckCircle2 size={13} />}
                            >
                              {t('sharing.acceptContact')}
                            </GlassButton>
                          )}

                        {contact.status !== 'BLOCKED' && (
                          <GlassButton
                            variant="ghost"
                            size="sm"
                            loading={isBusy}
                            onClick={() =>
                              void handleUpdateContact(contact.id, 'block')
                            }
                            leftIcon={<Ban size={13} />}
                          >
                            {t('sharing.blockContact')}
                          </GlassButton>
                        )}

                        <GlassButton
                          variant="danger"
                          size="sm"
                          loading={isBusy}
                          onClick={() => void handleRemoveContact(contact.id)}
                          leftIcon={<Trash2 size={13} />}
                        >
                          {t('sharing.removeContact')}
                        </GlassButton>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </AmbientGlowCard>
        </div>
      )}

      {/* Create Share ACL Modal */}
      <CyberGlassModal
        open={createShareOpen}
        onClose={() => setCreateShareOpen(false)}
        closeAriaLabel={t('common.close')}
        state={
          createShareError
            ? 'error'
            : createShareBusy
              ? 'verifying'
              : 'default'
        }
        maxWidth="md"
        headerIcon={<Share2 size={18} />}
        title={t('sharing.createShare')}
      >
        <form
          onSubmit={(event) => void handleSubmitCreateShare(event)}
          className="flex flex-col gap-4"
        >
          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-[var(--fmkal-text-secondary)]">
              {t('sharing.selectResource')}
            </label>
            <select
              value={shareResourceKey}
              onChange={(event) => setShareResourceKey(event.target.value)}
              required
              className="w-full rounded-xl px-3 py-2.5 text-sm bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)] focus:outline-none"
            >
              {resourceOptions.map((opt) => (
                <option key={opt.key} value={opt.key}>
                  {opt.type === 'folder' ? '📁 ' : '📄 '}
                  {opt.name}
                </option>
              ))}
            </select>
          </div>

          <GlassInput
            label={t('sharing.targetIdentifierLabel')}
            placeholder={t('sharing.targetIdentifierPlaceholder')}
            value={shareTargetIdentifier}
            onChange={(event) => setShareTargetIdentifier(event.target.value)}
            errorText={createShareError ?? undefined}
            required
          />

          {acceptedContacts.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {acceptedContacts.map((contact) => (
                <button
                  key={contact.id}
                  type="button"
                  onClick={() => setShareTargetIdentifier(`@${contact.username}`)}
                  className="px-2.5 py-1 rounded-full text-xs bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)] text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] hover:border-[var(--fmkal-border-strong)] cursor-pointer"
                >
                  @{contact.username}
                </button>
              ))}
            </div>
          )}

          <div className="flex flex-col gap-2">
            <span className="text-xs font-medium text-[var(--fmkal-text-secondary)]">
              {t('sharing.permissionsLabel')}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {ALL_PERMISSIONS.map((perm) => {
                const active = sharePermissions.includes(perm);
                return (
                  <button
                    key={perm}
                    type="button"
                    aria-pressed={active}
                    onClick={() =>
                      setSharePermissions((prev) =>
                        togglePermission(prev, perm),
                      )
                    }
                    className={`px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                      active
                        ? 'bg-[var(--fmkal-accent-electric-soft)] border-[var(--fmkal-accent-electric)] text-[var(--fmkal-accent-electric)]'
                        : 'bg-[var(--fmkal-surface-input)] border-[var(--fmkal-border-subtle)] text-[var(--fmkal-text-secondary)]'
                    }`}
                  >
                    {t(PERMISSION_LABEL_KEYS[perm])}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <GlassButton
              variant="ghost"
              size="sm"
              onClick={() => setCreateShareOpen(false)}
            >
              {t('common.cancel')}
            </GlassButton>
            <GlassButton
              type="submit"
              variant="primary"
              size="sm"
              loading={createShareBusy}
            >
              {t('sharing.createShare')}
            </GlassButton>
          </div>
        </form>
      </CyberGlassModal>

      {/* Edit Share Permissions Modal */}
      <CyberGlassModal
        open={editShareTarget !== null}
        onClose={() => setEditShareTarget(null)}
        closeAriaLabel={t('common.close')}
        state={
          editShareError ? 'error' : editShareBusy ? 'verifying' : 'default'
        }
        maxWidth="sm"
        headerIcon={<Pencil size={18} />}
        title={t('sharing.permissionsLabel')}
        subtitle={editShareTarget?.resourceName}
      >
        <form
          onSubmit={(event) => void handleSubmitEditShare(event)}
          className="flex flex-col gap-4"
        >
          {editShareError && (
            <p className="text-xs text-[var(--fmkal-accent-danger)]">
              {editShareError}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {ALL_PERMISSIONS.map((perm) => {
              const active = editSharePerms.includes(perm);
              return (
                <button
                  key={perm}
                  type="button"
                  aria-pressed={active}
                  onClick={() =>
                    setEditSharePerms((prev) => togglePermission(prev, perm))
                  }
                  className={`px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors cursor-pointer ${
                    active
                      ? 'bg-[var(--fmkal-accent-electric-soft)] border-[var(--fmkal-accent-electric)] text-[var(--fmkal-accent-electric)]'
                      : 'bg-[var(--fmkal-surface-input)] border-[var(--fmkal-border-subtle)] text-[var(--fmkal-text-secondary)]'
                  }`}
                >
                  {t(PERMISSION_LABEL_KEYS[perm])}
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <GlassButton
              variant="ghost"
              size="sm"
              onClick={() => setEditShareTarget(null)}
            >
              {t('common.cancel')}
            </GlassButton>
            <GlassButton
              type="submit"
              variant="primary"
              size="sm"
              loading={editShareBusy}
            >
              {t('common.save')}
            </GlassButton>
          </div>
        </form>
      </CyberGlassModal>

      {/* Create Public Link / File Drop Modal */}
      <CyberGlassModal
        open={createLinkOpen}
        onClose={() => setCreateLinkOpen(false)}
        closeAriaLabel={t('common.close')}
        state={
          createLinkError ? 'error' : createLinkBusy ? 'verifying' : 'default'
        }
        maxWidth="md"
        headerIcon={<Link2 size={18} />}
        title={t('sharing.createPublicLink')}
      >
        <form
          onSubmit={(event) => void handleSubmitCreateLink(event)}
          className="flex flex-col gap-4"
        >
          <label className="flex items-center gap-2.5 text-xs font-medium text-[var(--fmkal-text-primary)] cursor-pointer">
            <input
              type="checkbox"
              checked={linkIsFileDrop}
              onChange={(event) => handleToggleFileDrop(event.target.checked)}
              className="h-4 w-4 rounded accent-[var(--fmkal-accent-emerald)]"
            />
            <span>{t('sharing.fileDropMode')}</span>
          </label>

          <div className="flex flex-col gap-1.5">
            <label className="text-xs font-medium text-[var(--fmkal-text-secondary)]">
              {t('sharing.selectResource')}
            </label>
            <select
              value={linkResourceKey}
              onChange={(event) => setLinkResourceKey(event.target.value)}
              required
              className="w-full rounded-xl px-3 py-2.5 text-sm bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)] focus:outline-none"
            >
              {publicLinkResourceOptions.map((opt) => (
                <option key={opt.key} value={opt.key}>
                  {opt.type === 'folder' ? '📁 ' : '📄 '}
                  {opt.name}
                </option>
              ))}
            </select>
          </div>

          {!linkIsFileDrop && (
            <label className="flex items-center gap-2.5 text-xs font-medium text-[var(--fmkal-text-primary)] cursor-pointer">
              <input
                type="checkbox"
                checked={linkAllowDownload}
                onChange={(event) => setLinkAllowDownload(event.target.checked)}
                className="h-4 w-4 rounded accent-[var(--fmkal-accent-electric)]"
              />
              <span>{t('sharing.allowDownload')}</span>
            </label>
          )}

          <GlassInput
            type="password"
            label={t('sharing.linkPasswordOptional')}
            value={linkPassword}
            onChange={(event) => setLinkPassword(event.target.value)}
          />

          <GlassInput
            type="datetime-local"
            label={t('sharing.expiresAtOptional')}
            value={linkExpiresAt}
            onChange={(event) => setLinkExpiresAt(event.target.value)}
            errorText={createLinkError ?? undefined}
          />

          <div className="flex items-center justify-end gap-2 pt-2">
            <GlassButton
              variant="ghost"
              size="sm"
              onClick={() => setCreateLinkOpen(false)}
            >
              {t('common.cancel')}
            </GlassButton>
            <GlassButton
              type="submit"
              variant="primary"
              size="sm"
              loading={createLinkBusy}
              disabled={publicLinkResourceOptions.length === 0}
            >
              {t('sharing.createPublicLink')}
            </GlassButton>
          </div>
        </form>
      </CyberGlassModal>

      {/* Comments Modal */}
      <CyberGlassModal
        open={commentsTarget !== null}
        onClose={() => setCommentsTarget(null)}
        closeAriaLabel={t('common.close')}
        state={commentsError ? 'error' : 'default'}
        maxWidth="md"
        headerIcon={<MessageSquare size={18} />}
        title={t('sharing.commentsTitle')}
        subtitle={commentsTarget?.resourceName}
      >
        <div className="flex flex-col gap-4">
          {commentsError && (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-xl px-3 py-2 text-xs bg-[var(--fmkal-accent-danger-soft)] text-[var(--fmkal-accent-danger)]"
            >
              <AlertTriangle size={14} aria-hidden="true" />
              <span>{commentsError}</span>
            </div>
          )}

          <div className="max-h-64 overflow-y-auto flex flex-col gap-2 pr-1">
            {commentsLoading ? (
              <div className="flex items-center justify-center gap-2 py-8 text-xs text-[var(--fmkal-text-secondary)]">
                <Loader2 size={15} className="animate-spin" aria-hidden="true" />
                <span>{t('common.loading')}</span>
              </div>
            ) : comments.length === 0 ? (
              <p className="py-6 text-center text-xs text-[var(--fmkal-text-secondary)]">
                {t('sharing.noComments')}
              </p>
            ) : (
              comments.map((comment) => {
                const isOwn = comment.authorId === user?.id;
                return (
                  <div
                    key={comment.id}
                    className="rounded-xl p-3 bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-xs font-semibold text-[var(--fmkal-text-primary)] truncate">
                          {comment.authorDisplayName}
                        </span>
                        <span className="text-[11px] text-[var(--fmkal-text-muted)]">
                          @{comment.authorUsername}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="text-[11px] text-[var(--fmkal-text-muted)]">
                          {formatDateTime(comment.createdAt)}
                        </span>
                        {isOwn && (
                          <button
                            type="button"
                            disabled={busyId === comment.id}
                            onClick={() => void handleDeleteComment(comment.id)}
                            aria-label={t('common.revoke')}
                            className="p-1 rounded-md text-[var(--fmkal-text-muted)] hover:text-[var(--fmkal-accent-danger)] cursor-pointer"
                          >
                            <Trash2 size={12} aria-hidden="true" />
                          </button>
                        )}
                      </div>
                    </div>
                    <p className="mt-1.5 text-xs text-[var(--fmkal-text-primary)] whitespace-pre-wrap break-words">
                      {comment.content}
                    </p>
                  </div>
                );
              })
            )}
          </div>

          <form
            onSubmit={(event) => void handlePostComment(event)}
            className="flex items-center gap-2 pt-2 border-t border-[var(--fmkal-surface-divider)]"
          >
            <div className="flex-1">
              <GlassInput
                size="sm"
                placeholder={t('sharing.addCommentPlaceholder')}
                value={newCommentText}
                onChange={(event) => setNewCommentText(event.target.value)}
                required
              />
            </div>
            <GlassButton
              type="submit"
              variant="primary"
              size="sm"
              loading={postingComment}
              leftIcon={<Send size={13} />}
            >
              {t('sharing.postComment')}
            </GlassButton>
          </form>
        </div>
      </CyberGlassModal>
    </div>
  );
}
