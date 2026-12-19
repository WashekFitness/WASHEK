import { useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase';
import { supabaseApi, ensureValidUuid } from '@/lib/supabaseApi';
import { queryClientInstance } from '@/lib/query-client';
import {
  fetchKaelAppContext,
  parseKaelActions,
  validateKaelRoute,
} from '@/lib/kaelAppContext';
import { getKaelSystemPrompt } from '@/lib/trainingTypes';
import { getLocalDateKey, getUserTimeZone } from '@/lib/dateUtils';
import {
  getCurrentMonthKey,
  getPlanLimit,
  getServerMessageStats,
  syncQuotaAcrossApp,
} from '@/lib/messageLimit';
import { resolveEffectivePlan } from '@/lib/subscription';

export const STORAGE_MESSAGES_PREFIX = 'washek_kael_messages_';
export const STORAGE_CHATS_PREFIX = 'washek_kael_chats_';
export const STORAGE_ACTIVE_PREFIX = 'washek_kael_active_chat_';
export const STORAGE_DELETED_CHATS_PREFIX = 'washek_kael_deleted_chats_';
const IDB_NAME = 'washek_kael_db';
const IDB_STORE = 'kael_state';
const CONTEXT_MESSAGE_COUNT = 10;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function generateUUID() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function deterministicUuidFromSeed(seed) {
  const str = String(seed || 'kael_msg');
  if (UUID_REGEX.test(str.trim())) return str.trim().toLowerCase();
  const hashes = [0x811c9dc5, 0x9e3779b1, 0x85ebca77, 0xc2b2ae3d];
  for (let h = 0; h < 4; h++) {
    let hash = hashes[h];
    for (let i = 0; i < str.length; i++) {
      hash ^= str.charCodeAt(i) + h * 31;
      hash = Math.imul(hash, 0x01000193);
    }
    hashes[h] = hash >>> 0;
  }
  const hex = hashes.map((n) => n.toString(16).padStart(8, '0')).join('');
  const variantNibble = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variantNibble}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function normalizeMessageId(id, fallbackSeed = '') {
  if (typeof id === 'string' && UUID_REGEX.test(id.trim())) {
    return id.trim().toLowerCase();
  }
  return deterministicUuidFromSeed(id || fallbackSeed || generateUUID());
}

function deduplicateMessages(messagesList) {
  const sorted = [...(messagesList || [])]
    .filter((m) => m && m.id)
    .sort(
      (a, b) =>
        new Date(a.created_date || a.created_at || 0).getTime() -
        new Date(b.created_date || b.created_at || 0).getTime()
    );

  const uniqueMessages = [];
  const lastByChat = new Map();
  const seenKeyTimes = new Map();
  const redundantSyncedIds = [];

  for (const rawMsg of sorted) {
    const chatId = getMessageChatId(rawMsg);
    const normalizedId = normalizeMessageId(
      rawMsg.id,
      `${chatId}:${rawMsg.role}:${rawMsg.created_at || rawMsg.created_date || ''}:${(rawMsg.content || '').slice(0, 48)}`
    );
    const msg = {
      ...rawMsg,
      id: normalizedId,
      created_by: chatId,
    };

    const contentTrimmed = typeof msg.content === 'string' ? msg.content.trim() : '';
    const canDedupe = !msg.isStreaming && contentTrimmed.length > 0;
    const msgTime = new Date(msg.created_date || msg.created_at || 0).getTime();

    if (canDedupe) {
      const prevInChat = lastByChat.get(chatId);
      const isConsecutiveDuplicate =
        prevInChat &&
        prevInChat.msg.role === msg.role &&
        typeof prevInChat.msg.content === 'string' &&
        prevInChat.msg.content.trim() === contentTrimmed;

      const contentKey = `${chatId}|${msg.role}|${contentTrimmed}`;
      const recentMatch = seenKeyTimes.get(contentKey);
      const isSimultaneousDuplicate =
        recentMatch && Math.abs(msgTime - recentMatch.time) < 3000;

      if (isConsecutiveDuplicate || isSimultaneousDuplicate) {
        const matchEntry = isConsecutiveDuplicate ? prevInChat : recentMatch;
        const targetIdx = matchEntry.index;
        const existing = uniqueMessages[targetIdx];
        if (existing) {
          if (msg._synced && !existing._synced) {
            uniqueMessages[targetIdx] = msg;
            matchEntry.msg = msg;
          } else if (msg._synced && existing.id !== msg.id) {
            redundantSyncedIds.push(msg.id);
          }
          continue;
        }
      }

      const entry = { msg, index: uniqueMessages.length, time: msgTime };
      lastByChat.set(chatId, entry);
      seenKeyTimes.set(contentKey, entry);
    } else if (contentTrimmed.length > 0) {
      lastByChat.set(chatId, { msg, index: uniqueMessages.length, time: msgTime });
    }

    uniqueMessages.push(msg);
  }

  return { uniqueMessages, redundantSyncedIds };
}

export function getMessageChatId(message) {
  if (!message) return 'chat_initial';
  const val = message.created_by;
  if (typeof val === 'string' && val.startsWith('chat_')) {
    return val;
  }
  return 'chat_initial';
}

export function generateChatTitle(content) {
  if (!content) return 'New Chat';
  const clean = String(content).replace(/[#*`_~]/g, '').trim().split('\n')[0].trim();
  if (!clean) return 'New Chat';
  if (clean.length > 34) {
    return clean.slice(0, 33) + '…';
  }
  return clean;
}

function getInitialUserKey() {
  if (typeof localStorage === 'undefined') return 'guest';
  try {
    const raw = localStorage.getItem('washek_user');
    if (raw) {
      const u = JSON.parse(raw);
      const rawId = u?.id || u?.uid || u?.email;
      if (rawId) {
        return ensureValidUuid(String(rawId)) || String(rawId);
      }
    }
  } catch {
    // ignore storage read error
  }
  return 'guest';
}

function normalizeUserKey(userId) {
  if (!userId || userId === 'guest') return 'guest';
  return ensureValidUuid(String(userId)) || String(userId);
}

function readDeletedChatIds(userKey) {
  const deleted = new Set();
  if (typeof localStorage === 'undefined') return deleted;
  const keys = [STORAGE_DELETED_CHATS_PREFIX + 'all'];
  if (userKey) keys.push(STORAGE_DELETED_CHATS_PREFIX + userKey);

  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(STORAGE_DELETED_CHATS_PREFIX)) {
        keys.push(k);
      }
    }
  } catch {
    // ignore
  }

  for (const key of new Set(keys)) {
    try {
      const raw = localStorage.getItem(key);
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) {
          arr.forEach((id) => {
            if (typeof id === 'string' && id) deleted.add(id);
          });
        }
      }
    } catch {
      // ignore
    }
  }
  return deleted;
}

function writeDeletedChatIds(userKey, chatIds = []) {
  if (!Array.isArray(chatIds) || chatIds.length === 0 || typeof localStorage === 'undefined') return;
  const keys = [STORAGE_DELETED_CHATS_PREFIX + 'all'];
  if (userKey) keys.push(STORAGE_DELETED_CHATS_PREFIX + userKey);
  for (const key of new Set(keys)) {
    try {
      const raw = localStorage.getItem(key);
      const arr = raw ? JSON.parse(raw) : [];
      const set = new Set(Array.isArray(arr) ? arr : []);
      chatIds.forEach((id) => {
        if (typeof id === 'string' && id) set.add(id);
      });
      localStorage.setItem(key, JSON.stringify(Array.from(set).slice(-200)));
    } catch {
      // ignore
    }
  }
}

function writeDeletedChatId(userKey, chatId) {
  if (!chatId) return;
  writeDeletedChatIds(userKey, [chatId]);
}

let metaSyncTimer = null;
function scheduleKaelMetaRemoteSync() {
  if (!state.userKey || state.userKey === 'guest') return;
  if (typeof window === 'undefined') return;
  if (metaSyncTimer) window.clearTimeout(metaSyncTimer);
  metaSyncTimer = window.setTimeout(() => {
    metaSyncTimer = null;
    try {
      if (!state.userKey || state.userKey === 'guest') return;
      const deletedIds = Array.from(readDeletedChatIds(state.userKey)).slice(-80);
      const chats = (state.conversations || []).slice(0, 40).map((c) => ({
        id: c.id,
        title: c.title || 'New Chat',
        created_at: c.created_at,
        updated_at: c.updated_at || c.created_at,
        last_message: String(c.last_message || '').slice(0, 80),
      }));
      supabaseApi.auth
        .updateMe({
          washek_kael_meta: {
            chats,
            deletedIds,
            updatedAt: new Date().toISOString(),
          },
        })
        .catch(() => {});
    } catch {
      // non-blocking metadata sync
    }
  }, 900);
}

