import JellyfinAPI from '@server/api/jellyfin';
import { getMetadataProvider } from '@server/api/metadata';
import RottenTomatoes from '@server/api/rating/rottentomatoes';
import TheMovieDb from '@server/api/themoviedb';
import { ANIME_KEYWORD_ID } from '@server/api/themoviedb/constants';
import type { TmdbKeyword } from '@server/api/themoviedb/interfaces';
import { MediaType } from '@server/constants/media';
import { getRepository } from '@server/datasource';
import Media from '@server/entity/Media';
import { Watchlist } from '@server/entity/Watchlist';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';
import { mapTvResult } from '@server/models/Search';
import { mapSeasonWithEpisodes, mapTvDetails } from '@server/models/Tv';
import { getHostname } from '@server/utils/getHostname';
import { Router } from 'express';

const tvRoutes = Router();

tvRoutes.get('/:id/playback-item/:itemId', async (req, res, next) => {
  const { jellyfin } = getSettings();
  try {
    const media = await Media.getMedia(Number(req.params.id), MediaType.TV);
    if (
      !jellyfin.apiKey ||
      !(media?.jellyfinMediaId || media?.jellyfinMediaId4k)
    ) {
      return res.status(404).json({ message: 'Series is not available.' });
    }
    const client = new JellyfinAPI(getHostname(), jellyfin.apiKey);
    const item = await client.getItemData(req.params.itemId);
    if (
      item?.Type !== 'Episode' ||
      !item.SeriesId ||
      ![media.jellyfinMediaId, media.jellyfinMediaId4k].includes(
        item.SeriesId
      ) ||
      item.ParentIndexNumber === undefined ||
      item.IndexNumber === undefined
    ) {
      return res.status(404).json({ message: 'Episode not found.' });
    }
    return res.json({
      seasonNumber: item.ParentIndexNumber,
      episodeNumber: item.IndexNumber,
    });
  } catch (error) {
    logger.debug('Unable to resolve a Jellyfin playback item.', {
      label: 'API',
      tvId: req.params.id,
      errorMessage: error.message,
    });
    return next({ status: 502, message: 'Unable to resolve episode.' });
  }
});

tvRoutes.get('/:id/season/:seasonNumber/playback', async (req, res, next) => {
  const { jellyfin } = getSettings();
  const seasonNumber = Number(req.params.seasonNumber);
  try {
    const media = await Media.getMedia(Number(req.params.id), MediaType.TV);
    const seriesIds = [
      ...new Set([media?.jellyfinMediaId, media?.jellyfinMediaId4k]),
    ];
    if (!jellyfin.apiKey || !seriesIds.some(Boolean)) {
      return res.status(404).json({ message: 'Season is not available.' });
    }

    const client = new JellyfinAPI(getHostname(), jellyfin.apiKey);
    const host = jellyfin.externalHostname || getHostname();
    const episodeLinks: Record<number, string> = {};
    const progress: Record<
      number,
      {
        positionTicks: number;
        runtimeTicks: number;
        percent: number;
        played: boolean | null;
        lastPlayedDate?: string;
      }
    > = {};
    for (const seriesId of seriesIds) {
      if (!seriesId) continue;
      const season = (await client.getSeasons(seriesId)).find(
        (item) => item.IndexNumber === seasonNumber
      );
      if (!season) continue;
      const episodes = await client.getEpisodes(seriesId, season.Id, {
        userId: req.user?.jellyfinUserId ?? undefined,
      });
      for (const episode of episodes) {
        const index = episode.IndexNumber;
        if (
          index === undefined ||
          episodeLinks[index] ||
          episode.LocationType === 'Offline'
        )
          continue;
        const params = new URLSearchParams({
          id: episode.Id,
          context: 'home',
          serverId: jellyfin.serverId ?? '',
        });
        episodeLinks[index] = `${host}/web/index.html#!/details?${params}`;
        const runtimeTicks = episode.RunTimeTicks ?? 0;
        const positionTicks = episode.UserData?.PlaybackPositionTicks ?? 0;
        progress[index] = {
          positionTicks,
          runtimeTicks,
          percent: runtimeTicks
            ? Math.min(100, Math.max(0, (positionTicks / runtimeTicks) * 100))
            : (episode.UserData?.PlayedPercentage ?? 0),
          played: episode.UserData?.Played ?? null,
          lastPlayedDate: episode.UserData?.LastPlayedDate,
        };
      }
    }
    if (!Object.keys(episodeLinks).length) {
      return res.status(404).json({ message: 'Season is not available.' });
    }
    return res.json({ episodes: episodeLinks, progress });
  } catch (error) {
    logger.debug('Unable to retrieve episode playback links.', {
      label: 'API',
      tvId: req.params.id,
      seasonNumber,
      errorMessage: error.message,
    });
    return next({ status: 502, message: 'Unable to retrieve episode links.' });
  }
});

