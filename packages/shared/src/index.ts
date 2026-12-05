export enum UserRole {
  SUPER_ADMIN = 'SUPER_ADMIN',
  ADMIN = 'ADMIN',
  USER = 'USER',
  DEMO = 'DEMO',
}

export enum SubscriptionPlan {
  FREE = 'FREE',
  PLUS = 'PLUS',
  PRO = 'PRO',
  FAMILY = 'FAMILY',
}

export type TransferPriorityTier = 'standard' | 'elevated' | 'priority';

export interface SubscriptionPlanFeatures {
  readonly basicFileManagement: boolean;
  readonly basicFileTransfer: boolean;
  readonly basicSharing: boolean;
  readonly autoFolderSync: boolean;
  readonly advancedSync: boolean;
  readonly fileVersionHistory: boolean;
  readonly advancedSharing: boolean;
  readonly autoStoragePlacement: boolean;
  readonly advancedConflictManagement: boolean;
  readonly familySharedSpace: boolean;
  readonly separatePrivateAccounts: boolean;
  readonly familyAdminPanel: boolean;
  readonly transferPriority: TransferPriorityTier;
  readonly supportLevel: 'standard' | 'priority';
}

export interface SubscriptionPlanSpec {
  readonly id: SubscriptionPlan;
  readonly name: string;
  readonly monthlyPriceKrw: number;
  readonly currency: 'KRW';
  readonly recommended: boolean;
  readonly maxUsers: number;
  readonly maxDevicesPerUser: number;
  readonly maxTotalDevices: number;
  readonly features: SubscriptionPlanFeatures;
}

export const SUBSCRIPTION_PLANS: Readonly<
  Record<SubscriptionPlan, SubscriptionPlanSpec>
> = {
  [SubscriptionPlan.FREE]: {
    id: SubscriptionPlan.FREE,
    name: 'Free',
    monthlyPriceKrw: 0,
    currency: 'KRW',
    recommended: false,
    maxUsers: 1,
    maxDevicesPerUser: 2,
    maxTotalDevices: 2,
    features: {
      basicFileManagement: true,
      basicFileTransfer: true,
      basicSharing: true,
      autoFolderSync: false,
      advancedSync: false,
      fileVersionHistory: false,
      advancedSharing: false,
      autoStoragePlacement: false,
      advancedConflictManagement: false,
      familySharedSpace: false,
      separatePrivateAccounts: false,
      familyAdminPanel: false,
      transferPriority: 'standard',
      supportLevel: 'standard',
    },
  },
  [SubscriptionPlan.PLUS]: {
    id: SubscriptionPlan.PLUS,
    name: 'Plus',
    monthlyPriceKrw: 4900,
    currency: 'KRW',
    recommended: false,
    maxUsers: 1,
    maxDevicesPerUser: 4,
    maxTotalDevices: 4,
    features: {
      basicFileManagement: true,
      basicFileTransfer: true,
      basicSharing: true,
      autoFolderSync: true,
      advancedSync: false,
      fileVersionHistory: true,
      advancedSharing: true,
      autoStoragePlacement: false,
      advancedConflictManagement: false,
      familySharedSpace: false,
      separatePrivateAccounts: false,
      familyAdminPanel: false,
      transferPriority: 'elevated',
      supportLevel: 'standard',
    },
  },
  [SubscriptionPlan.PRO]: {
    id: SubscriptionPlan.PRO,
    name: 'Pro',
    monthlyPriceKrw: 9900,
    currency: 'KRW',
    recommended: true,
    maxUsers: 1,
    maxDevicesPerUser: 10,
    maxTotalDevices: 10,
    features: {
      basicFileManagement: true,
      basicFileTransfer: true,
      basicSharing: true,
      autoFolderSync: true,
      advancedSync: true,
      fileVersionHistory: true,
      advancedSharing: true,
      autoStoragePlacement: true,
      advancedConflictManagement: true,
      familySharedSpace: false,
      separatePrivateAccounts: false,
      familyAdminPanel: false,
      transferPriority: 'priority',
      supportLevel: 'priority',
    },
  },
  [SubscriptionPlan.FAMILY]: {
    id: SubscriptionPlan.FAMILY,
    name: 'Family',
    monthlyPriceKrw: 19900,
    currency: 'KRW',
    recommended: false,
    maxUsers: 5,
    maxDevicesPerUser: 4,
    maxTotalDevices: 20,
    features: {
      basicFileManagement: true,
      basicFileTransfer: true,
      basicSharing: true,
      autoFolderSync: true,
      advancedSync: true,
      fileVersionHistory: true,
      advancedSharing: true,
      autoStoragePlacement: true,
      advancedConflictManagement: true,
      familySharedSpace: true,
      separatePrivateAccounts: true,
      familyAdminPanel: true,
      transferPriority: 'priority',
      supportLevel: 'priority',
    },
  },
};

export type PlanUpgradeRequestStatus =
  | 'PENDING'
  | 'APPROVED'
  | 'REJECTED'
  | 'CANCELLED';

export type FamilyInviteStatus =
  | 'PENDING'
  | 'ACCEPTED'
  | 'DECLINED'
  | 'CANCELLED';

export interface PlanUpgradeRequestDto {
  readonly id: string;
  readonly userId: string;
  readonly username: string;
  readonly displayName: string;
  readonly email: string;
  readonly currentPlan: SubscriptionPlan;
  readonly requestedPlan: SubscriptionPlan;
  readonly note: string | null;
  readonly status: PlanUpgradeRequestStatus;
  readonly reviewedAt: string | null;
  readonly createdAt: string;
}

export interface CreatePlanUpgradeRequest {
  readonly requestedPlan: SubscriptionPlan;
  readonly note?: string;
}

export interface FamilyInviteDto {
  readonly id: string;
  readonly ownerId: string;
  readonly ownerUsername: string;
  readonly ownerDisplayName: string;
  readonly inviteeUsername: string;
  readonly status: FamilyInviteStatus;
  readonly createdAt: string;
}

