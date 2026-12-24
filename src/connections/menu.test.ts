import { expect, it } from "vitest";
import { connectionMenu, flatMenu } from "./menu";

it("lists the groups and their services in order", () => {
  expect(connectionMenu().map((group) => [group.title, group.items.map((item) => item.label)])).toEqual([
    ["Notebooks", ["Zeppelin"]],
    ["Processing", ["Spark History", "Spark Standalone", "Hadoop YARN", "Flink", "AWS EMR"]],
    ["Catalogs and streams", ["Hive Metastore", "AWS Glue", "Kafka"]],
    ["File systems", ["HDFS", "SFTP", "Local"]],
    ["Object storage", [
      "AWS S3", "Azure Blob Storage", "Google Cloud Storage", "MinIO", "Alibaba OSS", "Cloudflare R2",
      "DigitalOcean Spaces", "Linode", "Tencent COS", "Yandex Object Storage",
    ]],
  ]);
});

it("has the id of each connection type and S3 provider that the app supports", () => {
  expect(flatMenu("").map((item) => item.id)).toEqual([
    "zeppelin", "spark-history", "spark-master", "yarn", "flink", "emr", "hive", "glue", "kafka", "hdfs", "sftp", "local",
    "s3", "azure", "gcs", "minio", "oss", "r2", "spaces", "linode", "cos", "yandex",
  ]);
});

it("keeps only the services with the text in their label, and no empty group", () => {
  expect(connectionMenu(" AWS ").map((group) => [group.title, group.items.map((item) => item.id)])).toEqual([
    ["Processing", ["emr"]], ["Catalogs and streams", ["glue"]], ["Object storage", ["s3"]],
  ]);
});
