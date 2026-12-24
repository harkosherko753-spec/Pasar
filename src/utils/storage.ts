import type { SavedProject } from '../types';

const DB_NAME = 'jernus_studio_db';
const DB_VERSION = 2;
const STORE_NAME = 'projects';
const MEDIA_STORE_NAME = 'media_blobs';
const LS_FALLBACK_KEY = 'jernus_saved_projects_v2';

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(MEDIA_STORE_NAME)) {
          db.createObjectStore(MEDIA_STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function readLocalStorageFallback(): SavedProject[] {
  try {
    const raw = localStorage.getItem(LS_FALLBACK_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalStorageFallback(projects: SavedProject[]): void {
  try {
    // Keep up to 25 recent compact summaries in localStorage as extra safety
    localStorage.setItem(LS_FALLBACK_KEY, JSON.stringify(projects.slice(0, 25)));
  } catch {
    // IndexedDB handles large projects if localStorage quota fills
  }
}

export async function loadSavedProjects(): Promise<SavedProject[]> {
  let stored: SavedProject[] = [];
  const db = await openDb();
  if (db) {
    stored = await new Promise<SavedProject[]>((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly');
        const store = tx.objectStore(STORE_NAME);
        const req = store.getAll();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
        req.onerror = () => resolve([]);
      } catch {
        resolve([]);
      }
    });
  }

  if (stored.length === 0) {
    stored = readLocalStorageFallback();
  }

  // Merge any projects embedded inside a downloaded standalone HTML file
  const embedded = Array.isArray(window.__JERNUS_SAVED_PROJECTS__)
    ? window.__JERNUS_SAVED_PROJECTS__
    : [];

  if (embedded.length > 0) {
    const map = new Map<string, SavedProject>();
    for (const p of stored) map.set(p.id, p);
    for (const p of embedded) {
      const existing = map.get(p.id);
      if (!existing || p.updatedAt > existing.updatedAt) {
        map.set(p.id, p);
      }
    }
    stored = Array.from(map.values());
    await persistAllProjects(stored);
  }

  return stored.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

async function persistAllProjects(projects: SavedProject[]): Promise<void> {
  writeLocalStorageFallback(projects);
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      for (const p of projects) {
        store.put(p);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function upsertSavedProject(project: SavedProject): Promise<void> {
  const current = await loadSavedProjects();
  const next = [project, ...current.filter((p) => p.id !== project.id)].sort(
    (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)
  );
  writeLocalStorageFallback(next);

  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(project);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function saveProjectMedia(id: string, blob: Blob): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(MEDIA_STORE_NAME, 'readwrite');
      tx.objectStore(MEDIA_STORE_NAME).put(blob, id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function loadProjectMedia(id: string): Promise<Blob | null> {
  const db = await openDb();
  if (!db) return null;
  return new Promise<Blob | null>((resolve) => {
    try {
      const tx = db.transaction(MEDIA_STORE_NAME, 'readonly');
      const req = tx.objectStore(MEDIA_STORE_NAME).get(id);
      req.onsuccess = () => resolve(req.result instanceof Blob ? req.result : null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function deleteProjectMedia(id: string): Promise<void> {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(MEDIA_STORE_NAME, 'readwrite');
      tx.objectStore(MEDIA_STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function removeSavedProject(id: string): Promise<void> {
  const current = await loadSavedProjects();
  const next = current.filter((p) => p.id !== id);
  writeLocalStorageFallback(next);

  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction([STORE_NAME, MEDIA_STORE_NAME], 'readwrite');
      tx.objectStore(STORE_NAME).delete(id);
      tx.objectStore(MEDIA_STORE_NAME).delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}
