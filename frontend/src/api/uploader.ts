import { apiFetch, getCsrfToken } from './client';
import { useExplorerStore } from '../stores/explorerStore';

const CHUNK_SIZE = 16 * 1024 * 1024; // 16 MB — safely below Cloudflare Tunnel 100 MB request cap

export interface UploadCandidate {
  file: File;
  relativePath: string;
}

/**
 * Recursively collects files from drag-and-drop DataTransferItems (preserving folder structure).
 */
export async function extractDroppedFiles(items: DataTransferItemList): Promise<UploadCandidate[]> {
  const results: UploadCandidate[] = [];

  async function traverse(entry: FileSystemEntry, prefix: string) {
    if (entry.isFile) {
      const fileEntry = entry as FileSystemFileEntry;
      await new Promise<void>((resolve) => {
        fileEntry.file(
          (f) => {
            results.push({ file: f, relativePath: prefix ? `${prefix}/${f.name}` : f.name });
            resolve();
          },
          () => resolve(),
        );
      });
    } else if (entry.isDirectory) {
      const dirEntry = entry as FileSystemDirectoryEntry;
      const reader = dirEntry.createReader();
      const readAll = async (): Promise<FileSystemEntry[]> => {
        const all: FileSystemEntry[] = [];
        while (true) {
          const batch = await new Promise<FileSystemEntry[]>((resolve) =>
            reader.readEntries(resolve, () => resolve([])),
          );
          if (!batch.length) break;
          all.push(...batch);
        }
        return all;
      };
      const children = await readAll();
      const nextPrefix = prefix ? `${prefix}/${dirEntry.name}` : dirEntry.name;
      for (const child of children) {
        await traverse(child, nextPrefix);
      }
    }
  }

  const entries: FileSystemEntry[] = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const webkitEntry = it.webkitGetAsEntry?.();
    if (webkitEntry) {
      entries.push(webkitEntry);
    } else if (it.kind === 'file') {
      const f = it.getAsFile();
      if (f) results.push({ file: f, relativePath: f.name });
    }
  }

  for (const e of entries) {
    await traverse(e, '');
  }
  return results;
}

const activeControllers = new Map<string, AbortController>();

export function cancelUploadTask(taskId: string) {
  const ctrl = activeControllers.get(taskId);
  if (ctrl) {
    ctrl.abort();
    activeControllers.delete(taskId);
  }
  useExplorerStore.getState().updateUpload(taskId, { status: 'canceled', error: 'Canceled' });
}

export async function enqueueChunkedUploads(
  mount: string,
  targetDir: string,
  candidates: UploadCandidate[],
  onAllComplete?: () => void,
) {
  const store = useExplorerStore.getState();
  const tasks = candidates.map((c) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const totalChunks = Math.max(1, Math.ceil(c.file.size / CHUNK_SIZE));
    store.addUpload({
      id,
      fileName: c.file.name,
      relativePath: c.relativePath,
      totalBytes: c.file.size,
      uploadedBytes: 0,
      chunkIndex: 0,
      totalChunks,
      speedBps: 0,
      status: 'queued',
    });
    return { id, candidate: c, totalChunks };
  });

  // Process up to 2 uploads concurrently
  let idx = 0;
  const runWorker = async () => {
    while (idx < tasks.length) {
      const current = tasks[idx++];
      await uploadSingleFile(current.id, mount, targetDir, current.candidate, current.totalChunks);
    }
  };

  await Promise.all([runWorker(), runWorker()]);
  onAllComplete?.();
}

async function uploadSingleFile(
  taskId: string,
  mount: string,
  targetDir: string,
  candidate: UploadCandidate,
  totalChunks: number,
) {
  const store = useExplorerStore.getState();
  const controller = new AbortController();
  activeControllers.set(taskId, controller);

  store.updateUpload(taskId, { status: 'uploading', startedAt: Date.now() });
  const startedAt = Date.now();
  let serverUploadId = '';

  try {
    const initRes = await apiFetch<{ upload: { id: string } }>('/api/v1/fs/upload/init', {
      method: 'POST',
      signal: controller.signal,
      body: JSON.stringify({
        mount,
        path: targetDir,
        relativePath: candidate.relativePath,
        fileName: candidate.file.name,
        totalSize: candidate.file.size,
        conflict: 'rename',
      }),
    });
    serverUploadId = initRes.upload.id;

    let offset = 0;
    let chunkNum = 0;

    if (candidate.file.size === 0) {
      // Empty file still completes immediately
      chunkNum = 1;
    } else {
      while (offset < candidate.file.size) {
        const end = Math.min(offset + CHUNK_SIZE, candidate.file.size);
        const blob = candidate.file.slice(offset, end);
        chunkNum++;

        // Retry each chunk up to 3 times on transient network failures
        let attempt = 0;
        while (true) {
          try {
            const res = await fetch(`/api/v1/fs/upload/${serverUploadId}`, {
              method: 'PATCH',
              credentials: 'include',
              signal: controller.signal,
              headers: {
                'X-Filger-CSRF': getCsrfToken(),
                'X-Upload-Offset': String(offset),
                'Content-Type': 'application/octet-stream',
              },
              body: blob,
            });
            if (!res.ok) {
              const errData = await res.json().catch(() => ({}));
              throw new Error(errData?.error || `Chunk failed (${res.status})`);
            }
            break;
          } catch (err) {
            if (controller.signal.aborted) throw err;
            attempt++;
            if (attempt >= 3) throw err;
            await new Promise((r) => setTimeout(r, 800 * attempt));
          }
        }

        offset = end;
        const elapsedSec = Math.max(0.1, (Date.now() - startedAt) / 1000);
        useExplorerStore.getState().updateUpload(taskId, {
          uploadedBytes: offset,
          chunkIndex: chunkNum,
          totalChunks,
          speedBps: Math.round(offset / elapsedSec),
        });
      }
    }

    await apiFetch(`/api/v1/fs/upload/${serverUploadId}/complete`, {
      method: 'POST',
      signal: controller.signal,
      body: JSON.stringify({}),
    });

    useExplorerStore.getState().updateUpload(taskId, {
      uploadedBytes: candidate.file.size,
      chunkIndex: totalChunks,
      status: 'done',
    });
  } catch (err) {
    if (serverUploadId) {
      fetch(`/api/v1/fs/upload/${serverUploadId}`, {
        method: 'DELETE',
        credentials: 'include',
        headers: { 'X-Filger-CSRF': getCsrfToken() },
      }).catch(() => {});
    }
    if (!controller.signal.aborted) {
      useExplorerStore.getState().updateUpload(taskId, {
        status: 'error',
        error: err instanceof Error ? err.message : 'Upload failed',
      });
    }
  } finally {
    activeControllers.delete(taskId);
  }
}
