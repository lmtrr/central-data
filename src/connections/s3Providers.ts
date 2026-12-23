import type { ConnectionType, S3ProviderId } from "./types";

export interface S3Provider {
  label: string;
  region: string;
  /** The address is the same for each customer. */
  endpoint?: string;
  endpointExample?: string;
  hint: string;
  /** The server accepts the bucket name only as a part of the host name. */
  bucketInHost?: boolean;
}

export const S3_PROVIDERS: Record<S3ProviderId, S3Provider> = {
  cos: {
    label: "Tencent COS", region: "ap-guangzhou", endpointExample: "https://cos.ap-guangzhou.myqcloud.com",
    hint: "The address of the region. The bucket name includes the APPID.", bucketInHost: true,
  },
  oss: {
    label: "Alibaba OSS", region: "oss-cn-hangzhou", endpointExample: "https://s3.oss-cn-hangzhou.aliyuncs.com",
    hint: "The S3-compatible address of the region.", bucketInHost: true,
  },
  r2: {
    label: "Cloudflare R2", region: "auto", endpointExample: "https://<account ID>.r2.cloudflarestorage.com",
    hint: "The S3 API address with your account ID, without the bucket name.",
  },
  spaces: {
    label: "DigitalOcean Spaces", region: "us-east-1", endpointExample: "https://nyc3.digitaloceanspaces.com",
    hint: "The address of the datacenter region, without the bucket name.",
  },
  gcs: {
    label: "Google Cloud Storage", region: "auto", endpoint: "https://storage.googleapis.com",
    hint: "Use an HMAC key of Cloud Storage as the access key.",
  },
  linode: {
    label: "Linode Object Storage", region: "us-east-1", endpointExample: "https://us-east-1.linodeobjects.com",
    hint: "The address of the cluster, without the bucket name.",
  },
  minio: {
    label: "MinIO", region: "us-east-1", endpointExample: "http://localhost:9000",
    hint: "The address of the S3 API, not of the MinIO console.",
  },
  yandex: {
    label: "Yandex Object Storage", region: "ru-central1", endpoint: "https://storage.yandexcloud.net",
    hint: "Use a static access key of a service account.",
  },
};

const isS3Provider = (id: string): id is S3ProviderId => Object.hasOwn(S3_PROVIDERS, id);

export const s3Provider = (id?: string): S3Provider | undefined =>
  id !== undefined && isS3Provider(id) ? S3_PROVIDERS[id] : undefined;

/** An item of the connection menu is a connection type or an S3 provider. */
export function s3Defaults(menuId: string) {
  // Azure always has a login.
  if (menuId === "azure") return { type: "azure" as const, authType: "basic" as const };
  if (!isS3Provider(menuId)) return { type: menuId as ConnectionType, authType: "none" as const };
  const { region, endpoint } = S3_PROVIDERS[menuId];
  return { type: "s3" as const, authType: "basic" as const, s3: { provider: menuId, region, bucket: "", endpoint } };
}
