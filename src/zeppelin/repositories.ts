import type { ZeppelinRepository } from "./types";

const DEFAULT_PROXY_PROTOCOL = "HTTP";

interface ServerLogin {
  authentications?: { key: string; value: unknown }[];
}

/** The form of a repository in the list of Zeppelin. A password in it is not readable. */
export interface ServerRepository {
  id: string;
  url?: string;
  authentication?: ServerLogin | null;
  proxy?: { type?: string; host?: string; port?: number; auth?: ServerLogin | null } | null;
}

function userOf(login: ServerLogin | null | undefined): string | undefined {
  const value = login?.authentications?.find(({ key }) => key === "username")?.value;
  return typeof value === "string" ? value : undefined;
}

export function repositoryOfServer({ id, url, authentication, proxy }: ServerRepository): ZeppelinRepository {
  return {
    id, url, username: userOf(authentication),
    proxy: proxy ? { protocol: proxy.type, host: proxy.host, port: proxy.port, login: userOf(proxy.auth) } : undefined,
  };
}

/** Zeppelin reads a different form than the one in its list, and it ignores each field that it does not know. */
export function repositoryRequest({ id, url, username, password, proxy }: ZeppelinRepository) {
  const proxyHost = proxy?.host?.trim() || undefined;
  return {
    id, url: url?.trim(),
    username: username || undefined,
    password: password || undefined,
    proxyProtocol: proxyHost && (proxy?.protocol?.trim() || DEFAULT_PROXY_PROTOCOL),
    proxyHost,
    proxyPort: proxy?.port,
    proxyLogin: proxy?.login || undefined,
    proxyPassword: proxy?.password || undefined,
  };
}
