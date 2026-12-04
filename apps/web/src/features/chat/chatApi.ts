import type {
  ChatMessageDto,
  ChatRoomDto,
  CreateChatRoomRequest,
  SendChatMessageRequest,
} from '@fmkal/shared';
import { apiRequest } from '../../lib/apiClient';

export async function listChatRooms(): Promise<ChatRoomDto[]> {
  return apiRequest<ChatRoomDto[]>('/chat/rooms', { method: 'GET' });
}

export async function createChatRoom(
  payload: CreateChatRoomRequest,
): Promise<ChatRoomDto> {
  return apiRequest<ChatRoomDto>('/chat/rooms', {
    method: 'POST',
    body: payload,
  });
}

export async function listChatMessages(
  roomId: string,
): Promise<ChatMessageDto[]> {
  return apiRequest<ChatMessageDto[]>(
    `/chat/rooms/${encodeURIComponent(roomId)}/messages`,
    { method: 'GET' },
  );
}

export async function sendChatMessage(
  roomId: string,
  payload: SendChatMessageRequest,
): Promise<ChatMessageDto> {
  return apiRequest<ChatMessageDto>(
    `/chat/rooms/${encodeURIComponent(roomId)}/messages`,
    {
      method: 'POST',
      body: payload,
    },
  );
}
