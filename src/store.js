import { get, put, BlobPreconditionFailedError } from '@vercel/blob';
import { ShopState } from './commerce.js';
import { ShopError } from './schema.js';

const access = 'private';
const maxAttempts = 6;

function objectKey(id) {
  const type = id.startsWith('d') ? 'demo' : 'accounts';
  return `twiggy/${type}/${id}.json`;
}

export const blobStore = {
  async read(id) {
    const result = await get(objectKey(id), { access, useCache: false });
    if (!result) return null;
    const data = await new Response(result.stream).json();
    return { version: result.blob.etag, data };
  },
  async save(id, previousVersion, data) {
    try {
      const result = await put(objectKey(id), JSON.stringify(data), {
        access,
        contentType: 'application/json',
        addRandomSuffix: false,
        allowOverwrite: previousVersion !== null,
        ...(previousVersion === null ? {} : { ifMatch: previousVersion }),
        ...(data.expires_at ? { ttlDays: 1 } : {}),
      });
      return result.etag;
    } catch (error) {
      if (error instanceof BlobPreconditionFailedError) return null;
      if (previousVersion === null && error?.message?.includes('blob already exists')) return null;
      throw error;
    }
  },
};

export function memoryStore() {
  const records = new Map();
  return {
    async read(id) {
      const record = records.get(id);
      if (record?.data.expires_at && record.data.expires_at <= Date.now()) {
        records.delete(id);
        return null;
      }
      return record ?? null;
    },
    async save(id, previousVersion, data) {
      const previous = records.get(id)?.version ?? null;
      if (previous !== previousVersion) return null;
      const version = (previous ?? 0) + 1;
      records.set(id, { data: structuredClone(data), version });
      return version;
    },
  };
}

export function openShop(store, id) {
  let snapshot;
  return async (action, input = {}) => {
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      snapshot ??= await store.read(id);
      const state = new ShopState(structuredClone(snapshot?.data ?? {}));
      let result;
      let failedLogin;
      try {
        result = await state.execute(action, input);
      } catch (error) {
        // Persist failed attempts before reporting invalid credentials to the caller.
        if (action !== 'login' || !state.dirty || !(error instanceof ShopError)) throw error;
        failedLogin = error;
      }

      if (state.dirty) {
        const version = await store.save(id, snapshot?.version ?? null, state.data);
        if (version === null) {
          snapshot = null;
          continue;
        }
        snapshot = { version, data: state.data };
      }
      if (failedLogin) throw failedLogin;
      return result;
    }
    throw new ShopError('Your account was updated several times. Retry this action.', 409, 'CONCURRENT_UPDATE');
  };
}
