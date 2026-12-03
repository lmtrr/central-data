package dev.centraldata.sidecar.handlers

import com.fasterxml.jackson.databind.JsonNode
import com.fasterxml.jackson.databind.ObjectMapper
import dev.centraldata.sidecar.InvalidParamsException
import dev.centraldata.sidecar.RpcHandler
import dev.centraldata.sidecar.requireText
import org.apache.hadoop.hive.metastore.HiveMetaStoreClient
import org.apache.hadoop.hive.metastore.conf.MetastoreConf

class HiveHandler(private val mapper: ObjectMapper, private val databases: Boolean) : RpcHandler {
    override fun handle(params: JsonNode?): JsonNode {
        val uri = params.requireText("uri")
        val conf = MetastoreConf.newMetastoreConf()
        MetastoreConf.setVar(conf, MetastoreConf.ConfVars.THRIFT_URIS, uri)
        val client = HiveMetaStoreClient(conf)
        return try {
            if (databases) mapper.valueToTree(client.allDatabases)
            else {
                val database = params.requireText("database")
                mapper.valueToTree(client.getAllTables(database))
            }
        } finally {
            client.close()
        }
    }
}
