import type { DynamicModule, Type } from '@nestjs/common';
import type { ConnectOptions } from 'mongoose';

import type { EffectSource } from './recorded-response';
import {
  RECORDED_HQ_ADMIN,
  recordedResponses,
  useRecordedApp,
} from './recorded-response';

/**
 * One admin sub-module, booted for recordings (#6402).
 *
 * AdminModule imports the Point ledger, users, Involve and the rest of
 * admin, so a recording of one folder cannot start it. A slice is that
 * folder's module alone, on the recorded-response app: the guards let the
 * recorded admin in, and new rows in `admin_activity_events` are kept unless
 * the spec names other collections. A replay with no file fails.
 * `RECORD_RESPONSES=1` writes a missing file and never overwrites one.
 */
export type AdminSliceOptions = {
  /** The one sub-module. `AdminModule` is refused. */
  module: Type;
  guards: Type[];
  /** Copied at each request when the spec passes it, so the caller can change. */
  user?: Record<string, unknown>;
  standIns?: Array<[Type, Type | DynamicModule]>;
  providers?: Array<[Type, unknown]>;
  bootstrapWork?: Array<[object, string]>;
  env?: Record<string, string | undefined>;
  mongo?: ConnectOptions;
  /** Defaults to the admin audit collection. */
  newRowsIn?: string[];
  effects?: Record<string, EffectSource>;
};

const AUDIT_ROWS = ['admin_activity_events'];

export function adminSliceAppOptions(options: AdminSliceOptions) {
  if (options.module.name === 'AdminModule') {
    throw new Error(
      'An admin slice boots one sub-module. AdminModule imports the rest of the app, so a recording cannot start it.',
    );
  }
  return {
    modules: [options.module],
    guards: options.guards,
    // A deep copy: a shallow one shares `scope` with the constant, so a spec
    // that changes it would change every later recording.
    user: options.user ?? structuredClone(RECORDED_HQ_ADMIN),
    standIns: options.standIns,
    providers: options.providers,
    bootstrapWork: options.bootstrapWork,
    env: options.env,
    mongo: options.mongo,
    newRowsIn: options.newRowsIn ? [...options.newRowsIn] : [...AUDIT_ROWS],
    effects: options.effects,
  };
}

export function adminSliceReplay(
  server: Parameters<typeof recordedResponses>[0],
  dir: string,
  options?: Parameters<typeof recordedResponses>[2],
) {
  return recordedResponses(server, dir, options);
}

export function useAdminSlice(
  name: string,
  mongoUri: string,
  options: AdminSliceOptions,
) {
  return useRecordedApp(name, mongoUri, adminSliceAppOptions(options));
}
