import { getRepository } from '@server/datasource';
import { ActivityEvent } from '@server/entity/ActivityEvent';
import { MediaRequest } from '@server/entity/MediaRequest';
import { User } from '@server/entity/User';
import { WatchHistory, WatchHistoryStatus } from '@server/entity/WatchHistory';
import { RETENTION_DAYS } from '@server/lib/cleanupPolicy';
import { cleanupCandidates } from '@server/lib/cleanupReviews';
import { Permission } from '@server/lib/permissions';
import { playbackObservationStatus } from '@server/lib/playbackActivity';
import { readPipelineSnapshot } from '@server/lib/requestPipeline';
import { isAuthenticated } from '@server/middleware/auth';
import { Router } from 'express';
import { readdir, stat, statfs } from 'fs/promises';
import path from 'path';
import { z } from 'zod';

const router = Router();
router.get('/authorize', isAuthenticated(Permission.ADMIN), (_req, res) => {
  res.setHeader('Cache-Control', 'private, no-store');
  res.status(204).end();
});
router.get(
  '/pipeline',
  isAuthenticated(Permission.ADMIN),
  async (_req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    res.json(await readPipelineSnapshot());
  }
);
router.get(
  '/activity',
  isAuthenticated(Permission.ADMIN),
  async (req, res, next) => {
    try {
      const input = z
        .object({
          userId: z.coerce.number().int().positive().optional(),
          before: z.coerce.number().int().positive().optional(),
          category: z
            .enum([
              'playback',
              'request',
              'watchlist',
              'watch-history',
              'cleanup',
              'account',
              'user',
              'settings',
              'blocklist',
              'issue',
              'issueComment',
              'party',
            ])
            .optional(),
          take: z.coerce.number().int().min(1).max(100).default(50),
        })
        .parse(req.query);
      const query = getRepository(ActivityEvent)
        .createQueryBuilder('event')
        .orderBy('event.id', 'DESC')
        .take(input.take + 1);
      if (input.userId)
        query.andWhere('event.userId = :userId', { userId: input.userId });
      if (input.category)
        query.andWhere('event.category = :category', {
          category: input.category,
        });
      if (input.before)
        query.andWhere('event.id < :before', { before: input.before });
      const rows = await query.getMany();
      const hasMore = rows.length > input.take;
      const events = rows
        .slice(0, input.take)
        .map((row) => ({ ...row, details: JSON.parse(row.details) }));
      res.setHeader('Cache-Control', 'private, no-store');
      return res.json({
        events,
        next: hasMore ? events.at(-1)?.id : null,
        retentionDays: 90,
        pollingSeconds: 5,
        observation: playbackObservationStatus(),
      });
    } catch (error) {
      next({
        status: error instanceof z.ZodError ? 400 : 503,
        message: 'Activity history could not be loaded.',
      });
    }
  }
);
let diskCache:
  | { expires: number; value: Awaited<ReturnType<typeof diskSnapshot>> }
  | undefined;

const fileBytes = async (directory: string): Promise<number> => {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return 0;
  }
  const sizes = await Promise.all(
    entries.map(async (entry) => {
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) return fileBytes(filename);
      if (!entry.isFile()) return 0;
      try {
        return (await stat(filename)).size;
      } catch {
        return 0;
      }
    })
  );
  return sizes.reduce((sum, size) => sum + size, 0);
};

export const diskSnapshot = async () => {
  const secondary = '/media2';
  const mediaMounts = ['/media'];
  // A missing bind mount must not be reported as space on the system disk.
  const [system, extra] = await Promise.all([
    stat('/app/config').catch(() => undefined),
    stat(secondary).catch(() => undefined),
  ]);
  if (system && extra?.dev !== undefined && extra.dev !== system.dev) {
    mediaMounts.push(secondary);
  }
  const volumes = await Promise.all(
    ['/app/config', ...mediaMounts].map(async (mount) => {
      try {
        const info = await statfs(mount, { bigint: true });
        return {
          mount,
          total: Number(info.blocks * info.bsize),
          free: Number(info.bavail * info.bsize),
        };
      } catch {
        return { mount, total: 0, free: 0 };
      }
    })
  );
  const libraries = await Promise.all(
    ['films', 'series', 'imports'].map(async (name) => ({
      name,
      bytes: (
        await Promise.all(
          mediaMounts.map((mount) => fileBytes(path.join(mount, name)))
        )
      ).reduce((total, bytes) => total + bytes, 0),
    }))
  );
  return { volumes, libraries };
};

router.get(
  '/insights',
  isAuthenticated(Permission.ADMIN),
  async (_req, res, next) => {
    try {
      const [users, histories, requests] = await Promise.all([
        getRepository(User).find(),
        getRepository(WatchHistory).find({ relations: { user: true } }),
        getRepository(MediaRequest).find({ relations: { seasons: true } }),
      ]);
      const now = Date.now();
      if (!diskCache || diskCache.expires < now) {
        diskCache = {
          value: await diskSnapshot(),
          expires: now + 15 * 60 * 1000,
        };
      }
      const candidates = await cleanupCandidates();
      const userStats = users.map((user) => {
        const personal = histories.filter((item) => item.user.id === user.id);
        return {
          id: user.id,
          name:
            user.displayName ||
            user.username ||
            user.jellyfinUsername ||
            `User ${user.id}`,
          completed: personal.filter(
            (item) => item.status === WatchHistoryStatus.COMPLETED
          ).length,
          watching: personal.filter(
            (item) => item.status === WatchHistoryStatus.WATCHING
          ).length,
          dropped: personal.filter(
            (item) => item.status === WatchHistoryStatus.DROPPED
          ).length,
          rated: personal.filter((item) => item.rating != null).length,
          requests: requests.filter((item) => item.requestedBy?.id === user.id)
            .length,
        };
      });
      res.setHeader('Cache-Control', 'private, no-store');
      return res.json({
        generatedAt: new Date().toISOString(),
        retentionDays: RETENTION_DAYS,
        cleanupMode: 'approval-required',
        disk: diskCache.value,
        totals: {
          users: users.length,
          requests: requests.length,
          watched: histories.filter(
            (item) => item.status === WatchHistoryStatus.COMPLETED
          ).length,
          watching: histories.filter(
            (item) => item.status === WatchHistoryStatus.WATCHING
          ).length,
        },
        users: userStats.sort((a, b) => b.completed - a.completed),
        candidates: candidates.sort((a, b) =>
          a.eligibleAt.localeCompare(b.eligibleAt)
        ),
      });
    } catch (error) {
      return next({ status: 500, message: error.message });
    }
  }
);

export default router;
