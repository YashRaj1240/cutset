import api, { route } from '@forge/api';
import {
  parseTopologyFromConfluenceBody,
  renderTopologyToConfluenceStorage,
} from '../core/topologyParser';
import { TopologySpec } from '../core/types';
import { ConfluenceLinkState } from './storage';

export async function publishTopologyToConfluence(
  projectKey: string,
  topology: TopologySpec,
  existingLink?: ConfluenceLinkState | null
): Promise<{ link: ConfluenceLinkState | null; error?: string }> {
  try {
    const htmlBody = renderTopologyToConfluenceStorage(topology);
    const title = `CutSet Topology Spec — ${projectKey} (${topology.id})`;

    if (existingLink?.pageId) {
      const getRes = await api
        .asUser()
        .requestConfluence(route`/wiki/api/v2/pages/${existingLink.pageId}`, {
          headers: { Accept: 'application/json' },
        });
      if (getRes.ok) {
        const page = (await getRes.json()) as {
          id: string;
          title: string;
          version?: { number: number };
        };
        const nextVer = (page.version?.number ?? 1) + 1;
        const putRes = await api
          .asUser()
          .requestConfluence(route`/wiki/api/v2/pages/${existingLink.pageId}`, {
            method: 'PUT',
            headers: {
              Accept: 'application/json',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              id: existingLink.pageId,
              status: 'current',
              title,
              body: {
                representation: 'storage',
                value: htmlBody,
              },
              version: {
                number: nextVer,
                message: 'Synced by CutSet Forge App',
              },
            }),
          });
        if (putRes.ok) {
          const updated = (await putRes.json()) as {
            id: string;
            title: string;
            _links?: { webui?: string; base?: string };
          };
          return {
            link: {
              ...existingLink,
              pageId: updated.id,
              pageTitle: updated.title,
              pageUrl: updated._links?.base && updated._links?.webui ? `${updated._links.base}${updated._links.webui}` : existingLink.pageUrl,
              lastSyncedIso: new Date().toISOString(),
            },
          };
        }
      }
    }

    // Find first accessible Confluence space to host the CutSet topology page
    const spacesRes = await api.asUser().requestConfluence(route`/wiki/api/v2/spaces?limit=5`, {
      headers: { Accept: 'application/json' },
    });
    if (!spacesRes.ok) {
      const txt = await spacesRes.text();
      return { link: null, error: `Confluence spaces lookup ${spacesRes.status}: ${txt.slice(0, 140)}` };
    }

    const spacesJson = (await spacesRes.json()) as {
      results?: Array<{ id: string; key: string; name: string }>;
    };
    const spaces = spacesJson.results ?? [];
    if (spaces.length === 0) {
      return { link: null, error: 'No Confluence spaces found on this site.' };
    }

    const targetSpace =
      spaces.find((s) => s.key.toUpperCase() === projectKey.toUpperCase()) ?? spaces[0];

    const createRes = await api.asUser().requestConfluence(route`/wiki/api/v2/pages`, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        spaceId: targetSpace.id,
        status: 'current',
        title: `${title} [${Date.now().toString(36).slice(-4)}]`,
        body: {
          representation: 'storage',
          value: htmlBody,
        },
      }),
    });

    if (!createRes.ok) {
      const txt = await createRes.text();
      return { link: null, error: `Confluence create page ${createRes.status}: ${txt.slice(0, 160)}` };
    }

    const created = (await createRes.json()) as {
      id: string;
      title: string;
      _links?: { webui?: string; base?: string };
    };

    return {
      link: {
        spaceId: targetSpace.id,
        spaceName: targetSpace.name,
        pageId: created.id,
        pageTitle: created.title,
        pageUrl:
          created._links?.base && created._links?.webui
            ? `${created._links.base}${created._links.webui}`
            : undefined,
        lastSyncedIso: new Date().toISOString(),
      },
    };
  } catch (err) {
    return {
      link: null,
      error: err instanceof Error ? err.message : 'Confluence sync failed',
    };
  }
}

export async function pullTopologyFromConfluencePage(
  pageId: string
): Promise<{ topology: TopologySpec | null; error?: string }> {
  try {
    const res = await api
      .asUser()
      .requestConfluence(route`/wiki/api/v2/pages/${pageId}?body-format=storage`, {
        headers: { Accept: 'application/json' },
      });
    if (!res.ok) {
      return { topology: null, error: `Confluence page fetch returned ${res.status}` };
    }
    const page = (await res.json()) as {
      id: string;
      title: string;
      body?: { storage?: { value?: string } };
    };
    const storageValue = page.body?.storage?.value ?? '';
    const parsed = parseTopologyFromConfluenceBody(storageValue, {
      id: page.id,
      title: page.title,
    });
    if (!parsed) {
      return {
        topology: null,
        error: 'Confluence page does not contain a valid CutSet JSON topology spec block.',
      };
    }
    return { topology: parsed };
  } catch (err) {
    return {
      topology: null,
      error: err instanceof Error ? err.message : 'Failed reading Confluence page',
    };
  }
}
