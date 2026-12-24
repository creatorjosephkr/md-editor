import { app, net } from 'electron';
import { isNewerVersion } from '../src/lib/semver';
import type { UpdateInfo } from '../src/types/electron';

const LATEST_RELEASE_API = 'https://api.github.com/repos/creatorjosephkr/md-editor/releases/latest';
const RELEASES_PAGE_URL = 'https://github.com/creatorjosephkr/md-editor/releases';

interface GitHubLatestReleaseResponse {
  tag_name?: string;
  name?: string;
  body?: string;
  html_url?: string;
  published_at?: string;
  draft?: boolean;
  prerelease?: boolean;
}

export async function checkForAppUpdate(): Promise<UpdateInfo | null> {
  if (process.env.MEOK_SMOKE_TEST === '1' || process.env.MARKPRESS_SMOKE_TEST === '1') {
    return null;
  }

  try {
    const response = await net.fetch(LATEST_RELEASE_API, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Meok-Markdown-Editor',
      },
      signal: AbortSignal.timeout(6000),
    });

    if (!response.ok) {
      return null;
    }

    const data = (await response.json()) as GitHubLatestReleaseResponse;
    if (data.draft || data.prerelease || !data.tag_name) {
      return null;
    }

    const currentVersion = app.getVersion();
    const latestVersion = data.tag_name.replace(/^v/i, '');
    if (!isNewerVersion(latestVersion, currentVersion)) {
      return null;
    }

    return {
      currentVersion,
      latestVersion,
      releaseTitle: data.name?.trim() || `v${latestVersion}`,
      releaseNotes: data.body?.trim() || '새로운 버전이 출시되었습니다.',
      releaseUrl: data.html_url || RELEASES_PAGE_URL,
      publishedAt: data.published_at ?? null,
    };
  } catch {
    return null;
  }
}
