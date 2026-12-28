import RadarrAPI from '@server/api/servarr/radarr';
import SonarrAPI from '@server/api/servarr/sonarr';
import { MediaType } from '@server/constants/media';
import { getSettings } from '@server/lib/settings';
import logger from '@server/logger';
import { uniqWith } from 'lodash';
import type { PipelineProgress } from './requestPipeline';
import {
  cachedPipelineSnapshot,
  mergePipelineProgress,
} from './requestPipeline';

interface EpisodeNumberResult {
  seasonNumber: number;
  episodeNumber: number;
  absoluteEpisodeNumber: number;
  id: number;
}
export interface DownloadingItem extends PipelineProgress {
  mediaType: MediaType;
  externalId: number;
  size: number;
  sizeLeft: number;
  status: string;
  timeLeft: string;
  estimatedCompletionTime: Date;
  title: string;
  downloadId: string;
  episode?: EpisodeNumberResult;
}

export function activeSonarrDownload(item: {
  status: string;
  trackedDownloadState: string;
  sizeleft: number;
  episode?: { hasFile?: boolean };
}): boolean {
  // A rejected replacement must not mask an episode already in the library.
  // Active upgrades and any genuinely missing episode remain visible.
  return !(
    item.status === 'completed' &&
    item.sizeleft === 0 &&
    item.trackedDownloadState === 'importBlocked' &&
    item.episode?.hasFile === true
  );
}

class DownloadTracker {
  private radarrServers: Record<number, DownloadingItem[]> = {};
  private sonarrServers: Record<number, DownloadingItem[]> = {};

  public getMovieProgress(
    serverId: number,
    externalServiceId: number
  ): DownloadingItem[] {
    return mergePipelineProgress(
      (this.radarrServers[serverId] ?? []).filter(
        (item) => item.externalId === externalServiceId
      ),
      cachedPipelineSnapshot(),
      'movie',
      serverId,
      externalServiceId
    );
  }

  public getSeriesProgress(
    serverId: number,
    externalServiceId: number
  ): DownloadingItem[] {
    return mergePipelineProgress(
      (this.sonarrServers[serverId] ?? []).filter(
        (item) => item.externalId === externalServiceId
      ),
      cachedPipelineSnapshot(),
      'tv',
      serverId,
      externalServiceId
    );
  }

  public async resetDownloadTracker() {
    this.radarrServers = {};
    this.sonarrServers = {};
  }

  public async updateDownloads() {
    await Promise.all([
      this.updateRadarrDownloads(),
      this.updateSonarrDownloads(),
    ]);
  }

  private async updateRadarrDownloads() {
    const settings = getSettings();

    // Remove duplicate servers
    const filteredServers = uniqWith(settings.radarr, (radarrA, radarrB) => {
      return (
        radarrA.hostname === radarrB.hostname &&
        radarrA.port === radarrB.port &&
        radarrA.baseUrl === radarrB.baseUrl
      );
    });

    // Load downloads from Radarr servers
    await Promise.all(
      filteredServers.map(async (server) => {
        if (server.syncEnabled) {
          const radarr = new RadarrAPI({
            apiKey: server.apiKey,
            url: RadarrAPI.buildUrl(server, '/api/v3'),
          });

          try {
            await radarr.refreshMonitoredDownloads();
            const queueItems = await radarr.getQueue();

            this.radarrServers[server.id] = queueItems.map((item) => {
              const importNeedsAttention =
                item.trackedDownloadState === 'importBlocked' ||
                (item.trackedDownloadState === 'importPending' &&
                  ['warning', 'error'].includes(item.trackedDownloadStatus));

              return {
                externalId: item.movieId,
                estimatedCompletionTime: new Date(item.estimatedCompletionTime),
                mediaType: MediaType.MOVIE,
                size: item.size,
                sizeLeft: item.sizeleft,
                status: item.status,
                timeLeft: item.timeleft,
                title: item.title,
                stage: importNeedsAttention ? 'blocked' : undefined,
                downloadId: item.downloadId,
              };
            });

            if (queueItems.length > 0) {
              logger.debug(
                `Found ${queueItems.length} item(s) in progress on Radarr server: ${server.name}`,
                { label: 'Download Tracker' }
              );
            }
          } catch {
            this.radarrServers[server.id] = [];
            logger.error(
              `Unable to get queue from Radarr server: ${server.name}`,
              {
                label: 'Download Tracker',
              }
            );
          }

          // Duplicate this data to matching servers
          const matchingServers = settings.radarr.filter(
            (rs) =>
              rs.hostname === server.hostname &&
              rs.port === server.port &&
              rs.baseUrl === server.baseUrl &&
              rs.id !== server.id
          );

          if (matchingServers.length > 0) {
            logger.debug(
              `Matching download data to ${matchingServers.length} other Radarr server(s)`,
              { label: 'Download Tracker' }
            );
          }

          matchingServers.forEach((ms) => {
            if (ms.syncEnabled) {
              this.radarrServers[ms.id] = this.radarrServers[server.id];
            }
          });
        }
      })
    );
  }

  private async updateSonarrDownloads() {
    const settings = getSettings();

    // Remove duplicate servers
    const filteredServers = uniqWith(settings.sonarr, (sonarrA, sonarrB) => {
      return (
        sonarrA.hostname === sonarrB.hostname &&
        sonarrA.port === sonarrB.port &&
        sonarrA.baseUrl === sonarrB.baseUrl
      );
    });

    // Load downloads from Sonarr servers
    await Promise.all(
      filteredServers.map(async (server) => {
        if (server.syncEnabled) {
          const sonarr = new SonarrAPI({
            apiKey: server.apiKey,
            url: SonarrAPI.buildUrl(server, '/api/v3'),
          });

          try {
            await sonarr.refreshMonitoredDownloads();
            const queueItems = await sonarr.getQueue();

            this.sonarrServers[server.id] = queueItems
              .filter(activeSonarrDownload)
              .map((item) => ({
                externalId: item.seriesId,
                estimatedCompletionTime: new Date(item.estimatedCompletionTime),
                mediaType: MediaType.TV,
                size: item.size,
                sizeLeft: item.sizeleft,
                status: item.status,
                timeLeft: item.timeleft,
                title: item.title,
                episode: item.episode,
                stage:
                  item.trackedDownloadState === 'importBlocked'
                    ? 'blocked'
                    : undefined,
                reason:
                  item.trackedDownloadState === 'importBlocked'
                    ? 'import-rejected'
                    : undefined,
                downloadId: item.downloadId,
              }));

            if (queueItems.length > 0) {
              logger.debug(
                `Found ${queueItems.length} item(s) in progress on Sonarr server: ${server.name}`,
                { label: 'Download Tracker' }
              );
            }
          } catch {
            this.sonarrServers[server.id] = [];
            logger.error(
              `Unable to get queue from Sonarr server: ${server.name}`,
              {
                label: 'Download Tracker',
              }
            );
          }

          // Duplicate this data to matching servers
          const matchingServers = settings.sonarr.filter(
            (ss) =>
              ss.hostname === server.hostname &&
              ss.port === server.port &&
              ss.baseUrl === server.baseUrl &&
              ss.id !== server.id
          );

          if (matchingServers.length > 0) {
            logger.debug(
              `Matching download data to ${matchingServers.length} other Sonarr server(s)`,
              { label: 'Download Tracker' }
            );
          }

          matchingServers.forEach((ms) => {
            if (ms.syncEnabled) {
              this.sonarrServers[ms.id] = this.sonarrServers[server.id];
            }
          });
        }
      })
    );
  }
}

const downloadTracker = new DownloadTracker();

export default downloadTracker;
