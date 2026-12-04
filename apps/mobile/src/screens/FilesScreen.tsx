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
import type { DirectoryListingResponse } from '@fmkal/shared';
import { t, type MobileLocale } from '../i18n/mobileLocales';
import {
  formatBytes,
  listDirectory,
  MobileApiError,
} from '../services/mobileApi';
import type { MobileThemeTokens } from '../theme/mobileTokens';

export interface FilesScreenProps {
  theme: MobileThemeTokens;
  locale: MobileLocale;
}

export function FilesScreen({
  theme,
  locale,
}: FilesScreenProps): React.JSX.Element {
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(null);
  const [listing, setListing] = useState<DirectoryListingResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const loadDirectory = useCallback(
    async (folderId: string | null, isRefresh = false): Promise<void> => {
      if (isRefresh) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setErrorMessage(null);
      try {
        const data = await listDirectory(folderId);
        setListing(data);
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
    void loadDirectory(currentFolderId, false);
  }, [currentFolderId, loadDirectory]);

  const handleGoUp = (): void => {
    if (!listing?.currentFolder) {
      setCurrentFolderId(null);
      return;
    }
    setCurrentFolderId(listing.currentFolder.parentId);
  };

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: theme.bgCanvas }]}
      contentContainerStyle={styles.content}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => void loadDirectory(currentFolderId, true)}
          tintColor={theme.accentPrimary}
        />
      }
    >
      <View style={styles.headerRow}>
        <Text style={[styles.title, { color: theme.textPrimary }]}>
          {t(locale, 'files.title')}
        </Text>
        {currentFolderId ? (
          <Pressable
            onPress={handleGoUp}
            style={[
              styles.upButton,
              {
                backgroundColor: theme.surfaceGlass,
                borderColor: theme.borderStrong,
              },
            ]}
          >
            <Text style={[styles.upButtonText, { color: theme.accentPrimary }]}>
              {t(locale, 'files.upLevel')}
            </Text>
          </Pressable>
        ) : null}
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.breadcrumbsRow}
      >
        <Pressable
          onPress={() => setCurrentFolderId(null)}
          style={[
            styles.crumbChip,
            {
              backgroundColor:
                currentFolderId === null
                  ? theme.tabActiveBg
                  : theme.surfaceGlass,
              borderColor: theme.borderGlass,
            },
          ]}
        >
          <Text
            style={[
              styles.crumbText,
              {
                color:
                  currentFolderId === null
                    ? theme.accentPrimary
                    : theme.textSecondary,
              },
            ]}
          >
            {t(locale, 'files.root')}
          </Text>
        </Pressable>

        {listing?.breadcrumbs.map((crumb) => {
          const isCurrent = crumb.id === currentFolderId;
          return (
            <Pressable
              key={crumb.id}
              onPress={() => setCurrentFolderId(crumb.id)}
              style={[
                styles.crumbChip,
                {
                  backgroundColor: isCurrent
                    ? theme.tabActiveBg
                    : theme.surfaceGlass,
                  borderColor: theme.borderGlass,
                },
              ]}
            >
              <Text
                style={[
                  styles.crumbText,
                  {
                    color: isCurrent
                      ? theme.accentPrimary
                      : theme.textSecondary,
                  },
                ]}
              >
                {crumb.name}
              </Text>
            </Pressable>
          );
        })}
      </ScrollView>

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
            onPress={() => void loadDirectory(currentFolderId, false)}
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
          {listing &&
          listing.folders.length === 0 &&
          listing.files.length === 0 ? (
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
                {t(locale, 'files.emptyFolder')}
              </Text>
            </View>
          ) : null}

          {listing && listing.folders.length > 0 ? (
            <View style={styles.section}>
              <Text
                style={[styles.sectionLabel, { color: theme.textSecondary }]}
              >
                {t(locale, 'files.foldersSection')}
              </Text>
              <View style={styles.listGroup}>
                {listing.folders.map((folder) => (
                  <Pressable
                    key={folder.id}
                    onPress={() => setCurrentFolderId(folder.id)}
                    style={[
                      styles.itemRow,
                      {
                        backgroundColor: theme.surfaceGlassStrong,
                        borderColor: theme.borderGlass,
                      },
                    ]}
                  >
                    <View
                      style={[
                        styles.folderBadge,
                        { backgroundColor: theme.glowCyan },
                      ]}
                    >
                      <Text
                        style={[
                          styles.folderBadgeText,
                          { color: theme.accentCyan },
                        ]}
                      >
                        {t(locale, 'files.folderBadge')}
                      </Text>
                    </View>
                    <View style={styles.itemInfo}>
                      <Text
                        numberOfLines={1}
                        style={[styles.itemName, { color: theme.textPrimary }]}
                      >
                        {folder.name}
                      </Text>
                      <Text
                        numberOfLines={1}
                        style={[styles.itemMeta, { color: theme.textMuted }]}
                      >
                        {folder.relativePath}
                      </Text>
                    </View>
                  </Pressable>
                ))}
              </View>
            </View>
          ) : null}

          {listing && listing.files.length > 0 ? (
            <View style={styles.section}>
              <Text
                style={[styles.sectionLabel, { color: theme.textSecondary }]}
              >
                {t(locale, 'files.filesSection')}
              </Text>
              <View style={styles.listGroup}>
                {listing.files.map((file) => (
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
            </View>
          ) : null}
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
    alignItems: 'center',
  },
  title: {
    fontSize: 22,
    fontWeight: '800',
  },
  upButton: {
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderRadius: 12,
    borderWidth: 1,
  },
  upButtonText: {
    fontSize: 12,
    fontWeight: '700',
  },
  breadcrumbsRow: {
    flexDirection: 'row',
    gap: 8,
    paddingVertical: 2,
  },
  crumbChip: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  crumbText: {
    fontSize: 12,
    fontWeight: '700',
  },
  centerBox: {
    paddingVertical: 40,
    alignItems: 'center',
    gap: 10,
  },
  glassCard: {
    borderRadius: 18,
    borderWidth: 1,
    padding: 18,
    gap: 12,
  },
  section: {
    gap: 8,
  },
  sectionLabel: {
    fontSize: 13,
    fontWeight: '700',
  },
  listGroup: {
    gap: 8,
  },
  itemRow: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 13,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  folderBadge: {
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  folderBadgeText: {
    fontSize: 11,
    fontWeight: '800',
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
