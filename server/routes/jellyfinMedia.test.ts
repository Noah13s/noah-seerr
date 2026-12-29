import JellyfinAPI, {
  type JellyfinLibraryItem,
  type JellyfinLibraryItemExtended,
} from '@server/api/jellyfin';
import Media from '@server/entity/Media';
import { getSettings } from '@server/lib/settings';
import express from 'express';
import assert from 'node:assert/strict';
import { it } from 'node:test';
import request from 'supertest';
import mediaRoutes from './media';
import tvRoutes from './tv';

const tvId = 127532;
const primary = 'series-primary';
const secondary = 'series-4k';
const season: JellyfinLibraryItem = {
  Id: 'season-id',
  Name: 'Season 1',
  Type: 'Season',
  IndexNumber: 1,
  LocationType: 'FileSystem',
  MediaType: 'Unknown',
  HasSubtitles: false,
};
const episode: JellyfinLibraryItemExtended = {
  Id: 'fixture-episode',
  Name: 'Fixture episode',
  Type: 'Episode',
  SeriesId: secondary,
  ParentIndexNumber: 1,
  IndexNumber: 2,
  LocationType: 'FileSystem',
  MediaType: 'Video',
  HasSubtitles: true,
  RunTimeTicks: 1_000,
  UserData: { PlaybackPositionTicks: 250, Played: false },
  ProviderIds: {},
  MediaSources: [
    {
      Id: 'source',
      Protocol: 'File',
      Path: '/library/fixture.mkv',
      Type: 'Default',
      VideoType: 'VideoFile',
      MediaStreams: [
        { Codec: 'hevc', Type: 'Video', DisplayTitle: '2160p' },
        {
          Codec: 'aac',
          Type: 'Audio',
          Language: 'jpn',
          DisplayTitle: 'Japanese',
        },
        {
          Codec: 'ass',
          Type: 'Subtitle',
          Language: 'eng',
          DisplayTitle: 'English',
        },
      ],
    },
  ],
};

it('serves episode links, resume data, item lookup and file details from the routers used in production', async (t) => {
  const { jellyfin } = getSettings();
  const previous = { ...jellyfin };
  t.after(() => Object.assign(jellyfin, previous));
  Object.assign(jellyfin, {
    apiKey: 'fixture-key',
    externalHostname: 'https://player.example',
    serverId: 'fixture-server',
  });
  t.mock.method(Media, 'getMedia', async (id: number) => {
    if (id !== tvId) return undefined;
    return new Media({
      jellyfinMediaId: primary,
      jellyfinMediaId4k: secondary,
    });
  });
  t.mock.method(JellyfinAPI.prototype, 'getSeasons', async (id: string) =>
    id === secondary ? [season] : []
  );
  const episodes = t.mock.method(
    JellyfinAPI.prototype,
    'getEpisodes',
    async () => [episode]
  );
  t.mock.method(JellyfinAPI.prototype, 'getItemData', async (itemId: string) =>
    itemId === episode.Id ? episode : { ...episode, SeriesId: 'other-series' }
  );

  const app = express();
  app.use((req, _res, next) => {
    Object.assign(req, { user: { jellyfinUserId: 'fixture-user' } });
    next();
  });
  app.use('/tv', tvRoutes);
  app.use('/media', mediaRoutes);

  const playback = await request(app)
    .get(`/tv/${tvId}/season/1/playback`)
    .expect(200);
  assert.equal(
    playback.body.episodes[2],
    'https://player.example/web/index.html#!/details?id=fixture-episode&context=home&serverId=fixture-server'
  );
  assert.deepEqual(playback.body.progress[2], {
    positionTicks: 250,
    runtimeTicks: 1_000,
    percent: 25,
    played: false,
  });
  assert.deepEqual(episodes.mock.calls[0].arguments[2], {
    userId: 'fixture-user',
  });
  await request(app).get(`/tv/${tvId}/season/7/playback`).expect(404);
  await request(app)
    .get(`/tv/${tvId}/playback-item/${episode.Id}`)
    .expect(200, { seasonNumber: 1, episodeNumber: 2 });
  await request(app).get(`/tv/${tvId}/playback-item/other-episode`).expect(404);

  const technical = await request(app)
    .get(`/media/tv/${tvId}/technical`)
    .expect(200);
  assert.equal(technical.body.fileCount, 1);
  assert.deepEqual(technical.body.qualities, [{ resolution: 2160, count: 1 }]);
  assert.equal(technical.body.subtitles.en, 1);
  await request(app).get('/media/tv/999/technical').expect(404);
});
