import { AsyncLocalStorage } from 'node:async_hooks';

/** Set only by the authenticated server boundary, never from RPC payload fields. */
export const officeRequestIdentity = new AsyncLocalStorage<{
  actorId: string;
  deviceId: string;
}>();
