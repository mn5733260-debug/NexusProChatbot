import { AppError } from './http.js';

export async function messagesOf(store, conversationId, limit = 0) {
  const rows = (await store.find('messages', (m) => m.conversation_id === conversationId)).sort((a, b) =>
    String(a.created_at).localeCompare(String(b.created_at)),
  );
  if (limit > 0 && rows.length > limit) return rows.slice(rows.length - limit);
  return rows;
}

export async function ownedConversation(store, user, id) {
  if (!id) return null;
  const conversation = await store.get('conversations', String(id));
  if (!conversation || conversation.user_id !== user.id) return null;
  return conversation;
}

export function publicMessage(message) {
  return {
    id: message.id,
    role: message.role,
    content: message.content,
    images: Array.isArray(message.images) ? message.images : [],
    sources: message.sources || [],
    model: message.model || null,
    createdAt: message.created_at,
  };
}

export function publicConversation(conversation, extra = {}) {
  return {
    id: conversation.id,
    title: conversation.title,
    mode: conversation.mode || 'chat',
    createdAt: conversation.created_at,
    updatedAt: conversation.updated_at,
    ...extra,
  };
}

export async function deleteConversationCascade(store, conversationId) {
  await store.removeWhere('messages', (m) => m.conversation_id === conversationId);
  await store.removeWhere('shares', (s) => s.conversation_id === conversationId);
  await store.remove('conversations', conversationId);
}

export function deriveTitle(text) {
  const cleaned = String(text || '').replace(/\s+/g, ' ').trim();
  if (!cleaned) return 'New chat';
  return cleaned.length > 60 ? `${cleaned.slice(0, 57)}…` : cleaned;
}

export async function assertConversationOwner(store, user, id) {
  const conversation = await ownedConversation(store, user, id);
  if (!conversation) {
    throw new AppError('Conversation not found.', { status: 404, code: 'not_found' });
  }
  return conversation;
}
