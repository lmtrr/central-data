export interface ConnectionMenuItem {
  id: string;
  label: string;
  icon: string;
}

export interface ConnectionMenuGroup {
  title: string;
  items: ConnectionMenuItem[];
}

const item = (id: string, label: string, icon: string): ConnectionMenuItem => ({ id, label, icon });

const GROUPS: ConnectionMenuGroup[] = [
  {
    title: "Notebooks",
    items: [
      item("zeppelin", "Zeppelin", "zeppelin"),
    ],
  },
  {
    title: "Processing",
    items: [
      item("spark-history", "Spark History", "apachespark"),
      item("spark-master", "Spark Standalone", "apachespark"),
      item("yarn", "Hadoop YARN", "apachehadoop"),
      item("flink", "Flink", "apacheflink"),
      item("emr", "AWS EMR", "aws-emr"),
    ],
  },
  {
    title: "Catalogs and streams",
    items: [
      item("hive", "Hive Metastore", "apachehive"),
      item("glue", "AWS Glue", "aws-glue"),
      item("kafka", "Kafka", "apachekafka"),
    ],
  },
  {
    title: "File systems",
    items: [
      item("hdfs", "HDFS", "apachehadoop"),
      item("sftp", "SFTP", "sftp"),
      item("local", "Local", "home"),
    ],
  },
  {
    title: "Object storage",
    items: [
      item("s3", "AWS S3", "s3"),
      item("azure", "Azure Blob Storage", "cloud"),
      item("gcs", "Google Cloud Storage", "googlecloudstorage"),
      item("minio", "MinIO", "minio"),
      item("oss", "Alibaba OSS", "alibabacloud"),
      item("r2", "Cloudflare R2", "cloudflare"),
      item("spaces", "DigitalOcean Spaces", "digitalocean"),
      item("linode", "Linode", "akamai"),
      item("cos", "Tencent COS", "cloud"),
      item("yandex", "Yandex Object Storage", "yandexcloud"),
    ],
  },
];

export function connectionMenu(text = ""): ConnectionMenuGroup[] {
  const query = text.trim().toLowerCase();
  return GROUPS
    .map((group) => ({ ...group, items: group.items.filter((i) => i.label.toLowerCase().includes(query)) }))
    .filter((group) => group.items.length > 0);
}

export function flatMenu(text: string): ConnectionMenuItem[] {
  return connectionMenu(text).flatMap((group) => group.items);
}
