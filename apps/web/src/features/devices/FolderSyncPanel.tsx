import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  ArrowDownLeft,
  ArrowLeftRight,
  ArrowUpRight,
  Clock,
  Folder,
  FolderSync,
  HardDrive,
  Laptop,
  Loader2,
  Lock,
  Plus,
  RefreshCw,
  Shield,
  Trash2,
  X,
} from 'lucide-react';
import {
  DeviceStatus,
  SyncConflictPolicy,
  SyncDirection,
} from '@fmkal/shared';
import type {
  DeviceAllowedRootDto,
  StorageDeviceDto,
  SyncGroupDto,
  SyncGroupMemberDto,
} from '@fmkal/shared';
import {
  AmbientGlowCard,
  GlassButton,
  GlassInput,
  useToast,
} from '../../design-system';
import { isApiError } from '../../lib/apiClient';
import {
  addSyncGroupMember,
  createSyncGroup,
  deleteSyncGroup,
  listSyncGroups,
  removeSyncGroupMember,
  runSyncGroup,
} from './devicesApi';

export interface FolderSyncPanelProps {
  readonly devices: readonly StorageDeviceDto[];
  readonly isDemo: boolean;
  readonly refreshSignal?: number;
}

interface AddMemberFormState {
  readonly open: boolean;
  readonly deviceId: string;
  readonly rootId: string;
  readonly subfolderPath: string;
  readonly direction: SyncDirection;
}

const DEFAULT_ADD_MEMBER_FORM: AddMemberFormState = {
  open: false,
  deviceId: '',
  rootId: '',
  subfolderPath: '',
  direction: SyncDirection.BIDIRECTIONAL,
};