function readCachedChats(userKey, deletedIds) {
  const chatMap = new Map();
  if (typeof localStorage === 'undefined') return [];
  const keysToScan = new Set([
    STORAGE_CHATS_PREFIX + (userKey || 'guest'),
    STORAGE_CHATS_PREFIX + 'all',
    STORAGE_CHATS_PREFIX + 'guest',
    STORAGE_CHATS_PREFIX + 'athlete',
  ]);
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith(STORAGE_CHATS_PREFIX)) {
      keysToScan.add(k);
    }
  }

  keysToScan.forEach((key) => {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      parsed.forEach((c) => {
        if (c && c.id && !deletedIds.has(c.id)) {
          const existing = chatMap.get(c.id);
          if (!existing) {
            chatMap.set(c.id, { ...c });
          } else {
            const cTime = new Date(c.updated_at || c.created_at || 0).getTime();
            const exTime = new Date(existing.updated_at || existing.created_at || 0).getTime();
            if (cTime > exTime) {
              chatMap.set(c.id, { ...existing, ...c });
            }
          }
        }
      });
    } catch {
      // ignore parse errors
    }
  });

  return Array.from(chatMap.values());
}

function readCachedMessages(userKey, deletedIds) {
  const msgMap = new Map();
  if (typeof localStorage === 'undefined') return [];
  const keysToScan = new Set([
    STORAGE_MESSAGES_PREFIX + (userKey || 'guest'),
    STORAGE_MESSAGES_PREFIX + 'all',
    STORAGE_MESSAGES_PREFIX + 'guest',
    STORAGE_MESSAGES_PREFIX + 'athlete',
  ]);
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith(STORAGE_MESSAGES_PREFIX)) {
      keysToScan.add(k);
    }
  }

  keysToScan.forEach((key) => {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      parsed.forEach((m) => {
        if (!m || !m.id) return;
        const chatId = getMessageChatId(m);
        if (deletedIds.has(chatId)) return;
        const rawContent = typeof m.content === 'string' ? m.content : '';
        if (m.role === 'assistant' && !rawContent.trim()) return;
        const rawId = String(m.id);
        const canonicalId = normalizeMessageId(
          rawId,
          `${chatId}:${m.role}:${m.created_at || m.created_date || ''}:${(rawContent).slice(0, 48)}`
        );
        const normalized = {
          ...m,
          id: canonicalId,
          created_date: m.created_date || m.created_at || m.createdAt || new Date(0).toISOString(),
          created_at: m.created_at || m.created_date || m.createdAt || new Date(0).toISOString(),
          created_by: chatId,
          // Never leave an old interrupted stream stuck in streaming state after hard reload
          isStreaming: false,
          _synced: Boolean(m._synced),
        };
        const existing = msgMap.get(normalized.id);
        if (!existing) {
          msgMap.set(normalized.id, normalized);
        } else {
          msgMap.set(normalized.id, {
            ...existing,
            ...normalized,
            content:
              normalized.content && normalized.content.length >= (existing.content?.length || 0)
                ? normalized.content
                : existing.content,
            _synced: Boolean(existing._synced || normalized._synced),
          });
        }
      });
    } catch {
      // ignore parse errors
    }
  });

  return deduplicateMessages(Array.from(msgMap.values())).uniqueMessages;
}

function readSavedActiveChatId(userKey) {
  if (typeof localStorage === 'undefined') return null;
  return (
    localStorage.getItem(STORAGE_ACTIVE_PREFIX + userKey) ||
    localStorage.getItem(STORAGE_ACTIVE_PREFIX + 'all') ||
    localStorage.getItem(STORAGE_ACTIVE_PREFIX + 'guest') ||
    null
  );
}

function persistSnapshotToStorage(userKey, conversations, messages, activeChatId) {
  if (typeof localStorage === 'undefined') return;
  try {
    const { uniqueMessages } = deduplicateMessages(messages);
    const cleanMessages = uniqueMessages
      .filter((m) => m && !m.isError && !(m.role === 'assistant' && !String(m.content || '').trim()))
      .map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content,
        created_at: m.created_at || m.created_date,
        created_date: m.created_date || m.created_at,
        created_by: m.created_by || 'chat_initial',
        user_id: m.user_id || null,
        isStreaming: Boolean(m.isStreaming),
        _synced: Boolean(m._synced),
      }))
      .slice(-1000);

    const msgKeys = new Set([
      STORAGE_MESSAGES_PREFIX + (userKey || 'guest'),
      STORAGE_MESSAGES_PREFIX + 'all',
      STORAGE_MESSAGES_PREFIX + 'guest',
    ]);
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(STORAGE_MESSAGES_PREFIX)) {
        msgKeys.add(k);
      }
    }
    const serializedMsgs = JSON.stringify(cleanMessages);
    msgKeys.forEach((k) => {
      try {
        localStorage.setItem(k, serializedMsgs);
      } catch {
        // ignore quota exceeded
      }
    });

    const chatKeys = new Set([
      STORAGE_CHATS_PREFIX + (userKey || 'guest'),
      STORAGE_CHATS_PREFIX + 'all',
      STORAGE_CHATS_PREFIX + 'guest',
    ]);
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(STORAGE_CHATS_PREFIX)) {
        chatKeys.add(k);
      }
    }
    const serializedChats = JSON.stringify(conversations);
    chatKeys.forEach((k) => {
      try {
        localStorage.setItem(k, serializedChats);
      } catch {
        // ignore quota exceeded
      }
    });

    if (activeChatId) {
      const activeKeys = new Set([
        STORAGE_ACTIVE_PREFIX + (userKey || 'guest'),
        STORAGE_ACTIVE_PREFIX + 'all',
        STORAGE_ACTIVE_PREFIX + 'guest',
      ]);
      activeKeys.forEach((k) => {
        try {
          localStorage.setItem(k, activeChatId);
        } catch {
          // ignore
        }
      });
    }
  } catch {
    // ignore storage errors
  }

  // Mirror asynchronously to IndexedDB for durable cross-session persistence
  writeIndexedDBSnapshot(userKey, {
    conversations,
    messages: messages
      .filter((m) => m && !m.isError && !(m.role === 'assistant' && !String(m.content || '').trim()))
      .slice(-1000),
    activeChatId,
    updatedAt: Date.now(),
  }).catch(() => {});
}

function openKaelIDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      return reject(new Error('IndexedDB unavailable'));
    }
    const req = indexedDB.open(IDB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function writeIndexedDBSnapshot(key, value) {
  const db = await openKaelIDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(value, `snapshot_${key || 'guest'}`);
    tx.oncomplete = () => resolve(true);
    tx.onerror = () => reject(tx.error);
  });
}

