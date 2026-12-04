import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Loader2,
  Lock,
  MessageCircle,
  Paperclip,
  Plus,
  Send,
  Shield,
  Users,
} from 'lucide-react';
import { UserRole } from '@fmkal/shared';
import type { ChatMessageDto, ChatRoomDto, FileItemDto } from '@fmkal/shared';
import {
  AmbientGlowCard,
  CyberGlassModal,
  GlassButton,
  GlassInput,
} from '../../design-system';
import { isApiError } from '../../lib/apiClient';
import { useAuth } from '../../stores/authStore';
import { fetchFileBlob, listDirectory } from '../files/filesApi';
import {
  createChatRoom,
  listChatMessages,
  listChatRooms,
  sendChatMessage,
} from './chatApi';

export function ChatPage() {
  const { t, i18n } = useTranslation();
  const { user } = useAuth();
  const isDemo = user?.role === UserRole.DEMO;

  const [rooms, setRooms] = useState<readonly ChatRoomDto[]>([]);
  const [selectedRoomId, setSelectedRoomId] = useState<string | null>(null);
  const [messages, setMessages] = useState<readonly ChatMessageDto[]>([]);
  const [ownFiles, setOwnFiles] = useState<readonly FileItemDto[]>([]);
  const [loadingRooms, setLoadingRooms] = useState<boolean>(true);
  const [loadingMessages, setLoadingMessages] = useState<boolean>(false);
  const [bannerError, setBannerError] = useState<string | null>(null);

  // Send message state
  const [messageText, setMessageText] = useState<string>('');
  const [attachedFileId, setAttachedFileId] = useState<string>('');
  const [sending, setSending] = useState<boolean>(false);

  // Create room modal
  const [createOpen, setCreateOpen] = useState<boolean>(false);
  const [roomName, setRoomName] = useState<string>('');
  const [memberInput, setMemberInput] = useState<string>('');
  const [creatingRoom, setCreatingRoom] = useState<boolean>(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement | null>(null);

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

  const formatTime = useCallback(
    (isoString: string | null): string => {
      if (!isoString) {
        return '';
      }
      const date = new Date(isoString);
      if (Number.isNaN(date.getTime())) {
        return '';
      }
      return new Intl.DateTimeFormat(i18n.language, {
        dateStyle: 'short',
        timeStyle: 'short',
      }).format(date);
    },
    [i18n.language],
  );

  const loadRoomsAndFiles = useCallback(async (): Promise<void> => {
    if (isDemo) {
      setLoadingRooms(false);
      return;
    }
    setLoadingRooms(true);
    setBannerError(null);
    try {
      const [roomsData, dirData] = await Promise.all([
        listChatRooms(),
        listDirectory({}),
      ]);
      setRooms(roomsData);
      setOwnFiles(dirData.files);
      setSelectedRoomId((prev) => prev ?? roomsData[0]?.id ?? null);
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setLoadingRooms(false);
    }
  }, [isDemo, resolveError]);

  useEffect(() => {
    void loadRoomsAndFiles();
  }, [loadRoomsAndFiles]);

  const loadMessages = useCallback(
    async (roomId: string, silent = false): Promise<void> => {
      if (!silent) {
        setLoadingMessages(true);
      }
      try {
        const data = await listChatMessages(roomId);
        setMessages(data);
      } catch (error: unknown) {
        if (!silent) {
          setBannerError(resolveError(error));
        }
      } finally {
        if (!silent) {
          setLoadingMessages(false);
        }
      }
    },
    [resolveError],
  );

  // Load & 5-second live polling for selected room
  useEffect(() => {
    if (isDemo || !selectedRoomId) {
      setMessages([]);
      return;
    }
    void loadMessages(selectedRoomId, false);
    const timer = window.setInterval(() => {
      void loadMessages(selectedRoomId, true);
    }, 5000);
    return () => {
      window.clearInterval(timer);
    };
  }, [isDemo, loadMessages, selectedRoomId]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  const handleCreateRoom = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    const members = memberInput
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (members.length === 0) {
      return;
    }

    setCreatingRoom(true);
    setCreateError(null);
    try {
      const created = await createChatRoom({
        name: roomName.trim() || undefined,
        isGroup: members.length > 1 || Boolean(roomName.trim()),
        memberIdentifiers: members,
      });
      setCreateOpen(false);
      setRoomName('');
      setMemberInput('');
      await loadRoomsAndFiles();
      setSelectedRoomId(created.id);
    } catch (error: unknown) {
      setCreateError(resolveError(error));
    } finally {
      setCreatingRoom(false);
    }
  };

  const handleSendMessage = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (!selectedRoomId || !messageText.trim()) {
      return;
    }
    setSending(true);
    setBannerError(null);
    try {
      const created = await sendChatMessage(selectedRoomId, {
        content: messageText.trim(),
        attachedFileId: attachedFileId || null,
      });
      setMessages((prev) => [...prev, created]);
      setMessageText('');
      setAttachedFileId('');
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setSending(false);
    }
  };

  const getRoomDisplayName = (room: ChatRoomDto): string => {
    if (room.name) {
      return room.name;
    }
    const others = room.members.filter((m) => m.userId !== user?.id);
    if (others.length > 0) {
      return others.map((m) => m.displayName).join(', ');
    }
    return room.members.map((m) => m.displayName).join(', ');
  };

  if (isDemo) {
    return (
      <div className="flex flex-col gap-5">
        <section className="flex items-center gap-3 px-1">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[var(--fmkal-surface-glass-strong)] border border-[var(--fmkal-border-glass)]">
            <MessageCircle
              size={20}
              className="text-[var(--fmkal-glow-cyan)]"
              aria-hidden="true"
            />
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--fmkal-text-primary)]">
              {t('chat.title')}
            </h1>
            <p className="text-xs text-[var(--fmkal-text-secondary)]">
              {t('chat.subtitle')}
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
              {t('chat.demoChatLocked')}
            </p>
            <p className="max-w-lg text-xs text-[var(--fmkal-text-secondary)]">
              {t('chat.privacyHint')}
            </p>
          </div>
        </AmbientGlowCard>
      </div>
    );
  }

  const selectedRoom = rooms.find((r) => r.id === selectedRoomId) ?? null;

  return (
    <div className="flex flex-col gap-5">
      {/* Header */}
      <section className="flex flex-wrap items-center justify-between gap-4 px-1">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[var(--fmkal-surface-glass-strong)] border border-[var(--fmkal-border-glass)]">
            <MessageCircle
              size={20}
              className="text-[var(--fmkal-glow-cyan)]"
              aria-hidden="true"
            />
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--fmkal-text-primary)]">
              {t('chat.title')}
            </h1>
            <p className="text-xs text-[var(--fmkal-text-secondary)]">
              {t('chat.subtitle')}
            </p>
          </div>
        </div>

        <GlassButton
          variant="primary"
          size="sm"
          onClick={() => {
            setCreateError(null);
            setCreateOpen(true);
          }}
          leftIcon={<Plus size={14} />}
        >
          {t('chat.newRoom')}
        </GlassButton>
      </section>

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

      {/* Two-Column Chat Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 min-h-[540px]">
        {/* Left: Rooms List */}
        <AmbientGlowCard
          glow="cyan"
          glowIntensity="subtle"
          padding="sm"
          className="lg:col-span-4"
        >
          {loadingRooms ? (
            <div className="flex items-center justify-center gap-2 py-12 text-xs text-[var(--fmkal-text-secondary)]">
              <Loader2 size={16} className="animate-spin" aria-hidden="true" />
              <span>{t('common.loading')}</span>
            </div>
          ) : rooms.length === 0 ? (
            <div className="flex flex-col items-center gap-3 py-10 text-center px-3">
              <Users
                size={26}
                className="text-[var(--fmkal-text-muted)]"
                aria-hidden="true"
              />
              <p className="text-xs text-[var(--fmkal-text-secondary)]">
                {t('chat.noRooms')}
              </p>
            </div>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {rooms.map((room) => {
                const isSelected = room.id === selectedRoomId;
                return (
                  <li key={room.id}>
                    <button
                      type="button"
                      onClick={() => setSelectedRoomId(room.id)}
                      className={`w-full text-left p-3 rounded-xl border transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-[var(--fmkal-accent-electric-soft)] border-[var(--fmkal-accent-electric)]'
                          : 'bg-[var(--fmkal-surface-input)] border-[var(--fmkal-border-subtle)] hover:border-[var(--fmkal-border-strong)]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-sm font-semibold text-[var(--fmkal-text-primary)] truncate">
                          {getRoomDisplayName(room)}
                        </span>
                        <span className="text-[10px] text-[var(--fmkal-text-muted)] shrink-0">
                          {formatTime(room.lastMessageAt)}
                        </span>
                      </div>
                      {room.lastMessagePreview && (
                        <p className="mt-1 text-xs text-[var(--fmkal-text-secondary)] truncate">
                          {room.lastMessagePreview}
                        </p>
                      )}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </AmbientGlowCard>

        {/* Right: Message Thread */}
        <AmbientGlowCard
          glow="blue"
          glowIntensity="subtle"
          padding="md"
          className="lg:col-span-8 flex flex-col"
        >
          {!selectedRoom ? (
            <div className="flex-1 flex flex-col items-center justify-center gap-3 py-16 text-center">
              <MessageCircle
                size={30}
                className="text-[var(--fmkal-text-muted)]"
                aria-hidden="true"
              />
              <p className="max-w-sm text-sm text-[var(--fmkal-text-secondary)]">
                {t('chat.selectRoomPrompt')}
              </p>
            </div>
          ) : (
            <div className="flex flex-col h-[500px]">
              <header className="pb-3 border-b border-[var(--fmkal-surface-divider)] flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)]">
                    {getRoomDisplayName(selectedRoom)}
                  </h2>
                  <p className="text-[11px] text-[var(--fmkal-text-muted)]">
                    {selectedRoom.members
                      .map((m) => `@${m.username}`)
                      .join(', ')}
                  </p>
                </div>
              </header>

              {/* Messages Stream */}
              <div className="flex-1 overflow-y-auto py-4 flex flex-col gap-3 pr-1">
                {loadingMessages ? (
                  <div className="flex items-center justify-center gap-2 py-12 text-xs text-[var(--fmkal-text-secondary)]">
                    <Loader2
                      size={16}
                      className="animate-spin"
                      aria-hidden="true"
                    />
                    <span>{t('common.loading')}</span>
                  </div>
                ) : messages.length === 0 ? (
                  <p className="py-12 text-center text-xs text-[var(--fmkal-text-secondary)]">
                    {t('chat.noMessages')}
                  </p>
                ) : (
                  messages.map((msg) => {
                    const isOwn = msg.senderId === user?.id;
                    return (
                      <div
                        key={msg.id}
                        className={`flex flex-col max-w-[80%] ${
                          isOwn ? 'self-end items-end' : 'self-start items-start'
                        }`}
                      >
                        <span className="text-[11px] text-[var(--fmkal-text-muted)] mb-1 px-1">
                          {msg.senderDisplayName} · {formatTime(msg.createdAt)}
                        </span>
                        <div
                          className={`rounded-2xl px-3.5 py-2.5 text-sm border ${
                            isOwn
                              ? 'bg-[var(--fmkal-accent-electric-soft)] border-[var(--fmkal-accent-electric)] text-[var(--fmkal-text-primary)]'
                              : 'bg-[var(--fmkal-surface-input)] border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)]'
                          }`}
                        >
                          <p className="whitespace-pre-wrap break-words">
                            {msg.content}
                          </p>
                          {msg.attachedFileName && (
                            <button
                              type="button"
                              onClick={() => {
                                if (!msg.attachedFileId) {
                                  return;
                                }
                                void fetchFileBlob(msg.attachedFileId, false)
                                  .then(({ objectUrl }) => {
                                    const a = document.createElement('a');
                                    a.href = objectUrl;
                                    a.download = msg.attachedFileName ?? 'file';
                                    document.body.appendChild(a);
                                    a.click();
                                    document.body.removeChild(a);
                                    window.setTimeout(
                                      () => URL.revokeObjectURL(objectUrl),
                                      1000,
                                    );
                                  })
                                  .catch(() => undefined);
                              }}
                              className="mt-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--fmkal-surface-glass-strong)] hover:bg-[var(--fmkal-surface-pill-hover)] text-xs text-[var(--fmkal-accent-electric)] cursor-pointer transition-colors"
                            >
                              <Paperclip size={12} aria-hidden="true" />
                              <span className="truncate max-w-[200px] underline">
                                {msg.attachedFileName}
                              </span>
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Message Composer */}
              <form
                onSubmit={(e) => void handleSendMessage(e)}
                className="pt-3 border-t border-[var(--fmkal-surface-divider)] flex flex-wrap items-center gap-2"
              >
                <select
                  aria-label={t('chat.attachFile')}
                  value={attachedFileId}
                  onChange={(e) => setAttachedFileId(e.target.value)}
                  className="max-w-[160px] rounded-xl px-2.5 py-2 text-xs bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-secondary)]"
                >
                  <option value="">{t('chat.noAttachment')}</option>
                  {ownFiles.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>

                <div className="flex-1 min-w-[180px]">
                  <GlassInput
                    size="sm"
                    placeholder={t('chat.messagePlaceholder')}
                    value={messageText}
                    onChange={(e) => setMessageText(e.target.value)}
                    required
                  />
                </div>

                <GlassButton
                  type="submit"
                  variant="primary"
                  size="sm"
                  loading={sending}
                  leftIcon={<Send size={14} />}
                >
                  {t('chat.sendMessage')}
                </GlassButton>
              </form>
            </div>
          )}
        </AmbientGlowCard>
      </div>

      {/* Create Chat Room Modal */}
      <CyberGlassModal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        closeAriaLabel={t('common.close')}
        state={
          createError ? 'error' : creatingRoom ? 'verifying' : 'default'
        }
        maxWidth="sm"
        headerIcon={<MessageCircle size={18} />}
        title={t('chat.newRoom')}
      >
        <form
          onSubmit={(e) => void handleCreateRoom(e)}
          className="flex flex-col gap-4"
        >
          <div className="flex items-start gap-2 rounded-xl px-3 py-2 text-xs bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-subtle)] text-[var(--fmkal-text-secondary)]">
            <Shield size={14} className="shrink-0 mt-0.5" aria-hidden="true" />
            <span>{t('chat.privacyHint')}</span>
          </div>

          <GlassInput
            label={t('chat.roomNameOptional')}
            value={roomName}
            onChange={(e) => setRoomName(e.target.value)}
          />

          <GlassInput
            placeholder={t('chat.memberIdentifierPlaceholder')}
            value={memberInput}
            onChange={(e) => setMemberInput(e.target.value)}
            errorText={createError ?? undefined}
            required
            autoFocus
          />

          <div className="flex items-center justify-end gap-2 pt-1">
            <GlassButton
              variant="ghost"
              size="sm"
              onClick={() => setCreateOpen(false)}
            >
              {t('common.cancel')}
            </GlassButton>
            <GlassButton
              type="submit"
              variant="primary"
              size="sm"
              loading={creatingRoom}
            >
              {t('chat.createRoom')}
            </GlassButton>
          </div>
        </form>
      </CyberGlassModal>
    </div>
  );
}
