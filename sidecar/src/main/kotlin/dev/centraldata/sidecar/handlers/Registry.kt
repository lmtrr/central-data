package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.Dispatcher
import dev.centraldata.sidecar.NotImplementedException
import dev.centraldata.sidecar.RpcHandler

object Methods {
    const val PING = "system.ping"
    const val FILE_PREVIEW = "file.preview"
    const val SPARK_APPLICATIONS = "spark.applications"
    const val YARN_APPLICATIONS = "yarn.applications"
    const val HIVE_DATABASES = "hive.databases"
    const val HIVE_TABLES = "hive.tables"
    const val KAFKA_TOPICS = "kafka.topics"
    const val S3_LIST = "s3.list"
    val CLOUD_METHODS = listOf("cloud.databricks", "cloud.emr", "cloud.dataproc", "cloud.glue")
}

fun registerHandlers(dispatcher: Dispatcher, mapper: ObjectMapper) {
    dispatcher.register(Methods.PING, PingHandler())
    dispatcher.register(Methods.FILE_PREVIEW, FilePreviewHandler(mapper))
    dispatcher.register(Methods.SPARK_APPLICATIONS, SparkApplicationsHandler(mapper))
    dispatcher.register(Methods.YARN_APPLICATIONS, YarnApplicationsHandler(mapper))
    dispatcher.register(Methods.HIVE_DATABASES, HiveHandler(mapper, databases = true))
    dispatcher.register(Methods.HIVE_TABLES, HiveHandler(mapper, databases = false))
    dispatcher.register(Methods.KAFKA_TOPICS, KafkaTopicsHandler(mapper))
    dispatcher.register(Methods.S3_LIST, S3ListHandler(mapper))
    Methods.CLOUD_METHODS.forEach { name ->
        dispatcher.register(name, RpcHandler { throw NotImplementedException("Method $name is not implemented yet") })
    }
}