export interface UserSubscriptionSummaryDto {
  readonly assignedPlan: SubscriptionPlan;
  readonly effectivePlan: SubscriptionPlan;
  readonly planSpec: SubscriptionPlanSpec;
  readonly isUnlimitedAdmin: boolean;
  readonly isFamilyOwner: boolean;
  readonly familyOwnerUsername: string | null;
  readonly activeDevicesCount: number;
  readonly familyMembersCount: number;
  readonly familyTotalDevicesCount: number;
  readonly subscriptionUpdatedAt: string | null;
  readonly pendingUpgradeRequest: PlanUpgradeRequestDto | null;
}

export interface FamilyMemberDto {
  readonly id: string;
  readonly username: string;
  readonly email: string;
  readonly displayName: string;
  readonly isOwner: boolean;
  readonly activeDevicesCount: number;
  readonly maxDevicesPerUser: number;
  readonly createdAt: string;
}

export interface FamilyPlanOverviewDto {
  readonly isEligible: boolean;
  readonly isOwner: boolean;
  readonly maxUsers: number;
  readonly maxDevicesPerUser: number;
  readonly maxTotalDevices: number;
  readonly totalDevicesUsed: number;
  readonly familySharedGroupId: string | null;
  readonly familySharedGroupName: string | null;
  readonly members: readonly FamilyMemberDto[];
  readonly pendingSentInvites: readonly FamilyInviteDto[];
  readonly incomingInvites: readonly FamilyInviteDto[];
}

export interface AdminFamilyGroupDto {
  readonly ownerId: string;
  readonly ownerUsername: string;
  readonly ownerDisplayName: string;
  readonly ownerEmail: string;
  readonly memberCount: number;
  readonly maxMembers: number;
  readonly totalDevicesUsed: number;
  readonly maxTotalDevices: number;
  readonly memberUsernames: readonly string[];
}

export interface AdminBillingOverviewDto {
  readonly countsByPlan: Readonly<Record<SubscriptionPlan, number>>;
  readonly estimatedMonthlyRevenueKrw: number;
  readonly activeFamilyGroupsCount: number;
  readonly pendingUpgradeRequests: readonly PlanUpgradeRequestDto[];
  readonly familyGroups: readonly AdminFamilyGroupDto[];
}

export type SystemAnnouncementLevel = 'info' | 'warning' | 'danger';

export interface SystemAnnouncementDto {
  readonly active: boolean;
  readonly level: SystemAnnouncementLevel;
  readonly text: string;
}

export interface AdminResetPasswordResponse {
  readonly userId: string;
  readonly username: string;
  readonly temporaryPassword: string;
}

export interface SelectSubscriptionPlanRequest {
  readonly plan: SubscriptionPlan;
}

export interface AddFamilyMemberRequest {
  readonly identifier: string;
}

export interface ExternalWebDavMountDto {
  readonly id: string;
  readonly name: string;
  readonly endpointUrl: string;
  readonly username: string;
  readonly basePath: string;
  readonly isTailscale: boolean;
  readonly isActive: boolean;
  readonly lastVerifiedAt: string | null;
  readonly createdAt: string;
}

export interface CreateExternalWebDavMountRequest {
  readonly name: string;
  readonly endpointUrl: string;
  readonly username?: string;
  readonly password?: string;
  readonly basePath?: string;
  readonly isTailscale?: boolean;
}

export interface WebDavEntryDto {
  readonly name: string;
  readonly relativePath: string;
  readonly isDir: boolean;
  readonly sizeBytes: number;
  readonly lastModified: string | null;
  readonly contentType: string | null;
}

export enum AclPermission {
  READ = 'READ',
  WRITE = 'WRITE',
  EDIT = 'EDIT',
  DELETE = 'DELETE',
}

export enum ShareDiscoveryPolicy {
  CONTACTS_ONLY = 'CONTACTS_ONLY',
  EXACT_MATCH = 'EXACT_MATCH',
  NOBODY = 'NOBODY',
}

export enum StoragePoolType {
  DEFAULT = 'DEFAULT',
  LOCAL_FOLDER = 'LOCAL_FOLDER',
  EXTERNAL_SSD = 'EXTERNAL_SSD',
  MEDIA_HDD = 'MEDIA_HDD',
  BACKUP = 'BACKUP',
  DEMO_SANDBOX = 'DEMO_SANDBOX',
  REMOTE_DEVICE = 'REMOTE_DEVICE',
}

export enum DeviceStatus {
  ONLINE = 'ONLINE',
  OFFLINE = 'OFFLINE',
  REVOKED = 'REVOKED',
}

export enum DeviceStorageMode {
  DEVICE_ONLY = 'DEVICE_ONLY',
  DISTRIBUTED = 'DISTRIBUTED',
  SYNC = 'SYNC',
}

export enum DeviceOpType {
  MKDIR = 'MKDIR',
  MOVE = 'MOVE',
  DELETE = 'DELETE',
}

export enum DeviceOpStatus {
  PENDING = 'PENDING',
  RUNNING = 'RUNNING',
  APPLIED = 'APPLIED',
  CONFLICT = 'CONFLICT',
  CANCELLED = 'CANCELLED',
  FAILED = 'FAILED',
}

export enum SyncDirection {
  BIDIRECTIONAL = 'BIDIRECTIONAL',
  SEND_ONLY = 'SEND_ONLY',
  RECEIVE_ONLY = 'RECEIVE_ONLY',
}

export enum SyncConflictPolicy {
  KEEP_BOTH = 'KEEP_BOTH',
  NEWEST_WINS = 'NEWEST_WINS',
}

export type EmailTemplateKey =
  | 'PASSWORD_RESET'
  | 'LOGIN_ALERT'
  | 'TWO_FACTOR_ALERT'
  | 'REMINDER';

export interface EmailTemplateDto {
  readonly key: EmailTemplateKey;
  readonly subject: string;
  readonly htmlBody: string;
  readonly isCustomized: boolean;
  readonly updatedAt: string | null;
}

export interface UpdateEmailTemplateRequest {
  readonly subject: string;
  readonly htmlBody: string;
}

export interface TestEmailTemplateRequest {
  readonly toEmail: string;
}

export interface ForgotPasswordRequest {
  readonly identifier: string;
}

export interface ResetPasswordRequest {
  readonly token: string;
  readonly newPassword: string;
}

export enum SupportedLocale {
  TR = 'tr',
  EN = 'en',
  KO = 'ko',
}

