// IndexedDB 自动保存：工程 JSON（不含原图）+ 每个原图的字节。原图只存在本机浏览器里，不上传。
const DB = 'knitpack-studio', STORE = 'kv';

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const out = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(out && 'result' in out ? out.result : undefined);
    t.onerror = () => reject(t.error);
  });
}

export const idbGet = key => tx('readonly', s => s.get(key));
export const idbSet = (key, value) => tx('readwrite', s => s.put(value, key));
export const idbDel = key => tx('readwrite', s => s.delete(key));
export const idbKeys = () => tx('readonly', s => s.getAllKeys());
