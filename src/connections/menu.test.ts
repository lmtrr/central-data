import { describe, expect, it } from "vitest";
import { connectionMenu } from "./menu";

describe("connectionMenu", () => {
  const groups = connectionMenu();

  it("has the BDT groups plus Notebooks in order", () => {
    expect(groups.map((g) => g.title)).toEqual([
      "Data processing platforms",
      "File systems",
      "Storages",
      "Monitoring",
      "Notebooks",
    ]);
  });

  it("lists the items in order", () => {
    expect(groups[0].items.map((i) => i.label)).toEqual(["AWS EMR", "Google Cloud Dataproc", "Spark Standalone"]);
    expect(groups[1].items.map((i) => i.label)).toEqual(["Local", "SFTP", "HDFS"]);
    expect(groups[2].items.map((i) => i.label)).toEqual([
      "Tencent COS", "Alibaba OSS", "AWS S3", "Azure Blob Storage", "Cloudflare R2", "DigitalOcean Spaces",
      "Google Cloud Storage", "Linode", "MinIO", "Yandex Object Storage",
    ]);
    expect(groups[3].items.map((i) => i.label)).toEqual(
      ["Hadoop YARN", "Hive Metastore", "Kafka", "AWS Glue", "Flink", "Spark"]);
    expect(groups[4].items.map((i) => i.label)).toEqual(["Zeppelin"]);
  });

  it("enables each connection type and S3 provider that the app supports", () => {
    const enabled = groups.flatMap((g) => g.items).filter((i) => i.enabled).map((i) => i.id);
    expect(enabled).toEqual(["emr", "spark-master", "local", "sftp", "hdfs", "cos", "oss", "s3", "azure", "r2", "spaces", "gcs", "linode", "minio", "yandex", "yarn", "hive", "kafka", "glue", "flink", "spark-history", "zeppelin"]);
  });
});