tvRoutes.get('/:id', async (req, res, next) => {
  const tmdb = new TheMovieDb();

  try {
    const tmdbTv = await tmdb.getTvShow({
      tvId: Number(req.params.id),
    });
    const metadataProvider = tmdbTv.keywords.results.some(
      (keyword: TmdbKeyword) => keyword.id === ANIME_KEYWORD_ID
    )
      ? await getMetadataProvider('anime')
      : await getMetadataProvider('tv');
    const tv = await metadataProvider.getTvShow({
      tvId: Number(req.params.id),
      language: (req.query.language as string) ?? req.locale,
    });
    const media = await Media.getMedia(tv.id, MediaType.TV);

    const onUserWatchlist = await getRepository(Watchlist).exist({
      where: {
        tmdbId: Number(req.params.id),
        mediaType: MediaType.TV,
        requestedBy: {
          id: req.user?.id,
        },
      },
    });

    const data = mapTvDetails(tv, media?.filter(req.user), onUserWatchlist);

    // TMDB issue where it doesnt fallback to English when no overview is available in requested locale.
    if (!data.overview) {
      const tvEnglish = await metadataProvider.getTvShow({
        tvId: Number(req.params.id),
      });
      data.overview = tvEnglish.overview;
    }

    return res.status(200).json(data);
  } catch (e) {
    logger.debug('Something went wrong retrieving series', {
      label: 'API',
      errorMessage: e.message,
      tvId: req.params.id,
    });
    return next({
      status: 500,
      message: 'Unable to retrieve series.',
    });
  }
});

tvRoutes.get('/:id/season/:seasonNumber', async (req, res, next) => {
  try {
    const tmdb = new TheMovieDb();
    const tmdbTv = await tmdb.getTvShow({
      tvId: Number(req.params.id),
    });
    const metadataProvider = tmdbTv.keywords.results.some(
      (keyword: TmdbKeyword) => keyword.id === ANIME_KEYWORD_ID
    )
      ? await getMetadataProvider('anime')
      : await getMetadataProvider('tv');

    const season = await metadataProvider.getTvSeason({
      tvId: Number(req.params.id),
      seasonNumber: Number(req.params.seasonNumber),
      language: (req.query.language as string) ?? req.locale,
    });

    return res.status(200).json(mapSeasonWithEpisodes(season));
  } catch (e) {
    logger.debug('Something went wrong retrieving season', {
      label: 'API',
      errorMessage: e.message,
      tvId: req.params.id,
      seasonNumber: req.params.seasonNumber,
    });
    return next({
      status: 500,
      message: 'Unable to retrieve season.',
    });
  }
});

tvRoutes.get('/:id/recommendations', async (req, res, next) => {
  const tmdb = new TheMovieDb();

  try {
    const results = await tmdb.getTvRecommendations({
      tvId: Number(req.params.id),
      page: Number(req.query.page),
      language: (req.query.language as string) ?? req.locale,
    });

    const media = await Media.getRelatedMedia(
      req.user,
      results.results.map((result) => ({
        tmdbId: result.id,
        mediaType: MediaType.TV,
      })),
      { includeActiveRequest: true }
    );

    return res.status(200).json({
      page: results.page,
      totalPages: results.total_pages,
      totalResults: results.total_results,
      results: results.results.map((result) =>
        mapTvResult(
          result,
          media.find(
            (req) => req.tmdbId === result.id && req.mediaType === MediaType.TV
          )
        )
      ),
    });
  } catch (e) {
    logger.debug('Something went wrong retrieving series recommendations', {
      label: 'API',
      errorMessage: e.message,
      tvId: req.params.id,
    });
    return next({
      status: 500,
      message: 'Unable to retrieve series recommendations.',
    });
  }
});

tvRoutes.get('/:id/similar', async (req, res, next) => {
  const tmdb = new TheMovieDb();

  try {
    const results = await tmdb.getTvSimilar({
      tvId: Number(req.params.id),
      page: Number(req.query.page),
      language: (req.query.language as string) ?? req.locale,
    });

    const media = await Media.getRelatedMedia(
      req.user,
      results.results.map((result) => ({
        tmdbId: result.id,
        mediaType: MediaType.TV,
      })),
      { includeActiveRequest: true }
    );

    return res.status(200).json({
      page: results.page,
      totalPages: results.total_pages,
      totalResults: results.total_results,
      results: results.results.map((result) =>
        mapTvResult(
          result,
          media.find(
            (req) => req.tmdbId === result.id && req.mediaType === MediaType.TV
          )
        )
      ),
    });
  } catch (e) {
    logger.debug('Something went wrong retrieving similar series', {
      label: 'API',
      errorMessage: e.message,
      tvId: req.params.id,
    });
    return next({
      status: 500,
      message: 'Unable to retrieve similar series.',
    });
  }
});

tvRoutes.get('/:id/ratings', async (req, res, next) => {
  const tmdb = new TheMovieDb();
  const rtapi = new RottenTomatoes();

  try {
    const tv = await tmdb.getTvShow({
      tvId: Number(req.params.id),
    });

    const rtratings = await rtapi.getTVRatings(
      tv.name,
      tv.first_air_date ? Number(tv.first_air_date.slice(0, 4)) : undefined
    );

    if (!rtratings) {
      return next({
        status: 404,
        message: 'Rotten Tomatoes ratings not found.',
      });
    }

    return res.status(200).json(rtratings);
  } catch (e) {
    logger.debug('Something went wrong retrieving series ratings', {
      label: 'API',
      errorMessage: e.message,
      tvId: req.params.id,
    });
    return next({
      status: 500,
      message: 'Unable to retrieve series ratings.',
    });
  }
});

export default tvRoutes;