export type ThemeId = 'dark-glass' | 'light-glass' | (string & {});

export enum GlowVariant {
  CYAN = 'cyan',
  AMBER = 'amber',
  PURPLE = 'purple',
  CRIMSON = 'crimson',
  EMERALD = 'emerald',
  TEAL = 'teal',
  MAGENTA = 'magenta',
  BLUE = 'blue',
}

export enum CloudModuleKey {
  DASHBOARD = 'dashboard',
  FILES = 'files',
  PHOTOS = 'photos',
  VIDEO_CENTER = 'video-center',
  MUSIC = 'music',
  EBOOKS = 'ebooks',
  DOCUMENTS = 'documents',
  NOTES = 'notes',
  CALENDAR = 'calendar',
  TASKS = 'tasks',
  BOOKMARKS = 'bookmarks',
  CLIPBOARD = 'clipboard',
  CHAT = 'chat',
  SHARING = 'sharing',
  VAULT = 'vault',
  PASSWORD_VAULT = 'password-vault',
  SECURITY = 'security',
  ADMIN = 'admin',
  SETTINGS = 'settings',
}

export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: {
    code: string;
    messageKey: string;
    details?: Record<string, unknown>;
  };
  timestamp: string;
}

export interface SystemHealthStatus {
  status: 'ok' | 'degraded' | 'maintenance';
  service: string;
  version: string;
  initialized: boolean;
  database: 'connected' | 'disconnected';
  redis: 'connected' | 'disconnected';
  uptimeSeconds: number;
}

export interface AuthUserProfile {
  id: string;
  username: string;
  email: string;
  displayName: string;
  avatarPath: string | null;
  role: UserRole;
  quotaBytes: string | null;
  usedBytes: string;
  totpEnabled: boolean;
  locale: string;
  themeId: string;
  discoveryPolicy: ShareDiscoveryPolicy;
  enabledModules: string[];
  subscriptionPlan?: SubscriptionPlan;
  lastLoginAt: string | null;
}

export interface SetupStatusResponse {
  initialized: boolean;
  siteName: string;
}

export interface SetupVerifyTokenRequest {
  setupToken: string;
}

export interface SetupCompleteRequest {
  setupToken: string;
  username: string;
  email: string;
  displayName: string;
  password: string;
  masterApprovalPin: string;
  storagePoolName: string;
  storagePoolType?: 'LOCAL_FOLDER' | 'EXTERNAL_SSD';
  storageMountPath: string;
}

export interface LoginRequest {
  identifier: string;
  password: string;
}

export interface LoginResponse {
  requires2fa: boolean;
  challengeToken?: string;
  accessToken?: string;
  user?: AuthUserProfile;
}

export interface Verify2faRequest {
  challengeToken: string;
  code: string;
}

export interface SessionInfo {
  id: string;
  deviceName: string;
  ipAddress: string;
  userAgent: string;
  createdAt: string;
  expiresAt: string;
  isCurrent: boolean;
}

export interface SecurityAuditItem {
  id: string;
  action: string;
  ipAddress: string | null;
  userAgent: string | null;
  approvedByMasterPin: boolean;
  createdAt: string;
}

export interface TotpSetupResponse {
  secret: string;
  otpauthUrl: string;
  emailSent?: boolean;
  maskedEmail?: string;
}

export interface ChangePasswordRequest {
  currentPassword: string;
  newPassword: string;
}

export interface StoragePoolInfo {
  id: string;
  name: string;
  slug: string;
  type: StoragePoolType;
  mountPath: string;
  isDefault: boolean;
  isReadOnly: boolean;
  isActive: boolean;
  mounted: boolean;
  totalBytes: string | null;
  freeBytes: string | null;
  assignedModules: string[];
}

