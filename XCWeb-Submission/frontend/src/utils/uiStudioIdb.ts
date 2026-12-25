import type { StudioPersistedState } from '../types/uiStudio.ts'

/**
 * UI Studio 独立本地 IndexedDB 持久化模块
 * 使用独立数据库 xcweb_ui_studio_db，与主对话库 xcweb_local_db 完全隔离
 */

const STUDIO_DB_NAME = 'xcweb_ui_studio_db'
const STUDIO_DB_VERSION = 1
const STUDIO_STORE_NAME = 'studio_projects'
const FALLBACK_STORAGE_PREFIX = 'xcweb_ui_studio_state_v1_'

let studioDbPromise: Promise<IDBDatabase> | null = null

function openStudioDatabase(): Promise<IDBDatabase> {
  if (studioDbPromise) return studioDbPromise

  studioDbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB is unavailable in current environment'))
      return
    }

    const request = indexedDB.open(STUDIO_DB_NAME, STUDIO_DB_VERSION)

    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(STUDIO_STORE_NAME)) {
        const store = db.createObjectStore(STUDIO_STORE_NAME, { keyPath: 'id' })
        store.createIndex('by_updated', 'updatedAt', { unique: false })
      }
    }

    request.onsuccess = () => resolve(request.result)
    request.onerror = () => {
      studioDbPromise = null
      reject(request.error ?? new Error('Failed to open xcweb_ui_studio_db'))
    }
  })

  return studioDbPromise
}

function clonePlainState<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj)) as T
}

export async function idbGetStudioState(
  projectId = 'default_workspace',
): Promise<StudioPersistedState | null> {
  try {
    const db = await openStudioDatabase()
    return await new Promise<StudioPersistedState | null>((resolve, reject) => {
      const tx = db.transaction(STUDIO_STORE_NAME, 'readonly')
      const store = tx.objectStore(STUDIO_STORE_NAME)
      const req = store.get(projectId)
      req.onsuccess = () => {
        const row = req.result as StudioPersistedState | undefined
        resolve(row ?? null)
      }
      req.onerror = () => reject(req.error)
    })
  } catch {
    try {
      if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') return null
      const raw = window.localStorage.getItem(`${FALLBACK_STORAGE_PREFIX}${projectId}`)
      if (!raw) return null
      return JSON.parse(raw) as StudioPersistedState
    } catch {
      return null
    }
  }
}

export async function idbSaveStudioState(state: StudioPersistedState): Promise<void> {
  const plain = clonePlainState(state)
  try {
    const db = await openStudioDatabase()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STUDIO_STORE_NAME, 'readwrite')
      const store = tx.objectStore(STUDIO_STORE_NAME)
      const req = store.put(plain)
      req.onsuccess = () => resolve()
      req.onerror = () => reject(req.error)
    })
  } catch {
    try {
      if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
        window.localStorage.setItem(`${FALLBACK_STORAGE_PREFIX}${plain.id}`, JSON.stringify(plain))
      }
    } catch {
      // 忽略降级存储配额异常
    }
  }
}

export async function idbClearStudioState(projectId = 'default_workspace'): Promise<void> {
  try {
    const db = await openStudioDatabase()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STUDIO_STORE_NAME, 'readwrite')
      const store = tx.objectStore(STUDIO_STORE_NAME)
      const req = store.delete(projectId)
      req.onsuccess = () => resolve()
      req.onerror = () => reject(req.error)
    })
  } catch {
    try {
      if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
        window.localStorage.removeItem(`${FALLBACK_STORAGE_PREFIX}${projectId}`)
      }
    } catch {
      // 忽略降级清理异常
    }
  }
}
