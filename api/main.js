import { handleApp } from '../src/index.js';
import { blobStore } from '../src/store.js';

export default {
  fetch(request) {
    const url = new URL(request.url);
    const route = url.pathname === '/api/main'
      ? url.searchParams.get('route') ?? url.pathname
      : url.pathname;
    return handleApp(request, blobStore, route);
  },
};