export interface FolderItemDto {
  id: string;
  parentId: string | null;
  name: string;
  relativePath: string;
  colorHex: string | null;
  icon: string | null;
  isFavorite: boolean;
  isTrashed: boolean;
  trashedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FileItemDto {
  id: string;
  folderId: string | null;
  name: string;
  relativePath: string;
  mimeType: string;
  sizeBytes: string;
  sha256Hash: string | null;
  tags: string[];
  isFavorite: boolean;
  isTrashed: boolean;
  trashedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FileVersionDto {
  id: string;
  fileId: string;
  versionNumber: number;
  sizeBytes: string;
  sha256Hash: string | null;
  createdAt: string;
}

export interface DirectoryBreadcrumb {
  id: string;
  name: string;
}

export interface DirectoryListingResponse {
  currentFolder: FolderItemDto | null;
  breadcrumbs: DirectoryBreadcrumb[];
  folders: FolderItemDto[];
  files: FileItemDto[];
}

export interface TrashListingResponse {
  folders: FolderItemDto[];
  files: FileItemDto[];
}

export interface CreateFolderRequest {
  parentId?: string | null;
  name: string;
  colorHex?: string | null;
  icon?: string | null;
}

export interface UpdateFolderRequest {
  name?: string;
  parentId?: string | null;
  colorHex?: string | null;
  icon?: string | null;
  isFavorite?: boolean;
}

export interface UpdateFileRequest {
  name?: string;
  folderId?: string | null;
  tags?: string[];
  isFavorite?: boolean;
}

export interface ZipCreateRequest {
  folderIds?: string[];
  fileIds?: string[];
  archiveName?: string;
  targetFolderId?: string | null;
}

export type DashboardWidgetId =
  | 'storage-overview'
  | 'storage-by-type'
  | 'largest-folders'
  | 'monthly-growth'
  | 'recent-files'
  | 'favorites'
  | 'activity-feed'
  | 'backup-status'
  | 'quick-modules';

export type DashboardWidgetSize = 'sm' | 'md' | 'lg';

export interface DashboardWidgetConfig {
  id: DashboardWidgetId;
  visible: boolean;
  size: DashboardWidgetSize;
  order: number;
}

export type StorageFileCategory =
  | 'photos'
  | 'videos'
  | 'music'
  | 'documents'
  | 'archives'
  | 'other';

export interface StorageByTypeEntry {
  category: StorageFileCategory;
  bytes: string;
  count: number;
}

export interface LargestFolderEntry {
  id: string;
  name: string;
  relativePath: string;
  colorHex: string | null;
  bytes: string;
  fileCount: number;
}

export interface MonthlyGrowthEntry {
  month: string;
  bytesAdded: string;
  filesAdded: number;
}

export interface UserStorageBreakdown {
  userId: string;
  username: string;
  displayName: string;
  usedBytes: string;
  quotaBytes: string | null;
}

export interface StorageAnalyticsResponse {
  usedBytes: string;
  quotaBytes: string | null;
  totalFiles: number;
  totalFolders: number;
  byType: StorageByTypeEntry[];
  largestFolders: LargestFolderEntry[];
  monthlyGrowth: MonthlyGrowthEntry[];
  byUser?: UserStorageBreakdown[];
}

export interface DashboardSummaryResponse {
  analytics: StorageAnalyticsResponse;
  recentFiles: FileItemDto[];
  favoriteFolders: FolderItemDto[];
  favoriteFiles: FileItemDto[];
  recentActivities: SecurityAuditItem[];
  layout: DashboardWidgetConfig[];
  v2Pool?: {
    totalDevices: number;
    onlineDevices: number;
    totalBytes: string;
    freeBytes: string;
    pendingOpsCount: number;
  };
}

export interface GlobalSearchResult {
  query: string;
  folders: FolderItemDto[];
  files: FileItemDto[];
  deviceFiles?: UnifiedDeviceEntryDto[];
  totalCount: number;
}

export interface NotificationItemDto {
  id: string;
  type: 'security' | 'storage' | 'activity' | 'system';
  titleKey: string;
  action: string;
  details?: Record<string, unknown>;
  createdAt: string;
}

export type ContactStatusType = 'PENDING' | 'ACCEPTED' | 'BLOCKED';

export interface ContactItemDto {
  id: string;
  contactUserId: string;
  username: string;
  displayName: string;
  status: ContactStatusType;
  direction: 'outgoing' | 'incoming';
  createdAt: string;
}

export interface ShareAclItemDto {
  id: string;
  ownerId: string;
  ownerUsername: string;
  ownerDisplayName: string;
  folderId: string | null;
  fileId: string | null;
  resourceName: string;
  resourceType: 'folder' | 'file';
  targetUserId: string | null;
  targetUsername: string | null;
  targetDisplayName: string | null;
  targetGroupId: string | null;
  targetGroupName: string | null;
  permissions: AclPermission[];
  createdAt: string;
}

export interface PublicLinkDto {
  id: string;
  token: string;
  folderId: string | null;
  fileId: string | null;
  resourceName: string;
  resourceType: 'folder' | 'file';
  hasPassword: boolean;
  expiresAt: string | null;
  allowDownload: boolean;
  isFileDrop: boolean;
  isActive: boolean;
  accessCount: number;
  createdAt: string;
}

export interface PublicLinkInfoResponse {
  token: string;
  resourceName: string;
  resourceType: 'folder' | 'file';
  requiresPassword: boolean;
  allowDownload: boolean;
  isFileDrop: boolean;
  expiresAt: string | null;
  ownerDisplayName: string;
}

export interface FileCommentDto {
  id: string;
  authorId: string;
  authorUsername: string;
  authorDisplayName: string;
  fileId: string | null;
  folderId: string | null;
  content: string;
  createdAt: string;
}

export interface CreateShareAclRequest {
  folderId?: string;
  fileId?: string;
  targetIdentifier?: string;
  targetGroupId?: string;
  permissions: AclPermission[];
}

export interface UpdateShareAclRequest {
  permissions: AclPermission[];
}

export interface CreatePublicLinkRequest {
  folderId?: string;
  fileId?: string;
  password?: string;
  expiresAt?: string;
  allowDownload?: boolean;
  isFileDrop?: boolean;
}

export interface AddContactRequest {
  identifier: string;
}

export interface CreateCommentRequest {
  fileId?: string;
  folderId?: string;
  content: string;
}

export interface AdminUserItemDto {
  id: string;
  username: string;
  email: string;
  displayName: string;
  role: UserRole;
  isActive: boolean;
  quotaBytes: string | null;
  usedBytes: string;
  totpEnabled: boolean;
  enabledModules: string[];
  subscriptionPlan: SubscriptionPlan;
  lastLoginAt: string | null;
  createdAt: string;
}

export interface AdminCreateUserRequest {
  username: string;
  email: string;
  displayName: string;
  password: string;
  role: UserRole;
  quotaBytes: string | null;
  subscriptionPlan?: SubscriptionPlan;
  enabledModules?: string[];
}

export interface AdminUpdateUserRequest {
  displayName?: string;
  role?: UserRole;
  isActive?: boolean;
  quotaBytes?: string | null;
  subscriptionPlan?: SubscriptionPlan;
  enabledModules?: string[];
}

export interface AdminGroupMemberDto {
  userId: string;
  username: string;
  displayName: string;
  role: string;
}

export interface AdminGroupDto {
  id: string;
  name: string;
  description: string | null;
  members: AdminGroupMemberDto[];
  createdAt: string;
}

export interface CreateGroupRequest {
  name: string;
  description?: string;
}

export interface AdminCreateStoragePoolRequest {
  name: string;
  slug: string;
  type: StoragePoolType;
  mountPath: string;
  markerFile?: string;
  isDefault?: boolean;
  isReadOnly?: boolean;
  assignedModules?: string[];
}

export interface AdminSystemSettingsDto {
  siteName: string;
  maintenanceMode: boolean;
  demoResetIntervalMin: number;
  demoLastResetAt: string | null;
  hasMasterApprovalPin: boolean;
  centralStorageEnabledForUsers: boolean;
  agentPairingEnabled: boolean;
  announcementActive: boolean;
  announcementLevel: SystemAnnouncementLevel;
  announcementText: string;
}

export interface UpdateSystemSettingsRequest {
  siteName?: string;
  maintenanceMode?: boolean;
  demoResetIntervalMin?: number;
  centralStorageEnabledForUsers?: boolean;
  agentPairingEnabled?: boolean;
  announcementActive?: boolean;
  announcementLevel?: SystemAnnouncementLevel;
  announcementText?: string;
}

export interface AdminV2DeviceItemDto {
  id: string;
  ownerId: string;
  ownerUsername: string;
  name: string;
  os: string;
  arch: string;
  agentVersion: string | null;
  status: DeviceStatus;
  isOnline: boolean;
  storageMode: DeviceStorageMode;
  totalBytes: string | null;
  freeBytes: string | null;
  rootsCount: number;
  lastSeenAt: string | null;
  createdAt: string;
}

export interface AdminV2ShareItemDto {
  id: string;
  ownerId: string;
  ownerUsername: string;
  deviceId: string;
  deviceName: string;
  fileName: string;
  token: string;
  hasPassword: boolean;
  expiresAt: string | null;
  maxDownloads: number | null;
  downloadCount: number;
  isActive: boolean;
  createdAt: string;
}

export interface AdminV2SyncGroupItemDto {
  id: string;
  ownerId: string;
  ownerUsername: string;
  name: string;
  conflictPolicy: SyncConflictPolicy;
  isActive: boolean;
  membersCount: number;
  lastSyncedAt: string | null;
  createdAt: string;
}

export interface AdminV2OverviewDto {
  devices: AdminV2DeviceItemDto[];
  shares: AdminV2ShareItemDto[];
  syncGroups: AdminV2SyncGroupItemDto[];
}

export interface UpdateMasterApprovalPinRequest {
  currentPassword: string;
  newMasterPin: string;
}

export interface SmtpConfigDto {
  host: string;
  port: number;
  secure: boolean;
  username: string;
  hasPassword: boolean;
  fromEmail: string;
  fromName: string;
  isEnabled: boolean;
}

export interface UpdateSmtpConfigRequest {
  host: string;
  port: number;
  secure: boolean;
  username: string;
  password?: string;
  fromEmail: string;
  fromName: string;
  isEnabled: boolean;
}

export interface AdminAuditLogItemDto {
  id: string;
  actorId: string | null;
  actorUsername: string | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  ipAddress: string | null;
  approvedByMasterPin: boolean;
  createdAt: string;
}

export interface AdminSessionItemDto {
  id: string;
  userId: string;
  username: string;
  deviceName: string;
  ipAddress: string;
  createdAt: string;
  expiresAt: string;
}

export interface DemoStatusDto {
  enabled: boolean;
  username: string | null;
  quotaBytes: string;
  usedBytes: string;
  resetIntervalMin: number;
  lastResetAt: string | null;
  nextResetAt: string | null;
}

export interface ProvisionDemoRequest {
  username?: string;
  password: string;
}

export interface PhotoExifDto {
  width: number | null;
  height: number | null;
  takenAt: string | null;
  cameraMake: string | null;
  cameraModel: string | null;
  lens: string | null;
  iso: number | null;
  aperture: string | null;
  shutterSpeed: string | null;
  latitude: number | null;
  longitude: number | null;
}

export interface PhotoItemDto {
  fileId: string;
  name: string;
  mimeType: string;
  sizeBytes: string;
  isFavorite: boolean;
  createdAt: string;
  takenAt: string | null;
  exif: PhotoExifDto | null;
  hasThumbnail: boolean;
}

export interface PhotoAlbumDto {
  id: string;
  name: string;
  description: string | null;
  coverFileId: string | null;
  photoCount: number;
  isShared: boolean;
  shareToken: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PhotoMapPointDto {
  fileId: string;
  name: string;
  takenAt: string | null;
  latitude: number;
  longitude: number;
}

export interface MediaQueueStatsDto {
  waiting: number;
  active: number;
  completed: number;
  failed: number;
  redisAvailable: boolean;
}

export interface CreatePhotoAlbumRequest {
  name: string;
  description?: string;
}

export interface UpdatePhotoAlbumRequest {
  name?: string;
  description?: string;
  coverFileId?: string | null;
}

export interface AlbumItemsRequest {
  fileIds: string[];
}

export interface VideoSubtitleTrackDto {
  fileId: string;
  name: string;
  lang: string;
  format: 'srt' | 'vtt';
}

export interface VideoItemDto {
  fileId: string;
  folderId: string | null;
  folderName: string | null;
  name: string;
  mimeType: string;
  sizeBytes: string;
  durationSec: number | null;
  width: number | null;
  height: number | null;
  videoCodec: string | null;
  hasPoster: boolean;
  hlsReady: boolean;
  progressSec: number;
  completed: boolean;
  lastWatchedAt: string | null;
  subtitles: VideoSubtitleTrackDto[];
  createdAt: string;
}

export interface VideoFolderOptionDto {
  id: string | null;
  name: string;
  count: number;
}

export interface VideoWatchProgressRequest {
  positionSec: number;
  durationSec: number;
  completed?: boolean;
}

export interface VideoStreamTokenResponse {
  streamUrl: string;
  expiresInSec: number;
}

export interface MusicTrackDto {
  fileId: string;
  name: string;
  title: string;
  artist: string | null;
  album: string | null;
  genre: string | null;
  trackNumber: number | null;
  year: number | null;
  durationSec: number | null;
  mimeType: string;
  sizeBytes: string;
  hasCover: boolean;
  isFavorite: boolean;
  createdAt: string;
}

export interface MusicPlaylistDto {
  id: string;
  name: string;
  description: string | null;
  trackCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateMusicPlaylistRequest {
  name: string;
  description?: string;
}

export interface UpdateMusicPlaylistRequest {
  name?: string;
  description?: string;
}

export interface MusicStreamTokenResponse {
  streamUrl: string;
  expiresInSec: number;
}

export type EbookFormat = 'epub' | 'pdf';

export type EbookCategory = 'ebook' | 'manga' | 'webtoon' | 'comic' | 'article';

export interface EbookItemDto {
  fileId: string;
  name: string;
  format: EbookFormat;
  category: EbookCategory;
  language: string | null;
  sizeBytes: string;
  currentPage: number;
  totalPages: number;
  cfiLocation: string | null;
  percentComplete: number;
  lastReadAt: string | null;
  createdAt: string;
}

export interface EbookProgressRequest {
  currentPage: number;
  totalPages: number;
  cfiLocation?: string | null;
  percentComplete?: number;
}

export interface UpdateEbookCategoryRequest {
  category: EbookCategory;
  language?: string | null;
}

export interface OpenLibraryBookDto {
  gutenbergId: number;
  title: string;
  authors: string[];
  languages: string[];
  subjects: string[];
  coverUrl: string | null;
  epubUrl: string | null;
  downloadCount: number;
  suggestedCategory: EbookCategory;
}

export interface OpenLibrarySearchResponse {
  count: number;
  items: OpenLibraryBookDto[];
}

export interface ImportOpenLibraryBookRequest {
  gutenbergId: number;
  title: string;
  epubUrl: string;
  category: EbookCategory;
  language?: string | null;
}

export interface DocumentItemDto {
  fileId: string;
  folderId: string | null;
  name: string;
  mimeType: string;
  extension: string;
  sizeBytes: string;
  tags: string[];
  isFavorite: boolean;
  canSignPdf: boolean;
  canOpenOffice: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PdfSignRequest {
  signatureDataUrl: string;
  pageNumber: number;
  xPercent: number;
  yPercent: number;
  widthPercent: number;
  signerName?: string;
}

export interface OfficeEditorConfigResponse {
  enabled: boolean;
  documentServerUrl: string | null;
  fileId: string;
  fileName: string;
  fileType: string;
  documentKey: string;
  documentUrl: string;
  callbackUrl: string;
  token: string | null;
}

export type SmartRuleMatchField = 'name' | 'extension' | 'mimeType';
export type SmartRuleMatchOperator = 'contains' | 'startsWith' | 'endsWith' | 'equals';

export interface SmartFolderRuleDto {
  id: string;
  name: string;
  isActive: boolean;
  matchField: SmartRuleMatchField;
  matchOperator: SmartRuleMatchOperator;
  matchValue: string;
  addTags: string[];
  targetFolderId: string | null;
  targetFolderName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateSmartFolderRuleRequest {
  name: string;
  matchField: SmartRuleMatchField;
  matchOperator: SmartRuleMatchOperator;
  matchValue: string;
  addTags?: string[];
  targetFolderId?: string | null;
  isActive?: boolean;
}

export interface UpdateSmartFolderRuleRequest {
  name?: string;
  matchField?: SmartRuleMatchField;
  matchOperator?: SmartRuleMatchOperator;
  matchValue?: string;
  addTags?: string[];
  targetFolderId?: string | null;
  isActive?: boolean;
}

export interface RunSmartRulesResponse {
  matchedFiles: number;
  taggedFiles: number;
  movedFiles: number;
}

export interface NoteItemDto {
  id: string;
  title: string;
  content: string;
  folderName: string | null;
  tags: string[];
  isPinned: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateNoteRequest {
  title: string;
  content?: string;
  folderName?: string | null;
  tags?: string[];
  isPinned?: boolean;
}

export interface UpdateNoteRequest {
  title?: string;
  content?: string;
  folderName?: string | null;
  tags?: string[];
  isPinned?: boolean;
}

export type CalendarRecurrence = 'NONE' | 'DAILY' | 'WEEKLY' | 'MONTHLY';

export interface CalendarEventDto {
  id: string;
  title: string;
  description: string | null;
  startAt: string;
  endAt: string;
  allDay: boolean;
  colorToken: string;
  recurrence: CalendarRecurrence;
  reminderMin: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateCalendarEventRequest {
  title: string;
  description?: string | null;
  startAt: string;
  endAt: string;
  allDay?: boolean;
  colorToken?: string;
  recurrence?: CalendarRecurrence;
  reminderMin?: number | null;
}

export interface UpdateCalendarEventRequest {
  title?: string;
  description?: string | null;
  startAt?: string;
  endAt?: string;
  allDay?: boolean;
  colorToken?: string;
  recurrence?: CalendarRecurrence;
  reminderMin?: number | null;
}

export type TaskStatus = 'TODO' | 'IN_PROGRESS' | 'DONE';
export type TaskPriority = 'LOW' | 'MEDIUM' | 'HIGH';

export interface TaskItemDto {
  id: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  dueAt: string | null;
  position: number;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CreateTaskRequest {
  title: string;
  description?: string | null;
  status?: TaskStatus;
  priority?: TaskPriority;
  dueAt?: string | null;
  tags?: string[];
}

export interface UpdateTaskRequest {
  title?: string;
  description?: string | null;
  status?: TaskStatus;
  priority?: TaskPriority;
  dueAt?: string | null;
  position?: number;
  tags?: string[];
}

export interface BookmarkItemDto {
  id: string;
  title: string;
  url: string;
  folderName: string | null;
  tags: string[];
  description: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateBookmarkRequest {
  title: string;
  url: string;
  folderName?: string | null;
  tags?: string[];
  description?: string | null;
}

export interface UpdateBookmarkRequest {
  title?: string;
  url?: string;
  folderName?: string | null;
  tags?: string[];
  description?: string | null;
}

export type ClipboardKind = 'TEXT' | 'LINK';

export interface ClipboardDropDto {
  id: string;
  content: string;
  kind: ClipboardKind;
  deviceLabel: string | null;
  isPinned: boolean;
  createdAt: string;
}

export interface CreateClipboardDropRequest {
  content: string;
  kind?: ClipboardKind;
  deviceLabel?: string | null;
  isPinned?: boolean;
}

export interface ChatRoomMemberDto {
  userId: string;
  username: string;
  displayName: string;
}

export interface ChatRoomDto {
  id: string;
  name: string | null;
  isGroup: boolean;
  members: ChatRoomMemberDto[];
  lastMessagePreview: string | null;
  lastMessageAt: string | null;
  createdAt: string;
}

export interface ChatMessageDto {
  id: string;
  roomId: string;
  senderId: string;
  senderUsername: string;
  senderDisplayName: string;
  content: string;
  attachedFileId: string | null;
  attachedFileName: string | null;
  createdAt: string;
}

export interface CreateChatRoomRequest {
  name?: string;
  isGroup?: boolean;
  memberIdentifiers: string[];
}

export interface SendChatMessageRequest {
  content: string;
  attachedFileId?: string | null;
}

export interface VaultStatusResponse {
  configured: boolean;
}

export interface VaultSetupRequest {
  pin: string;
}

export interface VaultUnlockRequest {
  pin: string;
}

export interface VaultUnlockResponse {
  vaultToken: string;
  expiresInSec: number;
}

export interface VaultFileItemDto {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: string;
  createdAt: string;
}

export interface PasswordEntryDto {
  id: string;
  title: string;
  url: string | null;
  username: string;
  password: string;
  notes: string | null;
  category: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreatePasswordEntryRequest {
  title: string;
  url?: string | null;
  username: string;
  password: string;
  notes?: string | null;
  category?: string;
}

export interface UpdatePasswordEntryRequest {
  title?: string;
  url?: string | null;
  username?: string;
  password?: string;
  notes?: string | null;
  category?: string;
}

export interface DuplicateGroupDto {
  sha256Hash: string;
  sizeBytes: string;
  wastedBytes: string;
  files: FileItemDto[];
}

export interface DuplicateScanResponse {
  groups: DuplicateGroupDto[];
  totalWastedBytes: string;
  duplicateFileCount: number;
}

export interface LocalScanResponse {
  scannedFolders: number;
  indexedFiles: number;
  skippedFiles: number;
}

export interface OcrSearchResultDto {
  fileId: string;
  fileName: string;
  mimeType: string;
  snippet: string;
  indexedAt: string;
}

export interface OcrIndexStatusResponse {
  indexedCount: number;
  pendingCount: number;
  tesseractAvailable: boolean;
}

export interface GpuMetricsDto {
  available: boolean;
  name: string | null;
  vramTotalMb: number | null;
  vramUsedMb: number | null;
  utilizationPercent: number | null;
}

export interface SystemMetricsDto {
  hostname: string;
  platform: string;
  uptimeSeconds: number;
  cpuCores: number;
  cpuLoadAvg: [number, number, number];
  memoryTotalBytes: string;
  memoryUsedBytes: string;
  memoryUsagePercent: number;
  gpu: GpuMetricsDto;
  services: {
    database: boolean;
    redis: boolean;
    clamav: boolean;
    onlyoffice: boolean;
  };
  storagePools: StoragePoolInfo[];
  v2Gateway?: {
    connectedAgents: number;
    totalDevices: number;
    pendingOps: number;
    activeSyncGroups: number;
    activeDeviceShares: number;
  };
  timestamp: string;
}

export type BackupTriggerType = 'SCHEDULED' | 'MANUAL';
export type BackupJobStatusType = 'RUNNING' | 'SUCCESS' | 'FAILED';

export interface BackupJobLogDto {
  id: string;
  trigger: BackupTriggerType;
  status: BackupJobStatusType;
  targetPath: string;
  dbDumpSizeBytes: string | null;
  filesBackupBytes: string | null;
  errorMessage: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface RetentionPolicyDto {
  trashRetentionDays: number;
  maxFileVersions: number;
  backupEnabled: boolean;
  backupIntervalHours: number;
  backupTargetSubdir: string;
  lastCleanupAt: string | null;
  updatedAt: string;
}

export interface UpdateRetentionPolicyRequest {
  trashRetentionDays?: number;
  maxFileVersions?: number;
  backupEnabled?: boolean;
  backupIntervalHours?: number;
  backupTargetSubdir?: string;
}

export interface CleanupRunResponse {
  purgedTrashFiles: number;
  purgedTrashFolders: number;
  prunedVersions: number;
  freedBytes: string;
}

export interface SendTestEmailRequest {
  toEmail: string;
}

export interface DeviceAllowedRootDto {
  id: string;
  deviceId: string;
  label: string;
  localPath: string;
  isReadOnly: boolean;
  isActive: boolean;
  quotaBytes: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StorageDeviceDto {
  id: string;
  ownerId: string;
  name: string;
  os: string;
  arch: string;
  agentVersion: string | null;
  publicKey: string;
  status: DeviceStatus;
  storageMode: DeviceStorageMode;
  totalBytes: string | null;
  freeBytes: string | null;
  lastSeenAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
  allowedRoots: DeviceAllowedRootDto[];
}

export interface CreatePairingCodeResponse {
  code: string;
  expiresAt: string;
}

export interface CompleteDevicePairingRequest {
  pairingCode: string;
  name: string;
  os: string;
  arch: string;
  agentVersion?: string;
  publicKey: string;
}

export interface CompleteDevicePairingResponse {
  device: StorageDeviceDto;
  serverWsUrl: string;
}

export interface UpdateDeviceRequest {
  name?: string;
  storageMode?: DeviceStorageMode;
}

export interface AddDeviceRootRequest {
  label: string;
  localPath: string;
  isReadOnly?: boolean;
  quotaBytes?: string | null;
}

export interface UpdateDeviceRootRequest {
  label?: string;
  isReadOnly?: boolean;
  isActive?: boolean;
  quotaBytes?: string | null;
}

export interface DeviceFileEntryDto {
  id: string;
  deviceId: string;
  rootId: string;
  relativePath: string;
  name: string;
  isDir: boolean;
  sizeBytes: string;
  mtimeMs: string;
  sha256: string | null;
  updatedAt: string;
}

export interface DeviceBrowseResponse {
  deviceId: string;
  rootId: string;
  rootLabel: string;
  isOnline: boolean;
  isReadOnly: boolean;
  path: string;
  entries: DeviceFileEntryDto[];
}

export interface DeviceMkdirRequest {
  path: string;
}

export interface DeviceMoveRequest {
  fromPath: string;
  toPath: string;
}

export type PlacementPolicy = 'AUTO' | 'MANUAL';

export interface WritableDeviceTargetDto {
  deviceId: string;
  deviceName: string;
  rootId: string;
  rootLabel: string;
  freeBytes: string | null;
  totalBytes: string | null;
  storageMode: DeviceStorageMode;
}

export interface UnifiedPoolSummaryDto {
  totalDevices: number;
  onlineDevices: number;
  totalBytes: string;
  freeBytes: string;
  writableTargets: WritableDeviceTargetDto[];
}

export interface UnifiedDeviceEntryDto {
  entryId: string;
  deviceId: string;
  deviceName: string;
  deviceStatus: DeviceStatus;
  storageMode: DeviceStorageMode;
  rootId: string;
  rootLabel: string;
  isReadOnly: boolean;
  relativePath: string;
  name: string;
  isDir: boolean;
  sizeBytes: string;
  mtimeMs: string;
  sha256: string | null;
}

export interface UnifiedFilesResponse {
  summary: UnifiedPoolSummaryDto;
  entries: UnifiedDeviceEntryDto[];
}

export interface UnifiedUploadResponse {
  entry: UnifiedDeviceEntryDto;
  policy: PlacementPolicy;
  selectedDeviceId: string;
  selectedDeviceName: string;
  selectedRootId: string;
  selectedRootLabel: string;
}

export interface ResolveUnifiedTargetRequest {
  policy: PlacementPolicy;
  deviceId?: string;
  rootId?: string;
  fileSizeBytes: number;
}

export interface ResolveUnifiedTargetResponse {
  policy: PlacementPolicy;
  deviceId: string;
  deviceName: string;
  rootId: string;
  rootLabel: string;
}

export interface PendingDeviceOperationDto {
  id: string;
  deviceId: string;
  deviceName: string;
  rootId: string;
  rootLabel: string;
  opType: DeviceOpType;
  targetPath: string;
  destinationPath: string | null;
  status: DeviceOpStatus;
  errorMessage: string | null;
  createdAt: string;
  executedAt: string | null;
}

export interface DeviceOperationResultDto {
  queued?: boolean;
  operation?: PendingDeviceOperationDto;
  entry?: DeviceFileEntryDto;
  moved?: boolean;
  fromPath?: string;
  toPath?: string;
  deleted?: boolean;
  path?: string;
}

export interface IceServerConfigDto {
  urls: string | string[];
  username?: string;
  credential?: string;
}

export interface P2PIceConfigResponse {
  iceServers: IceServerConfigDto[];
  stunEnabled: boolean;
  turnEnabled: boolean;
  relayFallbackAvailable: boolean;
}

export interface P2POfferRequest {
  sdp: string;
  iceCandidates?: string[];
  clientEphemeralPubKey?: string;
}

export interface P2PAnswerResponse {
  sessionId: string;
  deviceId: string;
  directSupported: boolean;
  sdp?: string;
  iceCandidates: string[];
  agentEphemeralPubKey?: string;
  stunEndpoint?: string | null;
  transportMode: 'p2p' | 'relay_fallback';
  reason?: string;
}

export interface P2PIceCandidateRequest {
  sessionId: string;
  candidate: string;
}

export interface P2PDeviceStatusDto {
  deviceId: string;
  isOnline: boolean;
  stunEndpoint: string | null;
  localIps: string[];
  p2pReady: boolean;
  e2eSupported: boolean;
}

export interface E2EEncryptedChunkDto {
  seq: number;
  nonceB64: string;
  ciphertextB64: string;
}

export interface E2EDownloadRequest {
  path: string;
  clientEphemeralPubKey: string;
}

export interface E2EDownloadResponse {
  sessionId: string;
  fileName: string;
  agentEphemeralPubKey: string;
  totalBytes: number;
  sha256: string;
  chunks: E2EEncryptedChunkDto[];
}

export interface E2EUploadInitRequest {
  path: string;
  fileName: string;
  totalBytes: number;
  clientEphemeralPubKey: string;
}

export interface E2EUploadInitResponse {
  uploadId: string;
  agentEphemeralPubKey: string;
  targetRelativePath: string;
}

export interface E2EUploadChunkRequest {
  uploadId: string;
  seq: number;
  nonceB64: string;
  ciphertextB64: string;
  done: boolean;
}

export interface E2EUploadChunkResponse {
  ok: boolean;
  done: boolean;
  entry?: DeviceFileEntryDto;
}

export interface SyncGroupMemberDto {
  id: string;
  syncGroupId: string;
  deviceId: string;
  deviceName: string;
  deviceStatus: DeviceStatus;
  rootId: string;
  rootLabel: string;
  isReadOnly: boolean;
  subfolderPath: string;
  direction: SyncDirection;
  lastSyncedAt: string | null;
  createdAt: string;
}

export interface SyncGroupDto {
  id: string;
  ownerId: string;
  name: string;
  conflictPolicy: SyncConflictPolicy;
  isActive: boolean;
  lastSyncedAt: string | null;
  createdAt: string;
  updatedAt: string;
  members: SyncGroupMemberDto[];
}

export interface CreateSyncGroupRequest {
  name: string;
  conflictPolicy?: SyncConflictPolicy;
}

export interface AddSyncMemberRequest {
  deviceId: string;
  rootId: string;
  subfolderPath?: string;
  direction?: SyncDirection;
}

export interface SyncRunResultDto {
  syncGroupId: string;
  syncedAt: string;
  onlineMembers: number;
  skippedOfflineDevices: number;
  filesScanned: number;
  filesTransferred: number;
  filesSkippedIdentical: number;
  conflictsCreated: number;
  errors: string[];
}

export interface DevicePublicShareDto {
  id: string;
  deviceId: string;
  deviceName: string;
  rootId: string;
  rootLabel: string;
  relativePath: string;
  fileName: string;
  token: string;
  hasPassword: boolean;
  expiresAt: string | null;
  maxDownloads: number | null;
  downloadCount: number;
  isActive: boolean;
  createdAt: string;
}

export interface CreateDeviceShareRequest {
  deviceId: string;
  rootId: string;
  relativePath: string;
  password?: string;
  expiresInHours?: number;
  maxDownloads?: number;
}

export interface PublicDeviceShareInfoDto {
  fileName: string;
  isOnline: boolean;
  requiresPassword: boolean;
  expiresAt: string | null;
  remainingDownloads: number | null;
}

export const DEMO_QUOTA_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB
export const DEMO_RESET_INTERVAL_MS = 60 * 60 * 1000; // 1 hour

export const DEMO_BLOCKED_EXTENSIONS = [
  '.exe',
  '.dll',
  '.bat',
  '.cmd',
  '.sh',
  '.bash',
  '.ps1',
  '.msi',
  '.apk',
  '.php',
  '.phtml',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.html',
  '.htm',
  '.svg',
  '.jsp',
  '.asp',
  '.aspx',
  '.py',
  '.rb',
  '.pl',
  '.jar',
  '.com',
  '.scr',
  '.vbs',
] as const;
