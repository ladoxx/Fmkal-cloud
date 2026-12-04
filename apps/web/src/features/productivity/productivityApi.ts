import type {
  BookmarkItemDto,
  CalendarEventDto,
  ClipboardDropDto,
  CreateBookmarkRequest,
  CreateCalendarEventRequest,
  CreateClipboardDropRequest,
  CreateNoteRequest,
  CreateTaskRequest,
  NoteItemDto,
  TaskItemDto,
  UpdateBookmarkRequest,
  UpdateCalendarEventRequest,
  UpdateNoteRequest,
  UpdateTaskRequest,
} from '@fmkal/shared';
import { apiRequest } from '../../lib/apiClient';

// --- NOTES ---
export async function listNotes(search?: string): Promise<NoteItemDto[]> {
  const trimmed = search?.trim();
  const path =
    trimmed && trimmed.length > 0
      ? `/notes?search=${encodeURIComponent(trimmed)}`
      : '/notes';
  return apiRequest<NoteItemDto[]>(path, { method: 'GET' });
}

export async function createNote(
  payload: CreateNoteRequest,
): Promise<NoteItemDto> {
  return apiRequest<NoteItemDto>('/notes', { method: 'POST', body: payload });
}

export async function updateNote(
  id: string,
  payload: UpdateNoteRequest,
): Promise<NoteItemDto> {
  return apiRequest<NoteItemDto>(`/notes/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function deleteNote(id: string): Promise<void> {
  await apiRequest<unknown>(`/notes/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

// --- CALENDAR ---
export async function listCalendarEvents(): Promise<CalendarEventDto[]> {
  return apiRequest<CalendarEventDto[]>('/calendar/events', { method: 'GET' });
}

export async function createCalendarEvent(
  payload: CreateCalendarEventRequest,
): Promise<CalendarEventDto> {
  return apiRequest<CalendarEventDto>('/calendar/events', {
    method: 'POST',
    body: payload,
  });
}

export async function updateCalendarEvent(
  id: string,
  payload: UpdateCalendarEventRequest,
): Promise<CalendarEventDto> {
  return apiRequest<CalendarEventDto>(
    `/calendar/events/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: payload,
    },
  );
}

export async function deleteCalendarEvent(id: string): Promise<void> {
  await apiRequest<unknown>(`/calendar/events/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

// --- TASKS (KANBAN) ---
export async function listTasks(): Promise<TaskItemDto[]> {
  return apiRequest<TaskItemDto[]>('/tasks', { method: 'GET' });
}

export async function createTask(
  payload: CreateTaskRequest,
): Promise<TaskItemDto> {
  return apiRequest<TaskItemDto>('/tasks', { method: 'POST', body: payload });
}

export async function updateTask(
  id: string,
  payload: UpdateTaskRequest,
): Promise<TaskItemDto> {
  return apiRequest<TaskItemDto>(`/tasks/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function deleteTask(id: string): Promise<void> {
  await apiRequest<unknown>(`/tasks/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

// --- BOOKMARKS ---
export async function listBookmarks(
  search?: string,
): Promise<BookmarkItemDto[]> {
  const trimmed = search?.trim();
  const path =
    trimmed && trimmed.length > 0
      ? `/bookmarks?search=${encodeURIComponent(trimmed)}`
      : '/bookmarks';
  return apiRequest<BookmarkItemDto[]>(path, { method: 'GET' });
}

export async function createBookmark(
  payload: CreateBookmarkRequest,
): Promise<BookmarkItemDto> {
  return apiRequest<BookmarkItemDto>('/bookmarks', {
    method: 'POST',
    body: payload,
  });
}

export async function updateBookmark(
  id: string,
  payload: UpdateBookmarkRequest,
): Promise<BookmarkItemDto> {
  return apiRequest<BookmarkItemDto>(`/bookmarks/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: payload,
  });
}

export async function deleteBookmark(id: string): Promise<void> {
  await apiRequest<unknown>(`/bookmarks/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

// --- CLIPBOARD ---
export async function listClipboardDrops(): Promise<ClipboardDropDto[]> {
  return apiRequest<ClipboardDropDto[]>('/clipboard', { method: 'GET' });
}

export async function createClipboardDrop(
  payload: CreateClipboardDropRequest,
): Promise<ClipboardDropDto> {
  return apiRequest<ClipboardDropDto>('/clipboard', {
    method: 'POST',
    body: payload,
  });
}

export async function deleteClipboardDrop(id: string): Promise<void> {
  await apiRequest<unknown>(`/clipboard/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}
