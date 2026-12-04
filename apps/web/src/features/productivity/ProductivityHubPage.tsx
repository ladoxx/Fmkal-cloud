import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DragEvent, FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AlertTriangle,
  Bookmark,
  Calendar,
  Check,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Clipboard,
  Copy,
  ExternalLink,
  GripVertical,
  Loader2,
  Pin,
  PinOff,
  Plus,
  Save,
  Search,
  StickyNote,
  Trash2,
} from 'lucide-react';
import type {
  BookmarkItemDto,
  CalendarEventDto,
  CalendarRecurrence,
  ClipboardDropDto,
  NoteItemDto,
  TaskItemDto,
  TaskPriority,
  TaskStatus,
} from '@fmkal/shared';
import {
  AmbientGlowCard,
  GlassButton,
  GlassInput,
} from '../../design-system';
import { isApiError } from '../../lib/apiClient';
import {
  createBookmark,
  createCalendarEvent,
  createClipboardDrop,
  createNote,
  createTask,
  deleteBookmark,
  deleteCalendarEvent,
  deleteClipboardDrop,
  deleteNote,
  deleteTask,
  listBookmarks,
  listCalendarEvents,
  listClipboardDrops,
  listNotes,
  listTasks,
  updateNote,
  updateTask,
} from './productivityApi';

export type ProductivityTab =
  | 'notes'
  | 'calendar'
  | 'tasks'
  | 'bookmarks'
  | 'clipboard';

export interface ProductivityHubPageProps {
  readonly initialTab?: ProductivityTab;
}

const KANBAN_COLUMNS: readonly {
  readonly status: TaskStatus;
  readonly labelKey:
    | 'productivity.todoColumn'
    | 'productivity.inProgressColumn'
    | 'productivity.doneColumn';
}[] = [
  { status: 'TODO', labelKey: 'productivity.todoColumn' },
  { status: 'IN_PROGRESS', labelKey: 'productivity.inProgressColumn' },
  { status: 'DONE', labelKey: 'productivity.doneColumn' },
];

function isSafeHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function ProductivityHubPage({
  initialTab = 'notes',
}: ProductivityHubPageProps) {
  const { t, i18n } = useTranslation();

  const [activeTab, setActiveTab] = useState<ProductivityTab>(initialTab);
  const [loading, setLoading] = useState<boolean>(true);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Sync tab when navigated via dock
  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  // --- Data State ---
  const [notes, setNotes] = useState<readonly NoteItemDto[]>([]);
  const [events, setEvents] = useState<readonly CalendarEventDto[]>([]);
  const [tasks, setTasks] = useState<readonly TaskItemDto[]>([]);
  const [bookmarks, setBookmarks] = useState<readonly BookmarkItemDto[]>([]);
  const [drops, setDrops] = useState<readonly ClipboardDropDto[]>([]);

  // --- Notes State ---
  const [noteSearch, setNoteSearch] = useState<string>('');
  const [selectedNoteId, setSelectedNoteId] = useState<string | null>(null);
  const [editorTitle, setEditorTitle] = useState<string>('');
  const [editorContent, setEditorContent] = useState<string>('');
  const [editorTags, setEditorTags] = useState<string>('');
  const [savingNote, setSavingNote] = useState<boolean>(false);

  // --- Calendar State ---
  const [viewMonth, setViewMonth] = useState<Date>(() => {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  });
  const [evTitle, setEvTitle] = useState<string>('');
  const [evStart, setEvStart] = useState<string>('');
  const [evEnd, setEvEnd] = useState<string>('');
  const [evAllDay, setEvAllDay] = useState<boolean>(false);
  const [evRecurrence, setEvRecurrence] =
    useState<CalendarRecurrence>('NONE');

  // --- Tasks / Kanban State ---
  const [taskTitle, setTaskTitle] = useState<string>('');
  const [taskPriority, setTaskPriority] = useState<TaskPriority>('MEDIUM');
  const [taskDue, setTaskDue] = useState<string>('');
  const [draggedTaskId, setDraggedTaskId] = useState<string | null>(null);
  const [dragOverCol, setDragOverCol] = useState<TaskStatus | null>(null);

  // --- Bookmarks State ---
  const [bmTitle, setBmTitle] = useState<string>('');
  const [bmUrl, setBmUrl] = useState<string>('');
  const [bmTags, setBmTags] = useState<string>('');

  // --- Clipboard State ---
  const [clipContent, setClipContent] = useState<string>('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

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

  const [debouncedNoteSearch, setDebouncedNoteSearch] = useState<string>('');
  const selectedNoteIdRef = useRef<string | null>(null);
  const notesLoadedOnceRef = useRef<boolean>(false);

  useEffect(() => {
    selectedNoteIdRef.current = selectedNoteId;
  }, [selectedNoteId]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedNoteSearch(noteSearch.trim());
    }, 240);
    return () => window.clearTimeout(timer);
  }, [noteSearch]);

  const loadTabData = useCallback(async (): Promise<void> => {
    const silentNotesRefresh = activeTab === 'notes' && notesLoadedOnceRef.current;
    if (!silentNotesRefresh) {
      setLoading(true);
    }
    setBannerError(null);
    try {
      if (activeTab === 'notes') {
        const data = await listNotes(debouncedNoteSearch || undefined);
        notesLoadedOnceRef.current = true;
        setNotes(data);
        if (data.length > 0 && !selectedNoteIdRef.current) {
          const first = data[0];
          setSelectedNoteId(first.id);
          setEditorTitle(first.title);
          setEditorContent(first.content);
          setEditorTags(first.tags.join(', '));
        }
      } else if (activeTab === 'calendar') {
        const data = await listCalendarEvents();
        setEvents(data);
      } else if (activeTab === 'tasks') {
        const data = await listTasks();
        setTasks(data);
      } else if (activeTab === 'bookmarks') {
        const data = await listBookmarks();
        setBookmarks(data);
      } else {
        const data = await listClipboardDrops();
        setDrops(data);
      }
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      if (!silentNotesRefresh) {
        setLoading(false);
      }
    }
  }, [activeTab, debouncedNoteSearch, resolveError]);

  useEffect(() => {
    void loadTabData();
  }, [loadTabData]);

  // --- Notes Handlers ---
  const selectNote = (note: NoteItemDto): void => {
    setSelectedNoteId(note.id);
    setEditorTitle(note.title);
    setEditorContent(note.content);
    setEditorTags(note.tags.join(', '));
  };

  const handleCreateNewNote = async (): Promise<void> => {
    setSavingNote(true);
    setBannerError(null);
    try {
      const created = await createNote({
        title: t('productivity.newNote'),
        content: '',
      });
      setNotes((prev) => [created, ...prev]);
      selectNote(created);
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setSavingNote(false);
    }
  };

  const handleSaveNote = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (!selectedNoteId || !editorTitle.trim()) {
      return;
    }
    const tags = editorTags
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    setSavingNote(true);
    setBannerError(null);
    try {
      const updated = await updateNote(selectedNoteId, {
        title: editorTitle.trim(),
        content: editorContent,
        tags,
      });
      setNotes((prev) =>
        prev.map((n) => (n.id === updated.id ? updated : n)),
      );
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setSavingNote(false);
    }
  };

  const handleTogglePinNote = async (note: NoteItemDto): Promise<void> => {
    setBusyId(note.id);
    try {
      const updated = await updateNote(note.id, { isPinned: !note.isPinned });
      setNotes((prev) =>
        prev.map((n) => (n.id === updated.id ? updated : n)),
      );
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteNote = async (noteId: string): Promise<void> => {
    setBusyId(noteId);
    try {
      await deleteNote(noteId);
      setNotes((prev) => prev.filter((n) => n.id !== noteId));
      if (selectedNoteId === noteId) {
        setSelectedNoteId(null);
        setEditorTitle('');
        setEditorContent('');
        setEditorTags('');
      }
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  // --- Calendar Helpers & Handlers ---
  const calendarDays = useMemo(() => {
    const year = viewMonth.getFullYear();
    const month = viewMonth.getMonth();
    const firstDay = new Date(year, month, 1);
    const startWeekday = (firstDay.getDay() + 6) % 7; // Monday = 0
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells: (Date | null)[] = [];
    for (let i = 0; i < startWeekday; i += 1) {
      cells.push(null);
    }
    for (let d = 1; d <= daysInMonth; d += 1) {
      cells.push(new Date(year, month, d));
    }
    return cells;
  }, [viewMonth]);

  const eventDayKeys = useMemo(() => {
    const set = new Set<string>();
    events.forEach((ev) => {
      set.add(ev.startAt.slice(0, 10));
    });
    return set;
  }, [events]);

  const handleCreateEvent = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (!evTitle.trim() || !evStart || !evEnd) {
      return;
    }
    setBusyId('create-event');
    setBannerError(null);
    try {
      await createCalendarEvent({
        title: evTitle.trim(),
        startAt: new Date(evStart).toISOString(),
        endAt: new Date(evEnd).toISOString(),
        allDay: evAllDay,
        recurrence: evRecurrence,
      });
      setEvTitle('');
      setEvStart('');
      setEvEnd('');
      setEvAllDay(false);
      setEvRecurrence('NONE');
      await loadTabData();
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteEvent = async (id: string): Promise<void> => {
    setBusyId(id);
    try {
      await deleteCalendarEvent(id);
      setEvents((prev) => prev.filter((e) => e.id !== id));
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  // --- Tasks / Kanban Handlers ---
  const handleCreateTask = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    if (!taskTitle.trim()) {
      return;
    }
    setBusyId('create-task');
    setBannerError(null);
    try {
      const created = await createTask({
        title: taskTitle.trim(),
        priority: taskPriority,
        status: 'TODO',
        dueAt: taskDue ? new Date(taskDue).toISOString() : null,
      });
      setTasks((prev) => [...prev, created]);
      setTaskTitle('');
      setTaskDue('');
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  const handleMoveTask = async (
    taskId: string,
    targetStatus: TaskStatus,
  ): Promise<void> => {
    const target = tasks.find((tk) => tk.id === taskId);
    if (!target || target.status === targetStatus) {
      return;
    }
    setTasks((prev) =>
      prev.map((tk) =>
        tk.id === taskId ? { ...tk, status: targetStatus } : tk,
      ),
    );
    try {
      await updateTask(taskId, { status: targetStatus });
    } catch (error: unknown) {
      setBannerError(resolveError(error));
      await loadTabData();
    }
  };

  const handleDeleteTask = async (id: string): Promise<void> => {
    setBusyId(id);
    try {
      await deleteTask(id);
      setTasks((prev) => prev.filter((tk) => tk.id !== id));
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  const handleTaskDragStart = (
    event: DragEvent<HTMLDivElement>,
    taskId: string,
  ): void => {
    setDraggedTaskId(taskId);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', taskId);
  };

  const handleColumnDrop = (
    event: DragEvent<HTMLDivElement>,
    status: TaskStatus,
  ): void => {
    event.preventDefault();
    const taskId = draggedTaskId || event.dataTransfer.getData('text/plain');
    setDraggedTaskId(null);
    setDragOverCol(null);
    if (taskId) {
      void handleMoveTask(taskId, status);
    }
  };

  // --- Bookmarks Handlers ---
  const handleCreateBookmark = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    const trimmedUrl = bmUrl.trim();
    if (!bmTitle.trim() || !isSafeHttpUrl(trimmedUrl)) {
      return;
    }
    const tags = bmTags
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    setBusyId('create-bookmark');
    setBannerError(null);
    try {
      const created = await createBookmark({
        title: bmTitle.trim(),
        url: trimmedUrl,
        tags,
      });
      setBookmarks((prev) => [created, ...prev]);
      setBmTitle('');
      setBmUrl('');
      setBmTags('');
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteBookmark = async (id: string): Promise<void> => {
    setBusyId(id);
    try {
      await deleteBookmark(id);
      setBookmarks((prev) => prev.filter((b) => b.id !== id));
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  // --- Clipboard Handlers ---
  const handleDropToClipboard = async (
    event: FormEvent<HTMLFormElement>,
  ): Promise<void> => {
    event.preventDefault();
    const trimmed = clipContent.trim();
    if (!trimmed) {
      return;
    }
    setBusyId('create-clip');
    setBannerError(null);
    try {
      const created = await createClipboardDrop({
        content: trimmed,
        kind: isSafeHttpUrl(trimmed) ? 'LINK' : 'TEXT',
        deviceLabel: navigator.platform || undefined,
      });
      setDrops((prev) => [created, ...prev]);
      setClipContent('');
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  const handleCopyDrop = async (drop: ClipboardDropDto): Promise<void> => {
    try {
      await navigator.clipboard.writeText(drop.content);
      setCopiedId(drop.id);
      window.setTimeout(() => {
        setCopiedId((prev) => (prev === drop.id ? null : prev));
      }, 2000);
    } catch {
      // Clipboard may require HTTPS
    }
  };

  const handleDeleteDrop = async (id: string): Promise<void> => {
    setBusyId(id);
    try {
      await deleteClipboardDrop(id);
      setDrops((prev) => prev.filter((d) => d.id !== id));
    } catch (error: unknown) {
      setBannerError(resolveError(error));
    } finally {
      setBusyId(null);
    }
  };

  const priorityLabel = (p: TaskPriority): string => {
    if (p === 'HIGH') return t('productivity.priorityHigh');
    if (p === 'LOW') return t('productivity.priorityLow');
    return t('productivity.priorityMedium');
  };

  const priorityBadgeClass = (p: TaskPriority): string => {
    if (p === 'HIGH') {
      return 'bg-[var(--fmkal-accent-danger-soft)] text-[var(--fmkal-accent-danger)]';
    }
    if (p === 'LOW') {
      return 'bg-[var(--fmkal-accent-emerald-soft)] text-[var(--fmkal-accent-emerald)]';
    }
    return 'bg-[var(--fmkal-accent-warning-soft)] text-[var(--fmkal-accent-warning)]';
  };

  const selectedNote = notes.find((n) => n.id === selectedNoteId) ?? null;

  const monthLabel = new Intl.DateTimeFormat(i18n.language, {
    month: 'long',
    year: 'numeric',
  }).format(viewMonth);

  return (
    <div className="flex flex-col gap-5">
      {/* Header */}
      <section className="flex flex-wrap items-center justify-between gap-4 px-1">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl flex items-center justify-center bg-[var(--fmkal-surface-glass-strong)] border border-[var(--fmkal-border-glass)]">
            <StickyNote
              size={20}
              className="text-[var(--fmkal-glow-blue)]"
              aria-hidden="true"
            />
          </div>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--fmkal-text-primary)]">
              {t('productivity.title')}
            </h1>
            <p className="text-xs text-[var(--fmkal-text-secondary)]">
              {t('productivity.subtitle')}
            </p>
          </div>
        </div>
      </section>

      {/* 5 Glassy Tabs */}
      <AmbientGlowCard glow="blue" glowIntensity="subtle" padding="sm">
        <div
          role="tablist"
          aria-label={t('productivity.title')}
          className="flex flex-wrap items-center gap-1.5"
        >
          {(
            [
              {
                id: 'notes',
                label: t('productivity.notesTab'),
                icon: <StickyNote size={14} />,
              },
              {
                id: 'calendar',
                label: t('productivity.calendarTab'),
                icon: <Calendar size={14} />,
              },
              {
                id: 'tasks',
                label: t('productivity.tasksTab'),
                icon: <CheckSquare size={14} />,
              },
              {
                id: 'bookmarks',
                label: t('productivity.bookmarksTab'),
                icon: <Bookmark size={14} />,
              },
              {
                id: 'clipboard',
                label: t('productivity.clipboardTab'),
                icon: <Clipboard size={14} />,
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

      {loading ? (
        <AmbientGlowCard glow="blue" padding="lg">
          <div className="flex items-center justify-center gap-3 py-12 text-sm text-[var(--fmkal-text-secondary)]">
            <Loader2 size={18} className="animate-spin" aria-hidden="true" />
            <span>{t('common.loading')}</span>
          </div>
        </AmbientGlowCard>
      ) : activeTab === 'notes' ? (
        /* TAB 1: NOTES */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <AmbientGlowCard
            glow="amber"
            glowIntensity="subtle"
            padding="sm"
            className="lg:col-span-4"
          >
            <div className="flex flex-col gap-3">
              <div className="flex items-center gap-2">
                <div className="flex-1">
                  <GlassInput
                    size="sm"
                    value={noteSearch}
                    onChange={(e) => setNoteSearch(e.target.value)}
                    placeholder={t('productivity.noteTitle')}
                    leftIcon={<Search size={14} />}
                  />
                </div>
                <GlassButton
                  variant="primary"
                  size="sm"
                  loading={savingNote}
                  onClick={() => void handleCreateNewNote()}
                  leftIcon={<Plus size={14} />}
                >
                  {t('productivity.newNote')}
                </GlassButton>
              </div>

              {notes.length === 0 ? (
                <p className="py-8 text-center text-xs text-[var(--fmkal-text-secondary)]">
                  {t('productivity.emptyNotes')}
                </p>
              ) : (
                <ul className="flex flex-col gap-1.5 max-h-[440px] overflow-y-auto">
                  {notes.map((note) => (
                    <li key={note.id}>
                      <div
                        className={`flex items-center justify-between gap-2 p-2.5 rounded-xl border transition-colors ${
                          selectedNoteId === note.id
                            ? 'bg-[var(--fmkal-accent-electric-soft)] border-[var(--fmkal-accent-electric)]'
                            : 'bg-[var(--fmkal-surface-input)] border-[var(--fmkal-border-subtle)]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => selectNote(note)}
                          className="flex-1 min-w-0 text-left cursor-pointer"
                        >
                          <p className="text-xs font-semibold text-[var(--fmkal-text-primary)] truncate">
                            {note.title}
                          </p>
                          <p className="text-[11px] text-[var(--fmkal-text-muted)] truncate">
                            {formatDateTime(note.updatedAt)}
                          </p>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleTogglePinNote(note)}
                          title={
                            note.isPinned
                              ? t('productivity.unpinNote')
                              : t('productivity.pinNote')
                          }
                          aria-label={
                            note.isPinned
                              ? t('productivity.unpinNote')
                              : t('productivity.pinNote')
                          }
                          className={`p-1 rounded-lg cursor-pointer ${
                            note.isPinned
                              ? 'text-[var(--fmkal-glow-amber)]'
                              : 'text-[var(--fmkal-text-muted)] hover:text-[var(--fmkal-text-primary)]'
                          }`}
                        >
                          {note.isPinned ? (
                            <PinOff size={13} />
                          ) : (
                            <Pin size={13} />
                          )}
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </AmbientGlowCard>

          <AmbientGlowCard
            glow="cyan"
            glowIntensity="subtle"
            padding="md"
            className="lg:col-span-8"
          >
            {!selectedNote ? (
              <div className="py-16 text-center text-sm text-[var(--fmkal-text-secondary)]">
                {t('productivity.emptyNotes')}
              </div>
            ) : (
              <form
                onSubmit={(e) => void handleSaveNote(e)}
                className="flex flex-col gap-3"
              >
                <GlassInput
                  label={t('productivity.noteTitle')}
                  value={editorTitle}
                  onChange={(e) => setEditorTitle(e.target.value)}
                  required
                />

                <textarea
                  value={editorContent}
                  onChange={(e) => setEditorContent(e.target.value)}
                  placeholder={t('productivity.noteContentPlaceholder')}
                  rows={11}
                  className="w-full rounded-2xl p-3.5 text-sm bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)] focus:outline-none resize-y"
                />

                <GlassInput
                  size="sm"
                  placeholder={t('documents.tagsPlaceholder')}
                  value={editorTags}
                  onChange={(e) => setEditorTags(e.target.value)}
                />

                <div className="flex items-center justify-between gap-2 pt-1">
                  <GlassButton
                    variant="danger"
                    size="sm"
                    loading={busyId === selectedNote.id}
                    onClick={() => void handleDeleteNote(selectedNote.id)}
                    leftIcon={<Trash2 size={14} />}
                  >
                    {t('common.revoke')}
                  </GlassButton>

                  <GlassButton
                    type="submit"
                    variant="primary"
                    size="sm"
                    loading={savingNote}
                    leftIcon={<Save size={14} />}
                  >
                    {t('common.save')}
                  </GlassButton>
                </div>
              </form>
            )}
          </AmbientGlowCard>
        </div>
      ) : activeTab === 'calendar' ? (
        /* TAB 2: CALENDAR */
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
          <AmbientGlowCard
            glow="blue"
            glowIntensity="subtle"
            padding="md"
            className="lg:col-span-7"
          >
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-semibold capitalize text-[var(--fmkal-text-primary)]">
                {monthLabel}
              </h2>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() =>
                    setViewMonth(
                      new Date(
                        viewMonth.getFullYear(),
                        viewMonth.getMonth() - 1,
                        1,
                      ),
                    )
                  }
                  aria-label={t('common.back')}
                  className="p-1.5 rounded-lg bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] cursor-pointer"
                >
                  <ChevronLeft size={15} />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    setViewMonth(
                      new Date(
                        viewMonth.getFullYear(),
                        viewMonth.getMonth() + 1,
                        1,
                      ),
                    )
                  }
                  aria-label={t('common.next')}
                  className="p-1.5 rounded-lg bg-[var(--fmkal-surface-input)] text-[var(--fmkal-text-secondary)] hover:text-[var(--fmkal-text-primary)] cursor-pointer"
                >
                  <ChevronRight size={15} />
                </button>
              </div>
            </div>

            <div className="grid grid-cols-7 gap-1.5 text-center text-xs">
              {calendarDays.map((day, idx) => {
                if (!day) {
                  return <div key={`blank-${idx}`} className="h-12" />;
                }
                const key = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`;
                const hasEvent = eventDayKeys.has(key);
                return (
                  <div
                    key={key}
                    className={`h-12 rounded-xl flex flex-col items-center justify-center border ${
                      hasEvent
                        ? 'bg-[var(--fmkal-accent-electric-soft)] border-[var(--fmkal-accent-electric)] text-[var(--fmkal-text-primary)] font-semibold'
                        : 'bg-[var(--fmkal-surface-input)] border-[var(--fmkal-border-subtle)] text-[var(--fmkal-text-secondary)]'
                    }`}
                  >
                    <span>{day.getDate()}</span>
                    {hasEvent && (
                      <span className="w-1.5 h-1.5 rounded-full bg-[var(--fmkal-glow-cyan)] mt-0.5" />
                    )}
                  </div>
                );
              })}
            </div>
          </AmbientGlowCard>

          <div className="lg:col-span-5 flex flex-col gap-4">
            <AmbientGlowCard glow="cyan" glowIntensity="subtle" padding="md">
              <h2 className="text-sm font-semibold text-[var(--fmkal-text-primary)] mb-3">
                {t('productivity.newEvent')}
              </h2>
              <form
                onSubmit={(e) => void handleCreateEvent(e)}
                className="flex flex-col gap-3"
              >
                <GlassInput
                  size="sm"
                  label={t('productivity.eventTitle')}
                  value={evTitle}
                  onChange={(e) => setEvTitle(e.target.value)}
                  required
                />
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <GlassInput
                    size="sm"
                    type="datetime-local"
                    label={t('productivity.startDate')}
                    value={evStart}
                    onChange={(e) => setEvStart(e.target.value)}
                    required
                  />
                  <GlassInput
                    size="sm"
                    type="datetime-local"
                    label={t('productivity.endDate')}
                    value={evEnd}
                    onChange={(e) => setEvEnd(e.target.value)}
                    required
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-2 text-xs text-[var(--fmkal-text-primary)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={evAllDay}
                      onChange={(e) => setEvAllDay(e.target.checked)}
                      className="rounded accent-[var(--fmkal-accent-electric)]"
                    />
                    <span>{t('productivity.allDay')}</span>
                  </label>
                  <select
                    aria-label={t('productivity.recurrence')}
                    value={evRecurrence}
                    onChange={(e) =>
                      setEvRecurrence(e.target.value as CalendarRecurrence)
                    }
                    className="rounded-xl px-2.5 py-1.5 text-xs bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)]"
                  >
                    <option value="NONE">{t('productivity.recNone')}</option>
                    <option value="DAILY">{t('productivity.recDaily')}</option>
                    <option value="WEEKLY">
                      {t('productivity.recWeekly')}
                    </option>
                    <option value="MONTHLY">
                      {t('productivity.recMonthly')}
                    </option>
                  </select>
                </div>
                <div className="flex justify-end">
                  <GlassButton
                    type="submit"
                    variant="primary"
                    size="sm"
                    loading={busyId === 'create-event'}
                    leftIcon={<Plus size={14} />}
                  >
                    {t('productivity.newEvent')}
                  </GlassButton>
                </div>
              </form>
            </AmbientGlowCard>

            <AmbientGlowCard glow="purple" glowIntensity="subtle" padding="md">
              {events.length === 0 ? (
                <p className="py-6 text-center text-xs text-[var(--fmkal-text-secondary)]">
                  {t('productivity.emptyEvents')}
                </p>
              ) : (
                <ul className="divide-y divide-[var(--fmkal-surface-divider)] text-xs">
                  {events.map((ev) => (
                    <li
                      key={ev.id}
                      className="py-2.5 flex items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <p className="font-semibold text-[var(--fmkal-text-primary)] truncate">
                          {ev.title}
                        </p>
                        <p className="text-[var(--fmkal-text-muted)]">
                          {formatDateTime(ev.startAt)}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={busyId === ev.id}
                        onClick={() => void handleDeleteEvent(ev.id)}
                        aria-label={t('common.revoke')}
                        className="p-1.5 rounded-lg text-[var(--fmkal-text-muted)] hover:text-[var(--fmkal-accent-danger)] cursor-pointer"
                      >
                        <Trash2 size={14} />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </AmbientGlowCard>
          </div>
        </div>
      ) : activeTab === 'tasks' ? (
        /* TAB 3: KANBAN TASKS */
        <div className="flex flex-col gap-4">
          <AmbientGlowCard glow="emerald" glowIntensity="subtle" padding="md">
            <form
              onSubmit={(e) => void handleCreateTask(e)}
              className="flex flex-wrap items-end gap-3"
            >
              <div className="flex-1 min-w-[200px]">
                <GlassInput
                  size="sm"
                  label={t('productivity.taskTitle')}
                  value={taskTitle}
                  onChange={(e) => setTaskTitle(e.target.value)}
                  required
                />
              </div>
              <select
                value={taskPriority}
                onChange={(e) =>
                  setTaskPriority(e.target.value as TaskPriority)
                }
                className="rounded-xl px-3 py-2 text-xs bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] text-[var(--fmkal-text-primary)]"
              >
                <option value="LOW">{t('productivity.priorityLow')}</option>
                <option value="MEDIUM">
                  {t('productivity.priorityMedium')}
                </option>
                <option value="HIGH">{t('productivity.priorityHigh')}</option>
              </select>
              <GlassInput
                size="sm"
                type="date"
                label={t('productivity.dueDate')}
                value={taskDue}
                onChange={(e) => setTaskDue(e.target.value)}
              />
              <GlassButton
                type="submit"
                variant="primary"
                size="sm"
                loading={busyId === 'create-task'}
                leftIcon={<Plus size={14} />}
              >
                {t('productivity.newTask')}
              </GlassButton>
            </form>
          </AmbientGlowCard>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            {KANBAN_COLUMNS.map((col) => {
              const colTasks = tasks.filter((tk) => tk.status === col.status);
              const isOver = dragOverCol === col.status;
              return (
                <div
                  key={col.status}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragOverCol(col.status);
                  }}
                  onDragLeave={() => setDragOverCol(null)}
                  onDrop={(e) => handleColumnDrop(e, col.status)}
                  className={`rounded-2xl transition-all ${
                    isOver ? 'ring-2 ring-[var(--fmkal-accent-electric)]' : ''
                  }`}
                >
                  <AmbientGlowCard
                    glow={
                      col.status === 'DONE'
                        ? 'emerald'
                        : col.status === 'IN_PROGRESS'
                          ? 'amber'
                          : 'cyan'
                    }
                    glowIntensity="subtle"
                    padding="md"
                    className="h-full"
                  >
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--fmkal-text-secondary)] mb-3">
                      {t(col.labelKey)} ({colTasks.length})
                    </h3>
                    {colTasks.length === 0 ? (
                      <p className="py-8 text-center text-xs text-[var(--fmkal-text-muted)]">
                        {t('productivity.emptyTasks')}
                      </p>
                    ) : (
                      <div className="flex flex-col gap-2">
                        {colTasks.map((task) => (
                          <div
                            key={task.id}
                            draggable
                            onDragStart={(e) => handleTaskDragStart(e, task.id)}
                            className="p-3 rounded-xl bg-[var(--fmkal-surface-input)] border border-[var(--fmkal-border-glass)] hover:border-[var(--fmkal-border-strong)] cursor-grab active:cursor-grabbing flex flex-col gap-2"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="flex items-center gap-1.5 min-w-0">
                                <GripVertical
                                  size={13}
                                  className="text-[var(--fmkal-text-muted)] shrink-0"
                                  aria-hidden="true"
                                />
                                <p className="text-xs font-semibold text-[var(--fmkal-text-primary)] break-words">
                                  {task.title}
                                </p>
                              </div>
                              <button
                                type="button"
                                disabled={busyId === task.id}
                                onClick={() => void handleDeleteTask(task.id)}
                                aria-label={t('common.revoke')}
                                className="text-[var(--fmkal-text-muted)] hover:text-[var(--fmkal-accent-danger)] cursor-pointer shrink-0"
                              >
                                <Trash2 size={12} />
                              </button>
                            </div>
                            <div className="flex items-center justify-between gap-2 text-[11px]">
                              <span
                                className={`px-2 py-0.5 rounded-full font-medium ${priorityBadgeClass(task.priority)}`}
                              >
                                {priorityLabel(task.priority)}
                              </span>
                              {task.dueAt && (
                                <span className="text-[var(--fmkal-text-muted)]">
                                  {task.dueAt.slice(0, 10)}
                                </span>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </AmbientGlowCard>
                </div>
              );
            })}
          </div>
        </div>
      ) : activeTab === 'bookmarks' ? (
        /* TAB 4: BOOKMARKS */
        <div className="flex flex-col gap-4">
          <AmbientGlowCard glow="purple" glowIntensity="subtle" padding="md">
            <form
              onSubmit={(e) => void handleCreateBookmark(e)}
              className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end"
            >
              <GlassInput
                size="sm"
                label={t('productivity.bookmarkTitle')}
                value={bmTitle}
                onChange={(e) => setBmTitle(e.target.value)}
                required
              />
              <GlassInput
                size="sm"
                type="url"
                label={t('productivity.bookmarkUrl')}
                placeholder="https://..."
                value={bmUrl}
                onChange={(e) => setBmUrl(e.target.value)}
                required
              />
              <div className="flex items-end gap-2">
                <div className="flex-1">
                  <GlassInput
                    size="sm"
                    placeholder={t('documents.tagsPlaceholder')}
                    value={bmTags}
                    onChange={(e) => setBmTags(e.target.value)}
                  />
                </div>
                <GlassButton
                  type="submit"
                  variant="primary"
                  size="sm"
                  loading={busyId === 'create-bookmark'}
                  leftIcon={<Plus size={14} />}
                >
                  {t('productivity.newBookmark')}
                </GlassButton>
              </div>
            </form>
          </AmbientGlowCard>

          {bookmarks.length === 0 ? (
            <AmbientGlowCard glow="purple" glowIntensity="subtle" padding="lg">
              <p className="py-10 text-center text-sm text-[var(--fmkal-text-secondary)]">
                {t('productivity.emptyBookmarks')}
              </p>
            </AmbientGlowCard>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {bookmarks.map((bm) => (
                <AmbientGlowCard
                  key={bm.id}
                  glow="purple"
                  glowIntensity="subtle"
                  padding="md"
                >
                  <div className="flex flex-col gap-2.5 justify-between h-full">
                    <div>
                      <p className="text-sm font-semibold text-[var(--fmkal-text-primary)] truncate">
                        {bm.title}
                      </p>
                      <p className="mt-0.5 text-xs font-mono text-[var(--fmkal-text-muted)] truncate">
                        {bm.url}
                      </p>
                    </div>
                    {bm.tags.length > 0 && (
                      <div className="flex flex-wrap gap-1">
                        {bm.tags.map((tg) => (
                          <span
                            key={tg}
                            className="px-2 py-0.5 rounded-full text-[10px] bg-[var(--fmkal-accent-electric-soft)] text-[var(--fmkal-accent-electric)]"
                          >
                            #{tg}
                          </span>
                        ))}
                      </div>
                    )}
                    <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--fmkal-surface-divider)]">
                      {isSafeHttpUrl(bm.url) && (
                        <a
                          href={bm.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="fmkal-btn fmkal-btn--glass fmkal-btn--sm inline-flex items-center gap-1.5"
                        >
                          <ExternalLink size={12} aria-hidden="true" />
                          <span>{t('productivity.openLink')}</span>
                        </a>
                      )}
                      <GlassButton
                        variant="danger"
                        size="sm"
                        loading={busyId === bm.id}
                        onClick={() => void handleDeleteBookmark(bm.id)}
                        leftIcon={<Trash2 size={12} />}
                      >
                        {t('common.revoke')}
                      </GlassButton>
                    </div>
                  </div>
                </AmbientGlowCard>
              ))}
            </div>
          )}
        </div>
      ) : (
        /* TAB 5: CLIPBOARD */
        <div className="flex flex-col gap-4">
          <AmbientGlowCard glow="teal" glowIntensity="subtle" padding="md">
            <form
              onSubmit={(e) => void handleDropToClipboard(e)}
              className="flex flex-wrap items-end gap-3"
            >
              <div className="flex-1 min-w-[240px]">
                <GlassInput
                  size="sm"
                  placeholder={t('productivity.clipboardPlaceholder')}
                  value={clipContent}
                  onChange={(e) => setClipContent(e.target.value)}
                  required
                />
              </div>
              <GlassButton
                type="submit"
                variant="primary"
                size="sm"
                loading={busyId === 'create-clip'}
                leftIcon={<Clipboard size={14} />}
              >
                {t('productivity.dropToClipboard')}
              </GlassButton>
            </form>
          </AmbientGlowCard>

          <AmbientGlowCard glow="cyan" glowIntensity="subtle" padding="md">
            {drops.length === 0 ? (
              <p className="py-10 text-center text-sm text-[var(--fmkal-text-secondary)]">
                {t('productivity.emptyClipboard')}
              </p>
            ) : (
              <ul className="divide-y divide-[var(--fmkal-surface-divider)]">
                {drops.map((drop) => {
                  const isCopied = copiedId === drop.id;
                  return (
                    <li
                      key={drop.id}
                      className="py-3 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-sm text-[var(--fmkal-text-primary)] break-all">
                          {drop.content}
                        </p>
                        <p className="mt-1 text-[11px] text-[var(--fmkal-text-muted)]">
                          {drop.kind}
                          {drop.deviceLabel
                            ? ` · ${t('productivity.deviceLabel')}: ${drop.deviceLabel}`
                            : ''}{' '}
                          · {formatDateTime(drop.createdAt)}
                        </p>
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        <GlassButton
                          variant={isCopied ? 'emerald' : 'glass'}
                          size="sm"
                          onClick={() => void handleCopyDrop(drop)}
                          leftIcon={
                            isCopied ? <Check size={13} /> : <Copy size={13} />
                          }
                        >
                          {isCopied
                            ? t('productivity.copied')
                            : t('productivity.copyContent')}
                        </GlassButton>
                        <GlassButton
                          variant="danger"
                          size="sm"
                          loading={busyId === drop.id}
                          onClick={() => void handleDeleteDrop(drop.id)}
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
        </div>
      )}
    </div>
  );
}