function formatSyncTime(iso: string | null | undefined, locale: string): string {
  if (!iso) {
    return '';
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  return date.toLocaleString(locale, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function normalizeSubfolderDisplay(raw: string | null | undefined): string {
  const trimmed = (raw ?? '').trim().replace(/^\/+|\/+$/g, '');
  return trimmed ? `/${trimmed}` : '';
}

export function FolderSyncPanel({
  devices,
  isDemo,
  refreshSignal = 0,
}: FolderSyncPanelProps) {
  const { t, i18n } = useTranslation();
  const { showToast } = useToast();
  const requestIdRef = useRef<number>(0);

  const [groups, setGroups] = useState<SyncGroupDto[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  // Create group form state
  const [createOpen, setCreateOpen] = useState<boolean>(false);
  const [newGroupName, setNewGroupName] = useState<string>('');
  const [newConflictPolicy, setNewConflictPolicy] =
    useState<SyncConflictPolicy>(SyncConflictPolicy.KEEP_BOTH);
  const [creatingGroup, setCreatingGroup] = useState<boolean>(false);

  // Per-group busy states
  const [runningGroupIds, setRunningGroupIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [deletingGroupIds, setDeletingGroupIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [addingMemberGroupIds, setAddingMemberGroupIds] = useState<
    ReadonlySet<string>
  >(() => new Set());
  const [removingMemberIds, setRemovingMemberIds] = useState<
    ReadonlySet<string>
  >(() => new Set());

  // Per-group inline Add Member form state
  const [memberForms, setMemberForms] = useState<
    Record<string, AddMemberFormState>
  >({});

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

  // Non-revoked devices eligible to join sync groups
  const eligibleDevices = useMemo(
    () => devices.filter((d) => d.status !== DeviceStatus.REVOKED),
    [devices],
  );

  // Live device status lookup for accurate online/offline indicators
  const deviceStatusById = useMemo(() => {
    const map = new Map<string, DeviceStatus>();
    for (const d of devices) {
      map.set(d.id, d.status);
    }
    return map;
  }, [devices]);

  const loadGroups = useCallback(
    async (isManualRefresh = false): Promise<void> => {
      const reqId = ++requestIdRef.current;
      if (isManualRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setErrorBanner(null);
      try {
        const list = await listSyncGroups();
        if (reqId !== requestIdRef.current) {
          return;
        }
        setGroups(list);
      } catch (error: unknown) {
        if (reqId !== requestIdRef.current) {
          return;
        }
        setErrorBanner(resolveError(error));
      } finally {
        if (reqId === requestIdRef.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [resolveError],
  );

  useEffect(() => {
    void loadGroups(refreshSignal > 0);
  }, [loadGroups, refreshSignal]);

  const toggleSetId = (
    setter: React.Dispatch<React.SetStateAction<ReadonlySet<string>>>,
    id: string,
    active: boolean,
  ): void => {
    setter((prev) => {
      const next = new Set(prev);
      if (active) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
  };

  const replaceGroup = useCallback((updated: SyncGroupDto): void => {
    setGroups((prev) =>
      prev.map((item) => (item.id === updated.id ? updated : item)),
    );
  }, []);

  const getMemberForm = (groupId: string): AddMemberFormState =>
    memberForms[groupId] ?? DEFAULT_ADD_MEMBER_FORM;

  const updateMemberForm = (
    groupId: string,
    patch: Partial<AddMemberFormState>,
  ): void => {
    setMemberForms((prev) => {
      const current = prev[groupId] ?? DEFAULT_ADD_MEMBER_FORM;
      return {
        ...prev,
        [groupId]: { ...current, ...patch },
      };
    });
  };

  const openMemberForm = (groupId: string): void => {
    const current = getMemberForm(groupId);
    if (current.open) {
      updateMemberForm(groupId, { open: false });
      return;
    }
    const defaultDevice = eligibleDevices[0];
    const defaultRoot = defaultDevice?.allowedRoots.find((r) => r.isActive);
    updateMemberForm(groupId, {
      open: true,
      deviceId: current.deviceId || defaultDevice?.id || '',
      rootId: current.rootId || defaultRoot?.id || '',
      subfolderPath: current.subfolderPath,
      direction: current.direction,
    });
  };

  const handleSelectMemberDevice = (
    groupId: string,
    deviceId: string,
  ): void => {
    const targetDevice = eligibleDevices.find((d) => d.id === deviceId);
    const firstActiveRoot = targetDevice?.allowedRoots.find((r) => r.isActive);
    updateMemberForm(groupId, {
      deviceId,
      rootId: firstActiveRoot?.id ?? '',
    });
  };

  const handleCreateGroup = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (isDemo) {
      showToast('info', t('devices.demoRestricted'));
      return;
    }
    const trimmed = newGroupName.trim();
    if (!trimmed) {
      return;
    }
    setCreatingGroup(true);
    setErrorBanner(null);
    try {
      const created = await createSyncGroup({
        name: trimmed,
        conflictPolicy: newConflictPolicy,
      });
      setGroups((prev) => [created, ...prev]);
      setNewGroupName('');
      setNewConflictPolicy(SyncConflictPolicy.KEEP_BOTH);
      setCreateOpen(false);
      showToast('success', t('devices.sync.groupCreatedToast'));
    } catch (error: unknown) {
      const msg = resolveError(error);
      setErrorBanner(msg);
      showToast('error', msg);
    } finally {
      setCreatingGroup(false);
    }
  };

  const handleDeleteGroup = async (group: SyncGroupDto): Promise<void> => {
    if (isDemo) {
      return;
    }
    toggleSetId(setDeletingGroupIds, group.id, true);
    setErrorBanner(null);
    try {
      await deleteSyncGroup(group.id);
      setGroups((prev) => prev.filter((item) => item.id !== group.id));
      showToast('success', t('devices.sync.groupDeletedToast'));
    } catch (error: unknown) {
      const msg = resolveError(error);
      setErrorBanner(msg);
      showToast('error', msg);
    } finally {
      toggleSetId(setDeletingGroupIds, group.id, false);
    }
  };

  const handleRunSync = async (group: SyncGroupDto): Promise<void> => {
    if (isDemo) {
      showToast('info', t('devices.demoRestricted'));
      return;
    }
    toggleSetId(setRunningGroupIds, group.id, true);
    setErrorBanner(null);
    try {
      const result = await runSyncGroup(group.id);
      setGroups((prev) =>
        prev.map((item) =>
          item.id === group.id
            ? { ...item, lastSyncedAt: result.syncedAt }
            : item,
        ),
      );
      if (result.errors.length > 0) {
        showToast(
          'error',
          t('devices.sync.syncResultWithErrorsToast', {
            transferred: result.filesTransferred,
            conflicts: result.conflictsCreated,
            skipped: result.skippedOfflineDevices,
            errors: result.errors.length,
          }),
        );
      } else {
        showToast(
          'success',
          t('devices.sync.syncResultToast', {
            transferred: result.filesTransferred,
            conflicts: result.conflictsCreated,
            skipped: result.skippedOfflineDevices,
          }),
        );
      }
      void loadGroups(true);
    } catch (error: unknown) {
      const msg = resolveError(error);
      setErrorBanner(msg);
      showToast('error', msg);
    } finally {
      toggleSetId(setRunningGroupIds, group.id, false);
    }
  };

  const handleAddMember = async (
    event: FormEvent<HTMLFormElement>,
    group: SyncGroupDto,
  ): Promise<void> => {
    event.preventDefault();
    if (isDemo) {
      return;
    }
    const form = getMemberForm(group.id);
    if (!form.deviceId || !form.rootId) {
      return;
    }

    const selectedDevice = eligibleDevices.find((d) => d.id === form.deviceId);
    const selectedRoot = selectedDevice?.allowedRoots.find(
      (r) => r.id === form.rootId && r.isActive,
    );
    if (!selectedRoot) {
      return;
    }
    if (selectedRoot.isReadOnly && form.direction !== SyncDirection.SEND_ONLY) {
      return;
    }

    toggleSetId(setAddingMemberGroupIds, group.id, true);
    setErrorBanner(null);
    try {
      const normalizedSub = form.subfolderPath
        .trim()
        .replace(/^\/+|\/+$/g, '');
      const updated = await addSyncGroupMember(group.id, {
        deviceId: form.deviceId,
        rootId: form.rootId,
        subfolderPath: normalizedSub || undefined,
        direction: form.direction,
      });
      replaceGroup(updated);
      updateMemberForm(group.id, {
        open: false,
        subfolderPath: '',
        direction: SyncDirection.BIDIRECTIONAL,
      });
      showToast('success', t('devices.sync.memberAddedToast'));
    } catch (error: unknown) {
      const msg = resolveError(error);
      setErrorBanner(msg);
      showToast('error', msg);
    } finally {
      toggleSetId(setAddingMemberGroupIds, group.id, false);
    }
  };

  const handleRemoveMember = async (
    group: SyncGroupDto,
    member: SyncGroupMemberDto,
  ): Promise<void> => {
    if (isDemo) {
      return;
    }
    toggleSetId(setRemovingMemberIds, member.id, true);
    setErrorBanner(null);
    try {
      const updated = await removeSyncGroupMember(group.id, member.id);
      replaceGroup(updated);
      showToast('success', t('devices.sync.memberRemovedToast'));
    } catch (error: unknown) {
      const msg = resolveError(error);
      setErrorBanner(msg);
      showToast('error', msg);
    } finally {
      toggleSetId(setRemovingMemberIds, member.id, false);
    }
  };

  const renderPolicyPill = (policy: SyncConflictPolicy) => {
    if (policy === SyncConflictPolicy.KEEP_BOTH) {
      return (
        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border border-[var(--fmkal-accent-emerald)]/40 bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)] shrink-0">
          <Shield size={11} aria-hidden="true" />
          {t('devices.sync.policyKeepBoth')}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border border-[var(--fmkal-accent-warning)]/40 bg-[var(--fmkal-accent-warning-soft)] text-[var(--fmkal-accent-warning)] shrink-0">
        <Clock size={11} aria-hidden="true" />
        {t('devices.sync.policyNewestWins')}
      </span>
    );
  };

  const renderDirectionPill = (direction: SyncDirection) => {
    switch (direction) {
      case SyncDirection.BIDIRECTIONAL:
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border border-[var(--fmkal-accent-electric)]/35 bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-accent-electric)] shrink-0">
            <ArrowLeftRight size={11} aria-hidden="true" />
            {t('devices.sync.directionBidirectional')}
          </span>
        );
      case SyncDirection.SEND_ONLY:
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border border-[var(--fmkal-glow-blue)]/35 bg-[var(--fmkal-glow-blue-soft)] text-[var(--fmkal-glow-blue)] shrink-0">
            <ArrowUpRight size={11} aria-hidden="true" />
            {t('devices.sync.directionSendOnly')}
          </span>
        );
      case SyncDirection.RECEIVE_ONLY:
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border border-[var(--fmkal-accent-emerald)]/35 bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)] shrink-0">
            <ArrowDownLeft size={11} aria-hidden="true" />
            {t('devices.sync.directionReceiveOnly')}
          </span>
        );
    }
  };

  return (
    <AmbientGlowCard glow="teal" glowIntensity="subtle" padding="lg">
      <div className="flex flex-col gap-4">
        {/* Header */}
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="flex items-center justify-center w-10 h-10 rounded-xl bg-[var(--fmkal-glow-teal-soft)] border border-[var(--fmkal-glow-teal)]/35 text-[var(--fmkal-glow-teal)] shrink-0">
              <FolderSync size={20} aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2 className="text-base md:text-lg font-bold tracking-tight text-[var(--fmkal-text-primary)]">
                {t('devices.sync.title')}
              </h2>
              <p className="mt-0.5 text-xs sm:text-sm text-[var(--fmkal-text-secondary)]">
                {t('devices.sync.subtitle')}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <GlassButton
              variant="glass"
              size="sm"
              loading={refreshing}
              disabled={loading}
              onClick={() => void loadGroups(true)}
              leftIcon={<RefreshCw size={14} aria-hidden="true" />}
            >
              {t('devices.refresh')}
            </GlassButton>

            <GlassButton
              variant="primary"
              size="sm"
              disabled={isDemo}
              onClick={() => setCreateOpen((prev) => !prev)}
              leftIcon={
                createOpen ? (
                  <X size={14} aria-hidden="true" />
                ) : (
                  <Plus size={14} aria-hidden="true" />
                )
              }
            >
              {createOpen ? t('common.cancel') : t('devices.sync.newGroup')}
            </GlassButton>
          </div>
        </div>

        {/* Create New Sync Group Form */}
        {createOpen && (
          <form
            onSubmit={(e) => void handleCreateGroup(e)}
            className="rounded-2xl p-4 border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)]/75 flex flex-col gap-3.5"
          >
            <div className="text-xs font-semibold uppercase tracking-wider text-[var(--fmkal-text-secondary)]">
              {t('devices.sync.createGroupTitle')}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              <GlassInput
                label={t('devices.sync.groupNameLabel')}
                placeholder={t('devices.sync.groupNamePlaceholder')}
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                size="sm"
                required
                maxLength={80}
              />

              <div className="fmkal-field">
                <label
                  htmlFor="sync-conflict-policy-select"
                  className="fmkal-field__label"
                >
                  {t('devices.sync.conflictPolicyLabel')}
                </label>
                <div className="fmkal-input-wrap fmkal-input-wrap--sm">
                  <select
                    id="sync-conflict-policy-select"
                    value={newConflictPolicy}
                    onChange={(e) =>
                      setNewConflictPolicy(
                        e.target.value as SyncConflictPolicy,
                      )
                    }
                    className="fmkal-input bg-transparent cursor-pointer"
                  >
                    <option
                      value={SyncConflictPolicy.KEEP_BOTH}
                      className="bg-[var(--fmkal-bg-base)] text-[var(--fmkal-text-primary)]"
                    >
                      {t('devices.sync.policyKeepBoth')}
                    </option>
                    <option
                      value={SyncConflictPolicy.NEWEST_WINS}
                      className="bg-[var(--fmkal-bg-base)] text-[var(--fmkal-text-primary)]"
                    >
                      {t('devices.sync.policyNewestWins')}
                    </option>
                  </select>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <GlassButton
                variant="ghost"
                size="sm"
                onClick={() => setCreateOpen(false)}
                disabled={creatingGroup}
              >
                {t('common.cancel')}
              </GlassButton>
              <GlassButton
                type="submit"
                variant="emerald"
                size="sm"
                loading={creatingGroup}
                disabled={!newGroupName.trim() || isDemo}
                leftIcon={<Plus size={14} aria-hidden="true" />}
              >
                {t('devices.sync.createButton')}
              </GlassButton>
            </div>
          </form>
        )}

        {/* Error Banner */}
        {errorBanner && (
          <div
            role="alert"
            className="flex items-center justify-between gap-2.5 rounded-xl px-3.5 py-2.5 border border-[var(--fmkal-accent-danger)]/40 bg-[var(--fmkal-accent-danger-soft)] text-xs text-[var(--fmkal-text-primary)]"
          >
            <span className="inline-flex items-center gap-2 min-w-0">
              <AlertTriangle
                size={14}
                className="text-[var(--fmkal-accent-danger)] shrink-0"
                aria-hidden="true"
              />
              <span className="truncate">{errorBanner}</span>
            </span>
            <button
              type="button"
              onClick={() => setErrorBanner(null)}
              aria-label={t('common.close')}
              className="p-0.5 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] cursor-pointer shrink-0"
            >
              <X size={14} aria-hidden="true" />
            </button>
          </div>
        )}

        {/* Body: Loading / Empty / Group Cards */}
        {loading ? (
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-[var(--fmkal-text-secondary)]">
            <Loader2
              size={16}
              className="animate-spin text-[var(--fmkal-accent-electric)]"
              aria-hidden="true"
            />
            <span>{t('common.loading')}</span>
          </div>
        ) : groups.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)]/45 px-6 py-8 flex flex-col items-center justify-center text-center gap-3">
            <div className="w-12 h-12 rounded-2xl flex items-center justify-center bg-[var(--fmkal-surface-glass)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-glow-teal)]">
              <FolderSync size={24} aria-hidden="true" />
            </div>
            <div className="max-w-md">
              <h3 className="text-sm sm:text-base font-semibold text-[var(--fmkal-text-primary)]">
                {t('devices.sync.emptyTitle')}
              </h3>
              <p className="mt-1 text-xs sm:text-sm text-[var(--fmkal-text-secondary)]">
                {t('devices.sync.emptyDesc')}
              </p>
            </div>
            {!createOpen && (
              <GlassButton
                variant="emerald"
                size="sm"
                disabled={isDemo}
                onClick={() => setCreateOpen(true)}
                leftIcon={<Plus size={14} aria-hidden="true" />}
              >
                {t('devices.sync.createFirstGroup')}
              </GlassButton>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
            {groups.map((group) => {
              const isRunning = runningGroupIds.has(group.id);
              const isDeleting = deletingGroupIds.has(group.id);
              const isAddingMember = addingMemberGroupIds.has(group.id);
              const addForm = getMemberForm(group.id);

              const selectedDevice = eligibleDevices.find(
                (d) => d.id === addForm.deviceId,
              );
              const activeRoots: readonly DeviceAllowedRootDto[] =
                selectedDevice?.allowedRoots.filter((r) => r.isActive) ?? [];
              const selectedRoot = activeRoots.find(
                (r) => r.id === addForm.rootId,
              );
              const isReadOnlyBlocked = Boolean(
                selectedRoot?.isReadOnly &&
                  addForm.direction !== SyncDirection.SEND_ONLY,
              );
              const canSubmitMember =
                !isDemo &&
                Boolean(addForm.deviceId) &&
                Boolean(addForm.rootId) &&
                Boolean(selectedRoot) &&
                !isReadOnlyBlocked;

              const canRunSync =
                !isDemo && group.members.length >= 2 && !isDeleting;

              return (
                <AmbientGlowCard
                  key={group.id}
                  glow={group.members.length >= 2 ? 'emerald' : 'silver'}
                  glowIntensity="subtle"
                  padding="md"
                >
                  <div className="flex flex-col gap-3.5">
                    {/* Group Header */}
                    <div className="flex flex-wrap items-start justify-between gap-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-sm sm:text-base font-bold text-[var(--fmkal-text-primary)] truncate">
                            {group.name}
                          </h3>
                          {renderPolicyPill(group.conflictPolicy)}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-[var(--fmkal-text-muted)]">
                          <span className="inline-flex items-center gap-1">
                            <Clock size={11} aria-hidden="true" />
                            {group.lastSyncedAt
                              ? t('devices.sync.lastSynced', {
                                  time: formatSyncTime(
                                    group.lastSyncedAt,
                                    i18n.language,
                                  ),
                                })
                              : t('devices.sync.neverSynced')}
                          </span>
                          <span>
                            {t('devices.sync.membersCount', {
                              count: group.members.length,
                            })}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-1.5 shrink-0">
                        <GlassButton
                          variant="emerald"
                          size="sm"
                          loading={isRunning}
                          disabled={!canRunSync}
                          title={
                            group.members.length < 2
                              ? t('devices.sync.needTwoMembersHint')
                              : undefined
                          }
                          onClick={() => void handleRunSync(group)}
                          leftIcon={<RefreshCw size={13} aria-hidden="true" />}
                        >
                          {isRunning
                            ? t('devices.sync.syncing')
                            : t('devices.sync.syncNow')}
                        </GlassButton>

                        <GlassButton
                          variant="danger"
                          size="sm"
                          loading={isDeleting}
                          disabled={isDemo || isRunning}
                          onClick={() => void handleDeleteGroup(group)}
                          aria-label={t('devices.sync.deleteGroup')}
                          title={t('devices.sync.deleteGroup')}
                          leftIcon={<Trash2 size={13} aria-hidden="true" />}
                        />
                      </div>
                    </div>

                    {/* Member List */}
                    <div className="flex flex-col gap-2">
                      {group.members.length === 0 ? (
                        <div className="rounded-xl px-3 py-3 border border-dashed border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)]/40 text-xs text-[var(--fmkal-text-muted)] text-center">
                          {t('devices.sync.noMembers')}
                        </div>
                      ) : (
                        <ul className="flex flex-col gap-1.5">
                          {group.members.map((member) => {
                            const liveStatus =
                              deviceStatusById.get(member.deviceId) ??
                              member.deviceStatus;
                            const isOnline = liveStatus === DeviceStatus.ONLINE;
                            const isRemoving = removingMemberIds.has(member.id);
                            const subfolderDisplay = normalizeSubfolderDisplay(
                              member.subfolderPath,
                            );

                            return (
                              <li
                                key={member.id}
                                className="flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-2 border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)]/70 hover:bg-[var(--fmkal-surface-pill-hover)]/50 transition-colors"
                              >
                                <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1">
                                  {/* Live Online / Offline Dot */}
                                  <span
                                    className={`w-2 h-2 rounded-full shrink-0 ${
                                      isOnline
                                        ? 'bg-[var(--fmkal-accent-emerald)] shadow-[0_0_8px_var(--fmkal-accent-emerald)]'
                                        : 'bg-[var(--fmkal-text-muted)]/60'
                                    }`}
                                    title={
                                      isOnline
                                        ? t('devices.statusOnline')
                                        : t('devices.statusOffline')
                                    }
                                    aria-label={
                                      isOnline
                                        ? t('devices.statusOnline')
                                        : t('devices.statusOffline')
                                    }
                                  />

                                  <div className="flex flex-wrap items-center gap-1.5 min-w-0 text-xs">
                                    <span className="inline-flex items-center gap-1 font-semibold text-[var(--fmkal-text-primary)] truncate max-w-[150px]">
                                      <Laptop
                                        size={12}
                                        className="text-[var(--fmkal-text-secondary)] shrink-0"
                                        aria-hidden="true"
                                      />
                                      <span className="truncate">
                                        {member.deviceName}
                                      </span>
                                    </span>

                                    <span className="text-[var(--fmkal-text-muted)]">
                                      /
                                    </span>

                                    <span className="inline-flex items-center gap-1 text-[var(--fmkal-accent-electric)] font-medium truncate max-w-[140px]">
                                      <HardDrive
                                        size={11}
                                        className="shrink-0"
                                        aria-hidden="true"
                                      />
                                      <span className="truncate">
                                        {member.rootLabel}
                                      </span>
                                    </span>

                                    {subfolderDisplay && (
                                      <span
                                        className="inline-flex items-center gap-1 font-mono text-[11px] text-[var(--fmkal-text-secondary)] truncate max-w-[160px]"
                                        title={subfolderDisplay}
                                      >
                                        <Folder
                                          size={11}
                                          className="shrink-0"
                                          aria-hidden="true"
                                        />
                                        <span className="truncate">
                                          {subfolderDisplay}
                                        </span>
                                      </span>
                                    )}

                                    {member.isReadOnly && (
                                      <span
                                        className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md text-[10px] font-medium border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-glass)] text-[var(--fmkal-text-muted)]"
                                        title={t('devices.readOnly')}
                                      >
                                        <Lock size={10} aria-hidden="true" />
                                      </span>
                                    )}
                                  </div>
                                </div>

                                <div className="flex items-center gap-1.5 shrink-0">
                                  {renderDirectionPill(member.direction)}

                                  <button
                                    type="button"
                                    disabled={isDemo || isRemoving || isRunning}
                                    onClick={() =>
                                      void handleRemoveMember(group, member)
                                    }
                                    aria-label={t('devices.sync.removeMember')}
                                    title={t('devices.sync.removeMember')}
                                    className="inline-flex items-center justify-center w-7 h-7 rounded-lg border border-transparent text-[var(--fmkal-text-muted)] hover:text-[var(--fmkal-accent-danger)] hover:bg-[var(--fmkal-accent-danger-soft)] hover:border-[var(--fmkal-accent-danger)]/30 transition-colors disabled:opacity-40 cursor-pointer"
                                  >
                                    {isRemoving ? (
                                      <Loader2
                                        size={13}
                                        className="animate-spin"
                                        aria-hidden="true"
                                      />
                                    ) : (
                                      <X size={13} aria-hidden="true" />
                                    )}
                                  </button>
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>

                    {/* Inline Add Member Toggle & Form */}
                    <div className="pt-2 border-t border-[var(--fmkal-surface-divider)]">
                      {!addForm.open ? (
                        <GlassButton
                          variant="glass"
                          size="sm"
                          disabled={isDemo || eligibleDevices.length === 0}
                          title={
                            eligibleDevices.length === 0
                              ? t('devices.sync.noEligibleDevices')
                              : undefined
                          }
                          onClick={() => openMemberForm(group.id)}
                          leftIcon={<Plus size={13} aria-hidden="true" />}
                        >
                          {t('devices.sync.addMemberToggle')}
                        </GlassButton>
                      ) : (
                        <form
                          onSubmit={(e) => void handleAddMember(e, group)}
                          className="rounded-xl p-3 border border-[var(--fmkal-border-glass)] bg-[var(--fmkal-surface-input)]/65 flex flex-col gap-3"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold text-[var(--fmkal-text-primary)]">
                              {t('devices.sync.addMemberToggle')}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                updateMemberForm(group.id, { open: false })
                              }
                              aria-label={t('common.close')}
                              className="p-0.5 rounded-lg text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] cursor-pointer"
                            >
                              <X size={14} aria-hidden="true" />
                            </button>
                          </div>

                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                            {/* Device Select */}
                            <div className="fmkal-field">
                              <label
                                htmlFor={`sync-device-${group.id}`}
                                className="fmkal-field__label"
                              >
                                {t('devices.sync.deviceLabel')}
                              </label>
                              <div className="fmkal-input-wrap fmkal-input-wrap--sm">
                                <select
                                  id={`sync-device-${group.id}`}
                                  value={addForm.deviceId}
                                  onChange={(e) =>
                                    handleSelectMemberDevice(
                                      group.id,
                                      e.target.value,
                                    )
                                  }
                                  required
                                  className="fmkal-input bg-transparent cursor-pointer"
                                >
                                  <option
                                    value=""
                                    className="bg-[var(--fmkal-bg-base)] text-[var(--fmkal-text-primary)]"
                                  >
                                    {t('devices.sync.selectDevice')}
                                  </option>
                                  {eligibleDevices.map((d) => (
                                    <option
                                      key={d.id}
                                      value={d.id}
                                      className="bg-[var(--fmkal-bg-base)] text-[var(--fmkal-text-primary)]"
                                    >
                                      {d.name} (
                                      {d.status === DeviceStatus.ONLINE
                                        ? t('devices.statusOnline')
                                        : t('devices.statusOffline')}
                                      )
                                    </option>
                                  ))}
                                </select>
                              </div>
                            </div>

                            {/* Root Select */}
                            <div className="fmkal-field">
                              <label
                                htmlFor={`sync-root-${group.id}`}
                                className="fmkal-field__label"
                              >
                                {t('devices.sync.rootLabel')}
                              </label>
                              <div className="fmkal-input-wrap fmkal-input-wrap--sm">
                                <select
                                  id={`sync-root-${group.id}`}
                                  value={addForm.rootId}
                                  onChange={(e) =>
                                    updateMemberForm(group.id, {
                                      rootId: e.target.value,
                                    })
                                  }
                                  required
                                  disabled={activeRoots.length === 0}
                                  className="fmkal-input bg-transparent cursor-pointer disabled:opacity-50"
                                >
                                  {activeRoots.length === 0 ? (
                                    <option
                                      value=""
                                      className="bg-[var(--fmkal-bg-base)] text-[var(--fmkal-text-primary)]"
                                    >
                                      {t('devices.sync.noActiveRoots')}
                                    </option>
                                  ) : (
                                    <>
                                      <option
                                        value=""
                                        className="bg-[var(--fmkal-bg-base)] text-[var(--fmkal-text-primary)]"
                                      >
                                        {t('devices.sync.selectRoot')}
                                      </option>
                                      {activeRoots.map((root) => (
                                        <option
                                          key={root.id}
                                          value={root.id}
                                          className="bg-[var(--fmkal-bg-base)] text-[var(--fmkal-text-primary)]"
                                        >
                                          {root.label}
                                          {root.isReadOnly
                                            ? ` (${t('devices.readOnly')})`
                                            : ''}
                                        </option>
                                      ))}
                                    </>
                                  )}
                                </select>
                              </div>
                            </div>

                            {/* Optional Subfolder Path */}
                            <GlassInput
                              label={t('devices.sync.subfolderLabel')}
                              placeholder={t(
                                'devices.sync.subfolderPlaceholder',
                              )}
                              value={addForm.subfolderPath}
                              onChange={(e) =>
                                updateMemberForm(group.id, {
                                  subfolderPath: e.target.value,
                                })
                              }
                              size="sm"
                              maxLength={240}
                            />

                            {/* Direction Select */}
                            <div className="fmkal-field">
                              <label
                                htmlFor={`sync-direction-${group.id}`}
                                className="fmkal-field__label"
                              >
                                {t('devices.sync.directionLabel')}
                              </label>
                              <div className="fmkal-input-wrap fmkal-input-wrap--sm">
                                <select
                                  id={`sync-direction-${group.id}`}
                                  value={addForm.direction}
                                  onChange={(e) =>
                                    updateMemberForm(group.id, {
                                      direction: e.target
                                        .value as SyncDirection,
                                    })
                                  }
                                  className="fmkal-input bg-transparent cursor-pointer"
                                >
                                  <option
                                    value={SyncDirection.BIDIRECTIONAL}
                                    className="bg-[var(--fmkal-bg-base)] text-[var(--fmkal-text-primary)]"
                                  >
                                    {t('devices.sync.directionBidirectional')}
                                  </option>
                                  <option
                                    value={SyncDirection.SEND_ONLY}
                                    className="bg-[var(--fmkal-bg-base)] text-[var(--fmkal-text-primary)]"
                                  >
                                    {t('devices.sync.directionSendOnly')}
                                  </option>
                                  <option
                                    value={SyncDirection.RECEIVE_ONLY}
                                    className="bg-[var(--fmkal-bg-base)] text-[var(--fmkal-text-primary)]"
                                  >
                                    {t('devices.sync.directionReceiveOnly')}
                                  </option>
                                </select>
                              </div>
                            </div>
                          </div>

                          {isReadOnlyBlocked && (
                            <div className="flex items-center gap-2 rounded-lg px-2.5 py-2 border border-[var(--fmkal-accent-warning)]/40 bg-[var(--fmkal-accent-warning-soft)] text-[11px] text-[var(--fmkal-text-primary)]">
                              <Lock
                                size={12}
                                className="text-[var(--fmkal-accent-warning)] shrink-0"
                                aria-hidden="true"
                              />
                              <span>
                                {t('devices.sync.readOnlySendOnlyHint')}
                              </span>
                            </div>
                          )}

                          <div className="flex items-center justify-end gap-2">
                            <GlassButton
                              variant="ghost"
                              size="sm"
                              disabled={isAddingMember}
                              onClick={() =>
                                updateMemberForm(group.id, { open: false })
                              }
                            >
                              {t('common.cancel')}
                            </GlassButton>
                            <GlassButton
                              type="submit"
                              variant="primary"
                              size="sm"
                              loading={isAddingMember}
                              disabled={!canSubmitMember}
                              leftIcon={<Plus size={13} aria-hidden="true" />}
                            >
                              {t('devices.sync.addMemberButton')}
                            </GlassButton>
                          </div>
                        </form>
                      )}
                    </div>
                  </div>
                </AmbientGlowCard>
              );
            })}
          </div>
        )}
      </div>
    </AmbientGlowCard>
  );
}
