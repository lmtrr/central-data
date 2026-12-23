export interface ConnectionMenuItem {
  id: string;
  label: string;
  icon: string;
  enabled: boolean;
}

export interface ConnectionMenuGroup {
  title: string;
  items: ConnectionMenuItem[];
}

const item = (id: string, label: string, icon: string, enabled = false): ConnectionMenuItem =>
  ({ id, label, icon, enabled });

export function firstEnabledIndex(items: ConnectionMenuItem[]): number {
  const k = items.findIndex((i) => i.enabled);
  return k === -1 ? 0 : k;
}

export function nextEnabledIndex(
  items: ConnectionMenuItem[],
  from: number,
  delta: 1 | -1,
): number {
  if (items.length === 0) return 0;
  let i = from;
  for (let n = 0; n < items.length; n++) {
    i = (i + delta + items.length) % items.length;
    if (items[i].enabled) return i;
  }
  return from;
}

export function flatMenu(q: string): ConnectionMenuItem[] {
  const query = q.trim().toLowerCase();
  return connectionMenu().flatMap((g) =>
    g.items.filter((i) => !query || i.label.toLowerCase().includes(query)),
  );
}

export function connectionMenu(): ConnectionMenuGroup[] {
  return [
    {
      title: "Data Processing Platforms",
      items: [
        item("emr", "AWS EMR", "aws-emr", true),
        item("dataproc", "Google Cloud Dataproc", "googledataproc"),
        item("spark-master", "Spark Standalone", "apachespark", true),
      ],
    },
    {
      title: "File Systems",
      items: [
        item("local", "Local", "home", true),
        item("sftp", "SFTP", "sftp", true),
        item("hdfs", "HDFS", "apachehadoop", true),
      ],
    },
    {
      title: "Storages",
      items: [
        item("cos", "Tencent COS", "cloud", true),
        item("oss", "Alibaba OSS", "alibabacloud", true),
        item("s3", "AWS S3", "s3", true),
        item("azure", "Azure Blob Storage", "cloud", true),
        item("r2", "Cloudflare R2", "cloudflare", true),
        item("spaces", "DigitalOcean Spaces", "digitalocean", true),
        item("gcs", "Google Cloud Storage", "googlecloudstorage", true),
        item("linode", "Linode", "akamai", true),
        item("minio", "MinIO", "minio", true),
        item("yandex", "Yandex Object Storage", "yandexcloud", true),
      ],
    },
    {
      title: "Monitoring",
      items: [
        item("yarn", "Hadoop YARN", "apachehadoop", true),
        item("hive", "Hive Metastore", "apachehive", true),
        item("kafka", "Kafka", "apachekafka", true),
        item("glue", "AWS Glue", "aws-glue", true),
        item("flink", "Flink", "apacheflink", true),
        item("spark-history", "Spark", "apachespark", true),
      ],
    },
    {
      title: "Notebooks",
      items: [
        item("zeppelin", "Zeppelin", "zeppelin", true),
      ],
    },
  ];
}
