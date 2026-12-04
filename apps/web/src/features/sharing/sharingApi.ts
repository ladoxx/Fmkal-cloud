import type {
  AddContactRequest,
  ContactItemDto,
  CreateCommentRequest,
  CreatePublicLinkRequest,
  CreateShareAclRequest,
  FileCommentDto,
  PublicLinkDto,
  ShareAclItemDto,
  UpdateShareAclRequest,
} from '@fmkal/shared';
import { apiRequest } from '../../lib/apiClient';

export type ContactUpdateAction = 'accept' | 'block';

export interface ListCommentsParams {
  readonly fileId?: string | null;
  readonly folderId?: string | null;
}

export async function listContacts(): Promise<ContactItemDto[]> {
  return apiRequest<ContactItemDto[]>('/sharing/contacts', { method: 'GET' });
}

export async function addContact(identifier: string): Promise<ContactItemDto> {
  const payload: AddContactRequest = { identifier: identifier.trim() };
  return apiRequest<ContactItemDto>('/sharing/contacts', {
    method: 'POST',
    body: payload,
  });
}

export async function updateContact(
  id: string,
  action: ContactUpdateAction,
): Promise<ContactItemDto> {
  return apiRequest<ContactItemDto>(
    `/sharing/contacts/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: { action },
    },
  );
}

export async function removeContact(id: string): Promise<void> {
  await apiRequest<unknown>(`/sharing/contacts/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function listMyShares(): Promise<ShareAclItemDto[]> {
  return apiRequest<ShareAclItemDto[]>('/sharing/my-shares', {
    method: 'GET',
  });
}

export async function listSharedWithMe(): Promise<ShareAclItemDto[]> {
  return apiRequest<ShareAclItemDto[]>('/sharing/shared-with-me', {
    method: 'GET',
  });
}

export async function createShareAcl(
  payload: CreateShareAclRequest,
): Promise<ShareAclItemDto> {
  return apiRequest<ShareAclItemDto>('/sharing/acl', {
    method: 'POST',
    body: payload,
  });
}

export async function updateShareAcl(
  id: string,
  payload: UpdateShareAclRequest,
): Promise<ShareAclItemDto> {
  return apiRequest<ShareAclItemDto>(
    `/sharing/acl/${encodeURIComponent(id)}`,
    {
      method: 'PATCH',
      body: payload,
    },
  );
}

export async function revokeShareAcl(id: string): Promise<void> {
  await apiRequest<unknown>(`/sharing/acl/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

export async function listPublicLinks(): Promise<PublicLinkDto[]> {
  return apiRequest<PublicLinkDto[]>('/sharing/public-links', {
    method: 'GET',
  });
}

export async function createPublicLink(
  payload: CreatePublicLinkRequest,
): Promise<PublicLinkDto> {
  return apiRequest<PublicLinkDto>('/sharing/public-links', {
    method: 'POST',
    body: payload,
  });
}

export async function revokePublicLink(id: string): Promise<void> {
  await apiRequest<unknown>(
    `/sharing/public-links/${encodeURIComponent(id)}`,
    {
      method: 'DELETE',
    },
  );
}

export async function listComments(
  params: ListCommentsParams,
): Promise<FileCommentDto[]> {
  const query = new URLSearchParams();
  if (params.fileId) {
    query.set('fileId', params.fileId);
  }
  if (params.folderId) {
    query.set('folderId', params.folderId);
  }
  const qs = query.toString();
  const path =
    qs.length > 0 ? `/sharing/comments?${qs}` : '/sharing/comments';
  return apiRequest<FileCommentDto[]>(path, { method: 'GET' });
}

export async function createComment(
  payload: CreateCommentRequest,
): Promise<FileCommentDto> {
  return apiRequest<FileCommentDto>('/sharing/comments', {
    method: 'POST',
    body: payload,
  });
}

export async function deleteComment(id: string): Promise<void> {
  await apiRequest<unknown>(`/sharing/comments/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}