async function readIndexedDBSnapshot(key) {
  try {
    const db = await openKaelIDB();
    return await new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const req = tx.objectStore(IDB_STORE).get(`snapshot_${key || 'guest'}`);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

function buildMergedThreads(baseChats, messagesList, deletedIds) {
  const chatMap = new Map();

  baseChats.forEach((c) => {
    if (c && c.id && !deletedIds.has(c.id)) {
      chatMap.set(c.id, { ...c });
    }
  });

  const byChat = new Map();
  messagesList.forEach((m) => {
    const chatId = getMessageChatId(m);
    if (deletedIds.has(chatId)) return;
    if (!byChat.has(chatId)) byChat.set(chatId, []);
    byChat.get(chatId).push(m);
  });

  byChat.forEach((chatMsgs, chatId) => {
    const existing = chatMap.get(chatId);
    const firstUserMsg = chatMsgs.find((m) => m.role === 'user');
    const lastMsg = chatMsgs[chatMsgs.length - 1];
    const inferredTitle =
      chatId === 'chat_initial'
        ? 'General Coaching'
        : firstUserMsg
          ? generateChatTitle(firstUserMsg.content)
          : 'Chat';

    if (!existing) {
      chatMap.set(chatId, {
        id: chatId,
        title: inferredTitle,
        created_at: chatMsgs[0]?.created_date || chatMsgs[0]?.created_at || new Date().toISOString(),
        updated_at: lastMsg?.created_date || lastMsg?.created_at || new Date().toISOString(),
        last_message: (lastMsg?.content || '').slice(0, 100),
      });
    } else {
      const lastMsgTime = new Date(lastMsg?.created_date || lastMsg?.created_at || 0).getTime();
      const existingTime = new Date(existing.updated_at || existing.created_at || 0).getTime();
      const nextLastPreview = (lastMsg?.content || '').slice(0, 100);
      chatMap.set(chatId, {
        ...existing,
        title: (!existing.title || existing.title === 'New Chat') && firstUserMsg
          ? generateChatTitle(firstUserMsg.content)
          : existing.title,
        last_message: nextLastPreview || existing.last_message || '',
        updated_at: lastMsgTime > existingTime
          ? (lastMsg?.created_date || lastMsg?.created_at)
          : (existing.updated_at || existing.created_at),
      });
    }
  });

  let mergedChats = Array.from(chatMap.values());
  if (mergedChats.length === 0) {
    mergedChats = [
      {
        id: `chat_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        title: 'New Chat',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        last_message: '',
      },
    ];
  }

  mergedChats.sort(
    (a, b) =>
      new Date(b.updated_at || b.created_at || 0).getTime() -
      new Date(a.updated_at || a.created_at || 0).getTime()
  );

  return mergedChats;
}

function messagesEqual(a, b) {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      a[i].id !== b[i].id ||
      a[i].content !== b[i].content ||
      a[i].isStreaming !== b[i].isStreaming ||
      a[i].created_by !== b[i].created_by ||
      a[i].role !== b[i].role
    ) {
      return false;
    }
  }
  return true;
}

function chatsEqual(a, b) {
  if (a === b) return true;
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      a[i].id !== b[i].id ||
      a[i].title !== b[i].title ||
      a[i].last_message !== b[i].last_message ||
      a[i].updated_at !== b[i].updated_at
    ) {
      return false;
    }
  }
  return true;
}

function hydrateInitialState() {
  const userKey = getInitialUserKey();
  const deletedIds = readDeletedChatIds(userKey);
  const cachedMessages = readCachedMessages(userKey, deletedIds);
  const cachedChats = readCachedChats(userKey, deletedIds);
  const conversations = buildMergedThreads(cachedChats, cachedMessages, deletedIds);
  const savedActiveId = readSavedActiveChatId(userKey);
  const activeChatId =
    savedActiveId && conversations.some((c) => c.id === savedActiveId)
      ? savedActiveId
      : conversations[0].id;

  return {
    userKey,
    conversations,
    messages: cachedMessages,
    activeChatId,
    sendingChatIds: {},
    isSending: false,
    hydrated: true,
    syncing: false,
  };
}

let state = hydrateInitialState();
const listeners = new Set();
let activeRemoteSyncPromise = null;
let lastStreamPersistAt = 0;
const activeInFlightAssistantIds = new Set();
const executedAutoActionKeys = new Set();
let cachedAppContextText = '';
let uiCallbacks = {
  navigate: null,
  onQuotaUpdate: null,
  onUserQuotaSync: null,
  onContextUpdated: null,
  onReplyComplete: null,
};

function emitChange() {
  listeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // ignore listener errors
    }
  });
}

function setState(updater, { persist = false } = {}) {
  const next = typeof updater === 'function' ? updater(state) : { ...state, ...updater };
  if (next === state) return;
  state = next;
  if (persist) {
    persistSnapshotToStorage(state.userKey, state.conversations, state.messages, state.activeChatId);
  }
  emitChange();
}

export const kaelStore = {
  getSnapshot() {
    return state;
  },

  subscribe(listener) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },

  ensureUser(userId) {
    const nextKey = normalizeUserKey(userId);
    if (nextKey === state.userKey) return;

    // Non-destructive migration when userId changes from guest -> real UUID:
    // Keep any messages & active conversation already in memory and merge cached data
    const deletedIds = readDeletedChatIds(nextKey);
    const cachedMsgs = readCachedMessages(nextKey, deletedIds);
    const cachedChats = readCachedChats(nextKey, deletedIds);

    const msgMap = new Map();
    cachedMsgs.forEach((m) => msgMap.set(m.id, m));
    state.messages.forEach((m) => {
      if (m && m.id && !deletedIds.has(getMessageChatId(m))) {
        msgMap.set(m.id, { ...(msgMap.get(m.id) || {}), ...m });
      }
    });

    const mergedMsgs = Array.from(msgMap.values()).sort(
      (a, b) => new Date(a.created_date || a.created_at || 0).getTime() - new Date(b.created_date || b.created_at || 0).getTime()
    );
    const mergedChats = buildMergedThreads([...cachedChats, ...state.conversations], mergedMsgs, deletedIds);

    const savedActive = readSavedActiveChatId(nextKey);
    const nextActiveId =
      state.activeChatId && mergedChats.some((c) => c.id === state.activeChatId)
        ? state.activeChatId
        : savedActive && mergedChats.some((c) => c.id === savedActive)
          ? savedActive
          : mergedChats[0].id;

    setState(
      {
        ...state,
        userKey: nextKey,
        conversations: mergedChats,
        messages: mergedMsgs,
        activeChatId: nextActiveId,
      },
      { persist: true }
    );
  },

  async syncWithRemote(userId, options = {}) {
    const targetKey = normalizeUserKey(userId);
    this.ensureUser(targetKey);

    if (activeRemoteSyncPromise) {
      return activeRemoteSyncPromise;
    }

    const { prefetchedMessages = null, remoteMeta = null } = options || {};

    activeRemoteSyncPromise = (async () => {
      try {
        // Also check IndexedDB snapshot in case localStorage was evicted
        const idbSnap = await readIndexedDBSnapshot(targetKey);

        let effectiveMeta = remoteMeta;
        if (!effectiveMeta && typeof localStorage !== 'undefined') {
          try {
            const rawU = localStorage.getItem('washek_user');
            const parsedU = rawU ? JSON.parse(rawU) : null;
            if (parsedU?.washek_kael_meta) {
              effectiveMeta = parsedU.washek_kael_meta;
            }
          } catch {
            // ignore
          }
        }

        if (Array.isArray(effectiveMeta?.deletedIds) && effectiveMeta.deletedIds.length > 0) {
          writeDeletedChatIds(targetKey, effectiveMeta.deletedIds);
        }
        const deletedIds = readDeletedChatIds(targetKey);

        const remoteMsgs = Array.isArray(prefetchedMessages)
          ? prefetchedMessages
          : await supabaseApi.entities.KaelMessage.filter({}, 'created_at', 1500).catch(() => []);
        const normalizedRemote = Array.isArray(remoteMsgs)
          ? remoteMsgs
              .filter((m) => m && m.id && !deletedIds.has(getMessageChatId(m)))
              .map((m) => {
                const chatId = getMessageChatId(m);
                const canonicalId = normalizeMessageId(
                  m.id,
                  `${chatId}:${m.role}:${m.created_at || m.created_date || ''}:${(m.content || '').slice(0, 48)}`
                );
                return {
                  ...m,
                  id: canonicalId,
                  created_date: m.created_date || m.created_at || m.createdAt || new Date(0).toISOString(),
                  created_at: m.created_at || m.created_date || m.createdAt || new Date(0).toISOString(),
                  created_by: chatId,
                  isStreaming: false,
                  _synced: m._synced !== false,
                };
              })
          : [];

        const msgMap = new Map();

        // Layer 1: IndexedDB backup
        if (idbSnap?.messages && Array.isArray(idbSnap.messages)) {
          idbSnap.messages.forEach((m) => {
            if (
              m?.id &&
              !deletedIds.has(getMessageChatId(m)) &&
              !(m.role === 'assistant' && !String(m.content || '').trim())
            ) {
              const chatId = getMessageChatId(m);
              const canonicalId = normalizeMessageId(
                m.id,
                `${chatId}:${m.role}:${m.created_at || m.created_date || ''}:${(m.content || '').slice(0, 48)}`
              );
              const prev = msgMap.get(canonicalId);
              msgMap.set(canonicalId, {
                ...(prev || {}),
                ...m,
                id: canonicalId,
                created_by: chatId,
                isStreaming: false,
                _synced: Boolean(prev?._synced || m._synced),
              });
            }
          });
        }

        // Layer 2: Remote (Supabase) authoritative records
        normalizedRemote.forEach((m) => {
          const existing = msgMap.get(m.id);
          msgMap.set(m.id, {
            ...(existing || {}),
            ...m,
            _synced: Boolean(existing?._synced || m._synced),
          });
        });

        // Layer 3: Current in-memory state ALWAYS wins for active/unsynced/in-flight messages!
        state.messages.forEach((m) => {
          if (!m || !m.id || deletedIds.has(getMessageChatId(m))) return;
          const existing = msgMap.get(m.id);
          const isActivelyStreaming = activeInFlightAssistantIds.has(m.id) || Boolean(m.isStreaming);
          if (
            !existing ||
            isActivelyStreaming ||
            m._localOnly ||
            (m.content && m.content.length >= (existing.content?.length || 0))
          ) {
            msgMap.set(m.id, {
              ...(existing || {}),
              ...m,
              isStreaming: activeInFlightAssistantIds.has(m.id) ? true : Boolean(m.isStreaming),
              _synced: Boolean(existing?._synced || m._synced),
            });
          }
        });

        const { uniqueMessages: mergedMessages, redundantSyncedIds } = deduplicateMessages(
          Array.from(msgMap.values())
        );

        const cachedChats = readCachedChats(targetKey, deletedIds);
        const idbChats = Array.isArray(idbSnap?.conversations) ? idbSnap.conversations : [];
        const remoteMetaChats = Array.isArray(effectiveMeta?.chats) ? effectiveMeta.chats : [];

        // Deduplicate & merge chat metadata (preserving custom titles and newest updated_at)
        const chatMetaMap = new Map();
        [...idbChats, ...cachedChats, ...remoteMetaChats, ...state.conversations].forEach((c) => {
          if (!c || !c.id || deletedIds.has(c.id)) return;
          const prev = chatMetaMap.get(c.id);
          if (!prev) {
            chatMetaMap.set(c.id, { ...c });
          } else {
            const cTime = new Date(c.updated_at || c.created_at || 0).getTime();
            const prevTime = new Date(prev.updated_at || prev.created_at || 0).getTime();
            const chosenTitle =
              c.title && c.title !== 'New Chat' && (cTime >= prevTime || !prev.title || prev.title === 'New Chat')
                ? c.title
                : prev.title || c.title || 'New Chat';
            chatMetaMap.set(c.id, {
              ...(cTime >= prevTime ? { ...prev, ...c } : { ...c, ...prev }),
              title: chosenTitle,
            });
          }
        });

        const mergedChats = buildMergedThreads(
          Array.from(chatMetaMap.values()),
          mergedMessages,
          deletedIds
        );

        // Preserve user's current activeChatId whenever valid so we never visually switch threads,
        // and use a functional updater so messages created while syncWithRemote awaited are never clobbered.
        setState(
          (prev) => {
            const prevDeletedIds = readDeletedChatIds(targetKey);
            const liveMsgMap = new Map(
              mergedMessages
                .filter((m) => m && m.id && !prevDeletedIds.has(getMessageChatId(m)))
                .map((m) => [m.id, m])
            );
            prev.messages.forEach((m) => {
              if (!m || !m.id || prevDeletedIds.has(getMessageChatId(m))) return;
              const existing = liveMsgMap.get(m.id);
              const isActivelyStreaming = activeInFlightAssistantIds.has(m.id) || Boolean(m.isStreaming);
              if (
                !existing ||
                isActivelyStreaming ||
                m._localOnly ||
                (m.content && m.content.length >= (existing.content?.length || 0))
              ) {
                liveMsgMap.set(m.id, {
                  ...(existing || {}),
                  ...m,
                  isStreaming: activeInFlightAssistantIds.has(m.id) ? true : Boolean(m.isStreaming),
                  _synced: Boolean(existing?._synced || m._synced),
                });
              }
            });

            const { uniqueMessages: safeFinalMessages } = deduplicateMessages(
              Array.from(liveMsgMap.values())
            );

            const liveChatMetaMap = new Map();
            [...mergedChats, ...prev.conversations].forEach((c) => {
              if (!c || !c.id || prevDeletedIds.has(c.id)) return;
              const prevChat = liveChatMetaMap.get(c.id);
              if (!prevChat) {
                liveChatMetaMap.set(c.id, { ...c });
              } else {
                const cTime = new Date(c.updated_at || c.created_at || 0).getTime();
                const prevTime = new Date(prevChat.updated_at || prevChat.created_at || 0).getTime();
                const chosenTitle =
                  c.title && c.title !== 'New Chat' && (cTime >= prevTime || !prevChat.title || prevChat.title === 'New Chat')
                    ? c.title
                    : prevChat.title || c.title || 'New Chat';
                liveChatMetaMap.set(c.id, {
                  ...(cTime >= prevTime ? { ...prevChat, ...c } : { ...c, ...prevChat }),
                  title: chosenTitle,
                });
              }
            });

            const safeMergedChats = buildMergedThreads(
              Array.from(liveChatMetaMap.values()),
              safeFinalMessages,
              prevDeletedIds
            );

            const nextActiveId =
              prev.activeChatId && safeMergedChats.some((c) => c.id === prev.activeChatId)
                ? prev.activeChatId
                : safeMergedChats[0].id;

            const hasChanges =
              !messagesEqual(prev.messages, safeFinalMessages) ||
              !chatsEqual(prev.conversations, safeMergedChats) ||
              prev.activeChatId !== nextActiveId;

            if (!hasChanges) {
              return prev;
            }

            return {
              ...prev,
              conversations: safeMergedChats,
              messages: safeFinalMessages,
              activeChatId: nextActiveId,
            };
          },
          { persist: true }
        );

        // Clean up any duplicate rows that accumulated in Supabase kael_messages
        if (targetKey && targetKey !== 'guest' && redundantSyncedIds.length > 0) {
          const validDupIds = redundantSyncedIds.filter((id) => UUID_REGEX.test(id));
          if (validDupIds.length > 0 && typeof supabaseApi?.entities?.KaelMessage?.deleteDuplicateIds === 'function') {
            supabaseApi.entities.KaelMessage.deleteDuplicateIds(validDupIds).catch(() => {});
          }
        }

        // Backfill any unsynced local messages (that are not yet confirmed in Supabase) in bounded parallel batches
        if (targetKey && targetKey !== 'guest') {
          const syncedRemoteIds = new Set(
            normalizedRemote.filter((m) => m._synced).map((m) => m.id)
          );
          const unsynced = mergedMessages.filter(
            (m) =>
              m &&
              m.id &&
              !m.isStreaming &&
              !m.isError &&
              !m._synced &&
              !syncedRemoteIds.has(m.id) &&
              typeof m.content === 'string' &&
              m.content.trim().length > 0
          );

          const newlySyncedIds = new Set();
          const backfillList = unsynced.slice(-200);
          for (let i = 0; i < backfillList.length; i += 4) {
            const batch = backfillList.slice(i, i + 4);
            await Promise.all(
              batch.map(async (msg) => {
                try {
                  const saved = await supabaseApi.entities.KaelMessage.create({
                    id: msg.id,
                    role: msg.role,
                    content: msg.content,
                    created_at: msg.created_at || msg.created_date,
                    created_by: msg.created_by || 'chat_initial',
                  });
                  if (saved?._synced) {
                    newlySyncedIds.add(msg.id);
                  }
                } catch {
                  // ignore individual backfill failure
                }
              })
            );
          }

          if (newlySyncedIds.size > 0) {
            setState(
              (prev) => ({
                ...prev,
                messages: prev.messages.map((m) =>
                  newlySyncedIds.has(m.id) ? { ...m, _synced: true, _localOnly: false } : m
                ),
              }),
              { persist: true }
            );
          }
        }
      } finally {
        activeRemoteSyncPromise = null;
      }
    })();

    return activeRemoteSyncPromise;
  },

  registerUICallbacks(callbacks = {}) {
    uiCallbacks = {
      ...uiCallbacks,
      ...callbacks,
    };
    return () => {
      uiCallbacks = {
        navigate: null,
        onQuotaUpdate: null,
        onUserQuotaSync: null,
        onContextUpdated: null,
        onReplyComplete: null,
      };
    };
  },

  setCachedContextText(text) {
    if (typeof text === 'string' && text) {
      cachedAppContextText = text;
    }
  },

  setSending(isSending, chatId = null) {
    const targetChatId = chatId || state.activeChatId;
    if (!targetChatId) return;
    const nextSendingChatIds = { ...(state.sendingChatIds || {}) };
    if (isSending) {
      nextSendingChatIds[targetChatId] = true;
    } else {
      delete nextSendingChatIds[targetChatId];
    }
    const nextActiveSending = Boolean(nextSendingChatIds[state.activeChatId]);
    setState({
      ...state,
      sendingChatIds: nextSendingChatIds,
      isSending: nextActiveSending,
    });
  },

  selectChat(chatId) {
    if (!chatId || chatId === state.activeChatId) return;
    const nextActiveSending = Boolean(state.sendingChatIds?.[chatId]);
    setState(
      {
        ...state,
        activeChatId: chatId,
        isSending: nextActiveSending,
      },
      { persist: true }
    );
  },

  createNewChat() {
    const newChat = {
      id: `chat_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
      title: 'New Chat',
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      last_message: '',
    };
    const nextConversations = [newChat, ...state.conversations];
    setState(
      {
        ...state,
        conversations: nextConversations,
        activeChatId: newChat.id,
        isSending: false,
      },
      { persist: true }
    );
    scheduleKaelMetaRemoteSync();
    return newChat;
  },

  renameChat(chatId, newTitle) {
    const cleanTitle = (newTitle || '').trim() || 'Chat';
    const nextConversations = state.conversations.map((c) =>
      c.id === chatId ? { ...c, title: cleanTitle, updated_at: new Date().toISOString() } : c
    );
    setState(
      {
        ...state,
        conversations: nextConversations,
      },
      { persist: true }
    );
    scheduleKaelMetaRemoteSync();
  },

  async deleteChat(chatId) {
    if (!chatId) return;
    writeDeletedChatId(state.userKey, chatId);

    const remainingMessages = state.messages.filter((m) => getMessageChatId(m) !== chatId);
    const remainingChats = state.conversations.filter((c) => c.id !== chatId);
    const nextSendingChatIds = { ...(state.sendingChatIds || {}) };
    delete nextSendingChatIds[chatId];

    let nextConversations = remainingChats;
    let nextActiveId = state.activeChatId;

    if (nextConversations.length > 0) {
      if (state.activeChatId === chatId) {
        nextActiveId = nextConversations[0].id;
      }
    } else {
      const freshChat = {
        id: `chat_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        title: 'New Chat',
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        last_message: '',
      };
      nextConversations = [freshChat];
      nextActiveId = freshChat.id;
    }

    setState(
      {
        ...state,
        conversations: nextConversations,
        messages: remainingMessages,
        activeChatId: nextActiveId,
        sendingChatIds: nextSendingChatIds,
        isSending: Boolean(nextSendingChatIds[nextActiveId]),
      },
      { persist: true }
    );

    scheduleKaelMetaRemoteSync();

    try {
      await supabaseApi.entities.KaelMessage.deleteChat(chatId);
    } catch (err) {
      console.warn('[kaelStore] Remote chat deletion note:', err);
    }
  },

  startMessageExchange(trimmedText) {
    let targetChatId = state.activeChatId;
    let nextConversations = [...state.conversations];

    if (!targetChatId || !nextConversations.some((c) => c.id === targetChatId)) {
      targetChatId = `chat_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      nextConversations.unshift({
        id: targetChatId,
        title: generateChatTitle(trimmedText),
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        last_message: trimmedText.slice(0, 100),
      });
    } else {
      nextConversations = nextConversations.map((c) => {
        if (c.id !== targetChatId) return c;
        const needsTitle = !c.title || c.title === 'New Chat';
        return {
          ...c,
          title: needsTitle ? generateChatTitle(trimmedText) : c.title,
          updated_at: new Date().toISOString(),
          last_message: trimmedText.slice(0, 100),
        };
      });
    }

    const previousMessages = state.messages.filter((m) => getMessageChatId(m) === targetChatId);
    const nowIso = new Date().toISOString();
    const assistantIso = new Date(Date.now() + 1).toISOString();

    const userMessage = {
      id: generateUUID(),
      role: 'user',
      content: trimmedText,
      created_date: nowIso,
      created_at: nowIso,
      created_by: targetChatId,
      _localOnly: true,
    };

    const assistantMessage = {
      id: generateUUID(),
      role: 'assistant',
      content: '',
      created_date: assistantIso,
      created_at: assistantIso,
      created_by: targetChatId,
      isStreaming: true,
      _localOnly: true,
    };

    activeInFlightAssistantIds.add(assistantMessage.id);
    const nextSendingChatIds = {
      ...(state.sendingChatIds || {}),
      [targetChatId]: true,
    };
    const nextMessages = [...state.messages, userMessage, assistantMessage];

    setState(
      {
        ...state,
        conversations: nextConversations,
        activeChatId: targetChatId,
        messages: nextMessages,
        sendingChatIds: nextSendingChatIds,
        isSending: Boolean(nextSendingChatIds[targetChatId]),
      },
      { persist: true }
    );

    // Immediately persist user message in remote DB so it is safe even before Kael finishes
    supabaseApi.entities.KaelMessage.create({
      id: userMessage.id,
      role: 'user',
      content: userMessage.content,
      created_at: userMessage.created_at,
      created_by: targetChatId,
    })
      .then((saved) => {
        if (saved?._synced) {
          setState(
            (prev) => ({
              ...prev,
              messages: prev.messages.map((m) =>
                m.id === userMessage.id ? { ...m, _synced: true, _localOnly: false } : m
              ),
            }),
            { persist: true }
          );
        }
      })
      .catch(() => {});

    return {
      chatId: targetChatId,
      previousMessages,
      userMessage,
      assistantId: assistantMessage.id,
      assistantMessage,
    };
  },

  updateStreamingMessage(assistantId, content) {
    if (!assistantId) return;

    const now = Date.now();
    const shouldPersistNow = now - lastStreamPersistAt > 800;

    setState(
      (prev) => {
        let changed = false;
        const nextMessages = prev.messages.map((m) => {
          if (m.id === assistantId) {
            if (m.content === content && m.isStreaming) return m;
            changed = true;
            return { ...m, content, isStreaming: true };
          }
          return m;
        });
        if (!changed) return prev;
        if (shouldPersistNow) {
          lastStreamPersistAt = now;
        }
        return {
          ...prev,
          messages: nextMessages,
        };
      },
      { persist: shouldPersistNow }
    );
  },

  async finalizeAssistantMessage(chatId, assistantId, responseText, userPromptText, options = {}) {
    activeInFlightAssistantIds.delete(assistantId);
    const finalizedAt = new Date().toISOString();
    const isIncomplete = Boolean(options?.incomplete);
    let finalAssistantRecord = null;
    const deletedIds = readDeletedChatIds(state.userKey);
    const isChatDeleted = deletedIds.has(chatId);

    if (isChatDeleted) {
      setState(
        (prev) => {
          const nextSendingChatIds = { ...(prev.sendingChatIds || {}) };
          if (chatId) delete nextSendingChatIds[chatId];
          return {
            ...prev,
            sendingChatIds: nextSendingChatIds,
            isSending: Boolean(nextSendingChatIds[prev.activeChatId]),
          };
        },
        { persist: false }
      );
      return;
    }

    setState(
      (prev) => {
        const nextSendingChatIds = { ...(prev.sendingChatIds || {}) };
        if (chatId) {
          delete nextSendingChatIds[chatId];
        }

        const nextMessages = prev.messages.map((m) => {
          if (m.id === assistantId) {
            finalAssistantRecord = {
              ...m,
              content: responseText,
              isStreaming: false,
              isError: false,
              incomplete: isIncomplete,
              retryPrompt: isIncomplete ? userPromptText : (m.retryPrompt || null),
              created_at: m.created_at || finalizedAt,
              created_date: m.created_date || finalizedAt,
              _localOnly: false,
              _synced: false,
            };
            return finalAssistantRecord;
          }
          return m;
        });

        const nextConversations = prev.conversations
          .map((c) => {
            if (c.id === chatId) {
              const needsTitle = !c.title || c.title === 'New Chat';
              return {
                ...c,
                title: needsTitle ? generateChatTitle(userPromptText) : c.title,
                updated_at: finalizedAt,
                last_message: responseText.slice(0, 100),
              };
            }
            return c;
          })
          .sort(
            (a, b) =>
              new Date(b.updated_at || b.created_at || 0).getTime() -
              new Date(a.updated_at || a.created_at || 0).getTime()
          );

        return {
          ...prev,
          conversations: nextConversations,
          messages: nextMessages,
          sendingChatIds: nextSendingChatIds,
          isSending: Boolean(nextSendingChatIds[prev.activeChatId]),
        };
      },
      { persist: true }
    );

    try {
      const saved = await supabaseApi.entities.KaelMessage.create({
        id: assistantId,
        role: 'assistant',
        content: responseText,
        created_at: finalAssistantRecord?.created_at || finalizedAt,
        created_by: chatId,
      });
      if (saved?._synced) {
        setState(
          (prev) => ({
            ...prev,
            messages: prev.messages.map((m) =>
              m.id === assistantId ? { ...m, _synced: true } : m
            ),
          }),
          { persist: true }
        );
      }
    } catch (saveErr) {
      console.warn('[kaelStore] Remote assistant save note:', saveErr);
    }
  },

  failAssistantMessage(assistantId, errorMessageText, chatId = null, retryPrompt = null) {
    activeInFlightAssistantIds.delete(assistantId);
    setState(
      (prev) => {
        const targetMsg = prev.messages.find((m) => m.id === assistantId);
        const resolvedChatId = chatId || (targetMsg ? getMessageChatId(targetMsg) : prev.activeChatId);
        const nextSendingChatIds = { ...(prev.sendingChatIds || {}) };
        if (resolvedChatId) {
          delete nextSendingChatIds[resolvedChatId];
        }

        const nextMessages = prev.messages.map((m) => {
          if (m.id === assistantId) {
            return {
              ...m,
              content: errorMessageText,
              isStreaming: false,
              isError: true,
              retryPrompt: retryPrompt || m.retryPrompt || null,
              _localOnly: true,
            };
          }
          return m;
        });

        return {
          ...prev,
          messages: nextMessages,
          sendingChatIds: nextSendingChatIds,
          isSending: Boolean(nextSendingChatIds[prev.activeChatId]),
        };
      },
      { persist: true }
    );
  },

  sendMessageInBackground({
    text,
    effectiveUser = null,
    plan = 'free',
    settings = {},
    timeZone = null,
    cachedContextText = '',
    currentStats = null,
  } = {}) {
    const trimmed = String(text || '').trim();
    if (!trimmed) return null;

    if (cachedContextText) {
      cachedAppContextText = cachedContextText;
    }

    let snapshotUser = effectiveUser;
    if (!snapshotUser && typeof localStorage !== 'undefined') {
      try {
        const raw = localStorage.getItem('washek_user');
        if (raw) snapshotUser = JSON.parse(raw);
      } catch {
        // ignore storage read error
      }
    }

    const resolvedPlan = plan || resolveEffectivePlan(snapshotUser);
    const effectiveTz = timeZone || getUserTimeZone(snapshotUser);

    const {
      chatId: currentChatId,
      previousMessages,
      userMessage,
      assistantId: temporaryId,
    } = this.startMessageExchange(trimmed);

    const promise = (async () => {
      try {
        let freshContextText = cachedAppContextText;
        try {
          const contextBudgetMs = cachedAppContextText ? 650 : 1400;
          const ctxPromise = fetchKaelAppContext({
            user: snapshotUser,
            settings,
            timeZone: effectiveTz,
            queryHint: trimmed,
          })
            .then((ctx) => {
              if (ctx?.summaryText) {
                cachedAppContextText = ctx.summaryText;
                uiCallbacks.onContextUpdated?.(ctx.summaryText);
              }
              return ctx;
            })
            .catch(() => null);

          const ctx = await Promise.race([
            ctxPromise,
            new Promise((resolve) => globalThis.setTimeout(() => resolve(null), contextBudgetMs)),
          ]);
          if (ctx?.summaryText) {
            freshContextText = ctx.summaryText;
          }
        } catch {
          // use cached snapshot if refresh fails
        }

        const firstName =
          snapshotUser?.first_name ||
          snapshotUser?.full_name?.split(' ')[0] ||
          '';
        const trainingType = snapshotUser?.training_type || 'calisthenics';
        const lang = settings?.language || 'English';

        const langInstruction =
          lang !== 'English'
            ? `\n\nCRITICAL: Respond ENTIRELY in ${lang}. Every word of your response must be in ${lang}.`
            : '';

        const clarityMandate =
          `\n\nCOMMUNICATION STYLE MANDATE: Respond in simple, clear language that any athlete can easily understand regardless of experience. Avoid confusing medical, anatomical, or kinesiology jargon (e.g. explain scapular retraction as pulling shoulders back, eccentric as controlled lowering, CNS fatigue as whole-body burnout). If an intuitive real-world analogy helps clarify a movement or sensation, use one. If not needed, keep it direct. Never talk down to the athlete or sound like you are explaining things to a toddler or baby — keep your mature, seasoned coaching presence while ensuring crystal-clear understanding. Do not shorten responses or change programming.`;

        const responseDepthInstruction =
          resolvedPlan === 'elite'
            ? `${clarityMandate}\n\nRESPONSE DEPTH & INTELLIGENCE — ELITE: Provide the ultimate masterclass coaching answer (roughly 180–320 words when the question benefits from depth, or concise when a direct answer is best). Break down how muscles and joints move in clear, vivid terms, include at least one '🔐 Elite tip:' or '⚡ Secret:' with insider coaching nuance, and include '🛡️ Elite recovery:' or '🔋 Recovery call:' guidance when fatigue/rest is relevant. Never sacrifice accuracy, safety, or necessary context.`
            : resolvedPlan === 'performance'
              ? `${clarityMandate}\n\nRESPONSE DEPTH & INTELLIGENCE — PERFORMANCE: Provide an advanced, highly detailed coaching answer (roughly 130–200 words when the question benefits from depth). Break down movement tempo (concentric/eccentric cadence explained simply as lowering, pausing, and pushing), muscle activation cues, exercise synergy, and practical performance tips. Never sacrifice accuracy, safety, or necessary context.`
              : resolvedPlan === 'progress'
                ? `${clarityMandate}\n\nRESPONSE DEPTH & INTELLIGENCE — PROGRESS: Provide a smart, well-explained coaching answer (roughly 80–140 words when the question benefits from depth). Provide the exact recommendation, the practical 'why' behind it, and clear actionable progression steps. Never sacrifice accuracy, safety, or necessary context.`
                : `${clarityMandate}\n\nRESPONSE DEPTH & INTELLIGENCE — FREE: Keep responses concise and direct (roughly 40–80 words). Provide the 100% accurate recommendation, essential execution cue, and immediate next action in plain English without filler or long introductions. Remember: Free users receive the exact same 100% scientific and safety accuracy, delivered concisely.`;

        const recentHistory = [...previousMessages, userMessage]
          .filter((message) => message && !message.isError && String(message.content || '').trim())
          .slice(-CONTEXT_MESSAGE_COUNT)
          .map(
            (message) =>
              `${message.role === 'user' ? 'User' : 'Kael'}: ${message.content}`
          )
          .join('\n\n');

        const contextBlock = freshContextText ? `\n\n${freshContextText}` : '';
        const prompt = `${getKaelSystemPrompt(
          trainingType,
          firstName,
          resolvedPlan
        )}${responseDepthInstruction}${langInstruction}${contextBlock}\n\nCONVERSATION HISTORY (remember what the user has told you about their capabilities, limitations, and preferences — update your understanding if they say something new or different):\n${recentHistory}\n\nKael:`;

        let streamedSoFar = '';
        const result = await supabaseApi.ai.stream({
          prompt,
          type: 'kael',
          plan: resolvedPlan || 'free',
          onChunk: (_chunk, accumulated) => {
            streamedSoFar = accumulated;
            this.updateStreamingMessage(temporaryId, accumulated);
          },
        });

        if (result && result.__ai_error) {
          if (result.code === 'KAEL_LIMIT_REACHED') {
            if (result.details?.quota) {
              syncQuotaAcrossApp(result.details.quota);
              uiCallbacks.onQuotaUpdate?.(result.details.quota);
            }
            const limitErr = new Error('You have reached your monthly Kael message limit.');
            limitErr.code = 'KAEL_LIMIT_REACHED';
            throw limitErr;
          }
          const aiErr = new Error(result.message || 'Kael returned an empty response.');
          aiErr.code = result.code || 'AI_ERROR';
          throw aiErr;
        }

        const resultText =
          typeof result === 'string'
            ? result
            : result?.result ||
              result?.content ||
              result?.response ||
              result?.text ||
              result?.message ||
              '';

        const responseText =
          resultText && resultText.length >= streamedSoFar.length
            ? resultText
            : (streamedSoFar || resultText);
        const isIncomplete = Boolean(result?.incomplete);

        if (!responseText) {
          throw new Error('Kael returned an empty response.');
        }

        /*
         * COUNTDOWN & SYNC AS KAEL RESPONDS (WORKS EVEN WHEN USER LEFT /kael)
         */
        const currentLimit = currentStats?.limit || getPlanLimit(resolvedPlan);
        const currentUsed = typeof currentStats?.used === 'number' ? currentStats.used : 0;
        const currentMonthKey = currentStats?.monthKey || getCurrentMonthKey(new Date(), effectiveTz);
        const serverMonthKey = result?.quota?.monthKey;
        const isMonthRollover = Boolean(
          serverMonthKey && /^\d{4}-\d{2}$/.test(serverMonthKey) && serverMonthKey !== currentMonthKey
        );
        const serverUsed = result?.quota && typeof result.quota.used === 'number' ? result.quota.used : null;
        const effectiveMonthKey = isMonthRollover ? serverMonthKey : currentMonthKey;
        const newUsed = isMonthRollover
          ? Math.max(1, Number(serverUsed ?? 1))
          : (serverUsed !== null ? Math.max(serverUsed, currentUsed + 1) : currentUsed + 1);
        const newRemaining = Math.max(0, currentLimit - newUsed);

        const updatedQuota = {
          allowed: newRemaining > 0,
          used: newUsed,
          limit: currentLimit,
          remaining: newRemaining,
          monthKey: effectiveMonthKey,
          plan: resolvedPlan || 'free',
          timezone: effectiveTz,
          userId: snapshotUser?.id || null,
          userEmail: snapshotUser?.email ? String(snapshotUser.email).toLowerCase().trim() : null,
        };

        syncQuotaAcrossApp(updatedQuota);
        uiCallbacks.onQuotaUpdate?.(updatedQuota);
        uiCallbacks.onUserQuotaSync?.(newUsed, effectiveMonthKey);

        const userIdToSync = snapshotUser?.id;
        const userEmailToSync = snapshotUser?.email;
        const isUUID =
          typeof userIdToSync === 'string' &&
          /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(userIdToSync.trim());
        const countPayload = {
          kael_msg_count: newUsed,
          kael_msg_month: effectiveMonthKey,
          timezone: effectiveTz,
        };

        ;(async () => {
          try {
            if (isUUID) {
              const { error: syncErr } = await supabase
                .from('profiles')
                .update(countPayload)
                .eq('id', userIdToSync);
              if (syncErr && userEmailToSync) {
                await supabase.from('profiles').update(countPayload).ilike('email', userEmailToSync);
              }
            } else if (userEmailToSync) {
              await supabase
                .from('profiles')
                .update(countPayload)
                .ilike('email', userEmailToSync);
            }
          } catch (err) {
            console.warn('[KAEL] Background profile count sync note:', err);
          }
        })();

        await this.finalizeAssistantMessage(
          currentChatId,
          temporaryId,
          responseText,
          trimmed,
          { incomplete: isIncomplete }
        );

        const isStillOnKaelRoute =
          typeof window !== 'undefined' && window.location.pathname === '/kael';
        const isViewingThisChat = isStillOnKaelRoute && state.activeChatId === currentChatId;

        // Parse & run authorized automatic actions safely regardless of mount state
        const parsedActions = parseKaelActions(responseText, snapshotUser || resolvedPlan).actions;
        if (parsedActions.length > 0) {
          const lastAssistant = [...previousMessages].reverse().find((m) => m?.role === 'assistant');
          const prevAssistantContent = String(lastAssistant?.content || '').toLowerCase();

          const isExplicitNavigationAuthorized = (route) => {
            const rawTxt = String(trimmed || '').trim().toLowerCase();
            if (!rawTxt) return false;

            if (
              /\b(don't|do not|dont|never|no need to|without|stop)\s+(take|bring|send|go|navigate|open|switch|pull)\b/i.test(rawTxt) ||
              /\b(stay here|keep me here|just tell me|just answer|just explain|in chat only)\b/i.test(rawTxt)
            ) {
              return false;
            }

            const baseRoute = String(route || '').split('?')[0].trim();

            const isShortAffirmative =
              /^(yes|yeah|yep|yup|sure|ok|okay|please|please do|do it|go ahead|sounds good|take me there|open it|yes please|sure thing)[.!?\s]*$/i.test(rawTxt);
            const prevOfferedNav =
              prevAssistantContent.includes('?') &&
              (/\b(want me to|would you like me to|should i|shall i)\s+(take you|bring you|open|go to|navigate|send you)\b/i.test(prevAssistantContent) ||
                /\[ACTION:(?:go|navigate):/i.test(String(lastAssistant?.content || '')));
            if (isShortAffirmative && prevOfferedNav) {
              return true;
            }

            const navTxt = rawTxt
              .replace(/\b(go over|go ahead|going to|let's go|lets go|keep going|on the go|go to sleep|go to bed|go to the gym|go for a run|take me through|walk me through|open up about|open up)\b/gi, ' ')
              .replace(/\s+/g, ' ')
              .trim();

            const hasExplicitNavVerb =
              /\b(take|bring|send)\s+me\s+(?:back\s+)?(?:to|over\s+to)\b/i.test(navTxt) ||
              /\b(take|bring|send)\s+me\s+(?:back\s+)?home\b/i.test(navTxt) ||
              /\b(go|head|jump|switch|redirect|navigate)\s+(?:back\s+)?(?:to|over\s+to)\b/i.test(navTxt) ||
              /\bgo\s+(?:back\s+)?home\b/i.test(navTxt) ||
              /\bnavigate\b/i.test(navTxt) ||
              /\b(open|pull up|bring up|launch|visit)\s+(?:the\s+|my\s+)?(?:page|tab|screen|view|dashboard|home|program|schedule|workout|live\s*workout|nutrition|food\s*log|macros|progress|photos|form\s*lab|formlab|heatmap|muscle\s*heatmap|profile|settings|plans?|pricing|billing|onboarding|setup|about|contact|support|terms|tos|privacy)\b/i.test(navTxt) ||
              /(?:^|[.!?;]\s*)(?:please\s+)?start\s+(?:my\s+|today'?s\s+)?(?:live\s+)?workout\b/i.test(navTxt);

            if (!hasExplicitNavVerb) {
              return false;
            }

            const ROUTE_KEYWORDS = {
              '/': /\b(dashboard|home|main\s*page|home\s*page|overview)\b/i,
              '/program': /\b(program|schedule|routine|weekly|plan)\b/i,
              '/live-workout': /\b(live\s*workout|workout|session|training|tracker|start)\b/i,
              '/nutrition': /\b(nutrition|food|macro|macros|calorie|calories|meal|diet)\b/i,
              '/progress': /\b(progress|analytics|stats|chart|graph|milestones?)\b/i,
              '/photos': /\b(photo|photos|weight|weigh|body\s*fat|physique)\b/i,
              '/formlab': /\b(form\s*lab|formlab|form\s*check|video|form|technique)\b/i,
              '/muscle-heatmap': /\b(heatmap|heat\s*map|muscle\s*map|muscles?|muscle\s*balance)\b/i,
              '/profile': /\b(profile|settings|account|plans?|pricing|subscription|upgrade|billing)\b/i,
              '/onboarding': /\b(onboarding|setup|wizard|new\s*program|create\s*program)\b/i,
              '/about': /\b(about|story|mission|what\s+is\s+washek)\b/i,
              '/contact': /\b(contact|support|help|email|reach\s+out)\b/i,
              '/terms': /\b(terms|tos|terms\s+of\s+service|legal|conditions)\b/i,
              '/privacy': /\b(privacy|privacy\s+policy|data\s+policy)\b/i,
              '/kael': /\b(kael|chat)\b/i,
            };

            if (/^\/program\/day\/\d+$/.test(baseRoute)) {
              return /\b(day|program|workout|schedule|session)\b/i.test(navTxt);
            }

            const matcher = ROUTE_KEYWORDS[baseRoute];
            return matcher ? matcher.test(navTxt) : true;
          };

          const isExplicitMutationAuthorized = (actionType) => {
            const txt = String(trimmed || '').trim().toLowerCase();
            if (!txt) return false;
            const negated = /\b(don't|do not|didn't|did not|not yet|never|stop)\s+(log|add|record|track|save|enter|mark|set)\b/i.test(txt);
            if (negated) return false;

            const isShortAffirmative =
              /^(yes|yeah|yep|yup|sure|ok|okay|please|please do|do it|go ahead|sounds good|confirm|log it|add it|mark it|yes please|sure thing|that works)[.!?\s]*$/i.test(txt) ||
              /\b(yes|yeah|yep|go ahead|please do|do it|log it|add it|mark it)\b/i.test(txt);

            if (actionType === 'log_food') {
              const explicitFoodCmd = /\b(log|add|record|track|save|put|enter)\b/i.test(txt);
              const prevAskedFood =
                prevAssistantContent.includes('?') &&
                (/\bfood log\b|\blog (that|it|this|them|the)\b|\badd (that|it|this)\b|\bwant me to log\b|\bwould you like me to log\b|\bshould i log\b/i.test(prevAssistantContent) ||
                  /\[ACTION:ask_log_food:/i.test(String(lastAssistant?.content || '')));
              return explicitFoodCmd || (isShortAffirmative && prevAskedFood);
            }

            if (actionType === 'log_rest_day') {
              const explicitRestCmd =
                /\b(mark|set|log|make|switch|change|turn)\b[\w\s]{0,24}\brest\s*day\b/i.test(txt) ||
                /\brest\s*day\b[\w\s]{0,24}\b(mark|set|log)\b/i.test(txt);
              const prevAskedRest =
                prevAssistantContent.includes('?') &&
                (/\brest day\b/i.test(prevAssistantContent) ||
                  /\[ACTION:ask_log_rest_day/i.test(String(lastAssistant?.content || '')));
              return explicitRestCmd || (isShortAffirmative && prevAskedRest);
            }

            return false;
          };

          for (const action of parsedActions) {
            const dedupeKey = `${temporaryId}:${action.id}`;
            if (executedAutoActionKeys.has(dedupeKey)) continue;

            if (action.type === 'go' && isExplicitNavigationAuthorized(action.route)) {
              executedAutoActionKeys.add(dedupeKey);
              const authorizedRoute = validateKaelRoute(action.route, snapshotUser || resolvedPlan);
              // Only auto-navigate if user is STILL viewing Kael on this chat so we don't yank them off another page
              if (authorizedRoute && isViewingThisChat && typeof uiCallbacks.navigate === 'function') {
                toast.info(`Taking you to ${action.label}…`);
                window.setTimeout(() => {
                  if (typeof window !== 'undefined' && window.location.pathname === '/kael') {
                    uiCallbacks.navigate?.(authorizedRoute);
                  }
                }, 600);
              }
            } else if (
              action.type === 'log_food' &&
              isExplicitMutationAuthorized('log_food')
            ) {
              executedAutoActionKeys.add(dedupeKey);
              const userKey = snapshotUser?.email || snapshotUser?.id || 'athlete';
              const todayKey = getLocalDateKey(new Date(), effectiveTz);
              try {
                await supabaseApi.entities.NutritionEntry.create({
                  food_name: action.food_name,
                  calories: action.calories,
                  protein_g: action.protein_g,
                  carbs_g: action.carbs_g,
                  fat_g: action.fat_g,
                  meal_type: action.meal_type || 'snack',
                  serving_size: '1 serving',
                  date: todayKey,
                  created_by: userKey,
                });
                queryClientInstance.invalidateQueries({ queryKey: ['nutrition'] });
                toast.success(`Logged ${action.food_name} (${action.calories} kcal)`);
              } catch (err) {
                toast.error(err?.message || 'Could not log food entry.');
              }
            } else if (
              action.type === 'log_rest_day' &&
              isExplicitMutationAuthorized('log_rest_day')
            ) {
              executedAutoActionKeys.add(dedupeKey);
              const todayKey = getLocalDateKey(new Date(), effectiveTz);
              try {
                const rawSettings =
                  typeof localStorage !== 'undefined'
                    ? localStorage.getItem('washek_app_settings')
                    : null;
                const parsedSettings = rawSettings ? JSON.parse(rawSettings) : { ...settings };
                const currentRestMap = parsedSettings?.manualRestDays || {};
                if (!currentRestMap[todayKey]) {
                  const nowIso = new Date().toISOString();
                  const nextRestMap = {
                    ...currentRestMap,
                    [todayKey]: true,
                  };
                  const nextSettings = {
                    ...parsedSettings,
                    manualRestDays: nextRestMap,
                    settings_updated_at: nowIso,
                  };
                  if (typeof localStorage !== 'undefined') {
                    localStorage.setItem('washek_app_settings', JSON.stringify(nextSettings));
                  }
                  if (typeof window !== 'undefined') {
                    window.dispatchEvent(
                      new CustomEvent('washek_app_settings_sync', { detail: nextSettings })
                    );
                  }
                  try {
                    if (typeof BroadcastChannel !== 'undefined') {
                      const bc = new BroadcastChannel('washek_app_settings_bc');
                      bc.postMessage({ type: 'SETTINGS_UPDATED', settings: nextSettings });
                      bc.close();
                    }
                  } catch {
                    // ignore BroadcastChannel failures
                  }
                  supabaseApi.auth
                    .updateMe({
                      manual_rest_days: nextRestMap,
                      settings_updated_at: nowIso,
                    })
                    .catch(() => {});
                  queryClientInstance.invalidateQueries({ queryKey: ['logs'] });
                  queryClientInstance.invalidateQueries({ queryKey: ['programs'] });
                  toast.success('Today has been marked as a Rest Day.');
                }
              } catch {
                // ignore storage write failure
              }
            }
          }
        }

        // Notify user subtly if Kael finished while they were on another page or switched chats
        if (!isViewingThisChat) {
          const cleanPreview = parseKaelActions(responseText, snapshotUser || resolvedPlan)
            .cleanText
            .replace(/[#*`_~]/g, '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 90);
          toast.success('Kael finished replying', {
            description: cleanPreview ? `${cleanPreview}${cleanPreview.length >= 90 ? '…' : ''}` : 'Your answer is ready in Coach Kael.',
          });
        }

        getServerMessageStats(effectiveTz)
          .then((serverStats) => {
            if (serverStats) {
              syncQuotaAcrossApp(serverStats);
              uiCallbacks.onQuotaUpdate?.(serverStats);
            }
          })
          .catch((statsError) => {
            console.error('[KAEL] Failed to refresh usage after send:', statsError);
          });

        if (isViewingThisChat) {
          uiCallbacks.onReplyComplete?.();
        }
      } catch (error) {
        console.error('[KAEL] Failed to send message:', error);

        const rawMsg = String(error?.message || '');
        const isLimitError =
          error?.code === 'KAEL_LIMIT_REACHED' ||
          /reached your monthly (?:kael )?message limit/i.test(rawMsg);
        const isAuthConfigError =
          error?.code === 'GEMINI_API_KEY_MISSING' ||
          error?.code === 'GEMINI_API_KEY_INVALID' ||
          error?.code === 'GEMINI_PERMISSION_DENIED' ||
          /gemini.*api key|settings\s*>\s*secrets/i.test(rawMsg);
        const isPlanError =
          error?.code === 'SUBSCRIPTION_REQUIRED' ||
          error?.code === 'FEATURE_REQUIRES_PLAN';
        const isTimeoutError =
          !isLimitError &&
          !isAuthConfigError &&
          (error?.code === 'AI_TIMEOUT' ||
            error?.name === 'AbortError' ||
            /\b504\b|timed out|timeout|\babort/i.test(rawMsg));
        const isHighDemandError =
          !isLimitError &&
          !isAuthConfigError &&
          !isTimeoutError &&
          (error?.code === 'AI_HIGH_DEMAND' ||
            /\b503\b|high demand|overloaded/i.test(rawMsg));

        const errorMessageText = isLimitError
          ? 'You have reached your monthly message limit for Coach Kael. Upgrade your plan to continue chatting with advanced guidance.'
          : isAuthConfigError || isPlanError
            ? rawMsg || 'AI service is unavailable due to a configuration or plan requirement.'
            : isTimeoutError
              ? 'Coach Kael took longer than expected to respond. Please tap Retry to try again.'
              : isHighDemandError
                ? 'Coach Kael is temporarily experiencing high demand from our AI service. Please wait a moment and tap Retry.'
                : rawMsg &&
                    !/^kael returned an empty response\.?$/i.test(rawMsg.trim()) &&
                    rawMsg.length <= 220
                  ? `${rawMsg} Please tap Retry to try again.`
                  : 'Sorry — I had trouble generating that response. Please tap Retry to try again.';

        this.failAssistantMessage(
          temporaryId,
          errorMessageText,
          currentChatId,
          isLimitError ? null : trimmed
        );

        if (typeof window !== 'undefined' && window.location.pathname !== '/kael') {
          toast.error('Kael could not complete that reply', {
            description: isLimitError
              ? 'Monthly message limit reached.'
              : isAuthConfigError
                ? rawMsg
                : isTimeoutError
                  ? 'That request timed out — open Kael to retry.'
                  : isHighDemandError
                    ? 'AI service is temporarily busy — open Kael to retry.'
                    : 'Open Kael to retry your question.',
          });
        }

        if (isLimitError) {
          getServerMessageStats(effectiveTz)
            .then((serverStats) => {
              if (serverStats) {
                syncQuotaAcrossApp(serverStats);
                uiCallbacks.onQuotaUpdate?.(serverStats);
              }
            })
            .catch(() => {});
        }
      } finally {
        activeInFlightAssistantIds.delete(temporaryId);
        this.setSending(false, currentChatId);
      }
    })();

    return {
      chatId: currentChatId,
      assistantId: temporaryId,
      promise,
    };
  },
};

export function useKaelStore() {
  return useSyncExternalStore(kaelStore.subscribe, kaelStore.getSnapshot, kaelStore.getSnapshot);
}
