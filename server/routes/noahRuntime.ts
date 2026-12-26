import dataSource, { getRepository } from '@server/datasource';
import { User } from '@server/entity/User';
import { pairingRoutes } from '@server/lib/device-pairing/pairing-routes.cjs';
import qr from '@server/lib/device-pairing/qrcode-generator.cjs';
import { partyRoutes } from '@server/lib/party/party-routes.cjs';
import type Settings from '@server/lib/settings';
import logger from '@server/logger';
import { getHostname } from '@server/utils/getHostname';
import axios from 'axios';
import express from 'express';

// These two legacy routers validate their own requests and session grants.
export const isNoahRuntimePath = (path: string) =>
  /^\/api\/v1\/(parties|device-pairing)(?:\/|$)/.test(path);

export const createNoahRuntimeRouter = (
  settings: Pick<Settings, 'sessionSecret'>
) => {
  const router = express.Router();
  const query = (sql: string, parameters?: unknown[]) =>
    dataSource.query(sql, parameters);

  router.use(
    '/device-pairing',
    pairingRoutes({
      express,
      query,
      secret: settings.sessionSecret,
      origin: process.env.NOAH_PAIRING_ORIGIN || undefined,
      getUser: (id: number) => getRepository(User).findOne({ where: { id } }),
      qr,
    })
  );
  router.use(
    '/parties',
    partyRoutes({
      express,
      query,
      getSettings: () => settings,
      getHostname,
      request: axios.request,
      logger,
    })
  );
  return router;
};
